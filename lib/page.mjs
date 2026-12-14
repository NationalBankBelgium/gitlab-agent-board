// The board page: one HTML document with inline style and script, no external resources.
// The script builds every element with textContent, never with HTML strings from the data.

import { theme } from "./theme.mjs";

const STYLE = `
${theme.css}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--surface-0); color: var(--text); font: 14px/1.55 var(--font-text); }
a { color: var(--blue); text-decoration: none; }
a:hover, a:focus-visible { text-decoration: underline; }
:focus-visible { outline: 2px solid var(--sky); outline-offset: 2px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
header { background: var(--stage); color: #fff; padding: 20px 24px 18px; position: relative; overflow: hidden; }
header::after { content: ""; position: absolute; right: -80px; top: -60px; width: 300px; height: 300px; border-radius: 150px 150px 0 0;
  border: 36px solid rgba(255,255,255,.06); border-bottom: none; pointer-events: none; }
.brand { display: flex; align-items: center; gap: 14px; }
.kicker { font-weight: 700; text-transform: uppercase; letter-spacing: 3px; font-size: 11px; color: var(--sky); }
h1 { font: 700 22px/1.25 var(--font-head); margin: 2px 0 0; overflow-wrap: anywhere; }
.meta { margin-top: 8px; font-size: 13px; color: rgba(255,255,255,.82); display: flex; flex-wrap: wrap; gap: 4px 16px; align-items: center; }
.meta a { color: #fff; }
button { font: 700 13px var(--font-text); border-radius: 4px; cursor: pointer; padding: 7px 14px; border: 1px solid var(--navy); background: var(--navy); color: #fff; }
button:hover { background: var(--blue); }
button.ghost { background: transparent; color: var(--navy); }
button.ghost:hover { background: var(--surface-1); }
header button { background: rgba(255,255,255,.12); border-color: rgba(255,255,255,.5); }
header button:hover { background: rgba(255,255,255,.22); }
header button[aria-pressed="true"] { background: #fff; color: var(--navy); }
button:disabled { opacity: .55; cursor: default; }
.stats { display: flex; flex-wrap: wrap; gap: 10px; padding: 14px 24px; background: #fff; border-bottom: 1px solid var(--border); }
.stat { min-width: 92px; padding: 6px 12px; border-radius: 16px; background: var(--surface-1); }
.stat b { display: block; font: 700 20px/1.2 var(--font-head); color: var(--blue); }
.stat span { font-size: 12px; color: var(--muted); }
.stat.hot { background: var(--accent); }
.stat.hot b, .stat.hot span { color: #fff; }
main { padding: 18px 24px 32px; display: grid; gap: 18px; grid-template-columns: repeat(auto-fit, minmax(min(100%, 520px), 1fr)); align-items: start; }
section { background: #fff; border-radius: 16px; box-shadow: var(--shadow); padding: 16px 18px; min-width: 0; }
section.wide { grid-column: 1 / -1; }
h2 { font: 700 16px/1.3 var(--font-head); color: var(--blue); margin: 0 0 12px; display: flex; align-items: baseline; gap: 8px; }
h2 small { font: 400 12px var(--font-text); color: var(--muted); }
h3 { font: 700 12px var(--font-text); text-transform: uppercase; letter-spacing: 1.5px; color: var(--muted); margin: 14px 0 6px; }
.empty { color: var(--muted); font-style: italic; }
.chev::before { content: "\\203A"; color: var(--accent); font-weight: 700; margin-right: 6px; }
.mono { font-family: var(--font-mono); }
.pill { display: inline-block; padding: 1px 8px; border-radius: 800px; font-size: 12px; font-weight: 600; background: var(--surface-2); color: var(--navy); white-space: nowrap; }
.pill.ready { background: var(--status-ready); color: #fff; }
.pill.in_progress { background: var(--status-in_progress); color: #fff; }
.pill.blocked { background: var(--status-blocked); color: var(--navy); }
.pill.waiting { background: var(--status-waiting); }
.pill.ok { background: var(--ok); color: #fff; }
.pill.problem { background: var(--warn); color: var(--navy); }
.pill.progress { background: #fff; color: var(--blue); border: 1px solid var(--sky); }
.pill.info { background: var(--surface-2); color: var(--navy); }
.decision { border: 1px solid var(--surface-2); border-left: 4px solid var(--blue); border-radius: 16px; padding: 12px 14px; margin-bottom: 12px; }
.decision.answered { border-left-color: var(--ok); background: var(--surface-0); }
.decision .top { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; font-size: 13px; color: var(--muted); }
.decision .q { font: 700 15px/1.45 var(--font-head); margin: 6px 0; }
.decision .detail { white-space: pre-wrap; color: var(--text); margin: 0 0 8px; font-size: 14px; }
.options { display: grid; gap: 6px; margin: 8px 0; }
.option { display: flex; gap: 10px; align-items: flex-start; text-align: left; width: 100%; background: #fff; color: var(--text); border: 1px solid var(--surface-2); font-weight: 400; padding: 8px 10px; }
.option:hover { background: var(--surface-1); }
.option[aria-pressed="true"] { border-color: var(--blue); background: var(--surface-1); box-shadow: inset 3px 0 0 var(--blue); }
.option .n { font-weight: 700; color: var(--blue); min-width: 1.4em; }
.option .rec { margin-left: auto; }
.rectext { font-size: 13px; color: var(--muted); margin: 4px 0 8px; }
textarea { width: 100%; min-height: 56px; font: 13px/1.5 var(--font-text); padding: 8px; border: 1px solid var(--surface-2); border-radius: 4px; resize: vertical; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 8px; }
.confirm { margin-top: 8px; padding: 10px; border-radius: 4px; background: var(--surface-1); font-size: 14px; }
.confirm pre { white-space: pre-wrap; font: 13px var(--font-mono); margin: 6px 0; }
.flash { background: #eef6e4; border-left: 4px solid var(--ok); padding: 6px 10px; border-radius: 4px; margin-bottom: 10px; font-size: 13px; }
.details { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 12px; color: var(--muted); }
.detail.bad { color: var(--navy); font-weight: 700; }
.gscroll { overflow-x: auto; padding: 4px 0; }
.gnode { cursor: pointer; outline: none; }
.gnode .gbox { fill: #fff; stroke: var(--surface-2); stroke-width: 1.5; }
.gnode:hover .gbox, .gnode:focus-visible .gbox { stroke: var(--sky); stroke-width: 2.5; }
.gnode.selected .gbox { stroke: var(--blue); stroke-width: 3; }
.gnode.dim { opacity: .35; }
.gref { font: 700 12px var(--font-mono); fill: var(--blue); }
.gtitle { font: 11px var(--font-mono); fill: var(--text); }
.gdecision { fill: var(--accent); }
.edge { fill: none; stroke: var(--muted); stroke-width: 1.4; }
.edge.lit { stroke: var(--blue); stroke-width: 2.6; }
.edge.dim { opacity: .25; }
.edge.cycle { stroke: var(--accent); stroke-dasharray: 5 3; }
.arrowhead { fill: var(--muted); }
.ginfo { margin-top: 6px; font-size: 13px; }
details summary { cursor: pointer; font-size: 13px; color: var(--muted); margin-top: 8px; }
.fix { margin-top: 4px; }
.small-btn { padding: 3px 10px; font-size: 12px; }
.check { display: flex; gap: 8px; align-items: center; font-size: 13px; margin: 6px 0; cursor: pointer; }
.error { color: var(--navy); background: #fdf5dc; border-left: 4px solid var(--warn); padding: 6px 10px; border-radius: 4px; margin-top: 8px; font-size: 14px; }
.answer { margin-top: 6px; font-size: 14px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th { text-align: left; font-size: 12px; color: var(--muted); font-weight: 600; padding: 4px 6px; border-bottom: 1px solid var(--border); }
td { padding: 7px 6px; border-bottom: 1px solid var(--border); vertical-align: top; overflow-wrap: anywhere; }
tr:last-child td { border-bottom: none; }
.lease { width: 110px; height: 8px; border-radius: 800px; background: var(--surface-1); overflow: hidden; margin-top: 4px; }
.lease > i { display: block; height: 100%; background: var(--ok); }
.lease.low > i { background: var(--warn); }
.small { font-size: 12.5px; color: var(--muted); }
.bar { display: flex; height: 14px; border-radius: 800px; overflow: hidden; background: var(--surface-1); min-width: 60px; }
.bar > i { display: block; height: 100%; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 12.5px; color: var(--muted); margin: 8px 0 4px; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }
.scope-row { display: grid; grid-template-columns: minmax(90px, 160px) 1fr 34px; gap: 10px; align-items: center; padding: 3px 0; font-size: 14px; }
.scope-row .n { text-align: right; color: var(--muted); font-size: 13px; }
.mr { display: grid; grid-template-columns: auto 1fr; gap: 2px 12px; padding: 8px 0; border-bottom: 1px solid var(--border); }
.mr:last-child { border-bottom: none; }
.mr .t { overflow-wrap: anywhere; }
.mr > .pill { align-self: start; justify-self: start; }
.chart { display: flex; align-items: flex-end; gap: 4px; height: 90px; padding-top: 6px; }
.chart .col { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: flex-end; height: 100%; min-width: 0; }
.chart .col i { display: block; width: 100%; max-width: 34px; background: var(--blue); border-radius: 4px 4px 0 0; min-height: 2px; }
.chart.hours .col i { background: var(--sky); max-width: 14px; }
.chart .col span { font-size: 11px; color: var(--muted); margin-top: 3px; white-space: nowrap; }
.chart .col b { font-size: 11px; color: var(--navy); font-weight: 600; }
ul.plain { list-style: none; padding: 0; margin: 0; }
ul.plain li { padding: 4px 0; }
.finding { border-left: 4px solid var(--warn); padding: 4px 10px; margin: 4px 0; font-size: 14px; }
.finding.info { border-left-color: var(--surface-2); color: var(--muted); }
.warnings { grid-column: 1 / -1; }
.loading { padding: 40px 24px; color: var(--muted); }
`;

