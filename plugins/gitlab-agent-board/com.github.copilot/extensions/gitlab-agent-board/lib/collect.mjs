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
import { onBoard } from "./config.mjs";
import { latestDecision } from "./decision.mjs";

const ISSUE_FIELDS = `
  iid title webUrl updatedAt namespace { fullPath } workItemType { name }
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
const CLOSED_NODES = "nodes { iid title webUrl closedAt namespace { fullPath } workItemType { name } }";
const CLOSED = `closed: workItems(first: 100, state: closed, closedAfter: $since, after: $closedAfter) { ${PAGE} ${CLOSED_NODES} }`;
const OPEN = `open: workItems(first: 50, state: opened, after: $openAfter) { ${PAGE} nodes { ${ISSUE_FIELDS} } }`;
const GROUP_OPEN = `open: workItems(first: 50, state: opened, includeDescendants: true, after: $openAfter) { ${PAGE} nodes { ${ISSUE_FIELDS} } }`;
const GROUP_CLOSED = `closed: workItems(first: 100, state: closed, closedAfter: $since, includeDescendants: true, after: $closedAfter) { ${PAGE} ${CLOSED_NODES} }`;
const GROUP_LABELS = `labels(searchTerm: $search, first: 100, after: $labelsAfter, includeAncestorGroups: true, includeDescendantGroups: true) { ${PAGE} nodes { title createdAt } }`;

const BOARD_QUERY = `
query($path: ID!, $search: String!, $since: Time!, $openAfter: String, $labelsAfter: String, $closedAfter: String) {
  currentUser { username }
  project(fullPath: $path) { ${OPEN} ${LABELS} ${CLOSED} }
}`;
const OPEN_QUERY = `query($path: ID!, $openAfter: String) { project(fullPath: $path) { ${OPEN} } }`;
const LABELS_QUERY = `query($path: ID!, $search: String!, $labelsAfter: String) { project(fullPath: $path) { ${LABELS} } }`;
const CLOSED_QUERY = `query($path: ID!, $since: Time!, $closedAfter: String) { project(fullPath: $path) { ${CLOSED} } }`;
const GROUP_QUERY = `
query($path: ID!, $search: String!, $since: Time!, $openAfter: String, $labelsAfter: String, $closedAfter: String) {
  currentUser { username }
  project: group(fullPath: $path) { ${GROUP_OPEN} ${GROUP_LABELS} ${GROUP_CLOSED} }
}`;
const GROUP_OPEN_QUERY = `query($path: ID!, $openAfter: String) { project: group(fullPath: $path) { ${GROUP_OPEN} } }`;
const GROUP_LABELS_QUERY = `query($path: ID!, $search: String!, $labelsAfter: String) { project: group(fullPath: $path) { ${GROUP_LABELS} } }`;
const GROUP_CLOSED_QUERY = `query($path: ID!, $since: Time!, $closedAfter: String) { project: group(fullPath: $path) { ${GROUP_CLOSED} } }`;
// Work item types that are not issues of a project, such as group epics, are not on the board.
const SKIPPED_TYPES = new Set(["Epic", "Objective", "Key Result"]);

const MR_FIELDS = "iid title webUrl draft state detailedMergeStatus conflicts updatedAt author { username } project { fullPath }";
// What blocks a merge request, in detail: read for the merge requests shown only, in batches.
const MR_DETAIL_FIELDS = `${MR_FIELDS} approvalsRequired approvalsLeft approvedBy { nodes { username } } reviewers { nodes { username } }
  headPipeline { status path jobs(statuses: [FAILED], first: 5) { nodes { name webPath } } } resolvableDiscussionsCount resolvedDiscussionsCount`;
const MAX_PAGES = 20;
const MAX_MR_ISSUES = 40;
const NOTES_PER_QUERY = 10;
const MRS_PER_QUERY = 6;
const CONCURRENCY = 6;

/**
 * @typedef {object} RawLink
 * @property {string} ref         #12 for this project, group/project#12 for another one
 * @property {string} linkType    blocks, is_blocked_by or relates_to
 * @property {string} state       OPEN or CLOSED
 */

/**
 * @typedef {object} RawIssue
 * @property {string} project     full path of its project
 * @property {number} iid
 * @property {string} key         project#iid, unique on the board
 * @property {string} ref         #iid in the home project, project#iid elsewhere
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
 * @property {MergeRequestDetails | null} [details]   null until read
 * @property {string[]} issues      keys of the board issues it relates to
 */

/**
 * @typedef {object} MergeRequestDetails
 * @property {{status: string, url: string, failedJobs: {name: string, url: string}[]} | null} pipeline
 * @property {number} approvalsRequired
 * @property {number} approvalsLeft
 * @property {string[]} approvedBy
 * @property {string[]} reviewers
 * @property {number} unresolvedThreads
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
 * @property {Record<string, string[]>} [labelProjects]     label -> the board projects that list it
 * @property {{project: string, iid: number, ref: string, title: string, url: string, closedAt: string}[]} closed
 * @property {Record<string, import("./decision.mjs").Note[]>} notes   by issue key: comments of issues with the decision label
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
    /** @type {Map<string, {updatedAt: string, refs: string[]}>} issue key -> related merge requests found by REST */
    const related = new Map();
    /** @type {Map<string, Omit<RawMergeRequest, "issues">>} */
    const known = new Map();
    /** @type {{deciding: {project: string, iid: number}[]}} the issues that waited on a decision at the previous refresh */
    const memory = { deciding: [] };
    return { collect: (/** @type {number} */ now) => collectOnce(cfg, client, now, related, known, memory) };
}

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} client
 * @param {number} now
 * @param {Map<string, {updatedAt: string, refs: string[]}>} related
 * @param {Map<string, Omit<RawMergeRequest, "issues">>} known
 * @param {{deciding: {project: string, iid: number}[]}} memory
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

    // Round 1, in parallel: the board, the state of remembered merge requests, the comments of remembered decisions.
    const since = new Date(now - 7 * 24 * 3600 * 1000).toISOString();
    const knownRefs = [...known.keys()];
    const readDetails = (/** @type {string[]} */ refs) =>
        pool(chunks(refs, MRS_PER_QUERY), CONCURRENCY, async (batch) => {
            const fresh = await soft("merge requests", () => fetchMergeRequests(gitlab, batch, cfg.host), null);
            if (!fresh) return;
            for (const ref of batch) {
                const mr = fresh.get(ref);
                if (mr) known.set(ref, mr);
                else known.delete(ref);
            }
        });
    const refreshKnown = step("known merge requests", () => readDetails(knownRefs));
    /** @type {Record<string, import("./decision.mjs").Note[]>} */
    const early = {};
    const earlyNotes = step("comments", () =>
        pool(chunks(memory.deciding, NOTES_PER_QUERY), CONCURRENCY, async (batch) => {
            Object.assign(early, await soft(`comments of ${batch.map((i) => `${i.project}#${i.iid}`).join(", ")}`, () => fetchNotesBatch(gitlab, batch), {}));
        }),
    );
    /** @type {{me: string | null, nodes: any[], labels: Map<string, {createdAt: string | null, projects: Set<string>}>, closed: any[]}} */
    const found = { me: null, nodes: [], labels: new Map(), closed: [] };
    const sources = cfg.group ? [{ path: cfg.group, group: true }] : cfg.projects.map((path) => ({ path, group: false }));
    const board = step("board", () => Promise.all(sources.map((source) => fetchSource(gitlab, cfg, source, since, found, soft))));
    await Promise.all([board, refreshKnown, earlyNotes]);
    if (cfg.group) {
        // Project labels of the group's projects (the group query lists the group labels only).
        const paths = [...new Set(found.nodes.map((n) => String(n.namespace?.fullPath ?? "")))].filter((p) => p && onBoard(cfg, p));
        await step("project labels", () => soft("agent labels of the projects", () => fetchProjectLabels(gitlab, cfg, paths, found.labels), null));
    }

    const issues = found.nodes.filter((n) => keep(cfg, n)).map((node) => issueOf(cfg, node));
    const closed = found.closed
        .filter((n) => keep(cfg, n))
        .map((n) => {
            const project = String(n.namespace?.fullPath ?? cfg.project);
            return { project, iid: Number(n.iid), ref: refIn(cfg, project, n.iid), title: String(n.title), url: String(n.webUrl), closedAt: String(n.closedAt) };
        });
    /** @type {Record<string, string | null>} */
    const agentLabels = {};
    /** @type {Record<string, string[]>} */
    const labelProjects = {};
    for (const [title, l] of found.labels) {
        agentLabels[title] = l.createdAt;
        labelProjects[title] = [...l.projects];
    }

    /** @type {Map<string, RawMergeRequest>} */
    const mrs = new Map();
    const addMr = (/** @type {string} */ key, /** @type {Omit<RawMergeRequest, "issues">} */ mr) => {
        const existing = mrs.get(mr.ref);
        if (existing) {
            if (!existing.issues.includes(key)) existing.issues.push(key);
        } else mrs.set(mr.ref, { ...mr, issues: [key] });
    };
    for (const node of found.nodes.filter((n) => keep(cfg, n))) {
        const key = `${node.namespace?.fullPath ?? cfg.project}#${node.iid}`;
        for (const widget of node.widgets) {
            for (const { mergeRequest: m } of widget.closingMergeRequests?.nodes ?? []) {
                if (!m || String(m.state).toLowerCase() !== "opened") continue;
                const mr = closingMr(m);
                addMr(key, { ...mr, details: known.get(mr.ref)?.details ?? null });
            }
        }
    }

    // Round 2, only when needed: comments of new decisions, related merge requests of changed issues.
    /** @type {Record<string, import("./decision.mjs").Note[]>} */
    const notes = {};
    const deciding = issues.filter((i) => i.labels.includes(cfg.decisionLabel));
    for (const issue of deciding) if (Object.hasOwn(early, issue.key)) notes[issue.key] = early[issue.key];
    memory.deciding = deciding.map((i) => ({ project: i.project, iid: i.iid }));
    const active = new Set([cfg.statuses.in_progress.label, cfg.statuses.blocked.label, cfg.decisionLabel]);
    const working = issues.filter((i) => i.labels.some((l) => active.has(l))).slice(0, MAX_MR_ISSUES);
    const workingCount = issues.filter((i) => i.labels.some((l) => active.has(l))).length;
    if (workingCount > MAX_MR_ISSUES) warnings.push(`merge requests: only those related to ${MAX_MR_ISSUES} of the ${workingCount} issues being worked are shown`);

    /** @type {(() => Promise<void>)[]} */
    const tasks = [
        ...chunks(deciding.filter((i) => !Object.hasOwn(notes, i.key)), NOTES_PER_QUERY).map((batch) => async () => {
            Object.assign(notes, await soft(`comments of ${batch.map((i) => i.ref).join(", ")}`, () => fetchNotesBatch(gitlab, batch), {}));
        }),
        ...working
            .filter((issue) => related.get(issue.key)?.updatedAt !== issue.updatedAt)
            .map((issue) => async () => {
                const list = await soft(`merge requests of ${issue.ref}`, () => gitlab.get(`projects/${encodeURIComponent(issue.project)}/issues/${issue.iid}/related_merge_requests?per_page=50`), null);
                if (!Array.isArray(list)) return;
                const refs = [];
                for (const mr of list) {
                    if (mr.state !== "opened") continue;
                    const m = relatedMr(mr);
                    if (!known.get(m.ref)?.details) known.set(m.ref, { ...m, details: null });
                    refs.push(m.ref);
                }
                related.set(issue.key, { updatedAt: issue.updatedAt, refs });
            }),
    ];
    await step("comments and merge requests", () => pool(tasks, CONCURRENCY, (task) => task()));

    // Related merge requests of the issues being worked, from this refresh or remembered, with their latest state.
    const workingKeys = new Set(working.map((i) => i.key));
    for (const key of [...related.keys()]) if (!workingKeys.has(key)) related.delete(key);
    // Details of merge requests seen for the first time (closing or related), in one more round.
    const newRefs = [...new Set([...[...mrs.values()].filter((m) => !m.details).map((m) => m.ref), ...[...related.values()].flatMap((e) => e.refs).filter((ref) => known.has(ref) && !known.get(ref)?.details)])];
    for (const ref of newRefs) if (!known.has(ref) && mrs.has(ref)) known.set(ref, (({ issues, ...rest }) => rest)(/** @type {RawMergeRequest} */ (mrs.get(ref))));
    if (newRefs.length) await step("new merge requests", () => readDetails(newRefs));
    for (const mr of mrs.values()) if (!mr.details && known.get(mr.ref)?.details) mr.details = /** @type {any} */ (known.get(mr.ref)).details;
    for (const [key, entry] of related) {
        for (const ref of entry.refs) {
            const mr = known.get(ref);
            if (mr) addMr(key, mr);
        }
    }
    // Remember every merge request shown, with its details, for the next refresh.
    for (const mr of mrs.values()) if (mr.details) known.set(mr.ref, (({ issues, ...rest }) => rest)(mr));
    for (const ref of [...known.keys()]) if (!mrs.has(ref)) known.delete(ref);

    return { me: found.me, issues, agentLabels, labelProjects, closed, notes, mergeRequests: [...mrs.values()], warnings, timings: { ms: Date.now() - started, calls, steps } };
}

