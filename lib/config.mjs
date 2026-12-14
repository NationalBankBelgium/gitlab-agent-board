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
const GROUP = /^[\w.-]+(?:\/[\w.-]+)*$/;

/** @typedef {(typeof ROLES)[number]} Role */

/**
 * @typedef {object} BoardConfig
 * @property {string} file              the configuration file that was read
 * @property {string} host              GitLab host, for example gitlab.example.com
 * @property {string | null} project    the home project: its issues are shown as #12 (null for a group board)
 * @property {string[]} projects        the projects whose issues are on the board (empty for a group board)
 * @property {string | null} group      a group whose projects and subgroups are all on the board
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
    const sources = ["project", "projects", "group"].filter((k) => board[k] !== undefined);
    /** @type {string[]} */
    let projects = [];
    let group = null;
    if (sources.length !== 1) {
        errors.push("set exactly one of board.project ('group/project'), board.projects (a list of projects) or board.group ('group')");
    } else if (sources[0] === "project") {
        if (typeof board.project !== "string" || !PROJECT.test(board.project)) errors.push("board.project must be a project path such as 'group/project'");
        else projects = [board.project];
    } else if (sources[0] === "projects") {
        const list = board.projects;
        if (!Array.isArray(list) || !list.length || !list.every((p) => typeof p === "string" && PROJECT.test(p))) errors.push("board.projects must be a list of project paths such as ['group/a', 'group/b']");
        else projects = [...new Set(/** @type {string[]} */ (list))];
    } else if (typeof board.group !== "string" || !GROUP.test(board.group)) {
        errors.push("board.group must be a group path such as 'group' or 'group/subgroup'");
    } else {
        group = board.group;
    }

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
    const scopes = labels.required_scopes ?? [];
    const prefix = agent.label_prefix ?? "agent::";
    if (typeof decisionLabel !== "string" || !decisionLabel) {
        errors.push("decision.label must be a label name");
    } else if (decisionLabel.includes("::")) {
        // A scoped label replaces the label of its scope that the issue already has: the status, the claim or a required label.
        const scope = decisionLabel.slice(0, decisionLabel.indexOf("::"));
        const scopeOf = (/** @type {unknown} */ l) => (typeof l === "string" && l.includes("::") ? l.slice(0, l.indexOf("::")) : null);
        const replaced = Object.values(statuses).some((s) => scopeOf(s.label) === scope)
            ? "the status label"
            : scopeOf(prefix) === scope
              ? "the agent label (the claim)"
              : Array.isArray(scopes) && scopes.includes(scope)
                ? `the ${scope}:: label`
                : null;
        if (replaced) errors.push(`decision.label '${decisionLabel}' is in the ${scope}:: scope: adding it would replace ${replaced}; use an unscoped label such as 'needs-decision'`);
    }

    if (!Array.isArray(scopes) || !scopes.every((s) => typeof s === "string")) errors.push("labels.required_scopes must be a list of scope names");

    const lease = agent.lease_hours ?? 24;
    if (typeof lease !== "number" || lease <= 0) errors.push("agent.lease_hours must be a positive number");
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
        project: projects[0] ?? null,
        projects,
        group,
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

/**
 * Whether an issue of this project belongs to the board.
 * @param {BoardConfig} cfg
 * @param {string} project
 */
export function onBoard(cfg, project) {
    return cfg.group ? project.startsWith(`${cfg.group}/`) : cfg.projects.includes(project);
}

/**
 * A short name for the board: its project, its projects or its group.
 * @param {BoardConfig} cfg
 */
export function boardName(cfg) {
    if (cfg.group) return `${cfg.group} (group)`;
    return cfg.projects.length === 1 ? cfg.projects[0] : `${cfg.projects[0]} + ${cfg.projects.length - 1} more`;
}
