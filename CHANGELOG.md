# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.1] - 2026-12-14

### Fixed

- Releasing an expired claim from the canvas no longer races the agent that holds it: the canvas does nothing if the issue was updated after the board check, changes the labels and the native Status before it comments, then reads the comments again; if the agent commented meanwhile, it puts the claim, the status and the native Status back and deletes its comment.
- The board configuration is refused when `decision.label` is in the agent scope, a status scope or a required scope: adding such a label would silently replace the claim, the status or that required label.

### Changed

- Development: TypeScript and the Node.js types are `devDependencies` with a committed `package-lock.json` (`npm ci` once, then `npm run typecheck` runs `tsc`); Dependabot keeps them and the GitHub Actions up to date. Nothing changes in what is shipped.

## [1.1.0] - 2026-12-08

### Added

- Install as a Copilot plugin: `npm run package` builds the plugin and a one-plugin marketplace; each GitHub release gets the plugin as a zip and publishes the marketplace on the `plugin` branch (`copilot plugin marketplace add NationalBankBelgium/gitlab-agent-board#plugin`). The CI installs the built plugin with the Copilot CLI on Linux and Windows.
- Answering a decision from the canvas can tell the agent of the Copilot session at once (a message with the issue, the question and the answer; on by default in the confirm step), and the agent action `get_answers` returns the answered decisions it has not acted on yet.
- Fix board check findings from the canvas, after confirmation: release an expired claim, delete an orphan agent label, align the native Status with the status label. Each fix checks on fresh data that the finding still holds.
- Several projects or a group on one board: `board.projects = [...]` (the first is the home project, written `#12`; the others `group/project#12`) or `board.group = "..."` (every project of the group and its subgroups, epics left out). Collection, the board check, answers and fixes work per project.
- Merge request details: pipeline status and failing jobs (with links), approvals still needed and who approved, unresolved threads and reviewers, read in batches for the merge requests shown and remembered between refreshes.
- Dependency graph: the open issues linked by blocks / is blocked by (inline SVG, blockers on the left, titles on up to three lines), coloured by status, decisions marked; selecting an issue highlights all its blockers; keyboard navigation and a text list of the chains of blockers. Cycles are reported by the board check (`dependency-cycle`).
- **Mine only** in the header: decisions on issues assigned to you, your agents' claims, merge requests you wrote or review, and the findings on your issues. Remembered per board.

### Changed

- Faster refresh: the board, the agent labels, the closed issues and the closing merge requests come in one GraphQL query; decision comments are batched; related merge requests are looked up again only for issues that changed, and the state of known ones is read in one query. A refresh after the first is usually one round of three glab calls (about 6 s instead of 15 s or more on a 20-issue board). The page header shows the time and number of calls. glab runs without its update check, telemetry and prompts.
- `npm run typecheck` installs TypeScript and the Node.js types only when they are missing, then runs `tsc`: under a second when they are installed.

## [1.0.0] - 2026-12-08

### Added

- Canvas `gitlab-agent-board` for a GitLab issue board shared by people and AI agents: decisions waiting on a human (answered from the canvas as an issue comment), agent claims and their leases, status per required label scope, related merge requests and what blocks each, issues closed in the last 24 hours and 7 days, and the board check findings.
- Agent actions `refresh` and `get_summary`.
- Configuration from `docs/agents/board.md` (a `toml` block), and fictional demo data with `{ "demo": true }`.
- One monospace font for the whole page (JetBrains Mono, Cascadia Mono, Consolas, ...); colours from the visual style of the National Bank of Belgium, in `lib/theme.mjs`.
- `npm run demo` and `npm run serve -- <board.md>` to try the page in a browser without Copilot.

[1.1.1]: https://github.com/NationalBankBelgium/gitlab-agent-board/releases/tag/v1.1.1
[1.1.0]: https://github.com/NationalBankBelgium/gitlab-agent-board/releases/tag/v1.1.0
[1.0.0]: https://github.com/NationalBankBelgium/gitlab-agent-board/releases/tag/v1.0.0
