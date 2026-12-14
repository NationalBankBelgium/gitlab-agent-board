import assert from "node:assert/strict";
import { test } from "node:test";
import { createBoard } from "../lib/board.mjs";
import { demoConfig } from "../lib/demo.mjs";
import { applyFix, parseFix } from "../lib/fix.mjs";
import { gitlabClient } from "../lib/glab.mjs";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const cfg = demoConfig();
const AGENT = "agent::jdoe/copilot-cli/5b387720@laptop42";
const iso = (/** @type {number} */ hoursAgo) => new Date(NOW - hoursAgo * 3600 * 1000).toISOString();

/**
 * A fake glab that answers from a small in-memory project and records every write.
 * @param {{issue?: any, links?: any[], labels?: any[], used?: any[], notes?: any[], native?: string}} data
 */
function fakeGitLab(data) {
    /** @type {string[][]} */
    const writes = [];
    const run = async (/** @type {string[]} */ args) => {
        const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : "GET";
        const endpoint = args[3] === "--method" ? args[5] : args[3];
        if (endpoint === "graphql") {
            const query = args.find((a) => a.startsWith("query=")) ?? "";
            if (query.includes("mutation")) {
                writes.push(["status", args.find((a) => a.startsWith("status=")) ?? ""]);
                return JSON.stringify({ data: { workItemUpdate: { errors: [] } } });
            }
            const statuses = ["To do", "In progress", "Done"].map((name, i) => ({ id: `gid://gitlab/WorkItems::Statuses::SystemDefined::Status/${i + 1}`, name }));
            return JSON.stringify({ data: { project: { workItems: { nodes: [{ id: "gid://gitlab/WorkItem/7", widgets: [{}, { status: { name: data.native ?? "In progress" } }], workItemType: { widgetDefinitions: [{ type: "STATUS", allowedStatuses: statuses }] } }] } } } });
        }
        if (method !== "GET") {
            writes.push([method, endpoint, ...args.filter((a) => /^(body|add_labels|remove_labels)=/.test(a))]);
            return JSON.stringify({ id: 1 });
        }
        if (/\/issues\/\d+\/notes\?/.test(endpoint)) return JSON.stringify(data.notes ?? []);
        if (/\/issues\/\d+\/links$/.test(endpoint)) return JSON.stringify(data.links ?? []);
        if (/\/issues\/\d+$/.test(endpoint)) return JSON.stringify(data.issue);
        if (endpoint.includes("/labels?search=")) return JSON.stringify(data.labels ?? []);
        if (endpoint.includes("/issues?labels=")) return JSON.stringify(data.used ?? []);
        throw new Error(`unexpected ${method} ${endpoint}`);
    };
    return { gitlab: gitlabClient("gitlab.example.com", run), writes };
}

test("parseFix accepts only the three fixes, with agent labels", () => {
    assert.deepEqual(parseFix(cfg, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT }), { type: "release-claim", project: "demo/board", iid: 7, label: AGENT });
    assert.deepEqual(parseFix(cfg, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT, seen: "2026-12-08T10:00:00Z" })?.type, "release-claim");
    assert.equal(/** @type {any} */ (parseFix(cfg, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT, seen: "yesterday" }))?.seen, undefined, "an invalid time is ignored");
    assert.equal(parseFix(cfg, { type: "release-claim", iid: 7, label: "status::ready" }), null, "only agent labels");
    assert.equal(parseFix(cfg, { type: "delete-label", label: "type::bug" }), null);
    assert.equal(parseFix(cfg, { type: "align-status", iid: "7" }), null);
    assert.equal(parseFix(cfg, { type: "close-issue", iid: 7 }), null);
    assert.equal(parseFix(cfg, { type: "release-claim", project: "other/project", iid: 7, label: AGENT }), null, "only projects of the board");
    assert.equal(parseFix(cfg, { type: "delete-label", label: AGENT, projects: ["other/project"] }), null);
});

test("release-claim: labels and native Status first, then the comment; waiting when an open issue blocks it", async () => {
    for (const [links, label, native] of [[[], "status::ready", "Status/1"], [[{ link_type: "is_blocked_by", state: "opened" }], "status::waiting", "Status/1"]]) {
        const updated = iso(30);
        const { gitlab, writes } = fakeGitLab({ issue: { state: "opened", labels: ["status::in-progress", AGENT, "type::task"], updated_at: updated }, links: /** @type {any[]} */ (links) });
        const result = await applyFix(cfg, gitlab, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT, seen: updated }, NOW);
        assert.equal(result.status, 200);
        assert.deepEqual(writes[0], ["PUT", "projects/demo%2Fboard/issues/7", `add_labels=${label}`, `remove_labels=${AGENT},status::in-progress`]);
        assert.match(writes[1][1], new RegExp(`${native}$`));
        assert.equal(writes[2][0], "POST");
        assert.match(writes[2][2], /^body=Releasing abandoned claim of jdoe\/copilot-cli\/5b387720@laptop42/);
        assert.equal(writes.length, 3);
    }
});

