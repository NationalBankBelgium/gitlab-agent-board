import assert from "node:assert/strict";
import { test } from "node:test";
import { collect, createCollector } from "../lib/collect.mjs";
import { demoConfig } from "../lib/demo.mjs";
import { gitlabClient } from "../lib/glab.mjs";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const cfg = demoConfig();

/**
 * @param {number} iid
 * @param {string[]} labels
 * @param {any[]} [closing]
 */
const node = (iid, labels, closing = []) => ({
    iid: String(iid),
    title: `[T${iid}] Task ${iid}`,
    webUrl: `https://gitlab.example.com/demo/board/-/issues/${iid}`,
    updatedAt: new Date(NOW - 3600 * 1000).toISOString(),
    widgets: [
        { type: "STATUS", status: { name: labels.includes("status::in-progress") ? "In progress" : "To do" } },
        { type: "LABELS", labels: { nodes: labels.map((title) => ({ title })) } },
        { type: "DESCRIPTION", description: "" },
        { type: "ASSIGNEES", assignees: { nodes: [{ username: "jdoe" }] } },
        { type: "LINKED_ITEMS", linkedItems: { nodes: [] } },
        { type: "DEVELOPMENT", closingMergeRequests: { nodes: closing.map((mergeRequest) => ({ mergeRequest })) } },
    ],
});
const page = (/** @type {any[]} */ nodes, next = false) => ({ pageInfo: { hasNextPage: next, endCursor: next ? "c1" : null }, nodes });

/**
 * A fake glab for a board of 20 open issues: 4 in progress (2 also waiting on a decision), the rest ready.
 * It records every call.
 */
function fakeBoard() {
    /** @type {string[]} */
    const calls = [];
    const open = Array.from({ length: 20 }, (_, i) => {
        const iid = i + 1;
        const labels = ["type::task", "area::backend", iid <= 4 ? "status::in-progress" : "status::ready", ...(iid <= 2 ? ["needs-decision"] : [])];
        const closing = iid === 3 ? [{ iid: 9, title: "Fix", webUrl: "u", draft: false, state: "opened", detailedMergeStatus: "MERGEABLE", conflicts: false, updatedAt: "2026-12-08T10:00:00Z", author: { username: "jdoe" }, project: { fullPath: "demo/app" } }] : [];
        return node(iid, labels, closing);
    });
    const run = async (/** @type {string[]} */ args) => {
        const endpoint = args[3];
        if (endpoint === "graphql") {
            const query = args.find((a) => a.startsWith("query=")) ?? "";
            calls.push(query.includes("currentUser") ? "graphql:board" : query.includes("notes(last") ? "graphql:notes" : query.includes("mergeRequest(iid") ? "graphql:mrs" : "graphql:other");
            if (query.includes("mergeRequest(iid")) {
                return JSON.stringify({ data: { p0: { m5: { iid: "5", title: "Related", webUrl: "u5", draft: false, state: "opened", detailedMergeStatus: "CI_STILL_RUNNING", conflicts: false, updatedAt: "2026-12-08T11:00:00Z", author: { username: "asmith" }, project: { fullPath: "demo/app" } } } } });
            }
            if (query.includes("currentUser")) {
                return JSON.stringify({ data: { currentUser: { username: "jdoe" }, project: { open: page(open), labels: page([{ title: "agent::jdoe/copilot-cli/1@pc", createdAt: "2026-12-08T09:00:00Z" }]), closed: page([{ iid: "30", title: "Done", webUrl: "u", closedAt: "2026-12-08T08:00:00Z" }]) } } });
            }
            const notes = { nodes: [{ id: "gid://gitlab/Note/77", body: "[a] Decision needed: Which one?\n\nOptions:\n1. A: a\n2. B: b\n\nRecommendation: 1, because.", createdAt: "2026-12-08T09:00:00Z", system: false, author: { username: "a" } }] };
            return JSON.stringify({ data: { project: { i1: { notes }, i2: { notes } } } });
        }
        calls.push(`rest:${endpoint.replace(/\d+/g, "N")}`);
        if (endpoint.includes("/issues/4/related_merge_requests")) {
            return JSON.stringify([{ iid: 5, title: "Related", web_url: "u5", state: "opened", draft: false, detailed_merge_status: "ci_must_pass", has_conflicts: false, updated_at: "2026-12-08T10:00:00Z", author: { username: "asmith" }, references: { full: "demo/app!5" } }]);
        }
        return JSON.stringify([]);
    };
    return { gitlab: gitlabClient("gitlab.example.com", run), calls };
}

test("a 20-issue board takes one board query, one comments query and one call per issue being worked", async () => {
    const { gitlab, calls } = fakeBoard();
    const raw = await collect(cfg, gitlab, NOW);
    assert.equal(raw.issues.length, 20);
    assert.equal(raw.me, "jdoe");
    assert.deepEqual(Object.keys(raw.agentLabels), ["agent::jdoe/copilot-cli/1@pc"]);
    assert.equal(raw.closed.length, 1);
    assert.equal(calls.filter((c) => c === "graphql:board").length, 1);
    assert.equal(calls.filter((c) => c === "graphql:notes").length, 1, "the two decision issues share one query");
    assert.equal(calls.filter((c) => c.startsWith("rest:")).length, 4, "related merge requests of the 4 issues in progress");
    assert.equal(calls.length, 6);
    assert.equal(raw.timings?.calls, 6);
    assert.deepEqual(raw.timings?.steps.map((s) => [s.name, s.calls]).sort(), [["board", 1], ["comments and merge requests", 5]]);
    assert.equal(raw.notes[1][0].id, 77, "the note ID is the number of the GraphQL global ID, as in REST");
    assert.deepEqual(raw.mergeRequests.map((m) => [m.ref, m.issues, m.mergeStatus]).sort(), [["demo/app!5", [4], "ci_must_pass"], ["demo/app!9", [3], "mergeable"]]);
});

test("a second refresh re-reads only the state of known merge requests: three calls in all", async () => {
    const { gitlab, calls } = fakeBoard();
    const collector = createCollector(cfg, gitlab);
    await collector.collect(NOW);
    calls.length = 0;
    const raw = await collector.collect(NOW);
    assert.deepEqual([...calls].sort(), ["graphql:board", "graphql:mrs", "graphql:notes"], "no REST call: no issue changed");
    assert.deepEqual(raw.timings?.steps.map((s) => [s.name, s.calls]).sort(), [["board", 1], ["comments", 1], ["known merge requests", 1]], "one round: everything in parallel with the board");
    assert.deepEqual(raw.mergeRequests.map((m) => [m.ref, m.issues, m.mergeStatus]).sort(), [["demo/app!5", [4], "ci_still_running"], ["demo/app!9", [3], "mergeable"]], "the remembered merge request has its fresh state");
});
