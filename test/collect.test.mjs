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
                const mr = (/** @type {string} */ iid, /** @type {string} */ status) => ({ iid, title: `MR ${iid}`, webUrl: `u${iid}`, draft: false, state: "opened", detailedMergeStatus: status, conflicts: false, updatedAt: "2026-12-08T11:00:00Z", author: { username: "asmith" }, project: { fullPath: "demo/app" },
                    approvalsRequired: 1, approvalsLeft: 1, approvedBy: { nodes: [] }, reviewers: { nodes: [{ username: "mlee" }] }, headPipeline: { status: "FAILED", path: `/demo/app/-/pipelines/${iid}`, jobs: { nodes: [{ name: "unit-tests", webPath: "/demo/app/-/jobs/1" }] } }, resolvableDiscussionsCount: 3, resolvedDiscussionsCount: 1 });
                /** @type {Record<string, any>} */
                const p0 = {};
                if (query.includes('m5: mergeRequest(iid: "5")')) p0.m5 = mr("5", "CI_STILL_RUNNING");
                if (query.includes('m9: mergeRequest(iid: "9")')) p0.m9 = mr("9", "MERGEABLE");
                return JSON.stringify({ data: { p0 } });
            }
            if (query.includes("currentUser")) {
                return JSON.stringify({ data: { currentUser: { username: "jdoe" }, project: { open: page(open), labels: page([{ title: "agent::jdoe/copilot-cli/1@pc", createdAt: "2026-12-08T09:00:00Z" }]), closed: page([{ iid: "30", title: "Done", webUrl: "u", closedAt: "2026-12-08T08:00:00Z" }]) } } });
            }
            const notes = { nodes: [{ id: "gid://gitlab/Note/77", body: "[a] Decision needed: Which one?\n\nOptions:\n1. A: a\n2. B: b\n\nRecommendation: 1, because.", createdAt: "2026-12-08T09:00:00Z", system: false, author: { username: "a" } }] };
            return JSON.stringify({ data: { p0: { i1: { notes }, i2: { notes } } } });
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
    assert.equal(calls.filter((c) => c === "graphql:mrs").length, 1, "the details of the new merge requests in one query");
    assert.equal(calls.length, 7);
    assert.equal(raw.timings?.calls, 7);
    assert.deepEqual(raw.timings?.steps.map((s) => [s.name, s.calls]).sort(), [["board", 1], ["comments and merge requests", 5], ["new merge requests", 1]]);
    const details = raw.mergeRequests.find((m) => m.ref === "demo/app!5")?.details;
    assert.deepEqual(details, { pipeline: { status: "failed", url: "https://gitlab.example.com/demo/app/-/pipelines/5", failedJobs: [{ name: "unit-tests", url: "https://gitlab.example.com/demo/app/-/jobs/1" }] }, approvalsRequired: 1, approvalsLeft: 1, approvedBy: [], reviewers: ["mlee"], unresolvedThreads: 2 });
    assert.equal(raw.notes["demo/board#1"][0].id, 77, "the note ID is the number of the GraphQL global ID, as in REST");
    assert.deepEqual(raw.issues.slice(0, 2).map((i) => [i.key, i.ref]), [["demo/board#1", "#1"], ["demo/board#2", "#2"]]);
    assert.deepEqual(raw.mergeRequests.map((m) => [m.ref, m.issues, m.mergeStatus]).sort(), [["demo/app!5", ["demo/board#4"], "ci_still_running"], ["demo/app!9", ["demo/board#3"], "mergeable"]]);
});

test("a second refresh re-reads only the state of known merge requests: three calls in all", async () => {
    const { gitlab, calls } = fakeBoard();
    const collector = createCollector(cfg, gitlab);
    await collector.collect(NOW);
    calls.length = 0;
    const raw = await collector.collect(NOW);
    assert.deepEqual([...calls].sort(), ["graphql:board", "graphql:mrs", "graphql:notes"], "no REST call: no issue changed");
    assert.deepEqual(raw.timings?.steps.map((s) => [s.name, s.calls]).sort(), [["board", 1], ["comments", 1], ["known merge requests", 1]], "one round: everything in parallel with the board");
    assert.deepEqual(raw.mergeRequests.map((m) => [m.ref, m.issues, m.mergeStatus]).sort(), [["demo/app!5", ["demo/board#4"], "ci_still_running"], ["demo/app!9", ["demo/board#3"], "mergeable"]], "the remembered merge request has its fresh state");
});

