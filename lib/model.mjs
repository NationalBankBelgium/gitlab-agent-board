// Turns the raw GitLab data into what the canvas shows, and into the findings of the board check
// of the skill board-agent-protocol (the same checks as its check_board.py).

import { latestDecision } from "./decision.mjs";
import { refOf } from "./collect.mjs";
import { boardName } from "./config.mjs";

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
const SECTION = /^#{2}\s+Relationships\s*#*\s*$/im;
const NEXT_HEADING = /^#{1,2}\s/m;
const RELATION_LINE = /^\s*(?:[-*+]\s*)?(?:\*\*|__)?\s*(blocked by|blocks)\s*(?:\*\*|__)?\s*:?\s*(?:\*\*|__)?(.*)$/i;
const URL_REF = /https?:\/\/[^/\s]+\/([\w.\-/]+?)\/-\/(?:issues|work_items)\/(\d+)/g;
const SHORT_REF = /(?<![\w/#])((?:[\w.-]+\/)+[\w.-]+)?#(\d+)\b/g;
const MD_LINK = /\[([^\]]*)\]\(([^)\s]*)\)/g;
const PAREN = /\([^()]*\)/g;
const MAX_TITLE_TEST = 512;

/** What blocks a merge request, from GitLab's detailed merge status. Levels: ok, progress, problem, info. */
const GATES = /** @type {Record<string, {label: string, level: string}>} */ ({
    mergeable: { label: "Ready to merge", level: "ok" },
    draft_status: { label: "Draft", level: "info" },
    conflict: { label: "Conflict", level: "problem" },
    ci_must_pass: { label: "Pipeline must pass", level: "problem" },
    ci_still_running: { label: "Pipeline running", level: "progress" },
    discussions_not_resolved: { label: "Unresolved threads", level: "problem" },
    not_approved: { label: "Approval needed", level: "progress" },
    requested_changes: { label: "Changes requested", level: "problem" },
    need_rebase: { label: "Needs a rebase", level: "problem" },
    blocked_status: { label: "Blocked by another merge request", level: "problem" },
    jira_association_missing: { label: "Jira issue missing", level: "problem" },
    external_status_checks: { label: "External status checks", level: "progress" },
    security_policy_violations: { label: "Security policy", level: "problem" },
    merge_request_blocked: { label: "Blocked", level: "problem" },
    locked_paths: { label: "Locked paths", level: "problem" },
    locked_lfs_files: { label: "Locked files", level: "problem" },
    title_regex: { label: "Title does not match the rules", level: "problem" },
    merge_time: { label: "Scheduled merge", level: "progress" },
    checking: { label: "Checking", level: "progress" },
    unchecked: { label: "Not checked yet", level: "progress" },
    preparing: { label: "Preparing", level: "progress" },
    approvals_syncing: { label: "Approvals syncing", level: "progress" },
    not_open: { label: "Not open", level: "info" },
});

export const FINDING_TITLES = /** @type {Record<string, string>} */ ({
    "expired-claim": "Expired claims (agent label, no update for longer than the lease)",
    "orphan-agent-label": "Orphan agent labels (on no open issue)",
    "status-mismatch": "Status label and native Status disagree",
    "missing-scope-label": "Missing required scope labels",
    "multiple-status-labels": "More than one status label",
    "multiple-agent-labels": "More than one agent label",
    "relationships-out-of-sync": "Linked items and the Relationships section disagree",
    "waiting-without-open-blocker": "Waiting, but no open blocker",
    "ready-but-blocked": "Ready, but blocked by an open issue",
    "decision-without-question": "Decision label, but no 'Decision needed:' comment",
    "agent-label-without-active-status": "Agent label without an in-progress or blocked status",
    "title-convention": "Title does not follow the title convention",
});

/**
 * @typedef {object} Finding
 * @property {string} kind
 * @property {"problem" | "info"} level
 * @property {string} message
 * @property {number | null} iid
 * @property {string | null} ref    how the issue is written on the board (#12, group/project#12)
 * @property {string | null} key    project#iid
 * @property {string | null} url
 * @property {FixAction} [action]   a fix the canvas can apply, after confirmation
 */

/**
 * @typedef {{type: "release-claim", project: string, iid: number, label: string}
 *   | {type: "delete-label", label: string, projects: string[]}
 *   | {type: "align-status", project: string, iid: number, native: string}} FixAction
 */

/**
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./collect.mjs").RawBoard} raw
 * @param {number} now   epoch milliseconds
 */
