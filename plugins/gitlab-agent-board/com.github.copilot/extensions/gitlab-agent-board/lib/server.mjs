// Serves one board page on 127.0.0.1 with a random port.
// Every route sits under a random per-panel key that only the canvas host receives, so other local
// users and web pages cannot read the board or post answers. The key opens only this local page; it is
// not a GitLab credential. The Host header must name this server (against DNS rebinding), posts must be
// same-origin JSON, and the page may not be framed or load anything from elsewhere.

import http from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";

const SECURITY_HEADERS = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "x-frame-options": "DENY",
};
const MAX_BODY = 16 * 1024;

/**
 * @typedef {object} Handlers
 * @property {() => string} page                                   the HTML page
 * @property {(force: boolean) => Promise<unknown>} state          the board state
 * @property {(body: any) => Promise<{status: number, body: unknown}>} answer   post an answer
 * @property {(body: any) => Promise<{status: number, body: unknown}>} [fix]   apply a fix for a finding
 * @property {(message: string) => void} [log]
 */

/**
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {string} type
 * @param {string} body
 */
function send(res, status, type, body) {
    res.writeHead(status, { "content-type": type, ...SECURITY_HEADERS });
    res.end(body);
}

/**
 * @param {http.IncomingMessage} req
 * @returns {Promise<unknown>}
 */
function readJson(req) {
    return new Promise((resolve, reject) => {
        let size = 0;
        /** @type {Buffer[]} */
        const chunks = [];
        req.on("data", (/** @type {Buffer} */ chunk) => {
            size += chunk.length;
            if (size > MAX_BODY) {
                reject(new Error("body too large"));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
            } catch {
                reject(new Error("invalid JSON"));
            }
        });
        req.on("error", reject);
    });
}

/**
 * @param {Handlers} handlers
 * @returns {Promise<{server: http.Server, url: string}>}
 */
export function startServer(handlers) {
    const key = randomBytes(24).toString("base64url");
    const prefix = Buffer.from(`/${key}/`);
    const authorized = (/** @type {string} */ pathname) => {
        const got = Buffer.from(pathname.slice(0, prefix.length));
        return got.length === prefix.length && timingSafeEqual(got, prefix);
    };
    return new Promise((resolve, reject) => {
        let port = 0;
        const server = http.createServer(async (req, res) => {
            try {
                const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
                if (!hosts.includes(req.headers.host || "")) return send(res, 403, "text/plain; charset=utf-8", "Forbidden");
                const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
                if (!authorized(url.pathname)) return send(res, 404, "text/plain; charset=utf-8", "Not found");
                const route = url.pathname.slice(prefix.length - 1);
                if (req.method === "GET" && (route === "/" || route === "/index.html")) return send(res, 200, "text/html; charset=utf-8", handlers.page());
                if (req.method === "GET" && route === "/api/state") {
                    const state = await handlers.state(url.searchParams.get("force") === "1");
                    return send(res, 200, "application/json; charset=utf-8", JSON.stringify(state));
                }
                const action = req.method === "POST" && route === "/api/answer" ? handlers.answer : req.method === "POST" && route === "/api/fix" ? handlers.fix : undefined;
                if (action) {
                    const origin = req.headers.origin;
                    const site = req.headers["sec-fetch-site"];
                    if ((origin && !hosts.some((h) => origin === `http://${h}`)) || (site && site !== "same-origin")) {
                        return send(res, 403, "text/plain; charset=utf-8", "Cross-origin request refused");
                    }
                    if (!String(req.headers["content-type"] || "").startsWith("application/json")) return send(res, 415, "text/plain; charset=utf-8", "application/json required");
                    const result = await action(await readJson(req));
                    return send(res, result.status, "application/json; charset=utf-8", JSON.stringify(result.body));
                }
                return send(res, 404, "text/plain; charset=utf-8", "Not found");
            } catch (error) {
                const message = /** @type {Error} */ (error).message;
                handlers.log?.(`request failed: ${message}`);
                return send(res, 500, "application/json; charset=utf-8", JSON.stringify({ error: message }));
            }
        });
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            port = typeof address === "object" && address ? address.port : 0;
            resolve({ server, url: `http://127.0.0.1:${port}/${key}/` });
        });
    });
}
