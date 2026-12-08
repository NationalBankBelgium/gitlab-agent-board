// Fictional sample data for { "demo": true }: no GitLab access needed.

import { parseConfig } from "./config.mjs";

const PROJECT = "demo/board";

const CONFIG = `
\`\`\`toml
[board]
host = "gitlab.example.com"
project = "demo/board"
title_pattern = '^\\[[A-Z]+\\d+\\] '

[status]
ready       = { label = "status::ready",       native = "To do" }
waiting     = { label = "status::waiting",     native = "To do" }
in_progress = { label = "status::in-progress", native = "In progress" }
blocked     = { label = "status::blocked",     native = "To do" }

[decision]
label = "needs-decision"

[labels]
required_scopes = ["status", "type", "area"]

[agent]
label_prefix = "agent::"
lease_hours = 24
\`\`\`
`;

export function demoConfig() {
    return parseConfig(CONFIG, "demo");
}

/**
 * @param {number} now
 * @returns {import("./collect.mjs").RawBoard}
 */
export function demoRaw(now) {
    const iso = (/** @type {number} */ hoursAgo) => new Date(now - hoursAgo * 3600 * 1000).toISOString();
    const url = (/** @type {number} */ iid) => `https://gitlab.example.com/demo/board/-/issues/${iid}`;
    const agentA = "agent::jdoe/copilot-cli/5b387720@laptop42";
    const agentB = "agent::asmith/vscode-copilot/9c01d2e4@lt0042";
    const agentC = "agent::jdoe/copilot-cli/1f2e3d4c@laptop42";
    /** @type {(iid: number, title: string, labels: string[], hoursAgo: number, extra?: Partial<import("./collect.mjs").RawIssue>) => import("./collect.mjs").RawIssue} */
    const issue = (iid, title, labels, hoursAgo, extra = {}) => ({
        project: PROJECT,
        iid,
        key: `${PROJECT}#${iid}`,
        ref: `#${iid}`,
        title,
        url: url(iid),
        updatedAt: iso(hoursAgo),
        labels,
        nativeStatus: labels.includes("status::in-progress") ? "In progress" : "To do",
        description: "",
        assignees: ["jdoe"],
        links: [],
        ...extra,
    });
    const rel = (/** @type {string} */ blockedBy, /** @type {string} */ blocks) => `Work.\n\n## Relationships\n\n- **Blocked by:** ${blockedBy}\n- **Blocks:** ${blocks}\n`;
    const issues = [
        issue(12, "[T12] Export job writes the monthly report", ["status::in-progress", "type::task", "area::backend", agentA, "needs-decision"], 2, {
            description: rel("#26 [T26]", "#15 [T15]"),
            links: [{ ref: "#15", linkType: "blocks", state: "OPEN" }, { ref: "#26", linkType: "is_blocked_by", state: "OPEN" }],
        }),
        issue(15, "[T15] Report download page", ["status::waiting", "type::task", "area::frontend"], 20, {
            description: rel("#12 [T12], #18 [T18]", "nothing"),
            links: [{ ref: "#12", linkType: "is_blocked_by", state: "OPEN" }, { ref: "#18", linkType: "is_blocked_by", state: "OPEN" }],
            assignees: [],
        }),
        issue(17, "[T17] Retry failed uploads", ["status::in-progress", "type::bug", "area::backend", agentB], 30),
        issue(18, "[T18] Accessibility review of the settings page", ["status::in-progress", "type::task", "area::frontend", agentC], 5, {
            description: rel("nothing", "#15 [T15]"),
            links: [{ ref: "#15", linkType: "blocks", state: "OPEN" }],
        }),
        issue(21, "[T21] Choose the cache for session tokens", ["status::ready", "type::task", "area::backend", "needs-decision"], 26, { assignees: ["asmith"] }),
        issue(22, "[T22] API reference", ["status::ready", "type::task", "area::docs"], 50, { assignees: [] }),
        issue(23, "[T23] Upgrade the database driver", ["status::blocked", "type::task", "area::backend"], 70),
        issue(24, "Fix typo on the home page", ["status::ready", "type::bug"], 3, { assignees: [] }),
        issue(25, "[T25] Dark mode", ["status::ready", "status::waiting", "type::task", "area::frontend"], 8, { assignees: [] }),
        issue(26, "[T26] Load test the export job", ["status::in-progress", "type::task", "area::backend"], 12, {
            nativeStatus: "To do",
            description: rel("nothing", "#12 [T12]"),
            links: [{ ref: "#12", linkType: "blocks", state: "OPEN" }],
        }),
    ];
    const note = (/** @type {number} */ id, /** @type {string} */ author, /** @type {number} */ hoursAgo, /** @type {string} */ body) => ({ id, author, createdAt: iso(hoursAgo), body });
    const notes = {
        [`${PROJECT}#12`]: [
            note(101, "jdoe", 6, "[jdoe/copilot-cli/5b387720@laptop42] Claimed: export job. Touching: demo/app, src/export/."),
            note(102, "jdoe", 2, [
                "[jdoe/copilot-cli/5b387720@laptop42] Decision needed: Which format should the monthly report use?",
                "",
                "The finance team opens it in Excel; the archive keeps it for 10 years.",
                "",
                "Options:",
                "1. CSV: simplest, but loses formatting",
                "2. XLSX: what finance uses, one more library",
                "3. PDF/A: best for the archive, not editable",
                "",
                "Recommendation: 2, because finance works in Excel and the archive accepts XLSX.",
            ].join("\n")),
        ],
        [`${PROJECT}#21`]: [
            note(201, "asmith", 30, [
                "[asmith/vscode-copilot/9c01d2e4@lt0042] Decision needed: Which cache should hold the session tokens?",
                "",
                "Options:",
                "1. In memory: no new service, lost on restart",
                "2. Redis: survives restarts, one more service to run",
                "",
                "Recommendation: 1, because a restart only logs users out.",
            ].join("\n")),
            note(202, "mlee", 26, "Decision: 2. Redis: survives restarts, one more service to run\n\nWe already run Redis for the queue."),
        ],
    };
    const mr = (/** @type {number} */ iid, /** @type {string} */ title, /** @type {string} */ status, /** @type {number[]} */ iids, /** @type {Partial<import("./collect.mjs").RawMergeRequest>} */ extra = {}) => ({
        ref: `demo/app!${iid}`,
        title,
        url: `https://gitlab.example.com/demo/app/-/merge_requests/${iid}`,
        author: "jdoe",
        draft: false,
        mergeStatus: status,
        conflicts: false,
        updatedAt: iso(iid % 7),
        issues: iids.map((n) => `${PROJECT}#${n}`),
        details: { pipeline: { status: "success", url: `https://gitlab.example.com/demo/app/-/pipelines/${900 + iid}`, failedJobs: [] }, approvalsRequired: 1, approvalsLeft: 1, approvedBy: [], reviewers: ["mlee"], unresolvedThreads: 0 },
        ...extra,
    });
    return {
        me: "jdoe",
        issues,
        agentLabels: { [agentA]: iso(6), [agentB]: iso(40), [agentC]: iso(5), "agent::kpatel/claude-code/0a1b2c3d@ws17": iso(60) },
        closed: [3, 9, 14, 22, 27, 31, 50, 52, 75, 96, 101, 120, 143, 150].map((h, i) => ({ project: PROJECT, iid: 30 + i, ref: `#${30 + i}`, title: `[T${30 + i}] Closed task ${i + 1}`, url: url(30 + i), closedAt: iso(h) })),
        notes,
        mergeRequests: [
            mr(41, "Export job: monthly report", "ci_still_running", [12]),
            mr(42, "Retry failed uploads with backoff", "ci_must_pass", [17], {
                author: "asmith",
                details: { pipeline: { status: "failed", url: "https://gitlab.example.com/demo/app/-/pipelines/942", failedJobs: [{ name: "unit-tests", url: "https://gitlab.example.com/demo/app/-/jobs/5121" }, { name: "lint", url: "https://gitlab.example.com/demo/app/-/jobs/5122" }] }, approvalsRequired: 1, approvalsLeft: 1, approvedBy: [], reviewers: ["jdoe"], unresolvedThreads: 0 },
            }),
            mr(43, "Settings page: labels and focus order", "discussions_not_resolved", [18], {
                details: { pipeline: { status: "success", url: "https://gitlab.example.com/demo/app/-/pipelines/943", failedJobs: [] }, approvalsRequired: 2, approvalsLeft: 1, approvedBy: ["asmith"], reviewers: ["asmith", "mlee"], unresolvedThreads: 3 },
            }),
            mr(44, "Draft: load test scenarios", "draft_status", [26], { draft: true }),
            mr(45, "Driver upgrade", "mergeable", [23], {
                details: { pipeline: { status: "success", url: "https://gitlab.example.com/demo/app/-/pipelines/945", failedJobs: [] }, approvalsRequired: 1, approvalsLeft: 0, approvedBy: ["mlee"], reviewers: ["mlee"], unresolvedThreads: 0 },
            }),
        ],
        warnings: [],
    };
}
