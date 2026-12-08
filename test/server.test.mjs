import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { FINDING_TITLES } from "../lib/model.mjs";
import { pageHtml } from "../lib/page.mjs";
import { startServer } from "../lib/server.mjs";

/**
 * @param {string} url
 * @param {{method?: string, headers?: Record<string, string>, body?: string}} [options]
 * @returns {Promise<{status: number, headers: http.IncomingHttpHeaders, body: string}>}
 */
function request(url, options = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request(url, { method: options.method || "GET", headers: options.headers }, (res) => {
            let body = "";
            res.on("data", (c) => (body += c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
        });
        req.on("error", reject);
        req.end(options.body);
    });
}

test("serves only under the per-panel key, to its own Host, same-origin JSON posts only", async (t) => {
    /** @type {unknown[]} */
    const answers = [];
    const { server, url } = await startServer({
        page: () => pageHtml(FINDING_TITLES, "Board <test>"),
        state: async () => ({ ok: true }),
        answer: async (body) => {
            answers.push(body);
            return { status: 200, body: { ok: true } };
        },
        fix: async () => ({ status: 200, body: { ok: true } }),
    });
    t.after(() => server.close());
    const base = new URL(url);
    assert.equal(base.hostname, "127.0.0.1");

    const page = await request(url);
    assert.equal(page.status, 200);
    assert.match(String(page.headers["content-security-policy"]), /default-src 'none'.*frame-ancestors 'none'/);
    assert.equal(page.headers["x-frame-options"], "DENY");
    assert.match(page.body, /<title>Board &#60;test&#62;<\/title>/);

    assert.equal((await request(`${base.origin}/api/state`)).status, 404, "no key");
    assert.equal((await request(`${base.origin}/wrongkeywrongkeywrongkeywrongkey/api/state`)).status, 404, "wrong key");
    assert.equal((await request(`${url}api/state`, { headers: { host: `evil.example:${base.port}` } })).status, 403, "foreign Host");
    assert.equal((await request(`${url}api/state`)).body, '{"ok":true}');

    const post = (/** @type {Record<string, string>} */ headers) => request(`${url}api/answer`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: '{"iid":1}' });
    assert.equal((await post({ origin: "https://evil.example" })).status, 403);
    assert.equal((await post({ "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await request(`${url}api/answer`, { method: "POST", headers: { "content-type": "text/plain" }, body: "x" })).status, 415);
    assert.equal((await post({ origin: base.origin, "sec-fetch-site": "same-origin" })).status, 200);
    assert.deepEqual(answers, [{ iid: 1 }]);
    assert.equal((await request(`${url}api/fix`, { method: "POST", headers: { "content-type": "application/json", origin: "https://evil.example" }, body: "{}" })).status, 403, "fixes have the same protection");
});

test("the page loads nothing from elsewhere", () => {
    const html = pageHtml(FINDING_TITLES, "x");
    const urls = [...html.matchAll(/https?:\/\/[^\s"'`)\\]+/g)].map((m) => m[0]);
    assert.deepEqual(urls.filter((u) => u !== "http://www.w3.org/2000/svg"), []);
    assert.doesNotMatch(html, /@import|<link\b|src=/i);
});
