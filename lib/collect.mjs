// Collects what the board shows from GitLab, through glab only. Each glab call starts a process and costs
// one to a few seconds, so a refresh makes as few calls as it can, in at most two rounds:
// 1. in parallel: one GraphQL query for the open issues (status, labels, description, linked items, assignees,
//    open merge requests that close them), the agent labels, the issues closed in the last 7 days and the
//    current user (further pages take one query each); one GraphQL query for the state of the merge requests
//    remembered from earlier refreshes; and the latest 100 comments of the issues that waited on a decision at
//    the previous refresh (GraphQL, 10 issues per query);
// 2. only when needed, in parallel: the comments of issues that wait on a decision since this refresh, and the
//    merge requests that mention an issue being worked (REST, one issue per call, since GitLab allows related
//    merge requests for one issue per query), only for issues updated since the previous refresh (a merge
//    request that mentions an issue updates it).
// Every call is read-only. Partial failures become warnings; only the issue list itself is required.

import { AsyncLocalStorage } from "node:async_hooks";
import { latestDecision } from "./decision.mjs";

const ISSUE_FIELDS = `
  iid title webUrl updatedAt
  widgets(onlyTypes: [STATUS, LABELS, LINKED_ITEMS, DESCRIPTION, ASSIGNEES, DEVELOPMENT]) {
    type
    ... on WorkItemWidgetStatus { status { name } }
    ... on WorkItemWidgetLabels { labels(first: 100) { nodes { title } } }
    ... on WorkItemWidgetDescription { description }
    ... on WorkItemWidgetAssignees { assignees(first: 10) { nodes { username } } }
    ... on WorkItemWidgetLinkedItems {
      linkedItems(first: 100) { nodes { linkType workItemState workItem { iid webUrl namespace { fullPath } } } }
    }
    ... on WorkItemWidgetDevelopment {
      closingMergeRequests(first: 5) {
        nodes { mergeRequest { iid title webUrl draft state detailedMergeStatus conflicts updatedAt author { username } project { fullPath } } }
      }
    }
  }`;
const PAGE = "pageInfo { hasNextPage endCursor }";
const LABELS = `labels(searchTerm: $search, first: 100, after: $labelsAfter, includeAncestorGroups: true) { ${PAGE} nodes { title createdAt } }`;
const CLOSED = `closed: workItems(first: 100, state: closed, closedAfter: $since, after: $closedAfter) { ${PAGE} nodes { iid title webUrl closedAt } }`;
const OPEN = `open: workItems(first: 50, state: opened, after: $openAfter) { ${PAGE} nodes { ${ISSUE_FIELDS} } }`;

const BOARD_QUERY = `
query($path: ID!, $search: String!, $since: Time!, $openAfter: String, $labelsAfter: String, $closedAfter: String) {
  currentUser { username }
  project(fullPath: $path) { ${OPEN} ${LABELS} ${CLOSED} }
}`;
const OPEN_QUERY = `query($path: ID!, $openAfter: String) { project(fullPath: $path) { ${OPEN} } }`;
const LABELS_QUERY = `query($path: ID!, $search: String!, $labelsAfter: String) { project(fullPath: $path) { ${LABELS} } }`;
const CLOSED_QUERY = `query($path: ID!, $since: Time!, $closedAfter: String) { project(fullPath: $path) { ${CLOSED} } }`;

const MR_FIELDS = "iid title webUrl draft state detailedMergeStatus conflicts updatedAt author { username } project { fullPath }";
const MAX_PAGES = 20;
const MAX_MR_ISSUES = 40;
const NOTES_PER_QUERY = 10;
const MRS_PER_QUERY = 25;
const CONCURRENCY = 6;

/**
 * @typedef {object} RawLink
 * @property {string} ref         #12 for this project, group/project#12 for another one
 * @property {string} linkType    blocks, is_blocked_by or relates_to
 * @property {string} state       OPEN or CLOSED
 */

/**
 * @typedef {object} RawIssue
 * @property {number} iid
 * @property {string} title
 * @property {string} url
 * @property {string} updatedAt
 * @property {string[]} labels
 * @property {string | null} nativeStatus
 * @property {string} description
 * @property {string[]} assignees
 * @property {RawLink[]} links
 */

