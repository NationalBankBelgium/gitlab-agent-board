import assert from "node:assert/strict";
import { test } from "node:test";
import { answerBody, latestDecision, parseAnswer, parseQuestion } from "../lib/decision.mjs";

const QUESTION = [
    "[jdoe/copilot-cli/5b387720@laptop42] Decision needed: Which format for the report?",
    "",
    "Finance opens it in Excel.",
    "",
    "Options:",
    "1. CSV: simplest",
    "2) XLSX: what finance uses",
    "",
    "Recommendation: 2, because finance works in Excel.",
].join("\n");

const note = (/** @type {number} */ id, /** @type {string} */ body, /** @type {string} */ at, author = "jdoe") => ({ id, body, createdAt: at, author });

test("parses the question, its options and the recommendation", () => {
    const q = parseQuestion(note(1, QUESTION, "2026-12-01T10:00:00Z"));
    assert.ok(q);
    assert.equal(q.text, "Which format for the report?");
    assert.equal(q.detail, "Finance opens it in Excel.");
    assert.deepEqual(q.options, [{ n: 1, text: "CSV: simplest" }, { n: 2, text: "XLSX: what finance uses" }]);
    assert.deepEqual(q.recommendation, { n: 2, text: "because finance works in Excel." });
    assert.equal(parseQuestion(note(2, "Decided with Ann: CSV.", "2026-12-01T10:00:00Z")), null);
});

test("parses answers with or without an option number", () => {
    assert.deepEqual(parseAnswer(note(3, "Decision: 2. XLSX: what finance uses\n\nsee mail", "t")), { noteId: 3, by: "jdoe", at: "t", choice: 2, text: "XLSX: what finance uses" });
    assert.equal(parseAnswer(note(4, "Decision: keep CSV for now", "t"))?.choice, null);
    assert.equal(parseAnswer(note(5, "No decision yet", "t")), null);
});

test("the latest question wins and only a later answer counts", () => {
    const notes = [
        note(1, QUESTION, "2026-12-01T10:00:00Z"),
        note(2, "Decision: 1", "2026-12-01T11:00:00Z", "ann"),
        note(3, QUESTION.replace("format", "file name"), "2026-12-02T10:00:00Z"),
    ];
    const open = latestDecision(notes);
    assert.equal(open?.question.noteId, 3);
    assert.equal(open?.answer, null);
    const answered = latestDecision([...notes, note(4, "Decision: 2", "2026-12-02T12:00:00Z", "ann")]);
    assert.equal(answered?.answer?.choice, 2);
    assert.equal(answered?.answer?.by, "ann");
    assert.equal(latestDecision([note(9, "hello", "2026-12-01T10:00:00Z")]), null);
});

test("builds the answer comment and refuses unknown options", () => {
    const q = /** @type {NonNullable<ReturnType<typeof parseQuestion>>} */ (parseQuestion(note(1, QUESTION, "t")));
    assert.equal(answerBody(q, { choice: 2, note: "" }), "Decision: 2. XLSX: what finance uses\n\n_Answered from the gitlab-agent-board canvas._");
    assert.match(answerBody(q, { choice: null, note: "neither, use JSON" }), /^Decision: neither, use JSON\n/);
    assert.throws(() => answerBody(q, { choice: 7 }), RangeError);
    assert.throws(() => answerBody(q, { choice: null, note: " " }), RangeError);
    // The comment the canvas posts is read back as the answer to the question.
    assert.equal(parseAnswer(note(2, answerBody(q, { choice: 1, note: "ok" }), "t"))?.choice, 1);
});
