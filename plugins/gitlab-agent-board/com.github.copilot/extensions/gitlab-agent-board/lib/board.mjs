// One open board: collects from GitLab (or the demo data), keeps the state cached and refreshes it in the
// background, and posts the human's answers to decisions as GitLab comments after checking that the
// question is still open.

import { answerBody, latestDecision } from "./decision.mjs";
import { createCollector, currentDecision, refIn } from "./collect.mjs";
import { onBoard } from "./config.mjs";
import { demoConfig, demoRaw } from "./demo.mjs";
import { applyDemoFix, applyFix, parseFix } from "./fix.mjs";
import { buildState, summarize } from "./model.mjs";

const CACHE_MS = 60 * 1000;
const MAX_NOTE = 2000;

/**
 * @param {{cfg: import("./config.mjs").BoardConfig, gitlab: import("./glab.mjs").GitLabClient | null, now?: () => number}} options
 *   gitlab null means demo data.
 */
export function createBoard({ cfg, gitlab, now = Date.now }) {
    /** @type {{at: number, generation: number, state: import("./model.mjs").BoardState} | null} */
    let cache = null;
    /** @type {{generation: number, promise: Promise<import("./model.mjs").BoardState>} | null} */
    let pending = null;
    let generation = 0;
    const demo = gitlab === null;
    const demoData = demo ? demoRaw(now()) : null;
    const collector = gitlab ? createCollector(cfg, gitlab) : null;

    /**
     * The board state. Within a minute the cached state is returned; after that the cached state is still
     * returned at once while a refresh runs in the background. `force` (and the first call) waits for fresh data.
     * @param {boolean} force
     */
    async function state(force) {
        if (!force && cache && cache.generation === generation) {
            if (now() - cache.at >= CACHE_MS) refresh().catch(() => {});
            return cache.state;
        }
        return refresh();
    }

    /** @returns {Promise<import("./model.mjs").BoardState>} */
    async function refresh() {
        const gen = generation;
        if (pending && pending.generation === gen) return pending.promise;
        const promise = (async () => {
            const t = now();
            const raw = demoData ?? (await /** @type {ReturnType<typeof createCollector>} */ (collector).collect(t));
            const built = buildState(cfg, raw, t);
            if (generation === gen) cache = { at: now(), generation: gen, state: built };
            return built;
        })();
        const entry = { generation: gen, promise };
        pending = entry;
        try {
            return await promise;
        } finally {
            if (pending === entry) pending = null;
        }
    }

    function invalidate() {
        generation += 1;
        cache = null;
    }

    /**
     * Post an answer. The body comes from the page: { project, iid, noteId, choice, note }.
     * @param {any} body
     * @returns {Promise<{status: number, body: unknown}>}
     */
    async function answer(body) {
        const iid = body?.iid;
        const project = typeof body?.project === "string" ? body.project : "";
        const noteId = body?.noteId;
        const choice = body?.choice ?? null;
        const note = typeof body?.note === "string" ? body.note : "";
        if (!onBoard(cfg, project) || !Number.isInteger(iid) || iid <= 0 || !Number.isInteger(noteId) || (choice !== null && !Number.isInteger(choice)) || note.length > MAX_NOTE) {
            return { status: 400, body: { error: `project (of the board), iid and noteId are required; choice is an option number; note has at most ${MAX_NOTE} characters` } };
        }
        const ref = refIn(cfg, project, iid);
        if (demo && demoData) {
            const notes = demoData.notes[`${project}#${iid}`];
            const found = notes ? latestDecision(notes) : null;
            const check = verify(found, noteId);
            if (check) return check;
            const text = build(/** @type {NonNullable<typeof found>} */ (found).question, choice, note);
            if (typeof text !== "string") return text;
            notes.push({ id: Date.now(), author: demoData.me ?? "you", createdAt: new Date(now()).toISOString(), body: text });
            invalidate();
            const title = demoData.issues.find((i) => i.project === project && i.iid === iid)?.title ?? "";
            return { status: 200, body: { ok: true, noteId: null, project, iid, ref, title, question: /** @type {NonNullable<typeof found>} */ (found).question.text, comment: text, by: demoData.me } };
        }
        const client = /** @type {import("./glab.mjs").GitLabClient} */ (gitlab);
        const issue = await client.get(`projects/${encodeURIComponent(project)}/issues/${iid}`);
        if (issue?.state !== "opened" || !Array.isArray(issue.labels) || !issue.labels.includes(cfg.decisionLabel)) {
            invalidate();
            return { status: 409, body: { error: `${ref} no longer waits on a decision (closed, or the ${cfg.decisionLabel} label was removed). Refresh the board.` } };
        }
        const found = await currentDecision(client, project, iid);
        const check = verify(found, noteId);
        if (check) {
            invalidate();
            return check;
        }
        const text = build(/** @type {NonNullable<typeof found>} */ (found).question, choice, note);
        if (typeof text !== "string") return text;
        const posted = await client.comment(project, iid, text);
        invalidate();
        return {
            status: 200,
            body: { ok: true, noteId: posted?.id ?? null, project, iid, ref, title: String(issue.title ?? ""), question: /** @type {NonNullable<typeof found>} */ (found).question.text, comment: text, by: posted?.author?.username ?? null },
        };
    }

    /** @param {boolean} force */
    async function summary(force) {
        return summarize(await state(force));
    }

    /**
     * Answered decisions whose issue still carries the decision label: the agent has not acted on them yet.
     * @param {boolean} force
     */
    async function answers(force) {
        const s = await state(force);
        return {
            project: s.project,
            decisionLabel: s.decisionLabel,
            answered: s.decisions
                .filter((d) => d.question && d.answer)
                .map((d) => {
                    const q = /** @type {import("./decision.mjs").Question} */ (d.question);
                    const a = /** @type {import("./decision.mjs").Answer} */ (d.answer);
                    return {
                        project: d.project,
                        iid: d.iid,
                        ref: d.ref,
                        title: d.title,
                        url: d.url,
                        claimedBy: d.claimedBy,
                        question: q.text,
                        answer: { by: a.by, at: a.at, choice: a.choice, option: q.options.find((o) => o.n === a.choice)?.text ?? null, text: a.text },
                    };
                }),
            waiting: s.decisions.filter((d) => !d.answer).map((d) => d.ref),
        };
    }

    /**
     * Apply a fix for a board check finding. The body comes from the page: the finding's action.
     * @param {any} body
     * @returns {Promise<{status: number, body: unknown}>}
     */
    async function fix(body) {
        const action = parseFix(cfg, body);
        if (!action) return { status: 400, body: { error: "unknown fix: type is release-claim (iid, label), delete-label (label) or align-status (iid)" } };
        const result = demoData ? applyDemoFix(cfg, demoData, action, now()) : await applyFix(cfg, /** @type {import("./glab.mjs").GitLabClient} */ (gitlab), action, now());
        invalidate();
        return result;
    }

    return { cfg, demo, state, answer, summary, answers, fix, invalidate };
}

/**
 * @param {ReturnType<typeof latestDecision>} found
 * @param {number} noteId
 */
function verify(found, noteId) {
    if (!found) return { status: 409, body: { error: "This issue has no open question any more. Refresh the board." } };
    if (found.question.noteId !== noteId) return { status: 409, body: { error: "The question changed since the board was loaded. Refresh the board and answer again." } };
    if (found.answer) return { status: 409, body: { error: `@${found.answer.by} already answered this question. Refresh the board.` } };
    return null;
}

/**
 * @param {import("./decision.mjs").Question} question
 * @param {number | null} choice
 * @param {string} note
 * @returns {string | {status: number, body: unknown}}
 */
function build(question, choice, note) {
    try {
        return answerBody(question, { choice, note });
    } catch (error) {
        return { status: 400, body: { error: /** @type {Error} */ (error).message } };
    }
}

export { demoConfig };