test("several projects: one board query each, references with the project outside the home project", async () => {
    const multi = { ...cfg, project: "demo/board", projects: ["demo/board", "demo/other"], group: null };
    /** @type {string[]} */
    const calls = [];
    const run = async (/** @type {string[]} */ args) => {
        const query = args.find((a) => a.startsWith("query=")) ?? "";
        const path = (args.find((a) => a.startsWith("path=")) ?? "").slice(5);
        if (query.includes("currentUser")) {
            calls.push(`board:${path}`);
            const nodes = [node(1, ["status::in-progress", "needs-decision", "type::task", "area::x"])];
            return JSON.stringify({ data: { currentUser: { username: "jdoe" }, project: { open: page(nodes), labels: page([{ title: "agent::jdoe/copilot-cli/1@pc", createdAt: "2026-12-08T09:00:00Z" }]), closed: page([]) } } });
        }
        if (query.includes("notes(last")) {
            calls.push("notes");
            assert.match(query, /p0: project\(fullPath: "demo\/board"\) \{ i1: issue/);
            assert.match(query, /p1: project\(fullPath: "demo\/other"\) \{ i1: issue/);
            const notes = { nodes: [{ id: "gid://gitlab/Note/5", body: "Decision needed: Which?", createdAt: "2026-12-08T09:00:00Z", system: false, author: { username: "a" } }] };
            return JSON.stringify({ data: { p0: { i1: { notes } }, p1: { i1: { notes } } } });
        }
        calls.push("rest");
        return JSON.stringify([]);
    };
    const raw = await collect(multi, gitlabClient("gitlab.example.com", run), NOW);
    assert.deepEqual(calls.filter((c) => c.startsWith("board:")).sort(), ["board:demo/board", "board:demo/other"]);
    assert.equal(calls.filter((c) => c === "notes").length, 1, "comments of both projects in one query");
    assert.deepEqual(raw.issues.map((i) => [i.key, i.ref]).sort(), [["demo/board#1", "#1"], ["demo/other#1", "demo/other#1"]]);
    assert.deepEqual(Object.keys(raw.notes).sort(), ["demo/board#1", "demo/other#1"]);
    assert.deepEqual(raw.labelProjects, { "agent::jdoe/copilot-cli/1@pc": ["demo/board", "demo/other"] });
});

test("a group board: one group query, its projects' agent labels, epics left out", async () => {
    const grouped = { ...cfg, project: null, projects: [], group: "demo" };
    /** @type {string[]} */
    const calls = [];
    const run = async (/** @type {string[]} */ args) => {
        const query = args.find((a) => a.startsWith("query=")) ?? "";
        if (query.includes("currentUser")) {
            calls.push("group");
            assert.match(query, /group\(fullPath: \$path\)/);
            const a = { ...node(1, ["status::ready", "type::task", "area::x"]), namespace: { fullPath: "demo/app" }, workItemType: { name: "Issue" } };
            const b = { ...node(2, ["status::ready", "type::task", "area::x"]), namespace: { fullPath: "demo/sub/lib" }, workItemType: { name: "Task" } };
            const epic = { ...node(3, []), namespace: { fullPath: "demo" }, workItemType: { name: "Epic" } };
            return JSON.stringify({ data: { currentUser: { username: "jdoe" }, project: { open: page([a, b, epic]), labels: page([]), closed: page([{ iid: "9", title: "E", webUrl: "u", closedAt: "2026-12-08T08:00:00Z", namespace: { fullPath: "demo" }, workItemType: { name: "Epic" } }]) } } });
        }
        calls.push("labels");
        assert.match(query, /p0: project\(fullPath: "demo\/app"\)/);
        return JSON.stringify({ data: { p0: { labels: { nodes: [{ title: "agent::x/copilot-cli/2@pc", createdAt: "2026-12-07T09:00:00Z" }] } }, p1: { labels: { nodes: [] } } } });
    };
    const raw = await collect(grouped, gitlabClient("gitlab.example.com", run), NOW);
    assert.deepEqual(calls, ["group", "labels"]);
    assert.deepEqual(raw.issues.map((i) => i.ref), ["demo/app#1", "demo/sub/lib#2"], "no home project: every reference names its project; the epic is left out");
    assert.deepEqual(raw.closed, [], "closed epics are left out too");
    assert.deepEqual(raw.labelProjects, { "agent::x/copilot-cli/2@pc": ["demo/app"] });
});