/**
 * One project or group of the board: its open issues, agent labels and closed issues, all pages.
 * @param {{graphql: (q: string, v: Record<string, string>) => Promise<any>}} gitlab
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {{path: string, group: boolean}} source
 * @param {string} since
 * @param {{me: string | null, nodes: any[], labels: Map<string, {createdAt: string | null, projects: Set<string>}>, closed: any[]}} found
 * @param {(what: string, fn: () => Promise<any>, fallback: any) => Promise<any>} soft
 */
async function fetchSource(gitlab, cfg, source, since, found, soft) {
    const q = source.group
        ? { board: GROUP_QUERY, open: GROUP_OPEN_QUERY, labels: GROUP_LABELS_QUERY, closed: GROUP_CLOSED_QUERY }
        : { board: BOARD_QUERY, open: OPEN_QUERY, labels: LABELS_QUERY, closed: CLOSED_QUERY };
    const data = await gitlab.graphql(q.board, { path: source.path, search: cfg.agentPrefix, since });
    if (!data?.project) throw new Error(`${source.group ? "group" : "project"} ${source.path} not found on ${cfg.host}, or no access`);
    found.me ??= data.currentUser?.username ?? null;
    let open = data.project.open;
    let labels = data.project.labels;
    let done = data.project.closed;
    const addOpen = (/** @type {any} */ page) => {
        for (const n of page.nodes) found.nodes.push({ ...n, namespace: n.namespace ?? { fullPath: source.path } });
    };
    const addLabels = (/** @type {any} */ page) => {
        for (const n of page.nodes) {
            if (!n.title.startsWith(cfg.agentPrefix)) continue;
            const entry = found.labels.get(n.title) ?? { createdAt: n.createdAt ?? null, projects: new Set() };
            if (!source.group) entry.projects.add(source.path);
            found.labels.set(n.title, entry);
        }
    };
    const addClosed = (/** @type {any} */ page) => {
        for (const n of page.nodes) found.closed.push({ ...n, namespace: n.namespace ?? { fullPath: source.path } });
    };
    addOpen(open);
    addLabels(labels);
    addClosed(done);
    await Promise.all([
        (async () => {
            for (let page = 1; open.pageInfo.hasNextPage && page < MAX_PAGES; page += 1) {
                open = (await gitlab.graphql(q.open, { path: source.path, openAfter: open.pageInfo.endCursor })).project.open;
                addOpen(open);
            }
        })(),
        soft(`agent labels of ${source.path}`, async () => {
            for (let page = 1; labels.pageInfo.hasNextPage && page < MAX_PAGES; page += 1) {
                labels = (await gitlab.graphql(q.labels, { path: source.path, search: cfg.agentPrefix, labelsAfter: labels.pageInfo.endCursor })).project.labels;
                addLabels(labels);
            }
        }, null),
        soft(`closed issues of ${source.path}`, async () => {
            for (let page = 1; done.pageInfo.hasNextPage && page < MAX_PAGES; page += 1) {
                done = (await gitlab.graphql(q.closed, { path: source.path, since, closedAfter: done.pageInfo.endCursor })).project.closed;
                addClosed(done);
            }
        }, null),
    ]);
}

