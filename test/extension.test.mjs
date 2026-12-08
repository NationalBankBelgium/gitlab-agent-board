import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

register("./fixtures/sdk-hooks.mjs", import.meta.url);
await import("../extension.mjs");
const g = /** @type {any} */ (globalThis);

/** @param {string} url */
function get(url) {
    return new Promise((resolve, reject) => {
        http.get(url, (res) => {
            let body = "";
            res.on("data", (c) => (body += c));
            res.on("end", () => resolve({ status: res.statusCode, body }));
        }).on("error", reject);
    });
}

test("the extension declares its canvas and joins the session", () => {
    assert.equal(g.__copilotCanvases.length, 1);
    const canvas = g.__copilotCanvases[0];
    assert.equal(canvas.id, "gitlab-agent-board");
    assert.deepEqual(canvas.actions.map((/** @type {any} */ a) => [a.name, typeof a.handler]), [["refresh", "function"], ["get_summary", "function"], ["get_answers", "function"]]);
    assert.deepEqual(g.__copilotSession.canvases, [canvas]);
});

/**
 * @param {string} url
 * @param {unknown} body
 * @returns {Promise<{status: number, body: any}>}
 */
function post(url, body) {
    const { port, origin } = new URL(url);
    return new Promise((resolve, reject) => {
        const req = http.request(url, { method: "POST", headers: { "content-type": "application/json", origin, host: `127.0.0.1:${port}` } }, (res) => {
            let text = "";
            res.on("data", (c) => (text += c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
        });
        req.on("error", reject);
        req.end(JSON.stringify(body));
    });
}

test("answering from the canvas tells the agent, and get_answers returns the answer", async () => {
    const canvas = g.__copilotCanvases[0];
    const getAnswers = canvas.actions.find((/** @type {any} */ a) => a.name === "get_answers").handler;
    const opened = await canvas.open({ instanceId: "p3", input: { demo: true } });
    try {
        const state = JSON.parse(/** @type {{body: string}} */ (await get(`${opened.url}api/state`)).body);
        assert.equal(state.canNotifyAgent, true);
        const open = state.decisions.find((/** @type {any} */ d) => !d.answer);
        const before = await getAnswers({ instanceId: "p3", input: {} });
        assert.ok(before.waiting.includes(open.ref));

        const result = await post(`${opened.url}api/answer`, { project: open.project, iid: open.iid, noteId: open.question.noteId, choice: 2, note: "", notifyAgent: true });
        assert.equal(result.status, 200);
        assert.equal(result.body.agentNotified, true);
        const sent = g.__copilotSent.at(-1);
        assert.match(sent, new RegExp(`demo/board#${open.iid}`));
        assert.match(sent, /Decision: 2\. XLSX/);

        const after = await getAnswers({ instanceId: "p3", input: {} });
        const answered = after.answered.find((/** @type {any} */ a) => a.iid === open.iid);
        assert.equal(answered.answer.choice, 2);
        assert.equal(answered.answer.option, "XLSX: what finance uses, one more library");
        assert.ok(!after.waiting.includes(open.ref));
    } finally {
        canvas.onClose({ instanceId: "p3" });
    }
});

test("opens the demo board, serves it and answers the agent actions", async () => {
    const canvas = g.__copilotCanvases[0];
    const opened = await canvas.open({ instanceId: "p1", input: { demo: true } });
    assert.match(opened.url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}\/$/);
    assert.match(opened.title, /demo\/board \(demo\)/);
    const page = /** @type {{status: number, body: string}} */ (await get(opened.url));
    assert.equal(page.status, 200);
    const state = JSON.parse(/** @type {{body: string}} */ (await get(`${opened.url}api/state`)).body);
    assert.equal(state.project, "demo/board");
    const summary = await canvas.actions[0].handler({ instanceId: "p1" });
    assert.equal(summary.counts.open, 10);
    assert.equal((await canvas.open({ instanceId: "p1", input: { demo: true } })).url, opened.url, "reopening keeps the server");
    canvas.onClose({ instanceId: "p1" });
    await assert.rejects(canvas.actions[1].handler({ instanceId: "p1" }), (/** @type {any} */ e) => e.code === "not_open");
});

test("reports a missing or invalid configuration as a canvas error", async () => {
    const canvas = g.__copilotCanvases[0];
    const dir = await mkdtemp(path.join(os.tmpdir(), "gab-"));
    try {
        await assert.rejects(canvas.open({ instanceId: "p2", input: {}, session: { workingDirectory: dir } }), (/** @type {any} */ e) => e.code === "invalid_config" && /not found/.test(e.message));
        await writeFile(path.join(dir, "board.md"), "```toml\n[board]\nhost = \"x\"\n```\n");
        await assert.rejects(canvas.open({ instanceId: "p2", input: { config: "board.md" }, session: { workingDirectory: dir } }), (/** @type {any} */ e) => e.code === "invalid_config" && /board\.project/.test(e.message));
        await assert.rejects(canvas.open({ instanceId: "p2", input: { config: 3 } }), (/** @type {any} */ e) => e.code === "invalid_input");
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