const SCRIPT = String.raw`
"use strict";
const ROLE_NAMES = { ready: "Ready", waiting: "Waiting", in_progress: "In progress", blocked: "Blocked", none: "No status" };
const ROLES = ["in_progress", "blocked", "waiting", "ready", "none"];
let state = null;
let loading = false;
let flash = null;
const drafts = new Map();

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style") el.setAttribute("style", v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
function safeUrl(u) { return /^https?:\/\//i.test(String(u || "")) ? String(u) : null; }
function link(url, text, cls) { const u = safeUrl(url); return u ? h("a", { href: u, target: "_blank", rel: "noopener noreferrer", class: cls }, text) : h("span", { class: cls }, text); }
function ago(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!isFinite(ms)) return "";
  const m = Math.round(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return m + " min ago";
  const hr = Math.round(m / 60);
  if (hr < 48) return hr + " h ago";
  return Math.round(hr / 24) + " days ago";
}
function left(ms) {
  if (ms < 0) return "expired " + ago(new Date(Date.now() + ms).toISOString());
  const hr = ms / 3600000;
  return hr < 1 ? Math.max(1, Math.round(ms / 60000)) + " min left" : Math.round(hr) + " h left";
}
function pill(role) { return h("span", { class: "pill " + (role || "none") }, ROLE_NAMES[role || "none"]); }
function issueRef(i) { return link(i.url, i.ref || "#" + i.iid, "mono"); }
function refOfAction(a) { return a.project === state.home ? "#" + a.iid : a.project + "#" + a.iid; }

async function load(force) {
  if (loading) return;
  loading = true;
  const btn = document.getElementById("refresh");
  if (btn) btn.disabled = true;
  try {
    const res = await fetch("api/state" + (force ? "?force=1" : ""), { cache: "no-store" });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || res.statusText);
    state = body;
    render();
  } catch (e) {
    renderError(e.message || String(e));
  } finally {
    loading = false;
    const b = document.getElementById("refresh");
    if (b) b.disabled = false;
  }
}

function renderError(message) {
  const root = document.getElementById("app");
  root.replaceChildren(header(state), h("main", {}, h("section", { class: "wide" }, h("h2", {}, "The board could not be loaded"), h("div", { class: "error" }, message),
    h("p", {}, "Check that glab is installed and logged in to the board's GitLab host (glab auth status), and that docs/agents/board.md is readable."))));
}

function header(s) {
  let symbol = null;
  if (SYMBOL) {
    symbol = h("span", { "aria-hidden": "true" });
    symbol.innerHTML = SYMBOL; // the theme's own constant SVG, never data
  }
  return h("header", {},
    h("div", { class: "brand" }, symbol, h("div", {},
      h("div", { class: "kicker" }, "GitLab agent board"),
      h("h1", {}, s ? s.project : "Loading the board\u2026"))),
    h("div", { class: "meta" },
      s ? h("span", {}, s.host) : null,
      s && s.projects.length > 1 ? h("span", { title: s.projects.join("\n") }, s.projects.length + " projects") : null,
      s ? h("span", { title: s.timings ? s.timings.steps.map((t) => t.name + ": " + (t.ms / 1000).toFixed(1) + " s, " + t.calls + " calls").join("\n") : "" },
        "updated " + ago(s.checkedAt) + (s.timings ? " in " + (s.timings.ms / 1000).toFixed(1) + " s (" + s.timings.calls + " GitLab calls)" : "")) : null,
      s ? h("span", {}, "lease " + s.leaseHours + " h") : null,
      s && s.me ? h("span", {}, "you are @" + s.me) : null,
      s ? link(s.boardUrl, "Open the board in GitLab \u203A") : null,
      s && s.me ? h("button", { type: "button", "aria-pressed": mineOnly ? "true" : "false", title: "Only what concerns @" + s.me + ": issues assigned to you, your agents' claims, merge requests you wrote or review", onclick: toggleMine }, mineOnly ? "Mine only \u2713" : "Mine only") : null,
      h("button", { id: "refresh", type: "button", onclick: () => load(true) }, "Refresh")));
}

function stat(value, label, hot) { return h("div", { class: "stat" + (hot ? " hot" : "") }, h("b", {}, value), h("span", {}, label)); }

let mineOnly = null;
function mineKey() { return "gitlab-agent-board:mine:" + (state ? state.project : ""); }
function loadMine() { try { return localStorage.getItem(mineKey()) === "1"; } catch { return false; } }
function toggleMine() {
  mineOnly = !mineOnly;
  try { localStorage.setItem(mineKey(), mineOnly ? "1" : "0"); } catch { /* storage may be unavailable */ }
  render();
}

// The board narrowed to what concerns the current user; status and throughput stay for the whole board.
function mineView(s) {
  const decisions = s.decisions.filter((d) => d.mine);
  const claims = s.claims.filter((c) => c.mine);
  const mergeRequests = s.mergeRequests.filter((m) => m.mine);
  const findings = s.findings.filter((f) => f.mine);
  const problems = findings.filter((f) => f.level === "problem").length;
  return { ...s, decisions, claims, mergeRequests, findings, orphanLabels: s.orphanLabels.filter((o) => o.mine),
    counts: { ...s.counts, decisions: decisions.filter((d) => !d.answer).length, claims: claims.length, expiredClaims: claims.filter((c) => c.expired).length,
      mergeRequests: mergeRequests.length, problems, info: findings.length - problems } };
}

function render() {
  if (mineOnly === null) mineOnly = loadMine();
  const s = mineOnly && state.me ? mineView(state) : state;
  const root = document.getElementById("app");
  const stats = h("div", { class: "stats", role: "list" },
    stat(s.counts.decisions, "waiting on you", s.counts.decisions > 0),
    stat(s.counts.open, "open issues"),
    stat(s.counts.byStatus.in_progress || 0, "in progress"),
    stat(s.counts.claims, "agent claims"),
    stat(s.counts.mergeRequests, "merge requests"),
    stat(s.counts.closed24h + " / " + s.counts.closed7d, "closed 24 h / 7 d"),
    stat(s.counts.problems, "board problems"));
  root.replaceChildren(header(s), stats, h("main", {},
    decisionsSection(s), graphSection(s), mergeRequestsSection(s), claimsSection(s), statusSection(s), throughputSection(s), findingsSection(s),
    s.warnings.length ? h("section", { class: "warnings" }, h("h2", {}, "Warnings"), h("ul", { class: "plain" }, s.warnings.map((w) => h("li", { class: "chev" }, w)))) : null));
}

function decisionsSection(s) {
  const open = s.decisions.filter((d) => !d.answer);
  return h("section", { class: "wide", "aria-labelledby": "dec-h" },
    h("h2", { id: "dec-h" }, "Waiting on you", h("small", {}, open.length + " open \u00B7 label " + s.decisionLabel)),
    flash ? h("div", { class: "flash", role: "status" }, flash) : null,
    s.decisions.length ? s.decisions.map(decisionCard) : h("p", { class: "empty" }, "No decision is waiting."));
}

function decisionCard(d) {
  const q = d.question;
  const top = h("div", { class: "top" }, issueRef(d), d.status ? pill(d.status) : null,
    d.claimedBy ? h("span", { class: "mono" }, d.claimedBy) : null,
    d.assignees.length ? h("span", {}, "assigned to " + d.assignees.map((a) => "@" + a).join(", ")) : null,
    q ? h("span", {}, "asked by @" + q.askedBy + " " + ago(q.askedAt)) : null);
  const title = h("div", {}, link(d.url, d.title));
  if (!q) return h("div", { class: "decision" }, top, title, h("p", { class: "empty" }, "No \u2018Decision needed:\u2019 comment found on this issue: open it in GitLab to see the question."));
  if (d.answer) {
    const a = d.answer;
    return h("div", { class: "decision answered" }, top, title, h("div", { class: "q" }, q.text),
      h("div", { class: "answer" }, h("span", { class: "pill ok" }, "Answered"), " by @" + a.by + " " + ago(a.at) + ": ",
        h("b", {}, a.choice ? a.choice + ". " : ""), a.text),
      h("div", { class: "small" }, "Waiting for the agent to continue and remove the label."));
  }
  const draft = drafts.get(d.key) || { choice: null, note: "", confirming: false, error: "", posting: false, notify: true };
  drafts.set(d.key, draft);
  const card = h("div", { class: "decision" });
  const rerender = () => card.replaceWith(decisionCard(d));
  const options = q.options.length ? h("div", { class: "options", role: "group", "aria-label": "Options" }, q.options.map((o) =>
    h("button", { type: "button", class: "option", "aria-pressed": draft.choice === o.n ? "true" : "false",
      onclick: () => { draft.choice = draft.choice === o.n ? null : o.n; draft.confirming = false; rerender(); } },
      h("span", { class: "n" }, o.n + "."), h("span", {}, o.text),
      q.recommendation && q.recommendation.n === o.n ? h("span", { class: "pill ok rec" }, "Recommended") : null))) : null;
  const note = h("textarea", { "aria-label": q.options.length ? "Note (optional)" : "Your answer", placeholder: q.options.length ? "Note (optional)" : "Your answer" });
  note.value = draft.note;
  note.addEventListener("input", () => { draft.note = note.value; });
  const preview = () => {
    const opt = q.options.find((o) => o.n === draft.choice);
    const first = opt ? "Decision: " + opt.n + ". " + opt.text : "Decision: " + draft.note.trim();
    return opt && draft.note.trim() ? first + "\n\n" + draft.note.trim() : first;
  };
  const canPost = () => draft.choice !== null || draft.note.trim().length > 0;
  const actions = h("div", { class: "actions" },
    h("button", { type: "button", onclick: () => { draft.note = note.value; if (!canPost()) { draft.error = q.options.length ? "Choose an option or write an answer." : "Write an answer."; rerender(); return; } draft.error = ""; draft.confirming = true; rerender(); } }, "Answer\u2026"));
  const confirm = draft.confirming ? h("div", { class: "confirm", role: "alertdialog", "aria-label": "Confirm the answer" },
    h("div", {}, "Post this comment on " + d.ref + (state.me ? " as @" + state.me : "") + "?"),
    h("pre", {}, preview()),
    state.canNotifyAgent ? h("label", { class: "check" },
      (() => { const box = h("input", { type: "checkbox" }); box.checked = draft.notify; box.addEventListener("change", () => { draft.notify = box.checked; }); return box; })(),
      " Tell the agent in this Copilot session, so it can go on now") : null,
    h("div", { class: "actions" },
      h("button", { type: "button", disabled: draft.posting, onclick: () => post(d, draft, rerender) }, draft.posting ? "Posting\u2026" : "Post the answer"),
      h("button", { type: "button", class: "ghost", onclick: () => { draft.confirming = false; rerender(); } }, "Cancel"))) : null;
  card.append(...[top, title, h("div", { class: "q" }, q.text), q.detail ? h("p", { class: "detail" }, q.detail) : null, options,
    q.recommendation && q.recommendation.text ? h("div", { class: "rectext" }, "Recommendation: " + (q.recommendation.n ? q.recommendation.n + ", " : "") + q.recommendation.text) : null,
    note, actions, confirm, draft.error ? h("div", { class: "error", role: "alert" }, draft.error) : null].filter(Boolean));
  return card;
}

async function post(d, draft, rerender) {
  draft.posting = true;
  rerender();
  try {
    const res = await fetch("api/answer", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ project: d.project, iid: d.iid, noteId: d.question.noteId, choice: draft.choice, note: draft.note, notifyAgent: Boolean(state.canNotifyAgent && draft.notify) }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || res.statusText);
    drafts.delete(d.key);
    flash = "Answer posted on " + d.ref + "." + (body.agentNotified ? " The agent of this session was told." : state.canNotifyAgent && draft.notify ? " The agent could not be told; tell it in the chat." : "");
    await load(true);
  } catch (e) {
    draft.posting = false;
    draft.confirming = false;
    draft.error = "Not posted: " + (e.message || e);
    rerender();
  }
}

function mergeRequestsSection(s) {
  return h("section", { "aria-labelledby": "mr-h" }, h("h2", { id: "mr-h" }, "Merge requests", h("small", {}, "related to open issues")),
    s.mergeRequests.length ? s.mergeRequests.map((m) => h("div", { class: "mr" },
      h("span", { class: "pill " + m.gate.level, title: m.gate.key }, m.gate.label),
      h("div", { class: "t" }, link(m.url, m.ref, "mono"), " ", m.title),
      h("span", {}),
      h("div", { class: "small" }, "@" + m.author + " \u00B7 updated " + ago(m.updatedAt) + " \u00B7 ", m.issues.map((i, k) => [k ? ", " : "", issueRef(i)])),
      m.details ? [h("span", {}), mrDetails(m.details)] : null))
    : h("p", { class: "empty" }, "No open merge request is related to an open issue."));
}

function mrDetails(d) {
  const parts = [];
  if (d.pipeline) {
    const failed = d.pipeline.failedJobs;
    parts.push(h("span", { class: "detail" + (d.pipeline.status === "failed" ? " bad" : "") }, link(d.pipeline.url, "pipeline " + d.pipeline.status.replaceAll("_", " ")),
      failed.length ? [": failed ", failed.map((j, k) => [k ? ", " : "", link(j.url, j.name, "mono")])] : null));
  }
  if (d.approvalsRequired || d.approvedBy.length) {
    parts.push(h("span", { class: "detail" + (d.approvalsLeft ? " bad" : "") }, d.approvalsLeft ? d.approvalsLeft + " approval" + (d.approvalsLeft > 1 ? "s" : "") + " needed" : "approved",
      d.approvedBy.length ? " (by " + d.approvedBy.map((u) => "@" + u).join(", ") + ")" : ""));
  }
  if (d.unresolvedThreads) parts.push(h("span", { class: "detail bad" }, d.unresolvedThreads + " unresolved thread" + (d.unresolvedThreads > 1 ? "s" : "")));
  if (d.reviewers.length) parts.push(h("span", { class: "detail" }, "reviewers " + d.reviewers.map((u) => "@" + u).join(", ")));
  return parts.length ? h("div", { class: "details" }, parts) : null;
}

function claimsSection(s) {
  const rows = s.claims.map((c) => h("tr", {},
    h("td", {}, h("div", { class: "mono" }, c.agent)),
    h("td", {}, issueRef(c), " ", h("span", { class: "small" }, c.title)),
    h("td", {}, pill(c.status)),
    h("td", {}, h("div", {}, left(c.leaseLeftMs)), h("div", { class: "lease" + (c.leaseFraction < 0.25 ? " low" : ""), "aria-hidden": "true" }, h("i", { style: "width:" + Math.round(c.leaseFraction * 100) + "%" })))));
  return h("section", { "aria-labelledby": "cl-h" }, h("h2", { id: "cl-h" }, "Agents and claims", h("small", {}, s.counts.expiredClaims ? s.counts.expiredClaims + " expired" : "")),
    s.claims.length ? h("table", {}, h("thead", {}, h("tr", {}, h("th", {}, "Agent"), h("th", {}, "Issue"), h("th", {}, "Status"), h("th", {}, "Lease"))), h("tbody", {}, rows))
      : h("p", { class: "empty" }, "No agent holds a claim."),
    s.orphanLabels.length ? [h("h3", {}, "Agent labels on no open issue"), h("ul", { class: "plain" }, s.orphanLabels.map((o) =>
      h("li", { class: "chev" }, h("span", { class: "mono" }, o.label), " ", h("span", { class: "small" }, o.createdAt ? "created " + ago(o.createdAt) + (o.old ? ", older than the lease" : "") : "age unknown"))))] : null);
}

function stacked(counts, total) {
  return h("div", { class: "bar", role: "img", "aria-label": ROLES.filter((r) => counts[r]).map((r) => ROLE_NAMES[r] + " " + counts[r]).join(", ") },
    ROLES.filter((r) => counts[r]).map((r) => h("i", { style: "width:" + (100 * counts[r] / total) + "%;background:var(--status-" + r + ")", title: ROLE_NAMES[r] + ": " + counts[r] })));
}

function statusSection(s) {
  const total = s.counts.open || 1;
  const legend = h("div", { class: "legend" }, ROLES.filter((r) => s.counts.byStatus[r]).map((r) => h("span", {}, h("i", { style: "background:var(--status-" + r + ")" }), ROLE_NAMES[r] + " " + s.counts.byStatus[r])));
  const scopes = Object.entries(s.scopes).map(([scope, values]) => [h("h3", {}, scope),
    Object.entries(values).sort((a, b) => sum(b[1]) - sum(a[1]) || a[0].localeCompare(b[0])).map(([value, counts]) =>
      h("div", { class: "scope-row" }, h("span", {}, value), stacked(counts, sum(counts)), h("span", { class: "n" }, sum(counts))))]);
  return h("section", { "aria-labelledby": "st-h" }, h("h2", { id: "st-h" }, "Status", h("small", {}, s.counts.open + " open issues" + (mineOnly ? " \u00B7 whole board" : ""))),
    stacked(s.counts.byStatus, total), legend, scopes);
}
function sum(c) { return Object.values(c).reduce((a, b) => a + b, 0); }

function chart(buckets, cls, label, fmt) {
  const max = Math.max(1, ...buckets.map((b) => b.count));
  return [h("div", { class: "chart " + cls, "aria-hidden": "true" }, buckets.map((b, i) => h("div", { class: "col", title: fmt(b) + ": " + b.count },
      b.count ? h("b", {}, b.count) : null, h("i", { style: "height:" + Math.max(2, Math.round(70 * b.count / max)) + "px" }),
      h("span", {}, cls === "hours" ? (i % 6 === 0 ? fmt(b) : "\u00A0") : fmt(b))))),
    h("table", { class: "sr" }, h("caption", {}, label), h("tbody", {}, buckets.map((b) => h("tr", {}, h("th", {}, fmt(b)), h("td", {}, b.count)))))];
}

function throughputSection(s) {
  const day = (b) => new Date(b.start).toLocaleDateString(undefined, { weekday: "short" });
  const hour = (b) => new Date(b.start).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return h("section", { "aria-labelledby": "tp-h" }, h("h2", { id: "tp-h" }, "Issues closed", h("small", {}, s.counts.closed7d + " in 7 days" + (mineOnly ? " \u00B7 whole board" : ""))),
    h("h3", {}, "Last 7 days"), chart(s.throughput.days, "days", "Issues closed per day", day),
    h("h3", {}, "Last 24 hours"), chart(s.throughput.hours, "hours", "Issues closed per hour", hour),
    s.throughput.recent.length ? [h("h3", {}, "Recently closed"), h("ul", { class: "plain" }, s.throughput.recent.map((c) =>
      h("li", { class: "chev" }, issueRef(c), " ", c.title, " ", h("span", { class: "small" }, ago(c.closedAt)))))] : null);
}

const SVG_NS = "http://www.w3.org/2000/svg";
function sv(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
let selectedKey = null;

function graphSection(s) {
  const g = s.graph;
  const head = h("h2", { id: "gr-h" }, "Dependencies", h("small", {}, g.nodes.length ? g.nodes.length + " issues \u00B7 " + g.edges.length + " links \u00B7 select an issue to see what blocks it" : ""));
  if (!g.nodes.length) return h("section", { class: "wide", "aria-labelledby": "gr-h" }, head, h("p", { class: "empty" }, "No open issue blocks another one."));
  const W = 240, H = 76, GX = 56, GY = 26, PAD = 8, LINES = 3;
  const perLine = Math.floor((W - 24) / 6.7); // characters of the 11 px monospace font per line
  const byKey = new Map(g.nodes.map((n) => [n.key, n]));
  const into = new Map();
  for (const e of g.edges) { if (!into.has(e.to)) into.set(e.to, []); into.get(e.to).push(e.from); }
  const lit = new Set();
  if (selectedKey && byKey.has(selectedKey)) {
    const stack = [selectedKey];
    while (stack.length) { const k = stack.pop(); if (lit.has(k)) continue; lit.add(k); for (const f of into.get(k) || []) stack.push(f); }
  }
  const x = (n) => PAD + n.column * (W + GX), y = (n) => PAD + n.row * (H + GY);
  const width = PAD * 2 + g.columns * (W + GX) - GX, height = PAD * 2 + g.rows * (H + GY);
  const svg = sv("svg", { viewBox: "0 0 " + width + " " + height, width, height, role: "group", "aria-label": "Dependency graph: blockers on the left" },
    sv("defs", {}, sv("marker", { id: "arrow", viewBox: "0 0 10 10", refX: "10", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" }, sv("path", { d: "M0,0 L10,5 L0,10 z", class: "arrowhead" }))),
    g.edges.map((e) => {
      const a = byKey.get(e.from), b = byKey.get(e.to);
      const x1 = x(a) + W, y1 = y(a) + H / 2, x2 = x(b), y2 = y(b) + H / 2;
      // A link that skips columns runs through the gap below its row, not behind the boxes in between.
      const lane = y(a) + H + GY / 2;
      const d = b.column - a.column > 1
        ? "M" + x1 + "," + y1 + " C" + (x1 + GX / 2) + "," + y1 + " " + (x1 + GX / 2) + "," + lane + " " + (x1 + GX) + "," + lane + " L" + (x2 - GX) + "," + lane + " C" + (x2 - GX / 2) + "," + lane + " " + (x2 - GX / 2) + "," + y2 + " " + x2 + "," + y2
        : x2 > x1 ? "M" + x1 + "," + y1 + " C" + (x1 + GX / 2) + "," + y1 + " " + (x2 - GX / 2) + "," + y2 + " " + x2 + "," + y2
        : "M" + (x(a) + W / 2) + "," + (y(a) + H) + " C" + (x(a) + W / 2) + "," + (y(a) + H + GY * 2) + " " + (x(b) + W / 2) + "," + (y(b) + H + GY * 2) + " " + (x(b) + W / 2) + "," + (y(b) + H);
      const on = lit.size && lit.has(e.from) && lit.has(e.to);
      return sv("path", { d, class: "edge" + (e.cycle ? " cycle" : "") + (on ? " lit" : lit.size ? " dim" : ""), "marker-end": "url(#arrow)" });
    }),
    g.nodes.map((n) => {
      const blockers = (into.get(n.key) || []).map((k) => byKey.get(k).ref);
      const label = n.ref + " " + n.title + ", " + (ROLE_NAMES[n.status || "none"]) + (n.decision ? ", waiting on a decision" : "") + (blockers.length ? ", blocked by " + blockers.join(", ") : ", blocked by nothing");
      const lines = wrap(n.title, perLine, LINES);
      return sv("g", { class: "gnode" + (n.key === selectedKey ? " selected" : "") + (lit.size && !lit.has(n.key) ? " dim" : ""), transform: "translate(" + x(n) + "," + y(n) + ")", tabindex: "0", role: "button",
          "aria-pressed": n.key === selectedKey ? "true" : "false", "aria-label": label, "data-key": n.key,
          onclick: () => selectNode(n.key), onkeydown: (ev) => graphKey(ev, n, g) },
        sv("title", {}, label),
        sv("rect", { width: W, height: H, rx: 8, class: "gbox" }),
        sv("rect", { width: 6, height: H, rx: 3, style: "fill:var(--status-" + (n.status || "none") + ")" }),
        sv("text", { x: 14, y: 19, class: "gref" }, n.ref),
        sv("text", { x: 14, y: 36, class: "gtitle" }, lines.map((line, i) => sv("tspan", { x: 14, dy: i ? 13 : 0 }, line))),
        n.decision ? sv("circle", { cx: W - 12, cy: 12, r: 5, class: "gdecision" }) : null);
    }));
  const sel = selectedKey && byKey.get(selectedKey);
  const info = sel ? h("div", { class: "ginfo", role: "status" }, link(sel.url, sel.ref, "mono"), " " + sel.title + " \u00B7 ",
      lit.size > 1 ? "blocked, directly or not, by " + [...lit].filter((k) => k !== sel.key).map((k) => byKey.get(k).ref).join(", ") : "blocked by nothing",
      " ", h("button", { type: "button", class: "ghost small-btn", onclick: () => selectNode(null) }, "Clear")) : null;
  const legend = h("div", { class: "legend" }, ["in_progress", "blocked", "waiting", "ready"].map((r) => h("span", {}, h("i", { style: "background:var(--status-" + r + ")" }), ROLE_NAMES[r])),
    h("span", {}, h("i", { style: "background:var(--accent);border-radius:50%" }), "waiting on a decision"));
  return h("section", { class: "wide", "aria-labelledby": "gr-h" }, head, legend, h("div", { class: "gscroll" }, svg), info,
    h("details", {}, h("summary", {}, "Chains of blockers (" + g.chains.length + ")"), h("ul", { class: "plain" }, g.chains.map((c) => h("li", { class: "chev mono" }, c.join(" \u2192 "))))));
}

// Words on at most max lines of width characters; the last line ends with an ellipsis when cut.
function wrap(text, width, max) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? line + " " + word : word;
    if (next.length <= width) { line = next; continue; }
    if (line) lines.push(line);
    line = word.length > width ? word.slice(0, width - 1) + "\u2026" : word;
    if (lines.length === max) break;
  }
  if (lines.length < max && line) lines.push(line);
  const cut = lines.join(" ").replace(/\u2026/g, "").length < text.replace(/\s+/g, " ").length;
  if (lines.length === max && cut) {
    const last = lines[max - 1];
    lines[max - 1] = (last.length >= width ? last.slice(0, width - 1) : last).replace(/\u2026$/, "") + "\u2026";
  }
  return lines.slice(0, max);
}

function selectNode(key) {
  selectedKey = selectedKey === key ? null : key;
  render();
  if (selectedKey) { const el = document.querySelector('.gnode[data-key="' + CSS.escape(selectedKey) + '"]'); if (el) el.focus(); }
}

function graphKey(ev, n, g) {
  const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[ev.key];
  if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); selectNode(n.key); return; }
  if (ev.key === "Escape") { selectNode(null); return; }
  if (!move) return;
  ev.preventDefault();
  const col = n.column + move[0], row = n.row + move[1];
  const target = g.nodes.filter((m) => m.column === col).sort((a, b) => Math.abs(a.row - row) - Math.abs(b.row - row))[0];
  if (target) { const el = document.querySelector('.gnode[data-key="' + CSS.escape(target.key) + '"]'); if (el) el.focus(); }
}

const FIX_LABELS = { "release-claim": "Release the claim\u2026", "delete-label": "Delete the label\u2026", "align-status": "Align the native Status\u2026" };
const fixes = new Map();
let fixFlash = null;

function fixEffect(a) {
  if (a.type === "release-claim") return "Remove the label " + a.label + " from " + refOfAction(a) + ", set the issue back to ready (waiting if an open issue blocks it) with its native Status, and comment that the claim of " + a.label.replace(/^[^:]*::/, "") + " is released. Nothing changes if the issue was updated since the board check; everything is put back if the agent comments meanwhile.";
  if (a.type === "delete-label") return "Delete the label " + a.label + " from the project. It is on no open issue and older than the lease.";
  return "Set the native Status of " + refOfAction(a) + " to " + a.native + ", the one its status label maps to.";
}

function fixControl(f) {
  const key = JSON.stringify(f.action);
  const fx = fixes.get(key) || { confirming: false, posting: false, error: "" };
  fixes.set(key, fx);
  const box = h("div", { class: "fix" });
  const rerender = () => box.replaceWith(fixControl(f));
  if (!fx.confirming) {
    box.append(h("button", { type: "button", class: "ghost small-btn", onclick: () => { fx.confirming = true; fx.error = ""; rerender(); } }, FIX_LABELS[f.action.type]));
  } else {
    box.append(h("div", { class: "confirm", role: "alertdialog", "aria-label": "Confirm the fix" },
      h("div", {}, fixEffect(f.action) + (state.me ? " As @" + state.me + "." : "")),
      h("div", { class: "actions" },
        h("button", { type: "button", disabled: fx.posting, onclick: () => applyFix(f, fx, rerender) }, fx.posting ? "Applying\u2026" : "Apply"),
        h("button", { type: "button", class: "ghost", onclick: () => { fx.confirming = false; rerender(); } }, "Cancel"))));
  }
  if (fx.error) box.append(h("div", { class: "error", role: "alert" }, fx.error));
  return box;
}

async function applyFix(f, fx, rerender) {
  fx.posting = true;
  rerender();
  try {
    const res = await fetch("api/fix", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(f.action) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || res.statusText);
    fixes.delete(JSON.stringify(f.action));
    fixFlash = body.message || "Done.";
    await load(true);
  } catch (e) {
    fx.posting = false;
    fx.confirming = false;
    fx.error = "Not applied: " + (e.message || e);
    rerender();
  }
}

function findingsSection(s) {
  const groups = new Map();
  for (const f of s.findings) { if (!groups.has(f.kind)) groups.set(f.kind, []); groups.get(f.kind).push(f); }
  return h("section", { class: "wide", "aria-labelledby": "fi-h" }, h("h2", { id: "fi-h" }, "Board check", h("small", {}, s.counts.problems + " problems, " + s.counts.info + " info")),
    fixFlash ? h("div", { class: "flash", role: "status" }, fixFlash) : null,
    groups.size ? [...groups.entries()].map(([kind, items]) => [h("h3", {}, (TITLES[kind] || kind) + " (" + items.length + ")"),
      items.map((f) => h("div", { class: "finding " + f.level }, f.ref ? [link(f.url, f.ref, "mono"), " "] : null, f.message, f.action ? fixControl(f) : null))])
    : h("p", { class: "empty" }, "No problems: claims, labels, statuses and relationships are consistent."));
}

load(false);
setInterval(() => { if (!document.hidden && !document.querySelector(".confirm")) load(false); }, 60000);
`;

/**
 * The page, with the finding titles and the theme symbol embedded.
 * @param {Record<string, string>} titles
 * @param {string} title
 */
export function pageHtml(titles, title) {
    const data = `const TITLES = ${JSON.stringify(titles).replaceAll("<", "\\u003c")};\nconst SYMBOL = ${JSON.stringify(theme.symbol).replaceAll("<", "\\u003c")};`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<div id="app"><div class="loading">Loading the board\u2026</div></div>
<script>${data}
${SCRIPT}</script>
</body>
</html>`;
}

/** @param {string} text */
function escapeHtml(text) {
    return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
