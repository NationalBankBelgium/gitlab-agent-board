// Fixes for board check findings, applied from the canvas after the user confirmed them:
//   release-claim   remove the expired agent label, status back to ready or waiting, native Status to match, then comment;
//                   undone if the agent wrote on the issue meanwhile
//   delete-label    delete an agent label that is on no open issue and older than the lease
//   align-status    set the native work item Status that the status label maps to
// Each fix first checks, on fresh data from GitLab, that the finding still holds; otherwise it changes nothing.

import { refIn } from "./collect.mjs";
import { onBoard } from "./config.mjs";

const HOUR = 3600 * 1000;
const MAX_LABEL = 255;

const STATUS_QUERY = `
query($path: ID!, $iid: String!) {
  project(fullPath: $path) {
    workItems(iids: [$iid]) {
      nodes {
        id
        widgets { ... on WorkItemWidgetStatus { status { name } } }
        workItemType { widgetDefinitions { type ... on WorkItemWidgetDefinitionStatus { allowedStatuses { id name } } } }
      }
    }
  }
}`;

const STATUS_MUTATION = `
mutation($id: WorkItemID!, $status: WorkItemsStatusesStatusID!) {
  workItemUpdate(input: { id: $id, statusWidget: { status: $status } }) { errors }
}`;

/** @typedef {import("./model.mjs").FixAction} FixAction */
/** @typedef {{status: number, body: unknown}} Result */

/**
 * Check the shape of a fix request from the page.
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {any} body
 * @returns {FixAction | null}
 */
export function parseFix(cfg, body) {
    const iidOk = Number.isInteger(body?.iid) && body.iid > 0;
    const projectOk = typeof body?.project === "string" && onBoard(cfg, body.project);
    const labelOk = typeof body?.label === "string" && body.label.startsWith(cfg.agentPrefix) && body.label.length <= MAX_LABEL;
    const projects = Array.isArray(body?.projects) ? body.projects : [];
    switch (body?.type) {
        case "release-claim": {
            if (!iidOk || !projectOk || !labelOk) return null;
            const seenOk = typeof body.seen === "string" && Number.isFinite(Date.parse(body.seen));
            return { type: "release-claim", project: body.project, iid: body.iid, label: body.label, ...(seenOk ? { seen: body.seen } : {}) };
        }
        case "delete-label":
            return labelOk && projects.every((/** @type {unknown} */ p) => typeof p === "string" && onBoard(cfg, p)) ? { type: "delete-label", label: body.label, projects } : null;
        case "align-status":
            return iidOk && projectOk ? { type: "align-status", project: body.project, iid: body.iid, native: "" } : null;
        default:
            return null;
    }
}

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {string[]} labels
 */
function rolesOf(cfg, labels) {
    return Object.entries(cfg.statuses)
        .filter(([, s]) => labels.includes(s.label))
        .map(([role]) => /** @type {import("./config.mjs").Role} */ (role));
}

/**
 * Apply a fix on GitLab.
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @param {FixAction} action
 * @param {number} now
 * @returns {Promise<Result>}
 */