/**
 * The project-level agent labels of several projects, in one query (first 100 per project).
 * @param {{graphql: (q: string, v: Record<string, string>) => Promise<any>}} gitlab
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {string[]} paths
 * @param {Map<string, {createdAt: string | null, projects: Set<string>}>} labels
 */
async function fetchProjectLabels(gitlab, cfg, paths, labels) {
    for (const batch of chunks(paths, 25)) {
        const fields = batch.map((path, i) => `p${i}: project(fullPath: ${JSON.stringify(path)}) { labels(searchTerm: ${JSON.stringify(cfg.agentPrefix)}, first: 100) { nodes { title createdAt } } }`).join("\n");
        const data = await gitlab.graphql(`query { ${fields} }`, {});
        batch.forEach((path, i) => {
            for (const n of data?.[`p${i}`]?.labels?.nodes ?? []) {
                if (!n.title.startsWith(cfg.agentPrefix)) continue;
                const entry = labels.get(n.title) ?? { createdAt: n.createdAt ?? null, projects: new Set() };
                entry.projects.add(path);
                labels.set(n.title, entry);
            }
        });
    }
}

/**
 * Whether a work item from GitLab is an issue of a board project.
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {any} node
 */
function keep(cfg, node) {
    const path = String(node.namespace?.fullPath ?? "");
    return !SKIPPED_TYPES.has(node.workItemType?.name) && onBoard(cfg, path);
}

