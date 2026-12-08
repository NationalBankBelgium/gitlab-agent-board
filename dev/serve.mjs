// Serves the board page in your browser, without Copilot: for development and for trying it out.
//
//   npm run demo                              fictional demo data, no GitLab access
//   npm run serve -- docs/agents/board.md     a real board (glab must be logged in to its host)
//
// The page is the same as in the canvas, on 127.0.0.1 behind a random key. Answers to decisions are
// posted to GitLab for a real board (after the confirmation on the page), and kept in memory for the demo.

import process from "node:process";
import { createBoard } from "../lib/board.mjs";
import { boardName, loadConfig } from "../lib/config.mjs";
import { demoConfig } from "../lib/demo.mjs";
import { gitlabClient } from "../lib/glab.mjs";
import { FINDING_TITLES } from "../lib/model.mjs";
import { pageHtml } from "../lib/page.mjs";
import { startServer } from "../lib/server.mjs";

const [mode, file] = process.argv.slice(2);
if (mode !== "--demo" && !(mode === "--config" && file)) {
    console.error("usage: node dev/serve.mjs --demo | --config <path to board.md>");
    process.exit(2);
}

const cfg = mode === "--demo" ? demoConfig() : await loadConfig(file);
const board = createBoard({ cfg, gitlab: mode === "--demo" ? null : gitlabClient(cfg.host) });
const title = `GitLab Agent Board · ${boardName(cfg)}${board.demo ? " (demo)" : ""}`;
const page = pageHtml(FINDING_TITLES, title);
const { server, url } = await startServer({
    page: () => page,
    state: (force) => board.state(force),
    answer: (body) => board.answer(body),
    fix: (body) => board.fix(body),
    log: (message) => console.error(message),
});

console.log(`${title}\n\nOpen ${url}\n\nPress Ctrl+C to stop.`);
process.on("SIGINT", () => server.close(() => process.exit(0)));