export function buildState(cfg, raw, now) {
    const lease = cfg.leaseHours * HOUR;
    /** @type {Record<string, import("./config.mjs").Role>} */
    const roleOf = {};
    for (const [role, s] of Object.entries(cfg.statuses)) roleOf[s.label] = /** @type {import("./config.mjs").Role} */ (role);
    const byKey = new Map(raw.issues.map((i) => [i.key, i]));
    // What concerns the current glab user: GitLab usernames compare without regard to case.
    const me = raw.me?.toLowerCase() ?? null;
    const isMe = (/** @type {string | null | undefined} */ user) => Boolean(me && user && user.toLowerCase() === me);
    const myAgent = (/** @type {string} */ agent) => isMe(agent.split("/")[0]);
    const mineIssue = (/** @type {import("./collect.mjs").RawIssue | undefined} */ issue) =>
        Boolean(issue && (issue.assignees.some(isMe) || issue.labels.some((l) => l.startsWith(cfg.agentPrefix) && myAgent(l.slice(cfg.agentPrefix.length)))));
    const brief = (/** @type {import("./collect.mjs").RawIssue} */ i) => ({ project: i.project, iid: i.iid, key: i.key, ref: i.ref, title: i.title, url: i.url });

    // Claims, one per agent label on an open issue.
    const claims = [];
    const usedAgentLabels = new Set();
    for (const issue of raw.issues) {
        for (const label of issue.labels.filter((l) => l.startsWith(cfg.agentPrefix))) {
            usedAgentLabels.add(label);
            const agent = label.slice(cfg.agentPrefix.length);
            const left = Date.parse(issue.updatedAt) + lease - now;
            claims.push({
                agent,
                user: agent.split("/")[0] || "",
                mine: myAgent(agent),
                ...brief(issue),
                status: statusOf(issue, roleOf),
                updatedAt: issue.updatedAt,
                leaseLeftMs: left,
                leaseFraction: Math.max(0, Math.min(1, left / lease)),
                expired: left < 0,
            });
        }
    }
    claims.sort((a, b) => a.leaseLeftMs - b.leaseLeftMs);
    const orphanLabels = Object.entries(raw.agentLabels)
        .filter(([label]) => !usedAgentLabels.has(label))
        .map(([label, createdAt]) => ({ label, createdAt, old: createdAt ? now - Date.parse(createdAt) > lease : true, mine: myAgent(label.slice(cfg.agentPrefix.length)) }))
        .sort((a, b) => a.label.localeCompare(b.label));

    // Decisions waiting on a human.
    const decisions = raw.issues
        .filter((i) => i.labels.includes(cfg.decisionLabel))
        .map((issue) => {
            const found = latestDecision(raw.notes[issue.key] ?? []);
            return {
                ...brief(issue),
                assignees: issue.assignees,
                mine: mineIssue(issue),
                status: statusOf(issue, roleOf),
                claimedBy: issue.labels.find((l) => l.startsWith(cfg.agentPrefix))?.slice(cfg.agentPrefix.length) ?? null,
                question: found?.question ?? null,
                answer: found?.answer ?? null,
            };
        })
        .sort((a, b) => Number(Boolean(a.answer)) - Number(Boolean(b.answer)) || Number(b.mine) - Number(a.mine) || (Date.parse(a.question?.askedAt ?? "") || 0) - (Date.parse(b.question?.askedAt ?? "") || 0));

    // Status counts, overall and per value of every other required scope.
    const roles = /** @type {(import("./config.mjs").Role | "none")[]} */ ([...Object.keys(cfg.statuses), "none"]);
    const zero = () => Object.fromEntries(roles.map((r) => [r, 0]));
    const byStatus = zero();
    /** @type {Record<string, Record<string, Record<string, number>>>} */
    const scopes = {};
    const statusScope = cfg.statuses.ready.label.includes("::") ? cfg.statuses.ready.label.split("::")[0] : null;
    for (const scope of cfg.requiredScopes) if (scope !== statusScope) scopes[scope] = {};
    for (const issue of raw.issues) {
        const role = statusOf(issue, roleOf) ?? "none";
        byStatus[role] += 1;
        for (const scope of Object.keys(scopes)) {
            const value = issue.labels.find((l) => l.startsWith(`${scope}::`))?.slice(scope.length + 2) ?? "(none)";
            scopes[scope][value] ??= zero();
            scopes[scope][value][role] += 1;
        }
    }

    // Merge requests and what blocks each one.
    const mergeRequests = raw.mergeRequests
        .map((mr) => {
            const key = mr.draft ? "draft_status" : mr.conflicts ? "conflict" : mr.mergeStatus;
            const gate = GATES[key] ?? { label: key.replaceAll("_", " "), level: "info" };
            const mine = isMe(mr.author) || Boolean(mr.details?.reviewers.some(isMe)) || mr.issues.some((k) => mineIssue(byKey.get(k)));
            return { ...mr, mine, gate: { key, ...gate }, issues: mr.issues.map((k) => ({ key: k, ref: byKey.get(k)?.ref ?? k, title: byKey.get(k)?.title ?? "", url: byKey.get(k)?.url ?? "" })) };
        })
        .sort((a, b) => gateRank(a.gate.level) - gateRank(b.gate.level) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt));

    // Throughput: issues closed per hour (last 24 clock hours) and per day (last 7 days, local time).
    const hours = Array.from({ length: 24 }, (_, i) => {
        const start = new Date(now);
        start.setMinutes(0, 0, 0);
        start.setHours(start.getHours() - (23 - i));
        return { start: start.toISOString(), count: 0 };
    });
    const days = Array.from({ length: 7 }, (_, i) => {
        const start = new Date(now);
        start.setHours(0, 0, 0, 0);
        start.setDate(start.getDate() - (6 - i));
        return { start: start.toISOString(), count: 0 };
    });
    for (const c of raw.closed) {
        const t = Date.parse(c.closedAt);
        const h = hours.findLastIndex((b) => t >= Date.parse(b.start));
        if (h >= 0 && t <= now) hours[h].count += 1;
        const d = days.findLastIndex((b) => t >= Date.parse(b.start));
        if (d >= 0 && t <= now) days[d].count += 1;
    }
    const recent = [...raw.closed].sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt)).slice(0, 8);

    const findings = check(cfg, raw, now, roleOf).map((f) => ({ ...f, mine: f.key ? mineIssue(byKey.get(f.key)) : f.kind === "orphan-agent-label" && myAgent(f.message.split(" ")[0].slice(cfg.agentPrefix.length)) }));
    const problems = findings.filter((f) => f.level === "problem").length;
    return {
        project: boardName(cfg),
        home: cfg.project,
        projects: cfg.group ? [...new Set(raw.issues.map((i) => i.project))].sort() : cfg.projects,
        group: cfg.group,
        host: cfg.host,
        boardUrl: cfg.group ? `https://${cfg.host}/groups/${cfg.group}/-/boards` : `https://${cfg.host}/${cfg.project}/-/boards`,
        me: raw.me,
        checkedAt: new Date(now).toISOString(),
        leaseHours: cfg.leaseHours,
        decisionLabel: cfg.decisionLabel,
        statuses: Object.fromEntries(Object.entries(cfg.statuses).map(([role, s]) => [role, s.label])),
        counts: {
            open: raw.issues.length,
            byStatus,
            decisions: decisions.filter((d) => !d.answer).length,
            claims: claims.length,
            expiredClaims: claims.filter((c) => c.expired).length,
            mergeRequests: mergeRequests.length,
            closed24h: raw.closed.filter((c) => now - Date.parse(c.closedAt) <= DAY).length,
            closed7d: days.reduce((sum, d) => sum + d.count, 0),
            problems,
            info: findings.length - problems,
        },
        decisions,
        claims,
        orphanLabels,
        scopes,
        mergeRequests,
        throughput: { hours, days, recent },
        findings,
        warnings: [...cfg.warnings, ...raw.warnings],
        timings: raw.timings ?? null,
    };
}