/**
 * @typedef {object} RawMergeRequest
 * @property {string} ref           group/project!12
 * @property {string} title
 * @property {string} url
 * @property {string} author
 * @property {boolean} draft
 * @property {string} mergeStatus   GitLab's detailed_merge_status, for example ci_must_pass
 * @property {boolean} conflicts
 * @property {string} updatedAt
 * @property {number[]} issues      the board issues it relates to
 */

/**
 * @typedef {object} Timings
 * @property {number} ms        the whole collection
 * @property {number} calls     glab calls
 * @property {{name: string, ms: number, calls: number}[]} steps
 */

/**
 * @typedef {object} RawBoard
 * @property {string | null} me
 * @property {RawIssue[]} issues
 * @property {Record<string, string | null>} agentLabels   label -> creation time
 * @property {{iid: number, title: string, url: string, closedAt: string}[]} closed
 * @property {Record<number, import("./decision.mjs").Note[]>} notes   comments of issues with the decision label
 * @property {RawMergeRequest[]} mergeRequests
 * @property {string[]} warnings
 * @property {Timings} [timings]
 */

/**
 * Collect once, without memory of earlier refreshes.
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} client
 * @param {number} now   epoch milliseconds
 * @returns {Promise<RawBoard>}
 */
export function collect(cfg, client, now) {
    return createCollector(cfg, client).collect(now);
}

/**
 * A collector that remembers, between refreshes, which merge requests relate to which issue.
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} client
 */
export function createCollector(cfg, client) {
    /** @type {Map<number, {updatedAt: string, refs: string[]}>} issue -> related merge requests found by REST */
    const related = new Map();
    /** @type {Map<string, Omit<RawMergeRequest, "issues">>} */
    const known = new Map();
    /** @type {{deciding: number[]}} the issues that waited on a decision at the previous refresh */
    const memory = { deciding: [] };
    return { collect: (/** @type {number} */ now) => collectOnce(cfg, client, now, related, known, memory) };
}

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} client
 * @param {number} now
 * @param {Map<number, {updatedAt: string, refs: string[]}>} related
 * @param {Map<string, Omit<RawMergeRequest, "issues">>} known
 * @param {{deciding: number[]}} memory
 * @returns {Promise<RawBoard>}
 */
