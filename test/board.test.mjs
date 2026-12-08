import assert from "node:assert/strict";
import { test } from "node:test";
import { createBoard } from "../lib/board.mjs";
import { demoConfig } from "../lib/demo.mjs";
import { gitlabClient } from "../lib/glab.mjs";

const QUESTION = "[a/copilot-cli/12345678@pc1] Decision needed: Pick one\n\nOptions:\n1. A: first\n2. B: second\n\nRecommendation: 1, because.";

/**
 * A fake glab: answers REST and GraphQL calls from fixtures and records what was posted.
 * @param {{labels?: string[], state?: string, notes: any[]}} fixture
 */
function fakeGlab(fixture) {
    /** @type {string[][]} */
    const posts = [];
    const run = async (/** @type {string[]} */ args) => {
        if (args.includes("POST")) {
            posts.push(args);
            return JSON.stringify({ id: 999 });
        }
        const endpoint = args[3];
        if (endpoint.endsWith("/issues/7")) return JSON.stringify({ state: fixture.state ?? "opened", labels: fixture.labels ?? ["needs-decision"] });
        if (endpoint.includes("/issues/7/notes")) return JSON.stringify(fixture.notes);
        throw new Error(`unexpected call ${args.join(" ")}`);
    };
    return { client: gitlabClient("gitlab.example.com", run), posts };
}

const rawNote = (/** @type {number} */ id, /** @type {string} */ body, /** @type {string} */ at, author = "a") => ({ id, body, created_at: at, author: { username: author }, system: false });

test("posts the answer as a comment when the question is still open", async () => {
    const { client, posts } = fakeGlab({ notes: [rawNote(5, QUESTION, "2026-12-01T10:00:00Z")] });
    const board = createBoard({ cfg: demoConfig(), gitlab: client });
    const result = await board.answer({ project: "demo/board", iid: 7, noteId: 5, choice: 2, note: "because B" });
    assert.equal(result.status, 200);
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].slice(0, 6), ["api", "--hostname", "gitlab.example.com", "--method", "POST", "projects/demo%2Fboard/issues/7/notes"]);
    assert.equal(posts[0][7], "body=Decision: 2. B: second\n\nbecause B\n\n_Answered from the gitlab-agent-board canvas._");
});

test("refuses to answer a changed, answered or withdrawn question", async () => {
    const cases = [
        { fixture: { notes: [rawNote(6, QUESTION, "2026-12-02T10:00:00Z")] }, error: /question changed/ },
        { fixture: { notes: [rawNote(5, QUESTION, "2026-12-01T10:00:00Z"), rawNote(8, "Decision: 1", "2026-12-01T11:00:00Z", "b")] }, error: /@b already answered/ },
        { fixture: { labels: ["status::ready"], notes: [] }, error: /no longer waits/ },
        { fixture: { state: "closed", notes: [] }, error: /no longer waits/ },
    ];
    for (const { fixture, error } of cases) {
        const { client, posts } = fakeGlab(fixture);
        const result = await createBoard({ cfg: demoConfig(), gitlab: client }).answer({ project: "demo/board", iid: 7, noteId: 5, choice: 1, note: "" });
        assert.equal(result.status, 409);
        assert.match(/** @type {{error: string}} */ (result.body).error, error);
        assert.equal(posts.length, 0);
    }
});

test("validates the request before calling GitLab", async () => {
    const { client, posts } = fakeGlab({ notes: [] });
    const board = createBoard({ cfg: demoConfig(), gitlab: client });
    for (const body of [{}, { project: "demo/board", iid: "7", noteId: 5 }, { project: "demo/board", iid: 7, noteId: 5, choice: "1" }, { project: "demo/board", iid: 7, noteId: 5, note: "x".repeat(2001) }, { project: "other/project", iid: 7, noteId: 5 }]) {
        assert.equal((await board.answer(body)).status, 400);
    }
    assert.equal(posts.length, 0);
});

test("demo board: answering updates the state, then the question counts as answered", async () => {
    let now = Date.parse("2026-12-08T12:00:00Z");
    const board = createBoard({ cfg: demoConfig(), gitlab: null, now: () => now });
    const before = await board.state(false);
    const open = before.decisions.find((d) => !d.answer);
    assert.ok(open?.question);
    const posted = await board.answer({ project: "demo/board", iid: open.iid, noteId: open.question.noteId, choice: 2, note: "" });
    assert.equal(posted.status, 200);
    assert.deepEqual(
        (({ iid, title, question, by }) => ({ iid, title, question, by }))(/** @type {any} */ (posted.body)),
        { iid: open.iid, title: open.title, question: open.question.text, by: "jdoe" },
        "the result names the issue, the question and who answered, for the message to the agent",
    );
    now += 1000;
    const after = await board.state(false);
    assert.equal(after.decisions.find((d) => d.iid === open.iid)?.answer?.choice, 2);
    assert.equal((await board.answer({ project: "demo/board", iid: open.iid, noteId: open.question.noteId, choice: 1, note: "" })).status, 409);
    const answers = await board.answers(false);
    assert.deepEqual(answers.answered.map((a) => [a.iid, a.answer.choice]).sort(), [[open.iid, 2], [21, 2]]);
    assert.deepEqual(answers.waiting, []);
});