/** @typedef {ReturnType<typeof buildState>} BoardState */

/**
 * @param {import("./collect.mjs").RawIssue} issue
 * @param {Record<string, import("./config.mjs").Role>} roleOf
 * @returns {import("./config.mjs").Role | null}
 */
function statusOf(issue, roleOf) {
    const roles = issue.labels.filter((l) => Object.hasOwn(roleOf, l)).map((l) => roleOf[l]);
    return roles.length === 1 ? roles[0] : null;
}

/** @param {string} level */
function gateRank(level) {
    return { problem: 0, progress: 1, ok: 2, info: 3 }[level] ?? 4;
}

/**
 * The checks of check_board.py.
 * @param {import("./config.mjs").BoardConfig} cfg
 * @param {import("./collect.mjs").RawBoard} raw
 * @param {number} now
 * @param {Record<string, import("./config.mjs").Role>} roleOf
 * @returns {Finding[]}
 */
export function check(cfg, raw, now, roleOf) {
    /** @type {Finding[]} */
    const findings = [];
    const lease = cfg.leaseHours * HOUR;
    const add = (
        /** @type {string} */ kind,
        /** @type {import("./collect.mjs").RawIssue | null} */ issue,
        /** @type {string} */ message,
        /** @type {"problem" | "info"} */ level = "problem",
        /** @type {FixAction | undefined} */ action = undefined,
    ) => findings.push({ kind, level, message, iid: issue?.iid ?? null, ref: issue?.ref ?? null, key: issue?.key ?? null, url: issue?.url ?? null, ...(action ? { action } : {}) });
    const used = new Set();

    for (const issue of raw.issues) {
        const agents = issue.labels.filter((l) => l.startsWith(cfg.agentPrefix));
        agents.forEach((a) => used.add(a));
        const roles = issue.labels.filter((l) => Object.hasOwn(roleOf, l)).map((l) => roleOf[l]);
        const age = now - Date.parse(issue.updatedAt);

        if (agents.length && age > lease) {
            for (const agent of agents) add("expired-claim", issue, `${agent}; last update ${issue.updatedAt.slice(0, 16)} (${duration(age)} ago)`, "problem", { type: "release-claim", project: issue.project, iid: issue.iid, label: agent });
        }
        if (agents.length > 1) add("multiple-agent-labels", issue, agents.join(", "));
        if (agents.length && !roles.some((r) => r === "in_progress" || r === "blocked")) {
            add("agent-label-without-active-status", issue, `${agents.join(", ")} with status ${roles.map((r) => cfg.statuses[r].label).join(", ") || "none"}`, "info");
        }

        const scopes = new Set(issue.labels.filter((l) => l.includes("::")).map((l) => l.split("::")[0]));
        const missing = cfg.requiredScopes.filter((s) => !scopes.has(s));
        if (missing.length) add("missing-scope-label", issue, `no ${missing.map((s) => `${s}::`).join(", ")} label`);
        if (roles.length > 1) add("multiple-status-labels", issue, roles.map((r) => cfg.statuses[r].label).join(", "));
        if (roles.length === 1 && issue.nativeStatus != null) {
            const expected = cfg.statuses[roles[0]].native;
            if (issue.nativeStatus.toLowerCase() !== expected.toLowerCase()) {
                add("status-mismatch", issue, `${cfg.statuses[roles[0]].label} expects native Status '${expected}', found '${issue.nativeStatus}'`, "problem", { type: "align-status", project: issue.project, iid: issue.iid, native: expected });
            }
        }

        const openBlockers = issue.links.filter((l) => l.linkType === "is_blocked_by" && l.state === "OPEN").map((l) => l.ref).sort();
        const closedBlockers = issue.links.filter((l) => l.linkType === "is_blocked_by" && l.state !== "OPEN").map((l) => l.ref).sort();
        if (roles.length === 1 && roles[0] === "waiting" && !openBlockers.length) {
            add("waiting-without-open-blocker", issue, closedBlockers.length ? `blockers all closed: ${closedBlockers.join(", ")}` : "no blocker linked");
        }
        if (roles.length === 1 && roles[0] === "ready" && openBlockers.length) add("ready-but-blocked", issue, `blocked by open ${openBlockers.join(", ")}`);

        if (issue.labels.includes(cfg.decisionLabel) && Object.hasOwn(raw.notes, issue.iid) && !latestDecision(raw.notes[issue.iid])) {
            add("decision-without-question", issue, `${cfg.decisionLabel}, but none of the latest 100 comments starts a question with 'Decision needed:'`);
        }

        /** @type {Record<string, Set<string>>} */
        const linked = {
            is_blocked_by: new Set(issue.links.filter((l) => l.linkType === "is_blocked_by").map((l) => l.ref)),
            blocks: new Set(issue.links.filter((l) => l.linkType === "blocks").map((l) => l.ref)),
        };
        const section = relationshipsSection(issue.project, issue.description);
        if (!section) {
            if (linked.is_blocked_by.size || linked.blocks.size) add("relationships-out-of-sync", issue, `no '## Relationships' section, but linked items exist: ${describe(linked)}`);
        } else {
            const diffs = [];
            for (const [kind, name] of [["is_blocked_by", "Blocked by"], ["blocks", "Blocks"]]) {
                const onlyLinks = [...linked[kind]].filter((r) => !section[kind].has(r)).sort(byRef);
                const onlyText = [...section[kind]].filter((r) => !linked[kind].has(r)).sort(byRef);
                if (onlyLinks.length) diffs.push(`${name}: linked but not in the section ${onlyLinks.join(", ")}`);
                if (onlyText.length) diffs.push(`${name}: in the section but not linked ${onlyText.join(", ")}`);
            }
            if (diffs.length) add("relationships-out-of-sync", issue, diffs.join("; "));
        }

        if (cfg.titlePattern && !cfg.titlePattern.test(issue.title.slice(0, MAX_TITLE_TEST))) add("title-convention", issue, issue.title, "info");
    }

    for (const [label, created] of Object.entries(raw.agentLabels).sort(([a], [b]) => a.localeCompare(b))) {
        if (used.has(label)) continue;
        if (!created) add("orphan-agent-label", null, `${label} (age unknown)`);
        else if (now - Date.parse(created) > lease) add("orphan-agent-label", null, `${label} (created ${created.slice(0, 16)}, ${duration(now - Date.parse(created))} ago)`, "problem", { type: "delete-label", label, projects: raw.labelProjects?.[label] ?? [] });
        else add("orphan-agent-label", null, `${label} (created ${duration(now - Date.parse(created))} ago, within the lease: a session may have just started)`, "info");
    }
    return findings;
}