async function collectOnce(cfg, client, now, related, known, memory) {
    const started = Date.now();
    /** @type {string[]} */
    const warnings = [];
    /** @type {Timings["steps"]} */
    const steps = [];
    let calls = 0;
    // Each step counts its own calls, also when steps run at the same time.
    /** @type {AsyncLocalStorage<{calls: number}>} */
    const current = new AsyncLocalStorage();
    const count = () => {
        calls += 1;
        const counter = current.getStore();
        if (counter) counter.calls += 1;
    };
    const gitlab = {
        graphql: (/** @type {string} */ q, /** @type {Record<string, string>} */ v) => (count(), client.graphql(q, v)),
        get: (/** @type {string} */ endpoint) => (count(), client.get(endpoint)),
    };
    const step = async (/** @type {string} */ name, /** @type {() => Promise<any>} */ fn) => {
        const t = Date.now();
        const counter = { calls: 0 };
        try {
            return await current.run(counter, fn);
        } finally {
            if (counter.calls) steps.push({ name, ms: Date.now() - t, calls: counter.calls });
        }
    };
    const soft = async (/** @type {string} */ what, /** @type {() => Promise<any>} */ fn, /** @type {any} */ fallback) => {
        try {
            return await fn();
        } catch (error) {
            warnings.push(`${what}: ${/** @type {Error} */ (error).message}`);
            return fallback;
        }
    };

    // Round 1: the board in one query, then any further pages.
    const base = { path: cfg.project, search: cfg.agentPrefix, since: new Date(now - 7 * 24 * 3600 * 1000).toISOString() };
    /** @type {any[]} */
    const openNodes = [];
    /** @type {Record<string, string | null>} */
    const agentLabels = {};
    /** @type {RawBoard["closed"]} */
    const closed = [];
    let me = null;
    const knownRefs = [...known.keys()];
    const refreshKnown = step("known merge requests", () =>
        soft("merge requests", async () => {
            for (const batch of chunks(knownRefs, MRS_PER_QUERY)) {
                const fresh = await fetchMergeRequests(gitlab, batch);
                for (const ref of batch) {
                    const mr = fresh.get(ref);
                    if (mr) known.set(ref, mr);
                    else known.delete(ref);
                }
            }
        }, null),
    );
    // Comments of the issues that waited on a decision last time, fetched while the board loads.
    /** @type {Record<number, import("./decision.mjs").Note[]>} */
    const early = {};
    const earlyNotes = step("comments", () =>
        pool(chunks(memory.deciding, NOTES_PER_QUERY), CONCURRENCY, async (batch) => {
            Object.assign(early, await soft(`comments of ${batch.map((i) => `#${i}`).join(", ")}`, () => fetchNotesBatch(gitlab, cfg.project, batch), {}));
        }),
    );
    const board = step("board", async () => {
        const data = await gitlab.graphql(BOARD_QUERY, base);
        if (!data?.project) throw new Error(`project ${cfg.project} not found on ${cfg.host}, or no access`);
        me = data.currentUser?.username ?? null;
        let open = data.project.open;
        let labels = data.project.labels;
        let done = data.project.closed;
        const addLabels = (/** @type {any} */ page) => {
            for (const n of page.nodes) if (n.title.startsWith(cfg.agentPrefix)) agentLabels[n.title] = n.createdAt ?? null;
        };
        const addClosed = (/** @type {any} */ page) => {
            for (const n of page.nodes) closed.push({ iid: Number(n.iid), title: String(n.title), url: String(n.webUrl), closedAt: String(n.closedAt) });
        };
        openNodes.push(...open.nodes);
        addLabels(labels);
        addClosed(done);
        const more = [];
        more.push(
            (async () => {
                for (let page = 1; open.pageInfo.hasNextPage && page < MAX_PAGES; page += 1) {
                    open = (await gitlab.graphql(OPEN_QUERY, { path: cfg.project, openAfter: open.pageInfo.endCursor })).project.open;
                    openNodes.push(...open.nodes);
                }
            })(),
            soft("agent labels", async () => {
                for (let page = 1; labels.pageInfo.hasNextPage && page < MAX_PAGES; page += 1) {
                    labels = (await gitlab.graphql(LABELS_QUERY, { path: cfg.project, search: cfg.agentPrefix, labelsAfter: labels.pageInfo.endCursor })).project.labels;
                    addLabels(labels);
                }
            }, null),
            soft("closed issues", async () => {
                for (let page = 1; done.pageInfo.hasNextPage && page < MAX_PAGES; page += 1) {
                    done = (await gitlab.graphql(CLOSED_QUERY, { path: cfg.project, since: base.since, closedAfter: done.pageInfo.endCursor })).project.closed;
                    addClosed(done);
                }
            }, null),
        );
        await Promise.all(more);
    });
    await Promise.all([board, refreshKnown, earlyNotes]);

    const issues = openNodes.map((node) => issueOf(cfg, node));
    /** @type {Map<string, RawMergeRequest>} */
    const mrs = new Map();
    const addMr = (/** @type {number} */ iid, /** @type {Omit<RawMergeRequest, "issues">} */ mr) => {
        const existing = mrs.get(mr.ref);
        if (existing) {
            if (!existing.issues.includes(iid)) existing.issues.push(iid);
        } else mrs.set(mr.ref, { ...mr, issues: [iid] });
    };
    for (const node of openNodes) {
        for (const widget of node.widgets) {
            for (const { mergeRequest: m } of widget.closingMergeRequests?.nodes ?? []) {
                if (m && String(m.state).toLowerCase() === "opened") addMr(Number(node.iid), closingMr(m));
            }
        }
    }

    // Round 2: decision comments and related merge requests, in parallel.
    /** @type {Record<number, import("./decision.mjs").Note[]>} */
    const notes = {};
    const deciding = issues.filter((i) => i.labels.includes(cfg.decisionLabel));
    for (const issue of deciding) if (Object.hasOwn(early, issue.iid)) notes[issue.iid] = early[issue.iid];
    memory.deciding = deciding.map((i) => i.iid);
    const active = new Set([cfg.statuses.in_progress.label, cfg.statuses.blocked.label, cfg.decisionLabel]);
    const working = issues.filter((i) => i.labels.some((l) => active.has(l)));
    if (working.length > MAX_MR_ISSUES) warnings.push(`merge requests: only those related to ${MAX_MR_ISSUES} of the ${working.length} issues being worked are shown`);
    const project = encodeURIComponent(cfg.project);

    /** @type {(() => Promise<void>)[]} */
    const tasks = [
        ...chunks(deciding.filter((i) => !Object.hasOwn(notes, i.iid)), NOTES_PER_QUERY).map((batch) => async () => {
            const found = await soft(`comments of ${batch.map((i) => `#${i.iid}`).join(", ")}`, () => fetchNotesBatch(gitlab, cfg.project, batch.map((i) => i.iid)), {});
            Object.assign(notes, found);
        }),
        ...working
            .slice(0, MAX_MR_ISSUES)
            .filter((issue) => related.get(issue.iid)?.updatedAt !== issue.updatedAt)
            .map((issue) => async () => {
                const found = await soft(`merge requests of #${issue.iid}`, () => gitlab.get(`projects/${project}/issues/${issue.iid}/related_merge_requests?per_page=50`), null);
                if (!Array.isArray(found)) return;
                const refs = [];
                for (const mr of found) {
                    if (mr.state !== "opened") continue;
                    const m = relatedMr(mr);
                    known.set(m.ref, m);
                    refs.push(m.ref);
                }
                related.set(issue.iid, { updatedAt: issue.updatedAt, refs });
            }),
    ];
    await step("comments and merge requests", () => pool(tasks, CONCURRENCY, (task) => task()));

    // Related merge requests of the issues being worked, from this refresh or remembered, with their latest state.
    const workingIids = new Set(working.slice(0, MAX_MR_ISSUES).map((i) => i.iid));
    for (const iid of [...related.keys()]) if (!workingIids.has(iid)) related.delete(iid);
    for (const [iid, entry] of related) {
        for (const ref of entry.refs) {
            const mr = known.get(ref);
            if (mr) addMr(iid, mr);
        }
    }
    for (const ref of [...known.keys()]) if (![...related.values()].some((e) => e.refs.includes(ref))) known.delete(ref);

    return { me, issues, agentLabels, closed, notes, mergeRequests: [...mrs.values()], warnings, timings: { ms: Date.now() - started, calls, steps } };
}

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {any} node
 * @returns {RawIssue}
 */
function issueOf(cfg, node) {
    /** @type {Record<string, any>} */
    const widgets = Object.fromEntries(node.widgets.map((/** @type {{type: string}} */ w) => [w.type, w]));
    return {
        iid: Number(node.iid),
        title: String(node.title),
        url: String(node.webUrl),
        updatedAt: String(node.updatedAt),
        labels: (widgets.LABELS?.labels?.nodes ?? []).map((/** @type {{title: string}} */ n) => n.title),
        nativeStatus: widgets.STATUS?.status?.name ?? null,
        description: widgets.DESCRIPTION?.description ?? "",
        assignees: (widgets.ASSIGNEES?.assignees?.nodes ?? []).map((/** @type {{username: string}} */ n) => n.username),
        links: (widgets.LINKED_ITEMS?.linkedItems?.nodes ?? []).map((/** @type {any} */ n) => ({
            ref: refOf(cfg.project, n.workItem?.namespace?.fullPath, n.workItem?.iid),
            linkType: String(n.linkType),
            state: String(n.workItemState),
        })),
    };
}

/**
 * @param {any} m   a merge request from GraphQL
 * @returns {Omit<RawMergeRequest, "issues">}
 */
function closingMr(m) {
    return {
        ref: `${m.project?.fullPath ?? ""}!${m.iid}`,
        title: String(m.title || ""),
        url: String(m.webUrl || ""),
        author: String(m.author?.username || ""),
        draft: Boolean(m.draft),
        mergeStatus: String(m.detailedMergeStatus || "unchecked").toLowerCase(),
        conflicts: Boolean(m.conflicts),
        updatedAt: String(m.updatedAt || ""),
    };
}

/**
 * @param {any} mr   a merge request from REST
 * @returns {Omit<RawMergeRequest, "issues">}
 */
function relatedMr(mr) {
    return {
        ref: mr.references?.full || `!${mr.iid}`,
        title: String(mr.title || ""),
        url: String(mr.web_url || ""),
        author: String(mr.author?.username || ""),
        draft: Boolean(mr.draft || mr.work_in_progress),
        mergeStatus: String(mr.detailed_merge_status || mr.merge_status || "unchecked"),
        conflicts: Boolean(mr.has_conflicts),
        updatedAt: String(mr.updated_at || ""),
    };
}

/**
 * The current state of merge requests given as group/project!iid, in one GraphQL query; merged and closed
 * ones are left out.
 * @param {{graphql: (q: string, v: Record<string, string>) => Promise<any>}} gitlab
 * @param {string[]} refs
 * @returns {Promise<Map<string, Omit<RawMergeRequest, "issues">>>}
 */
export async function fetchMergeRequests(gitlab, refs) {
    /** @type {Map<string, number[]>} */
    const byProject = new Map();
    for (const ref of refs) {
        const at = ref.lastIndexOf("!");
        const path = ref.slice(0, at);
        const iid = Number(ref.slice(at + 1));
        if (!/^[\w.-]+(?:\/[\w.-]+)+$/.test(path) || !Number.isInteger(iid)) continue;
        byProject.set(path, [...(byProject.get(path) ?? []), iid]);
    }
    const projects = [...byProject.entries()];
    const out = new Map();
    if (!projects.length) return out;
    const fields = projects
        .map(([path, iids], p) => `p${p}: project(fullPath: ${JSON.stringify(path)}) { ${iids.map((iid) => `m${iid}: mergeRequest(iid: "${iid}") { ${MR_FIELDS} }`).join(" ")} }`)
        .join("\n");
    const data = await gitlab.graphql(`query { ${fields} }`, {});
    projects.forEach(([path, iids], p) => {
        for (const iid of iids) {
            const m = data?.[`p${p}`]?.[`m${iid}`];
            if (m && String(m.state).toLowerCase() === "opened") out.set(`${path}!${iid}`, closingMr(m));
        }
    });
    return out;
}

/**
 * The latest 100 comments of several issues in one GraphQL query, system notes excluded.
 * @param {{graphql: (q: string, v: Record<string, string>) => Promise<any>}} gitlab
 * @param {string} project
 * @param {number[]} iids
 * @returns {Promise<Record<number, import("./decision.mjs").Note[]>>}
 */
export async function fetchNotesBatch(gitlab, project, iids) {
    const fields = iids.map((iid) => `i${iid}: issue(iid: "${iid}") { notes(last: 100) { nodes { id body createdAt system author { username } } } }`).join("\n");
    const data = await gitlab.graphql(`query($path: ID!) { project(fullPath: $path) { ${fields} } }`, { path: project });
    /** @type {Record<number, import("./decision.mjs").Note[]>} */
    const out = {};
    for (const iid of iids) {
        out[iid] = (data?.project?.[`i${iid}`]?.notes?.nodes ?? [])
            .filter((/** @type {any} */ n) => !n.system)
            .map((/** @type {any} */ n) => ({ id: Number(String(n.id).split("/").pop()), body: String(n.body || ""), createdAt: String(n.createdAt), author: String(n.author?.username || ""), system: false }));
    }
    return out;
}

/**
 * The latest 100 comments of an issue, system notes excluded (REST, used before posting an answer).
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @param {string} project   URL-encoded project path
 * @param {number} iid
 * @returns {Promise<import("./decision.mjs").Note[]>}
 */
export async function fetchNotes(gitlab, project, iid) {
    const notes = await gitlab.get(`projects/${project}/issues/${iid}/notes?sort=desc&order_by=created_at&per_page=100`);
    return (Array.isArray(notes) ? notes : [])
        .filter((n) => !n.system)
        .map((n) => ({ id: Number(n.id), body: String(n.body || ""), createdAt: String(n.created_at), author: String(n.author?.username || ""), system: false }));
}

/**
 * The open question of one issue, read fresh from GitLab (used before posting an answer).
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @param {string} project
 * @param {number} iid
 */
export async function currentDecision(gitlab, project, iid) {
    return latestDecision(await fetchNotes(gitlab, encodeURIComponent(project), iid));
}

/**
 * @param {string} project
 * @param {string | undefined} path
 * @param {string | number} iid
 */
export function refOf(project, path, iid) {
    return !path || path === project ? `#${iid}` : `${path}#${iid}`;
}

/**
 * @template T
 * @param {T[]} items
 * @param {number} size
 * @returns {T[][]}
 */
function chunks(items, size) {
    const out = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    return out;
}

/**
 * Run `fn` over `items`, at most `size` at a time.
 * @template T
 * @param {T[]} items
 * @param {number} size
 * @param {(item: T) => Promise<void>} fn
 */
async function pool(items, size, fn) {
    let next = 0;
    const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
        while (next < items.length) {
            const item = items[next];
            next += 1;
            await fn(item);
        }
    });
    await Promise.all(workers);
}