export async function applyFix(cfg, gitlab, action, now) {
    const lease = cfg.leaseHours * HOUR;

    if (action.type === "delete-label") {
        if (!action.projects.length) return conflict(`${action.label} is not a label of a board project (a group label?): a group owner must delete it.`);
        // The label is on no open issue of any board project, then it is deleted from each project that has it.
        /** @type {string[]} */
        const owners = [];
        for (const path of action.projects) {
            const project = encodeURIComponent(path);
            const found = await gitlab.get(`projects/${project}/labels?search=${encodeURIComponent(action.label)}&per_page=100`);
            const label = (Array.isArray(found) ? found : []).find((l) => l.name === action.label);
            if (!label) continue;
            if (label.is_project_label === false) return conflict(`${action.label} is a group label: a group owner must delete it.`);
            const created = Date.parse(label.created_at ?? "");
            if (Number.isFinite(created) && now - created <= lease) return conflict(`${action.label} is younger than the lease: a session may have just started.`);
            const used = await gitlab.get(`projects/${project}/issues?labels=${encodeURIComponent(action.label)}&state=opened&per_page=1`);
            if (Array.isArray(used) && used.length) return conflict(`${action.label} is on ${path}#${used[0].iid} again.`);
            owners.push(path);
        }
        if (!owners.length) return conflict(`${action.label} no longer exists.`);
        for (const path of owners) await gitlab.deleteLabel(path, action.label);
        return done(`Deleted the label ${action.label}${owners.length > 1 ? ` from ${owners.length} projects` : ""}.`);
    }

    const ref = refIn(cfg, action.project, action.iid);
    const project = encodeURIComponent(action.project);
    const issue = await gitlab.get(`projects/${project}/issues/${action.iid}`);
    if (issue?.state !== "opened") return conflict(`${ref} is closed.`);
    const labels = Array.isArray(issue.labels) ? issue.labels.map(String) : [];

    if (action.type === "align-status") {
        const roles = rolesOf(cfg, labels);
        if (roles.length !== 1) return conflict(`${ref} has ${roles.length} status labels; fix the labels first.`);
        const native = cfg.statuses[roles[0]].native;
        await setNativeStatus(gitlab, action.project, action.iid, native);
        return done(`Set the native Status of ${ref} to ${native}.`);
    }

    // release-claim. GitLab cannot change labels only if nothing changed since a given time, so the canvas keeps the
    // time between the last read and the change short, and reads the issue again after the change.
    if (!labels.includes(action.label)) return conflict(`${ref} no longer carries ${action.label}.`);
    const updated = Date.parse(issue.updated_at ?? "");
    if (Number.isFinite(updated) && now - updated <= lease) return conflict(`${ref} was updated within the lease: the claim is active again.`);
    if (action.seen && Number.isFinite(updated) && Math.floor(updated / 1000) !== Math.floor(Date.parse(action.seen) / 1000)) return conflict(`${ref} was updated after the board check: the claim may have been renewed.`);
    const links = await gitlab.get(`projects/${project}/issues/${action.iid}/links`);
    const blocked = (Array.isArray(links) ? links : []).some((l) => l.link_type === "is_blocked_by" && l.state === "opened");
    const target = blocked ? cfg.statuses.waiting : cfg.statuses.ready;
    const statusLabels = Object.values(cfg.statuses).map((s) => s.label);
    const before = { status: statusLabels.filter((l) => labels.includes(l)), native: await nativeStatusOf(gitlab, action.project, action.iid) };
    const agent = action.label.slice(cfg.agentPrefix.length);

    const fresh = await gitlab.get(`projects/${project}/issues/${action.iid}`);
    if (fresh?.updated_at !== issue.updated_at) return conflict(`${ref} changed while the canvas was checking it.`);
    await gitlab.updateLabels(action.project, action.iid, { add: [target.label], remove: [action.label, ...before.status.filter((l) => l !== target.label)] });
    await setNativeStatus(gitlab, action.project, action.iid, target.native);
    const note = await gitlab.comment(
        action.project,
        action.iid,
        `Releasing abandoned claim of ${agent} (last activity ${String(issue.updated_at).slice(0, 16)}, longer ago than the ${cfg.leaseHours} h lease), from the gitlab-agent-board canvas. Status back to ${target.label}. Partial work: look in the comments, branches and merge requests that mention this issue.`,
    );

    // The agent was still working if it commented after the last update the canvas read: put everything back.
    const notes = await gitlab.get(`projects/${project}/issues/${action.iid}/notes?sort=desc&order_by=created_at&per_page=20`);
    const prefix = `[${agent}]`;
    const late = (Array.isArray(notes) ? notes : []).find(
        (n) => !n.system && n.id !== note?.id && Math.floor(Date.parse(n.created_at ?? "") / 1000) > Math.floor(updated / 1000) && String(n.body ?? "").trimStart().startsWith(prefix),
    );
    if (late) {
        await gitlab.updateLabels(action.project, action.iid, { add: [action.label, ...before.status], remove: before.status.includes(target.label) ? [] : [target.label] });
        if (before.native) await setNativeStatus(gitlab, action.project, action.iid, before.native);
        if (note?.id) await gitlab.deleteNote(action.project, action.iid, note.id);
        return conflict(`${agent} commented on ${ref} at ${String(late.created_at).slice(0, 16)}: it is still working. The claim, the status and the native Status were put back.`);
    }
    return done(`Released the claim of ${agent} on ${ref}: ${target.label}, native Status ${target.native}.`);
}