/**
 * The references of the "## Relationships" section of a description, or null without a section.
 * @param {string} project
 * @param {string} description
 * @returns {Record<string, Set<string>> | null}
 */
export function relationshipsSection(project, description) {
    const match = SECTION.exec(description);
    if (!match) return null;
    let body = description.slice(match.index + match[0].length);
    const end = NEXT_HEADING.exec(body);
    if (end) body = body.slice(0, end.index);
    /** @type {Record<string, Set<string>>} */
    const refs = { is_blocked_by: new Set(), blocks: new Set() };
    for (const line of body.split(/\r?\n/)) {
        const m = RELATION_LINE.exec(line);
        if (!m) continue;
        const kind = m[1].toLowerCase() === "blocked by" ? "is_blocked_by" : "blocks";
        // Keep Markdown link targets, then drop parenthesised remarks such as "(was #21)".
        const text = m[2].replace(MD_LINK, "$1 $2").replace(PAREN, " ");
        for (const [, path, iid] of text.matchAll(URL_REF)) refs[kind].add(refOf(project, path, iid));
        for (const [, path, iid] of text.replace(URL_REF, " ").matchAll(SHORT_REF)) refs[kind].add(refOf(project, path, iid));
    }
    return refs;
}

/** @param {Record<string, Set<string>>} linked */
function describe(linked) {
    const parts = [];
    if (linked.is_blocked_by.size) parts.push(`Blocked by ${[...linked.is_blocked_by].sort(byRef).join(", ")}`);
    if (linked.blocks.size) parts.push(`Blocks ${[...linked.blocks].sort(byRef).join(", ")}`);
    return parts.join("; ");
}

