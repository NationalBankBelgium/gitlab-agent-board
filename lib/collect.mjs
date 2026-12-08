// Collects what the board shows from GitLab, through glab only:
// - the open issues (status, labels, description, linked items, assignees), the agent labels, the issues
//   closed in the last 7 days and the open merge requests that close an open issue (GraphQL);
// - the comments of issues waiting on a decision, and the open merge requests that mention an issue being
//   worked (REST, one issue at a time: GitLab allows related merge requests for one work item per query).
// Every call is read-only. Partial failures become warnings; only the issue list itself is required.

import { latestDecision } from "./decision.mjs";

const ISSUES_QUERY = `
query($path: ID!, $after: String) {
  project(fullPath: $path) {
    workItems(first: 50, state: opened, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        iid title webUrl updatedAt createdAt
        widgets(onlyTypes: [STATUS, LABELS, LINKED_ITEMS, DESCRIPTION, ASSIGNEES]) {
          type
          ... on WorkItemWidgetStatus { status { name } }
          ... on WorkItemWidgetLabels { labels(first: 100) { nodes { title } } }
          ... on WorkItemWidgetDescription { description }
          ... on WorkItemWidgetAssignees { assignees(first: 10) { nodes { username } } }
          ... on WorkItemWidgetLinkedItems {
            linkedItems(first: 100) {
              nodes { linkType workItemState workItem { iid webUrl namespace { fullPath } } }
            }
          }
        }
      }
    }
  }
}`;

const LABELS_QUERY = `
query($path: ID!, $search: String!, $after: String) {
  project(fullPath: $path) {
    labels(searchTerm: $search, first: 100, after: $after, includeAncestorGroups: true) {
      pageInfo { hasNextPage endCursor }
      nodes { title createdAt }
    }
  }
}`;

const CLOSED_QUERY = `
query($path: ID!, $since: Time!, $after: String) {
  project(fullPath: $path) {
    workItems(first: 100, state: closed, closedAfter: $since, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { iid title webUrl closedAt }
    }
  }
}`;

const CLOSING_QUERY = `
query($path: ID!, $after: String) {
  project(fullPath: $path) {
    workItems(first: 25, state: opened, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        iid
        widgets(onlyTypes: [DEVELOPMENT]) {
          ... on WorkItemWidgetDevelopment {
            closingMergeRequests(first: 5) {
              nodes { mergeRequest { iid title webUrl draft state detailedMergeStatus conflicts updatedAt author { username } project { fullPath } } }
            }
          }
        }
      }
    }
  }
}`;

const ME_QUERY = "query { currentUser { username } }";
const MAX_PAGES = 20;
const MAX_MR_ISSUES = 40;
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
 * @typedef {object} RawBoard
 * @property {string | null} me
 * @property {RawIssue[]} issues
 * @property {Record<string, string | null>} agentLabels   label -> creation time
 * @property {{iid: number, title: string, url: string, closedAt: string}[]} closed
 * @property {Record<number, import("./decision.mjs").Note[]>} notes   comments of issues with the decision label
 * @property {RawMergeRequest[]} mergeRequests
 * @property {string[]} warnings
 */

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @param {number} now   epoch milliseconds
 * @returns {Promise<RawBoard>}
 */
export async function collect(cfg, gitlab, now) {
    /** @type {string[]} */
    const warnings = [];
    const soft = async (/** @type {string} */ what, /** @type {() => Promise<any>} */ fn, /** @type {any} */ fallback) => {
        try {
            return await fn();
        } catch (error) {
            warnings.push(`${what}: ${/** @type {Error} */ (error).message}`);
            return fallback;
        }
    };

    const [issues, agentLabels, closed, me, closing] = await Promise.all([
        fetchIssues(cfg, gitlab),
        soft("agent labels", () => fetchAgentLabels(cfg, gitlab), {}),
        soft("closed issues", () => fetchClosed(cfg, gitlab, now), []),
        soft("current user", async () => (await gitlab.graphql(ME_QUERY)).currentUser?.username ?? null, null),
        soft("closing merge requests", () => fetchClosing(cfg, gitlab), []),
    ]);

    const project = encodeURIComponent(cfg.project);
    /** @type {Record<number, import("./decision.mjs").Note[]>} */
    const notes = {};
    const deciding = issues.filter((i) => i.labels.includes(cfg.decisionLabel));

    /** @type {Map<string, RawMergeRequest>} */
    const mrs = new Map();
    const addMr = (/** @type {number} */ iid, /** @type {Omit<RawMergeRequest, "issues">} */ mr) => {
        const existing = mrs.get(mr.ref);
        if (existing) {
            if (!existing.issues.includes(iid)) existing.issues.push(iid);
        } else mrs.set(mr.ref, { ...mr, issues: [iid] });
    };
    for (const { iid, mr } of closing) addMr(iid, mr);

    // Merge requests that only mention an issue need one REST call per issue: only for the issues being worked.
    const active = new Set([cfg.statuses.in_progress.label, cfg.statuses.blocked.label, cfg.decisionLabel]);
    const working = issues.filter((i) => i.labels.some((l) => active.has(l)));
    if (working.length > MAX_MR_ISSUES) warnings.push(`merge requests: only those related to ${MAX_MR_ISSUES} of the ${working.length} issues being worked are shown`);

    /** @type {(() => Promise<void>)[]} */
    const tasks = [
        ...deciding.map((issue) => async () => {
            notes[issue.iid] = await soft(`comments of #${issue.iid}`, () => fetchNotes(gitlab, project, issue.iid), []);
        }),
        ...working.slice(0, MAX_MR_ISSUES).map((issue) => async () => {
            const related = await soft(`merge requests of #${issue.iid}`, () => gitlab.get(`projects/${project}/issues/${issue.iid}/related_merge_requests?per_page=50`), []);
            for (const mr of Array.isArray(related) ? related : []) {
                if (mr.state !== "opened") continue;
                addMr(issue.iid, {
                    ref: mr.references?.full || `!${mr.iid}`,
                    title: String(mr.title || ""),
                    url: String(mr.web_url || ""),
                    author: String(mr.author?.username || ""),
                    draft: Boolean(mr.draft || mr.work_in_progress),
                    mergeStatus: String(mr.detailed_merge_status || mr.merge_status || "unchecked"),
                    conflicts: Boolean(mr.has_conflicts),
                    updatedAt: String(mr.updated_at || ""),
                });
            }
        }),
    ];
    await pool(tasks, CONCURRENCY, (task) => task());

    return { me, issues, agentLabels, closed, notes, mergeRequests: [...mrs.values()], warnings };
}

