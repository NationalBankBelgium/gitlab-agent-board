# GitLab Agent Board

A [GitHub Copilot](https://docs.github.com/en/copilot) canvas extension for a **GitLab issue board shared by people and AI agents**. Several agent sessions (Copilot CLI, the Copilot app, VS Code, Claude Code, ...) and their humans work the same board in parallel; this canvas shows, on one screen, what needs a human and where the work stands:

- **Waiting on you:** issues that wait on a human decision, with the agent's question, its options and its recommendation. You answer with a button; the answer is posted as a comment on the issue, so the board stays the single source of truth.
- **Dependencies:** the open issues linked by blocks / is blocked by, as a graph with the blockers on the left, coloured by status, with issues waiting on a decision marked. Select an issue (click, or the arrow keys and Enter) to highlight everything that blocks it, directly or not; the chains of blockers are also listed as text.
- **Agents and claims:** which agent session holds which issue, and how much of its lease is left. Expired claims and agent labels left on no issue are flagged.
- **Status:** open issues per status, overall and per value of every other required label scope (for example area and team).
- **Merge requests** related to the issues, each with the first thing that blocks its merge (draft, conflict, pipeline, unresolved threads, approvals, rebase, ...) and the details: pipeline status and failing jobs (with links), approvals still needed and who approved, unresolved threads, reviewers.
- **Issues closed** per hour (last 24 hours) and per day (last 7 days).
- **Board check:** inconsistencies in claims, labels, the native work item Status and blocks / blocked-by relationships.

**Mine only**, in the header, narrows the decisions, claims, merge requests and findings to what concerns you (the user `glab` is logged in as): issues assigned to you, the claims of your agents (agent IDs that start with your username), merge requests you wrote or review. Status and issues closed stay for the whole board. The choice is remembered per board.

The agent reads the same information through canvas actions: `refresh` and `get_summary` (counts, decisions, expired claims, merge request gates, board check problems), and `get_answers` (the decisions a human has answered that the agent has not acted on yet).

![The board with demo data](assets/preview.png)

Everything runs on your computer, as you: the extension calls GitLab only through the [GitLab CLI](https://gitlab.com/gitlab-org/cli) (`glab`), with your own login. It works with any GitLab host (gitlab.com or self-managed). It contains no platform-specific code; it is tested on Windows and Linux.

## Requirements

- GitHub Copilot with extension support: the GitHub Copilot app (canvas extensions), or Copilot CLI with extensions enabled.
- `glab` on the `PATH`, logged in to the board's host (`glab auth login --hostname <host>`, check with `glab auth status`).
- A GitLab project whose issue board follows the conventions below, described in a `docs/agents/board.md` file.

Copilot runs the extension with its own Node.js runtime; you do not need to install Node.js to use it.

## Install

Copilot asks for your approval before it starts the extension the first time. Your organisation's Copilot policy may restrict which marketplaces, plugins and extensions you can use; ask its administrators if an option below is refused.

### As a Copilot plugin, from this repository's marketplace

Each release publishes a one-plugin marketplace on the [`plugin` branch](https://github.com/NationalBankBelgium/gitlab-agent-board/tree/plugin):

```
copilot plugin marketplace add NationalBankBelgium/gitlab-agent-board#plugin
copilot plugin install gitlab-agent-board@gitlab-agent-board
```

`copilot plugin update gitlab-agent-board` gets a newer release. Organisations can add this marketplace to their own settings (`extraKnownMarketplaces`) or copy the plugin into their own marketplace.

### From the release zip

Each [GitHub release](https://github.com/NationalBankBelgium/gitlab-agent-board/releases) has a `gitlab-agent-board-plugin-<version>.zip`: the plugin folder (`plugin.json` and `com.github.copilot/extensions/gitlab-agent-board/`), ready to add to a plugin marketplace or to install from a local folder (`copilot plugin install ./gitlab-agent-board-plugin`).

### As a plain extension folder

Copy the shipped files to one of the folders Copilot loads extensions from, as `gitlab-agent-board/`: `~/.copilot/extensions/gitlab-agent-board/` for yourself, or `.github/extensions/gitlab-agent-board/` in a repository, to share it with the people who work on it. The shipped files are:

<!-- shipped-files -->
`extension.mjs`, `extension.json`, `package.json`, `lib/`, `LICENSE.md`, `README.md`, `CHANGELOG.md`

Everything else (`dev/`, `test/`, `types/`, `assets/`, `.github/`, `tsconfig.json`) is for development only.

## Open the board

Ask the agent, or call the canvas yourself:

```
open_canvas gitlab-agent-board
open_canvas gitlab-agent-board { "config": "path/to/board.md" }
open_canvas gitlab-agent-board { "demo": true }
```

Without `config`, the canvas reads `docs/agents/board.md` in the session's working directory. `demo: true` shows fictional sample data and needs no GitLab access.

The page refreshes every minute. The data is cached for a minute; after that the cached data is shown while fresh data is collected in the background. **Refresh** waits for fresh data.

## The board conventions

The canvas expects the conventions below. They let several agents and people share a board without doing the same work twice.

- **Status labels.** Every open issue carries exactly one status label with one of four roles: *ready* (can be picked up), *waiting* (blocked by another open issue on the board), *in progress*, *blocked* (waiting on something outside the board). Each role maps to a native work item Status (To do, In progress, ...), and the two are kept in sync.
- **Decision label.** An issue that waits on a human decision carries the decision label (for example `needs-decision`) **next to** its status, so an issue in progress keeps its status and its claim while the human decides. It is unscoped, or in a scope of its own: a label in the agent, status or a required scope would replace the label of that scope (GitLab keeps one label per scope).
- **Agent labels.** Each agent session has a unique ID such as `jdoe/copilot-cli/5b387720@laptop42` (`<user>/<tool>/<session>@<host>`). It claims an issue by adding its scoped label `agent::<agent ID>`, and deletes that label when the session ends. A claim is a **lease** (24 hours by default) renewed by every update of the issue; an older claim is abandoned. GitLab keeps only the last scoped label written, so when two agents claim at once, the first claim comment decides and the other agent backs off.
- **Required scopes.** Every open issue carries one label of each required scope, for example `status::`, `type::`, `area::`, `team::`.
- **Relationships in two places.** Blocks / is blocked by links are GitLab linked items **and** a `## Relationships` section at the end of the description, kept in sync:

  ```markdown
  ## Relationships

  - **Blocked by:** #12 [T12], other-group/other-project#3
  - **Blocks:** #20 [T20]
  ```

  Text in parentheses is a remark and is ignored. Other lines (for example `- **Related:** #7`) are allowed and not compared.

### Questions and answers

An agent that needs a decision adds the decision label and comments:

```text
[<agent ID>] Decision needed: <question>

<optional context>

Options:
1. <option>: <consequence>
2. <option>: <consequence>

Recommendation: <option number>, because <reason>.
```

The answer is a later comment that starts with `Decision:`, followed by an option number or by free text:

```text
Decision: 2. <option>

<optional note>
```

The canvas posts exactly that, as you, after you confirm, and only if the question is still the latest one, unanswered, and the issue still carries the decision label. In a Copilot session, the confirm step also offers to **tell the agent** (on by default): the canvas sends the session a short message with the issue, the question and your answer, so the agent can go on at once. An agent can also call `get_answers` to find answered decisions. The agent then reads the answer, removes the decision label and goes on; it never answers a question itself.

## The configuration: docs/agents/board.md

A Markdown file for people, with one fenced `toml` block that the canvas reads (only the first `toml` block counts):

````markdown
# Issue board

How people and agents share the board of this repository: ...

```toml
[board]
host = "gitlab.example.com"           # GitLab host that glab is logged in to
project = "group/project"             # the project that holds the issues; or projects = [...], or group = "..."
title_pattern = '^\[[A-Z]+\d+\] '     # optional: regular expression every issue title matches

[status]
ready       = { label = "status::ready",       native = "To do" }
waiting     = { label = "status::waiting",     native = "To do" }
in_progress = { label = "status::in-progress", native = "In progress" }
blocked     = { label = "status::blocked",     native = "To do" }

[decision]
label = "needs-decision"              # default: needs-decision

[labels]
required_scopes = ["status", "type", "area", "team"]

[agent]
label_prefix = "agent::"              # default: agent::
lease_hours = 24                      # default: 24
```
````

| Field | Required | Meaning |
|---|---|---|
| `board.host` | yes | GitLab host of the board. |
| `board.project` | one of the three | Full path of the project that holds the issues. Its issues are written `#12`. |
| `board.projects` | one of the three | Several projects on one board, for example `["group/app", "group/docs"]`. The first is the home project: its issues are written `#12`, the others `group/docs#12`. |
| `board.group` | one of the three | Every project of a group and its subgroups, for example `"group"`. Issues are written with their project, `group/app#12`; group epics are left out. A large group takes longer to load (50 open issues per query). |
| `board.title_pattern` | no | Regular expression every issue title matches; other titles are reported as info. |
| `status.<role>` | yes, all four | The `label` of each role and the `native` work item Status it maps to (compared without regard to case). |
| `decision.label` | no | The label of issues waiting on a human decision (default `needs-decision`). Not in the agent scope, a status scope or a required scope. |
| `labels.required_scopes` | no | Scopes of which every open issue carries exactly one label. The status scope is shown as the status; the others get a breakdown. |
| `agent.label_prefix` | no | Prefix of agent labels. |
| `agent.lease_hours` | no | Length of a claim's lease. |

With several projects or a group, everything works per project: the board check compares each issue's `## Relationships` section with its links relative to its own project, answers and fixes go to the issue's project, and an orphan agent label is deleted from each board project that has it. The open board link goes to the home project's board, or to the group's board.

The parser reads this subset of TOML: tables, bare and quoted keys, strings, numbers, booleans, arrays and inline tables. Other keys are ignored.

## The board check

| Finding | Level | Meaning |
|---|---|---|
| `expired-claim` | problem | An agent label on an issue not updated for longer than the lease. |
| `orphan-agent-label` | problem (info within the lease) | An agent label on no open issue. |
| `status-mismatch` | problem | The status label and the native work item Status disagree. |
| `missing-scope-label` | problem | An open issue without a label of a required scope. |
| `multiple-status-labels` | problem | More than one status label. |
| `multiple-agent-labels` | problem | More than one agent label. |
| `relationships-out-of-sync` | problem | Linked items differ from the `## Relationships` section. |
| `waiting-without-open-blocker` | problem | Waiting, but none of its blockers is open. |
| `ready-but-blocked` | problem | Ready, but blocked by an open issue. |
| `decision-without-question` | problem | The decision label, but no `Decision needed:` comment among the latest 100. |
| `agent-label-without-active-status` | info | An agent label on an issue that is neither in progress nor blocked. |
| `dependency-cycle` | problem | Open issues that block each other, directly or through others. |
| `title-convention` | info | The title does not match `title_pattern`. |

Three findings can be fixed from the canvas, with a button and a confirm step. Before it changes anything, the canvas checks on fresh data from GitLab that the finding still holds; otherwise it says why and does nothing.

| Finding | Fix |
|---|---|
| `expired-claim` | Remove the agent label, set the issue back to ready (waiting if an open issue blocks it) with its native Status, then comment that the claim is released. Nothing changes if the issue was updated after the board check. If the agent comments while this happens, the claim, the status and the native Status are put back and the comment is deleted. |
| `orphan-agent-label` (older than the lease) | Delete the label. A group label is left to a group owner. |
| `status-mismatch` | Set the native Status that the status label maps to. |

## What it reaches, and how it is protected

- **GitLab, through `glab` only.** `lib/glab.mjs` is the only place that starts a process: `glab`, with an argument list, without a shell, with a timeout and an output cap. The extension never reads or stores a token.
- **Reads:** open issues (status, labels, description, linked items, assignees, the open merge requests that close them), agent labels, issues closed in the last 7 days and the current user, in one GraphQL query; the latest 100 comments of issues with the decision label (GraphQL, 10 issues per query); the merge requests related to issues in progress, blocked or waiting on a decision (REST, one issue at a time, up to 40 issues, again only when the issue changed), and the state and details of the merge requests shown (pipeline and failing jobs, approvals, reviewers, threads; GraphQL, 6 merge requests per query). After the first refresh, a refresh is usually one round of three calls. The page header shows how long the last refresh took and how many calls it made (hover for each step). The calls run with glab's update check, telemetry and prompts turned off.
- **Writes:** only what you confirm on the page, as you:
  - a comment with your answer on an issue waiting on a decision. If you leave "tell the agent" on, the canvas also sends that answer as a message to the agent of your Copilot session (nothing leaves your computer for that);
  - the fixes offered on board check findings (below).
- **Local page.** A server on `127.0.0.1` with a random port. Every route sits under a random key that only the canvas receives, the `Host` header must name this server, answers must be same-origin JSON posts, and the page cannot be framed. The page loads nothing from elsewhere (no fonts, scripts or images from the internet) and builds every element from text, never from HTML in the data.
- **No dependencies.** Node.js built-ins and the extension SDK that Copilot provides; nothing to install.

## Theme

`lib/theme.mjs` holds the colours, the font and an optional header symbol (an inline SVG string, empty by default). The colours follow the visual style of the National Bank of Belgium. For readability the whole page uses one monospace font: [JetBrains Mono](https://www.jetbrains.com/lp/mono/) when it is installed, otherwise Cascadia Mono (Windows 11, Windows Terminal), Consolas, DejaVu Sans Mono or Liberation Mono. Fonts are never downloaded. A distribution can replace this one file to rebrand the page.

## Try it in a browser

To look at the page without Copilot, serve it locally:

```bash
npm run demo                              # fictional demo data, no GitLab access
npm run serve -- docs/agents/board.md     # a real board; glab must be logged in to its host
```

Open the printed `http://127.0.0.1:<port>/<key>/` address. It is the same page and server as in the canvas. With a real board, answering a decision posts the comment to GitLab, as in the canvas.

## Development

The code is plain JavaScript modules (`.mjs`) with [JSDoc](https://jsdoc.app/) types, checked by TypeScript in strict mode; there is no build step, so what you read is what runs.

```bash
npm ci               # once: the development tools of package-lock.json (TypeScript, Node.js types)
npm test             # unit, extension, package and static tests (node --test), no network, no install needed
npm run typecheck    # TypeScript 7 type check (tsc -p tsconfig.json)
npm run check        # both
npm run package      # build the plugin and its marketplace into dist/
```

Node.js 22 or later. The extension has no runtime dependencies; `devDependencies` holds the type-check tools only, which are never shipped. The tests replace the extension SDK with a small stand-in (`test/fixtures/`) and never call GitLab. The static tests check what the extension may import, start and reach. The CI also installs the built plugin with the Copilot CLI, in an isolated `COPILOT_HOME`, on Linux and Windows.

Layout: `extension.mjs` (the entry point Copilot loads), `extension.json` (canvas declaration), `lib/` (configuration, GitLab access, data model, page, server, theme), `dev/` (the local preview server and the plugin build), `test/`, `types/` (types of the extension SDK).

### Releasing

1. Raise `version` in `package.json` and add its section at the top of `CHANGELOG.md` (the tests check that they match).
2. Merge to `main`, then create the GitHub release `v<version>` from it.
3. The `Release` workflow tests the tag, attaches `gitlab-agent-board-plugin-<version>.zip` to the release and publishes the marketplace to the `plugin` branch.

## Contributing

Issues and pull requests are welcome. Keep the extension free of runtime dependencies, keep every process start in `lib/glab.mjs`, and add a test for each behaviour you change. `npm run check` must pass; the CI runs it on Linux and Windows.

Report security problems privately, as described in [SECURITY.md](SECURITY.md).

## Licence

Copyright 2026 National Bank of Belgium. Licensed under the [European Union Public Licence](LICENSE.md) (EUPL), version 1.2 or, as soon as they are approved by the European Commission, subsequent versions of the EUPL.

Inspired by the [agent-session-board](https://github.com/github/awesome-copilot/tree/main/extensions/agent-session-board) extension of awesome-copilot, which does the same for GitHub repositories.