/**
 * @param {string} a
 * @param {string} b
 */
function byRef(a, b) {
    const [pa, ia] = [a.slice(0, a.lastIndexOf("#")), Number(a.slice(a.lastIndexOf("#") + 1))];
    const [pb, ib] = [b.slice(0, b.lastIndexOf("#")), Number(b.slice(b.lastIndexOf("#") + 1))];
    return pa.localeCompare(pb) || ia - ib;
}

/** @param {number} ms */
export function duration(ms) {
    const h = ms / HOUR;
    return h < 48 ? `${Math.round(h)} h` : `${(h / 24).toFixed(1)} days`;
}

/**
 * The compact summary returned to the agent by the refresh and get_summary actions.
 * @param {BoardState} state
 */
export function summarize(state) {
    return {
        project: state.project,
        checkedAt: state.checkedAt,
        counts: state.counts,
        decisions: state.decisions.map((d) => ({
            project: d.project,
            iid: d.iid,
            ref: d.ref,
            title: d.title,
            question: d.question?.text ?? null,
            answered: d.answer ? { by: d.answer.by, choice: d.answer.choice, text: d.answer.text, at: d.answer.at } : null,
        })),
        expiredClaims: state.claims.filter((c) => c.expired).map((c) => ({ agent: c.agent, issue: c.ref, project: c.project, iid: c.iid, updatedAt: c.updatedAt })),
        mergeRequests: state.mergeRequests.map((m) => ({ ref: m.ref, gate: m.gate.label, issues: m.issues.map((i) => i.ref) })),
        findings: state.findings.filter((f) => f.level === "problem").slice(0, 30).map((f) => ({ kind: f.kind, issue: f.ref, message: f.message })),
        warnings: state.warnings,
    };
}
