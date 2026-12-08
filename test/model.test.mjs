import assert from "node:assert/strict";
import { test } from "node:test";
import { demoConfig, demoRaw } from "../lib/demo.mjs";
import { buildState, relationshipsSection, summarize } from "../lib/model.mjs";

const NOW = Date.parse("2026-12-08T12:00:00Z");

test("the demo board yields every kind of finding it was built for", () => {
    const state = buildState(demoConfig(), demoRaw(NOW), NOW);
    const kinds = new Map(state.findings.map((f) => [`${f.kind}:${f.iid ?? f.message.split(" ")[0]}`, f.level]));
    assert.equal(kinds.get("expired-claim:17"), "problem");
    assert.equal(kinds.get("multiple-status-labels:25"), "problem");
    assert.equal(kinds.get("status-mismatch:26"), "problem");
    assert.equal(kinds.get("missing-scope-label:24"), "problem");
    assert.equal(kinds.get("title-convention:24"), "info");
    assert.equal(kinds.get("decision-without-question:21"), undefined);
    assert.equal(kinds.get("orphan-agent-label:agent::kpatel/claude-code/0a1b2c3d@ws17"), "problem");
    assert.ok(!state.findings.some((f) => f.kind === "relationships-out-of-sync"), "#12 and #15 are in sync");
});

test("decisions: open first, answered ones keep the answer", () => {
    const state = buildState(demoConfig(), demoRaw(NOW), NOW);
    assert.deepEqual(state.decisions.map((d) => [d.iid, Boolean(d.answer)]), [[12, false], [21, true]]);
    assert.equal(state.decisions[0].question?.options.length, 3);
    assert.equal(state.decisions[0].claimedBy, "jdoe/copilot-cli/5b387720@laptop42");
    assert.equal(state.decisions[1].answer?.by, "mlee");
    assert.equal(state.counts.decisions, 1);
});

test("claims carry their lease, expired ones first", () => {
    const state = buildState(demoConfig(), demoRaw(NOW), NOW);
    assert.equal(state.claims[0].iid, 17);
    assert.ok(state.claims[0].expired);
    assert.ok(state.claims.slice(1).every((c) => !c.expired && c.leaseFraction > 0));
});

test("merge requests: what blocks each one, problems first", () => {
    const state = buildState(demoConfig(), demoRaw(NOW), NOW);
    assert.deepEqual(state.mergeRequests.map((m) => m.gate.key), ["ci_must_pass", "discussions_not_resolved", "ci_still_running", "mergeable", "draft_status"]);
    assert.equal(state.mergeRequests[0].issues[0].title, "[T17] Retry failed uploads");
});

test("status counts per scope and throughput buckets", () => {
    const state = buildState(demoConfig(), demoRaw(NOW), NOW);
    assert.equal(state.counts.open, 10);
    assert.equal(state.counts.byStatus.in_progress, 4);
    assert.equal(state.counts.byStatus.none, 1, "#25 has two status labels");
    assert.deepEqual(Object.keys(state.scopes), ["type", "area"]);
    assert.equal(state.scopes.area["(none)"].ready, 1);
    assert.equal(state.throughput.hours.length, 24);
    assert.equal(state.throughput.days.length, 7);
    assert.equal(state.counts.closed24h, 4);
    assert.equal(state.counts.closed7d, state.throughput.days.reduce((s, d) => s + d.count, 0));
    assert.ok(summarize(state).findings.length > 0);
});

test("relationships section: references, other projects, links and remarks", () => {
    const refs = relationshipsSection("g/p", [
        "text",
        "## Relationships",
        "- **Blocked by:** #12 [T12], other/proj#3, https://gitlab.example.com/g/p/-/work_items/7 (replaces #21)",
        "- **Blocks:** [#20](https://gitlab.example.com/g/p/-/issues/20)",
        "- **Related:** #99",
        "## Notes",
        "- **Blocks:** #50",
    ].join("\n"));
    assert.deepEqual([...(refs?.is_blocked_by ?? [])].sort(), ["#12", "#7", "other/proj#3"]);
    assert.deepEqual([...(refs?.blocks ?? [])], ["#20"]);
    assert.equal(relationshipsSection("g/p", "no section"), null);
});

test("mine: what concerns the current user (@jdoe in the demo)", () => {
    const state = buildState(demoConfig(), demoRaw(NOW), NOW);
    assert.deepEqual(state.claims.map((c) => [c.agent.split("/")[0], c.mine]).sort(), [["asmith", false], ["jdoe", true], ["jdoe", true]], "the agents of jdoe, by the user in the agent ID");
    const mr = (/** @type {string} */ ref) => state.mergeRequests.find((m) => m.ref === ref)?.mine;
    assert.equal(mr("demo/app!42"), true, "jdoe reviews it, although asmith wrote it");
    assert.equal(mr("demo/app!41"), true, "jdoe wrote it");
    assert.deepEqual(state.orphanLabels.map((o) => [o.label.split("/")[0], o.mine]), [["agent::kpatel", false]]);
    assert.equal(state.decisions.find((d) => d.iid === 21)?.mine, false, "assigned to asmith");
    assert.equal(state.findings.find((f) => f.kind === "status-mismatch")?.mine, true, "#26 is assigned to jdoe");
    const upper = buildState(demoConfig(), { ...demoRaw(NOW), me: "JDOE" }, NOW);
    assert.equal(upper.claims.filter((c) => c.mine).length, 2, "usernames compare without regard to case");
});

test("dependency graph: columns by depth, chains, and cycles as findings", () => {
    const state = buildState(demoConfig(), demoRaw(NOW), NOW);
    const g = state.graph;
    assert.deepEqual(g.nodes.map((n) => [n.ref, n.column]).sort(), [["#12", 1], ["#15", 2], ["#18", 0], ["#26", 0]]);
    assert.deepEqual(g.edges.map((e) => `${e.from.split("#")[1]}>${e.to.split("#")[1]}`).sort(), ["12>15", "18>15", "26>12"]);
    assert.deepEqual(g.chains, [["#26", "#12", "#15"]], "the longest chain of blockers ending at #15");
    assert.equal(g.nodes.find((n) => n.ref === "#12")?.decision, true);
    assert.equal(state.findings.filter((f) => f.kind === "dependency-cycle").length, 0);

    const raw = demoRaw(NOW);
    const issue = (/** @type {number} */ iid) => /** @type {any} */ (raw.issues.find((i) => i.iid === iid));
    issue(15).links.push({ ref: "#26", linkType: "blocks", state: "OPEN" });
    issue(15).links.push({ ref: "other/app#3", linkType: "blocks", state: "OPEN" });
    const cyclic = buildState(demoConfig(), raw, NOW);
    const cycle = cyclic.findings.filter((f) => f.kind === "dependency-cycle");
    assert.equal(cycle.length, 1);
    assert.match(cycle[0].message, /^#12 → #15 → #26 → #12:/);
    assert.ok(cyclic.graph.edges.filter((e) => e.cycle).length >= 3);
    assert.ok(!cyclic.graph.nodes.some((n) => n.ref.includes("other/app")), "only open issues of the board are drawn");
});
