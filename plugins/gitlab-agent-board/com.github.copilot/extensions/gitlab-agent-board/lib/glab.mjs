// The only place this extension starts a process: the GitLab CLI `glab`, with an argument list,
// no shell, a timeout and an output cap. glab uses the user's own login; the extension never reads
// or stores a token.

import { execFile } from "node:child_process";

const MAX_OUTPUT = 32 * 1024 * 1024;
// For the extension's own calls: no update check, no telemetry and no prompts. Each glab call starts a
// process, and the update check and telemetry add a large share of its time.
const GLAB_ENV = { GLAB_CHECK_UPDATE: "false", GLAB_SEND_TELEMETRY: "false", GLAB_NO_PROMPT: "true" };

export class GlabError extends Error {
    /**
     * @param {"not_installed" | "failed" | "graphql"} code
     * @param {string} message
     */
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

/**
 * @callback Runner
 * @param {string[]} args
 * @param {number} [timeoutMs]
 * @returns {Promise<string>}
 */

/** @type {Runner} */
export function runGlab(args, timeoutMs = 45000) {
    if (!Array.isArray(args) || args.some((a) => typeof a !== "string")) {
        return Promise.reject(new GlabError("failed", "arguments must be an array of strings"));
    }
    return new Promise((resolve, reject) => {
        execFile("glab", args, { timeout: timeoutMs, maxBuffer: MAX_OUTPUT, windowsHide: true, shell: false, encoding: "utf8", env: { ...process.env, ...GLAB_ENV } }, (error, stdout, stderr) => {
            if (!error) {
                resolve(stdout);
                return;
            }
            if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") {
                reject(new GlabError("not_installed", "glab is not installed or not on the PATH"));
                return;
            }
            const detail = (stderr || stdout || error.message).trim().split("\n")[0].slice(0, 300);
            reject(new GlabError("failed", `glab failed: ${detail}`));
        });
    });
}

/**
 * A client for one GitLab host. `run` is replaceable for tests.
 * @param {string} host
 * @param {Runner} [run]
 */
export function gitlabClient(host, run = runGlab) {
    /**
     * @param {string} query
     * @param {Record<string, string>} [variables]
     * @returns {Promise<any>}
     */
    async function graphql(query, variables = {}) {
        const args = ["api", "--hostname", host, "graphql", "-f", `query=${query}`];
        for (const [key, value] of Object.entries(variables)) args.push("-f", `${key}=${value}`);
        const out = await run(args);
        let data;
        try {
            data = JSON.parse(out);
        } catch {
            throw new GlabError("failed", "glab api returned no JSON");
        }
        if (data.errors?.length) throw new GlabError("graphql", `GraphQL: ${data.errors.map((/** @type {{message: string}} */ e) => e.message).join("; ").slice(0, 300)}`);
        return data.data;
    }

    /**
     * @param {string} endpoint  REST path below /api/v4, for example projects/1/issues
     * @returns {Promise<any>}
     */
    async function get(endpoint) {
        const out = await run(["api", "--hostname", host, endpoint]);
        try {
            return JSON.parse(out);
        } catch {
            throw new GlabError("failed", "glab api returned no JSON");
        }
    }

    /**
     * Post a comment on an issue, as the user glab is logged in as.
     * @param {string} project
     * @param {number} iid
     * @param {string} body
     */
    async function comment(project, iid, body) {
        const out = await run(["api", "--hostname", host, "--method", "POST", `projects/${encodeURIComponent(project)}/issues/${iid}/notes`, "-f", `body=${body}`]);
        return JSON.parse(out);
    }

    /**
     * Add and remove labels of an issue.
     * @param {string} project
     * @param {number} iid
     * @param {{add?: string[], remove?: string[]}} labels
     */
    async function updateLabels(project, iid, labels) {
        const args = ["api", "--hostname", host, "--method", "PUT", `projects/${encodeURIComponent(project)}/issues/${iid}`];
        if (labels.add?.length) args.push("-f", `add_labels=${labels.add.join(",")}`);
        if (labels.remove?.length) args.push("-f", `remove_labels=${labels.remove.join(",")}`);
        return JSON.parse(await run(args));
    }

    /**
     * Delete a project label.
     * @param {string} project
     * @param {string} name
     */
    async function deleteLabel(project, name) {
        await run(["api", "--hostname", host, "--method", "DELETE", `projects/${encodeURIComponent(project)}/labels/${encodeURIComponent(name)}`]);
    }

    /**
     * Delete a comment of an issue.
     * @param {string} project
     * @param {number} iid
     * @param {number} noteId
     */
    async function deleteNote(project, iid, noteId) {
        await run(["api", "--hostname", host, "--method", "DELETE", `projects/${encodeURIComponent(project)}/issues/${iid}/notes/${noteId}`]);
    }

    return { host, graphql, get, comment, updateLabels, deleteLabel, deleteNote };
}

/** @typedef {ReturnType<typeof gitlabClient>} GitLabClient */
