// Extension: gitlab-agent-board
// A canvas for a GitLab issue board shared by people and AI agents (skill board-agent-protocol).
import { createCanvas, CanvasError, joinSession } from "@github/copilot-sdk/extension";
import manifest from "./extension.json" with { type: "json" };
import { createBoard, demoConfig } from "./lib/board.mjs";
import { ConfigError, configPath, loadConfig } from "./lib/config.mjs";
import { GlabError, gitlabClient } from "./lib/glab.mjs";
import { FINDING_TITLES } from "./lib/model.mjs";
import { pageHtml } from "./lib/page.mjs";
import { startServer } from "./lib/server.mjs";

/** @typedef {{key: string, board: ReturnType<typeof createBoard>, server: import("node:http").Server, url: string, title: string}} Instance */

/** @type {Map<string, Instance>} */
const instances = new Map();
/** @type {import("@github/copilot-sdk/extension").Session | undefined} */
let session;

/** @param {string} message */
function log(message) {
    try {
        session?.log?.(`[gitlab-agent-board] ${message}`, { level: "warning", ephemeral: true })?.catch?.(() => {});
    } catch {
        // Logging must never break the board.
    }
}

/** @param {unknown} error */
function asCanvasError(error) {
    if (error instanceof CanvasError) return error;
    if (error instanceof ConfigError) return new CanvasError("invalid_config", error.message);
    if (error instanceof GlabError) return new CanvasError(error.code, error.message);
    return new CanvasError("internal", /** @type {Error} */ (error)?.message || String(error));
}

/**
 * @template T
 * @param {(ctx: any) => Promise<T>} fn
 */
function guarded(fn) {
    return async (/** @type {any} */ ctx) => {
        try {
            return await fn(ctx);
        } catch (error) {
            throw asCanvasError(error);
        }
    };
}

/** @param {string} instanceId */
function requireInstance(instanceId) {
    const instance = instances.get(instanceId);
    if (!instance) throw new CanvasError("not_open", `Canvas instance ${instanceId} is not open; call open_canvas first.`);
    return instance;
}

/** @param {any} ctx */
async function target(ctx) {
    const input = ctx?.input && typeof ctx.input === "object" ? ctx.input : {};
    if (input.demo === true) return { key: "demo", cfg: demoConfig(), gitlab: null };
    if (input.config !== undefined && typeof input.config !== "string") throw new CanvasError("invalid_input", "input.config must be a path");
    const workingDirectory = typeof ctx?.session?.workingDirectory === "string" && ctx.session.workingDirectory ? ctx.session.workingDirectory : process.cwd();
    const file = configPath(input.config, workingDirectory);
    const cfg = await loadConfig(file);
    return { key: file, cfg, gitlab: gitlabClient(cfg.host) };
}

/** @param {string} instanceId */
function stop(instanceId) {
    const instance = instances.get(instanceId);
    if (!instance) return;
    instances.delete(instanceId);
    instance.server.close();
}

const [declaration] = manifest.canvases;

/** @type {Record<string, (ctx: any) => Promise<unknown>>} */
const handlers = {
    refresh: guarded(async (ctx) => requireInstance(ctx.instanceId).board.summary(true)),
    get_summary: guarded(async (ctx) => requireInstance(ctx.instanceId).board.summary(false)),
    get_answers: guarded(async (ctx) => requireInstance(ctx.instanceId).board.answers(ctx.input?.refresh === true)),
};

/**
 * Tell the agent of this session that a human answered a decision, so it can go on at once.
 * @param {any} result   the body returned by board.answer
 * @param {string} project
 */
async function notifyAgent(result, project) {
    if (typeof session?.send !== "function") return false;
    const message = [
        `${result.by ? `@${result.by}` : "The user"} answered a decision on the GitLab board, from the gitlab-agent-board canvas: ${project}#${result.iid} (${result.title}).`,
        `Question: ${result.question}`,
        `Answer (posted as a comment on the issue):`,
        result.comment,
        "",
        "If you are working on this issue, read the answer on the issue, remove the decision label and continue with it; otherwise tell the user who should act on it.",
    ].join("\n");
    await session.send(message);
    return true;
}

const canvas = createCanvas({
    ...declaration,
    actions: declaration.actions.map((action) => ({ ...action, handler: handlers[action.name] })),
    open: guarded(async (ctx) => {
        const t = await target(ctx);
        const existing = instances.get(ctx.instanceId);
        if (existing && existing.key === t.key && existing.server.listening) return { url: existing.url, title: existing.title };
        if (existing) stop(ctx.instanceId);
        const board = createBoard({ cfg: t.cfg, gitlab: t.gitlab });
        const title = `GitLab Agent Board · ${t.cfg.project}${board.demo ? " (demo)" : ""}`;
        const page = pageHtml(FINDING_TITLES, title);
        let started;
        try {
            started = await startServer({
                page: () => page,
                state: async (force) => ({ ...(await board.state(force)), canNotifyAgent: typeof session?.send === "function" }),
                answer: async (body) => {
                    const result = await board.answer(body);
                    if (result.status === 200 && body?.notifyAgent === true) {
                        const sent = await notifyAgent(result.body, t.cfg.project).catch((/** @type {Error} */ error) => {
                            log(`could not notify the agent: ${error.message}`);
                            return false;
                        });
                        result.body = { .../** @type {object} */ (result.body), agentNotified: sent };
                    }
                    return result;
                },
                fix: (body) => board.fix(body),
                log,
            });
        } catch (error) {
            throw new CanvasError("server_start", `Could not start the board server: ${/** @type {Error} */ (error).message}`);
        }
        // A newer open for the same panel may have finished meanwhile: keep only one server per panel.
        stop(ctx.instanceId);
        instances.set(ctx.instanceId, { key: t.key, board, server: started.server, url: started.url, title });
        return { url: started.url, title };
    }),
    onClose: (/** @type {any} */ ctx) => stop(ctx.instanceId),
});

session = await joinSession({ canvases: [canvas] });
