// Loads the board configuration: the first ```toml block of docs/agents/board.md, as described by the
// skill board-agent-protocol (references/config.md). The canvas and the skill read the same file.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { TomlError, parseToml } from "./toml.mjs";

export const DEFAULT_CONFIG = path.join("docs", "agents", "board.md");
export const ROLES = /** @type {const} */ (["ready", "waiting", "in_progress", "blocked"]);
const TOML_BLOCK = /^```toml[ \t]*\r?\n([\s\S]*?)^```[ \t]*$/m;
const HOST = /^[A-Za-z0-9.-]+(?::\d+)?$/;
const PROJECT = /^[\w.-]+(?:\/[\w.-]+)+$/;

/** @typedef {(typeof ROLES)[number]} Role */

/**
 * @typedef {object} BoardConfig
 * @property {string} file              the configuration file that was read
 * @property {string} host              GitLab host, for example gitlab.example.com
 * @property {string} project           full path of the project that holds the issues
 * @property {Record<Role, {label: string, native: string}>} statuses
 * @property {string} decisionLabel     the label of issues waiting on a human decision
 * @property {string[]} requiredScopes  scopes of which every open issue carries exactly one label
 * @property {string} agentPrefix       prefix of agent labels, usually agent::
 * @property {number} leaseHours
 * @property {RegExp | null} titlePattern
 * @property {string[]} warnings        non-fatal problems found while reading the file
 */

export class ConfigError extends Error {}

/**
 * Where the configuration is: an explicit path (absolute, or relative to the working directory),
 * or docs/agents/board.md in the working directory.
 * @param {string | undefined} configured
 * @param {string} workingDirectory
 */
export function configPath(configured, workingDirectory) {
    return path.resolve(workingDirectory, configured || DEFAULT_CONFIG);
}

/**
 * @param {string} file
 * @returns {Promise<BoardConfig>}
 */
export async function loadConfig(file) {
    let text;
    try {
        text = await readFile(file, "utf8");
    } catch {
        throw new ConfigError(`${file}: board configuration not found. Draft docs/agents/board.md with the skill board-agent-protocol, or pass "config" with its path.`);
    }
    return parseConfig(text, file);
}

/**
 * @param {string} text   the Markdown file
 * @param {string} file   its path, for messages
 * @returns {BoardConfig}
 */
export function parseConfig(text, file) {
    const block = TOML_BLOCK.exec(text);
    if (!block) throw new ConfigError(`${file}: no \`\`\`toml block found`);
    /** @type {import("./toml.mjs").TomlTable} */
    let data;
    try {
        data = parseToml(block[1]);
    } catch (error) {
        if (error instanceof TomlError) throw new ConfigError(`${file}: invalid toml block: ${error.message}`);
        throw error;
    }
    const board = table(data.board);
    const status = table(data.status);
    const labels = table(data.labels);
    const agent = table(data.agent);
    const decision = table(data.decision);
    const errors = [];
    const warnings = [];

    const host = board.host;
    if (typeof host !== "string" || !HOST.test(host)) errors.push("board.host is required (for example 'gitlab.example.com')");
    const project = board.project;
    if (typeof project !== "string" || !PROJECT.test(project)) errors.push("board.project is required (for example 'group/project')");

    /** @type {Partial<Record<Role, {label: string, native: string}>>} */
    const statuses = {};
    for (const role of ROLES) {
        const entry = table(status[role]);
        if (typeof entry.label !== "string" || !entry.label || typeof entry.native !== "string" || !entry.native) {
            errors.push(`status.${role} needs a label and a native Status`);
        } else {
            statuses[role] = { label: entry.label, native: entry.native };
        }
    }

    const decisionLabel = decision.label ?? "needs-decision";
    if (typeof decisionLabel !== "string" || !decisionLabel) errors.push("decision.label must be a label name");

    const scopes = labels.required_scopes ?? [];
    if (!Array.isArray(scopes) || !scopes.every((s) => typeof s === "string")) errors.push("labels.required_scopes must be a list of scope names");

    const lease = agent.lease_hours ?? 24;
    if (typeof lease !== "number" || lease <= 0) errors.push("agent.lease_hours must be a positive number");
    const prefix = agent.label_prefix ?? "agent::";
    if (typeof prefix !== "string" || !prefix) errors.push("agent.label_prefix must be a non-empty string");

    let titlePattern = null;
    if (typeof board.title_pattern === "string" && board.title_pattern) {
        try {
            titlePattern = new RegExp(board.title_pattern);
        } catch {
            warnings.push("board.title_pattern is not a valid JavaScript regular expression: titles are not checked");
        }
    }
    if (errors.length) throw new ConfigError(`${file}: ${errors.join("; ")}`);
    return {
        file,
        host: /** @type {string} */ (host),
        project: /** @type {string} */ (project),
        statuses: /** @type {Record<Role, {label: string, native: string}>} */ (statuses),
        decisionLabel: /** @type {string} */ (decisionLabel),
        requiredScopes: /** @type {string[]} */ (scopes),
        agentPrefix: /** @type {string} */ (prefix),
        leaseHours: /** @type {number} */ (lease),
        titlePattern,
        warnings,
    };
}

/**
 * @param {unknown} value
 * @returns {import("./toml.mjs").TomlTable}
 */
function table(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? /** @type {import("./toml.mjs").TomlTable} */ (value) : {};
}