/**
 * How an issue is written on the board: #12 in the home project, group/project#12 elsewhere.
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {string} project
 * @param {string | number} iid
 */
export function refIn(cfg, project, iid) {
    return project === cfg.project ? `#${iid}` : `${project}#${iid}`;
}

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {any} node
 * @returns {RawIssue}
 */
function issueOf(cfg, node) {
    /** @type {Record<string, any>} */
    const widgets = Object.fromEntries(node.widgets.map((/** @type {{type: string}} */ w) => [w.type, w]));
    const project = String(node.namespace?.fullPath ?? cfg.project);
    return {
        project,
        iid: Number(node.iid),
        key: `${project}#${node.iid}`,
        ref: refIn(cfg, project, node.iid),
        title: String(node.title),
        url: String(node.webUrl),
        updatedAt: String(node.updatedAt),
        labels: (widgets.LABELS?.labels?.nodes ?? []).map((/** @type {{title: string}} */ n) => n.title),
        nativeStatus: widgets.STATUS?.status?.name ?? null,
        description: widgets.DESCRIPTION?.description ?? "",
        assignees: (widgets.ASSIGNEES?.assignees?.nodes ?? []).map((/** @type {{username: string}} */ n) => n.username),
        // Relationship references are relative to the issue's own project, as in its description.
        links: (widgets.LINKED_ITEMS?.linkedItems?.nodes ?? []).map((/** @type {any} */ n) => ({
            ref: refOf(project, n.workItem?.namespace?.fullPath, n.workItem?.iid),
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
 * @param {string} host   for the links to pipelines and jobs
 * @returns {Promise<Map<string, Omit<RawMergeRequest, "issues">>>}
 */
export async function fetchMergeRequests(gitlab, refs, host) {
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
        .map(([path, iids], p) => `p${p}: project(fullPath: ${JSON.stringify(path)}) { ${iids.map((iid) => `m${iid}: mergeRequest(iid: "${iid}") { ${MR_DETAIL_FIELDS} }`).join(" ")} }`)
        .join("\n");
    const data = await gitlab.graphql(`query { ${fields} }`, {});
    projects.forEach(([path, iids], p) => {
        for (const iid of iids) {
            const m = data?.[`p${p}`]?.[`m${iid}`];
            if (m && String(m.state).toLowerCase() === "opened") out.set(`${path}!${iid}`, { ...closingMr(m), details: detailsOf(m, host) });
        }
    });
    return out;
}

/**
 * @param {any} m   a merge request from GraphQL, with the detail fields
 * @param {string} host
 * @returns {MergeRequestDetails}
 */
function detailsOf(m, host) {
    const p = m.headPipeline;
    const url = (/** @type {string | undefined} */ path) => (path ? `https://${host}${path}` : "");
    return {
        pipeline: p ? { status: String(p.status || "").toLowerCase(), url: url(p.path), failedJobs: (p.jobs?.nodes ?? []).map((/** @type {any} */ j) => ({ name: String(j.name), url: url(j.webPath) })) } : null,
        approvalsRequired: Number(m.approvalsRequired ?? 0),
        approvalsLeft: Number(m.approvalsLeft ?? 0),
        approvedBy: (m.approvedBy?.nodes ?? []).map((/** @type {any} */ u) => String(u.username)),
        reviewers: (m.reviewers?.nodes ?? []).map((/** @type {any} */ u) => String(u.username)),
        unresolvedThreads: Math.max(0, Number(m.resolvableDiscussionsCount ?? 0) - Number(m.resolvedDiscussionsCount ?? 0)),
    };
}

/**
 * The latest 100 comments of several issues in one GraphQL query, system notes excluded, by issue key.
 * @param {{graphql: (q: string, v: Record<string, string>) => Promise<any>}} gitlab
 * @param {{project: string, iid: number}[]} items
 * @returns {Promise<Record<string, import("./decision.mjs").Note[]>>}
 */
export async function fetchNotesBatch(gitlab, items) {
    const projects = [...new Set(items.map((i) => i.project))];
    const fields = projects
        .map((path, p) => `p${p}: project(fullPath: ${JSON.stringify(path)}) { ${items.filter((i) => i.project === path).map((i) => `i${i.iid}: issue(iid: "${i.iid}") { notes(last: 100) { nodes { id body createdAt system author { username } } } }`).join(" ")} }`)
        .join("\n");
    const data = await gitlab.graphql(`query { ${fields} }`, {});
    /** @type {Record<string, import("./decision.mjs").Note[]>} */
    const out = {};
    for (const item of items) {
        const nodes = data?.[`p${projects.indexOf(item.project)}`]?.[`i${item.iid}`]?.notes?.nodes ?? [];
        out[`${item.project}#${item.iid}`] = nodes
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
