import assert from "node:assert/strict";
import { test } from "node:test";
import { TomlError, parseToml } from "../lib/toml.mjs";
import { ConfigError, parseConfig } from "../lib/config.mjs";

test("parses the subset used by docs/agents/board.md", () => {
    const data = parseToml(`
# comment
[board]
host = "gitlab.example.com"   # trailing comment
project = 'group/project'
project_id = 1_234
title_pattern = '^\\[[A-Z]+\\d+\\] '

[status]
ready = { label = "status::ready", native = "To do" }

[labels]
required_scopes = [
  "status",   # several lines
  "type",
]
[labels.values]
area = ["a", "b"]
[agent]
lease_hours = 12.5
enabled = true
"quoted key" = "esc\\"aped \\u00e9"
`);
    assert.deepEqual(JSON.parse(JSON.stringify(data)), {
        board: { host: "gitlab.example.com", project: "group/project", project_id: 1234, title_pattern: "^\\[[A-Z]+\\d+\\] " },
        status: { ready: { label: "status::ready", native: "To do" } },
        labels: { required_scopes: ["status", "type"], values: { area: ["a", "b"] } },
        agent: { lease_hours: 12.5, enabled: true, "quoted key": 'esc"aped é' },
    });
});

test("rejects what it does not support instead of guessing", () => {
    assert.throws(() => parseToml('a = """x"""'), TomlError);
    assert.throws(() => parseToml("[[items]]"), TomlError);
    assert.throws(() => parseToml("a = 1979-05-27"), TomlError);
    assert.throws(() => parseToml("a = 1\na = 2"), /defined twice/);
    assert.throws(() => parseToml('a = "open'), /unterminated/);
});

const BOARD = (/** @type {string} */ extra) => `# Board\n\n\`\`\`toml
[board]
host = "gitlab.example.com"
project = "group/project"
[status]
ready = { label = "status::ready", native = "To do" }
waiting = { label = "status::waiting", native = "To do" }
in_progress = { label = "status::in-progress", native = "In progress" }
blocked = { label = "status::blocked", native = "To do" }
${extra}
\`\`\`\n`;

test("reads the board configuration with its defaults", () => {
    const cfg = parseConfig(BOARD(""), "board.md");
    assert.equal(cfg.decisionLabel, "needs-decision");
    assert.equal(cfg.agentPrefix, "agent::");
    assert.equal(cfg.leaseHours, 24);
    assert.equal(cfg.statuses.in_progress.label, "status::in-progress");
    const custom = parseConfig(BOARD('[decision]\nlabel = "decide"\n[agent]\nlease_hours = 8'), "board.md");
    assert.equal(custom.decisionLabel, "decide");
    assert.equal(custom.leaseHours, 8);
});

test("rejects a decision label that would replace the status, the claim or a required label", () => {
    const labels = '[labels]\nrequired_scopes = ["status", "area"]\n';
    for (const [label, replaced] of [["status::needs-decision", "the status label"], ["agent::decide", "the agent label"], ["area::decision", "the area:: label"]]) {
        assert.throws(() => parseConfig(BOARD(`${labels}[decision]\nlabel = "${label}"`), "board.md"), (error) => {
            assert.ok(error instanceof ConfigError);
            assert.match(error.message, new RegExp(`'${label}' is in the .*${replaced}`));
            return true;
        });
    }
    assert.equal(parseConfig(BOARD(`${labels}[decision]\nlabel = "decision::needed"`), "board.md").decisionLabel, "decision::needed", "a scope of its own is fine");
});

test("reports every missing required field", () => {
    assert.throws(() => parseConfig("```toml\n[board]\n```\n", "b.md"), (error) => {
        assert.ok(error instanceof ConfigError);
        for (const field of ["board.host", "board.project", "status.ready", "status.blocked"]) assert.match(error.message, new RegExp(field.replace(".", "\\.")));
        return true;
    });
    assert.throws(() => parseConfig("no block", "b.md"), /no ```toml block/);
});

test("a board is one project, a list of projects or a group", () => {
    const base = (/** @type {string} */ board) => `\`\`\`toml
[board]
host = "gitlab.example.com"
${board}
[status]
ready = { label = "status::ready", native = "To do" }
waiting = { label = "status::waiting", native = "To do" }
in_progress = { label = "status::in-progress", native = "In progress" }
blocked = { label = "status::blocked", native = "To do" }
\`\`\`
`;
    const one = parseConfig(base('project = "g/a"'), "b.md");
    assert.deepEqual([one.project, one.projects, one.group], ["g/a", ["g/a"], null]);
    const many = parseConfig(base('projects = ["g/a", "g/b", "g/a"]'), "b.md");
    assert.deepEqual([many.project, many.projects, many.group], ["g/a", ["g/a", "g/b"], null], "the first project is the home project");
    const group = parseConfig(base('group = "g/sub"'), "b.md");
    assert.deepEqual([group.project, group.projects, group.group], [null, [], "g/sub"]);
    assert.throws(() => parseConfig(base('project = "g/a"\ngroup = "g"'), "b.md"), /exactly one of/);
    assert.throws(() => parseConfig(base(""), "b.md"), /exactly one of/);
    assert.throws(() => parseConfig(base("projects = []"), "b.md"), /board.projects/);
});
