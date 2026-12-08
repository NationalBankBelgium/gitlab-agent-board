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