test("release-claim: puts the claim back when the agent commented meanwhile", async () => {
    const updated = iso(30);
    const notes = [
        { id: 1, system: false, created_at: iso(0), body: "Releasing abandoned claim of ..." },
        { id: 2, system: false, created_at: iso(0.01), body: "[jdoe/copilot-cli/5b387720@laptop42] Pushed the fix in !12." },
    ];
    const { gitlab, writes } = fakeGitLab({ issue: { state: "opened", labels: ["status::in-progress", AGENT], updated_at: updated }, notes });
    const result = await applyFix(cfg, gitlab, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT }, NOW);
    assert.equal(result.status, 409);
    assert.match(/** @type {any} */ (result.body).error, /still working/);
    assert.deepEqual(writes.slice(3), [
        ["PUT", "projects/demo%2Fboard/issues/7", `add_labels=${AGENT},status::in-progress`, "remove_labels=status::ready"],
        ["status", "status=gid://gitlab/WorkItems::Statuses::SystemDefined::Status/2"],
        ["DELETE", "projects/demo%2Fboard/issues/7/notes/1"],
    ]);
});

test("release-claim: the old agent's comments before its last update do not count", async () => {
    const updated = iso(30);
    const notes = [{ id: 2, system: false, created_at: updated, body: "[jdoe/copilot-cli/5b387720@laptop42] Claimed: ..." }];
    const { gitlab, writes } = fakeGitLab({ issue: { state: "opened", labels: ["status::in-progress", AGENT], updated_at: updated }, notes });
    assert.equal((await applyFix(cfg, gitlab, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT }, NOW)).status, 200);
    assert.equal(writes.length, 3);
});

test("refuses when the finding no longer holds, and changes nothing", async () => {
    const cases = [
        [{ issue: { state: "opened", labels: [AGENT], updated_at: iso(2) } }, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT }, /active again/],
        [{ issue: { state: "opened", labels: ["status::ready"], updated_at: iso(30) } }, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT }, /no longer carries/],
        [{ issue: { state: "opened", labels: [AGENT], updated_at: iso(30) } }, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT, seen: iso(31) }, /after the board check/],
        [{ issue: { state: "closed", labels: [AGENT] } }, { type: "release-claim", project: "demo/board", iid: 7, label: AGENT }, /closed/],
        [{ labels: [{ name: AGENT, created_at: iso(40), is_project_label: true }], used: [{ iid: 3 }] }, { type: "delete-label", label: AGENT, projects: ["demo/board"] }, /demo\/board#3 again/],
        [{ labels: [{ name: AGENT, created_at: iso(2), is_project_label: true }] }, { type: "delete-label", label: AGENT, projects: ["demo/board"] }, /younger than the lease/],
        [{ labels: [{ name: AGENT, created_at: iso(40), is_project_label: false }] }, { type: "delete-label", label: AGENT, projects: ["demo/board"] }, /group label/],
        [{ issue: { state: "opened", labels: ["status::ready", "status::waiting"] } }, { type: "align-status", project: "demo/board", iid: 7, native: "" }, /2 status labels/],
    ];
    for (const [data, action, error] of cases) {
        const { gitlab, writes } = fakeGitLab(/** @type {any} */ (data));
        const result = await applyFix(cfg, gitlab, /** @type {any} */ (action), NOW);
        assert.equal(result.status, 409);
        assert.match(/** @type {any} */ (result.body).error, /** @type {RegExp} */ (error));
        assert.deepEqual(writes, []);
    }
});

test("delete-label and align-status apply when the finding holds", async () => {
    let fake = fakeGitLab({ labels: [{ name: AGENT, created_at: iso(40), is_project_label: true }], used: [] });
    assert.equal((await applyFix(cfg, fake.gitlab, { type: "delete-label", label: AGENT, projects: ["demo/board"] }, NOW)).status, 200);
    assert.deepEqual(fake.writes, [["DELETE", `projects/demo%2Fboard/labels/${encodeURIComponent(AGENT)}`]]);
    fake = fakeGitLab({ issue: { state: "opened", labels: ["status::in-progress"] } });
    assert.equal((await applyFix(cfg, fake.gitlab, { type: "align-status", project: "demo/board", iid: 7, native: "" }, NOW)).status, 200);
    assert.match(fake.writes[0][1], /Status\/2$/, "In progress");
});

test("demo board: every fixable finding can be fixed, and disappears", async () => {
    const board = createBoard({ cfg, gitlab: null, now: () => NOW });
    const before = await board.state(true);
    const fixable = before.findings.filter((f) => f.action);
    assert.deepEqual(fixable.map((f) => f.action?.type).sort(), ["align-status", "delete-label", "release-claim"]);
    for (const f of fixable) assert.equal((await board.fix(f.action)).status, 200, f.kind);
    // Releasing the claim on #17 leaves that agent's label on no issue: it becomes an orphan label to delete.
    const next = (await board.state(true)).findings.filter((f) => f.action);
    assert.deepEqual(next.map((f) => [f.action?.type, f.message.split(" ")[0]]), [["delete-label", "agent::asmith/vscode-copilot/9c01d2e4@lt0042"]]);
    assert.equal((await board.fix(next[0].action)).status, 200);
    const after = await board.state(true);
    assert.deepEqual(after.findings.filter((f) => f.action), []);
    assert.equal(after.claims.find((c) => c.iid === 17), undefined, "the expired claim on #17 is released");
    assert.equal((await board.fix({ type: "nope" })).status, 400);
});