/**
 * The current native Status of a work item, or null when it has none.
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @param {string} project
 * @param {number} iid
 * @returns {Promise<string | null>}
 */
async function nativeStatusOf(gitlab, project, iid) {
    const data = await gitlab.graphql(STATUS_QUERY, { path: project, iid: String(iid) });
    const widgets = data?.project?.workItems?.nodes?.[0]?.widgets ?? [];
    return widgets.find((/** @type {any} */ w) => w?.status?.name)?.status.name ?? null;
}

/**
 * @param {import("./glab.mjs").GitLabClient} gitlab
 * @param {string} project
 * @param {number} iid
 * @param {string} native
 */
async function setNativeStatus(gitlab, project, iid, native) {
    const data = await gitlab.graphql(STATUS_QUERY, { path: project, iid: String(iid) });
    const node = data?.project?.workItems?.nodes?.[0];
    if (!node) throw new Error(`work item #${iid} not found`);
    const allowed = (node.workItemType?.widgetDefinitions ?? []).flatMap((/** @type {any} */ w) => w.allowedStatuses ?? []);
    const status = allowed.find((/** @type {{name: string}} */ s) => s.name.toLowerCase() === native.toLowerCase());
    if (!status) throw new Error(`native Status '${native}' is not available for #${iid} (available: ${allowed.map((/** @type {{name: string}} */ s) => s.name).join(", ") || "none"})`);
    const result = await gitlab.graphql(STATUS_MUTATION, { id: node.id, status: status.id });
    const errors = result?.workItemUpdate?.errors ?? [];
    if (errors.length) throw new Error(`setting the native Status of #${iid}: ${errors.join("; ")}`);
}

/**
 * Apply a fix to the demo data, in memory.
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./collect.mjs").RawBoard} raw
 * @param {FixAction} action
 * @param {number} now
 * @returns {Result}
 */
export function applyDemoFix(cfg, raw, action, now) {
    if (action.type === "delete-label") {
        if (!Object.hasOwn(raw.agentLabels, action.label)) return conflict(`${action.label} no longer exists.`);
        if (raw.issues.some((i) => i.labels.includes(action.label))) return conflict(`${action.label} is on an open issue.`);
        delete raw.agentLabels[action.label];
        return done(`Deleted the label ${action.label}.`);
    }
    const issue = raw.issues.find((i) => i.project === action.project && i.iid === action.iid);
    if (!issue) return conflict(`${refIn(cfg, action.project, action.iid)} is closed.`);
    if (action.type === "align-status") {
        const roles = rolesOf(cfg, issue.labels);
        if (roles.length !== 1) return conflict(`#${action.iid} has ${roles.length} status labels; fix the labels first.`);
        issue.nativeStatus = cfg.statuses[roles[0]].native;
        return done(`Set the native Status of #${action.iid} to ${issue.nativeStatus}.`);
    }
    if (!issue.labels.includes(action.label)) return conflict(`#${action.iid} no longer carries ${action.label}.`);
    const blocked = issue.links.some((l) => l.linkType === "is_blocked_by" && l.state === "OPEN");
    const target = blocked ? cfg.statuses.waiting : cfg.statuses.ready;
    const statusLabels = new Set(Object.values(cfg.statuses).map((s) => s.label));
    issue.labels = [...issue.labels.filter((l) => l !== action.label && !statusLabels.has(l)), target.label];
    issue.nativeStatus = target.native;
    issue.updatedAt = new Date(now).toISOString();
    return done(`Released the claim of ${action.label.slice(cfg.agentPrefix.length)} on #${action.iid}: ${target.label}, native Status ${target.native}.`);
}

/** @param {string} message */
function conflict(message) {
    return { status: 409, body: { error: `${message} Refresh the board.` } };
}

/** @param {string} message */
function done(message) {
    return { status: 200, body: { ok: true, message } };
}