/**
 * Open merge requests that close an open issue, for all issues in one paginated query.
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @returns {Promise<{iid: number, mr: Omit<RawMergeRequest, "issues">}[]>}
 */
async function fetchClosing(cfg, gitlab) {
    /** @type {{iid: number, mr: Omit<RawMergeRequest, "issues">}[]} */
    const found = [];
    /** @type {Record<string, string>} */
    const variables = { path: cfg.project };
    for (let page = 0; page < MAX_PAGES; page += 1) {
        const items = (await gitlab.graphql(CLOSING_QUERY, variables)).project.workItems;
        for (const node of items.nodes) {
            for (const widget of node.widgets) {
                for (const { mergeRequest: m } of widget.closingMergeRequests?.nodes ?? []) {
                    if (!m || String(m.state).toLowerCase() !== "opened") continue;
                    found.push({
                        iid: Number(node.iid),
                        mr: {
                            ref: `${m.project?.fullPath ?? ""}!${m.iid}`,
                            title: String(m.title || ""),
                            url: String(m.webUrl || ""),
                            author: String(m.author?.username || ""),
                            draft: Boolean(m.draft),
                            mergeStatus: String(m.detailedMergeStatus || "unchecked").toLowerCase(),
                            conflicts: Boolean(m.conflicts),
                            updatedAt: String(m.updatedAt || ""),
                        },
                    });
                }
            }
        }
        if (!items.pageInfo.hasNextPage) break;
        variables.after = items.pageInfo.endCursor;
    }
    return found;
}

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @returns {Promise<RawIssue[]>}
 */
async function fetchIssues(cfg, gitlab) {
    /** @type {RawIssue[]} */
    const issues = [];
    /** @type {Record<string, string>} */
    const variables = { path: cfg.project };
    for (let page = 0; page < MAX_PAGES; page += 1) {
        const data = await gitlab.graphql(ISSUES_QUERY, variables);
        if (!data?.project) throw new Error(`project ${cfg.project} not found on ${cfg.host}, or no access`);
        const items = data.project.workItems;
        for (const node of items.nodes) {
            /** @type {Record<string, any>} */
            const widgets = Object.fromEntries(node.widgets.map((/** @type {{type: string}} */ w) => [w.type, w]));
            issues.push({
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
            });
        }
        if (!items.pageInfo.hasNextPage) return issues;
        variables.after = items.pageInfo.endCursor;
    }
    return issues;
}

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @returns {Promise<Record<string, string | null>>}
 */
async function fetchAgentLabels(cfg, gitlab) {
    /** @type {Record<string, string | null>} */
    const found = {};
    /** @type {Record<string, string>} */
    const variables = { path: cfg.project, search: cfg.agentPrefix };
    for (let page = 0; page < MAX_PAGES; page += 1) {
        const labels = (await gitlab.graphql(LABELS_QUERY, variables)).project.labels;
        for (const node of labels.nodes) {
            if (node.title.startsWith(cfg.agentPrefix)) found[node.title] = node.createdAt ?? null;
        }
        if (!labels.pageInfo.hasNextPage) break;
        variables.after = labels.pageInfo.endCursor;
    }
    return found;
}

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @param {number} now
 */
async function fetchClosed(cfg, gitlab, now) {
    /** @type {{iid: number, title: string, url: string, closedAt: string}[]} */
    const closed = [];
    /** @type {Record<string, string>} */
    const variables = { path: cfg.project, since: new Date(now - 7 * 24 * 3600 * 1000).toISOString() };
    for (let page = 0; page < MAX_PAGES; page += 1) {
        const items = (await gitlab.graphql(CLOSED_QUERY, variables)).project.workItems;
        for (const n of items.nodes) closed.push({ iid: Number(n.iid), title: String(n.title), url: String(n.webUrl), closedAt: String(n.closedAt) });
        if (!items.pageInfo.hasNextPage) break;
        variables.after = items.pageInfo.endCursor;
    }
    return closed;
}

/**
 * The latest 100 comments of an issue, system notes excluded.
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
