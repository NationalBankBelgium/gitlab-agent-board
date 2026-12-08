// Questions and answers in issue comments, in the format of the skill board-agent-protocol:
//
//   [<agent ID>] Decision needed: <question>
//
//   Options:
//   1. <option>: <consequence>
//   2. <option>: <consequence>
//
//   Recommendation: 2, because <reason>.
//
// and the human's answer, in a later comment:
//
//   Decision: 2. <option>
//   <optional note>

const QUESTION = /^[ \t]*(?:\[[^\]\n]{1,200}\][ \t]*)?Decision needed:[ \t]*(.*)$/im;
const OPTION = /^[ \t]*(\d{1,2})[.)][ \t]+(.+)$/;
const RECOMMENDATION = /^[ \t]*Recommendation:[ \t]*(?:option[ \t]*)?(?:(\d{1,2})\b[.,:)]?)?[ \t]*(.*)$/im;
const ANSWER = /^[ \t]*(?:\[[^\]\n]{1,200}\][ \t]*)?Decision:[ \t]*(.+)$/im;
const ANSWER_CHOICE = /^(?:option[ \t]*)?(\d{1,2})\b[.,:)]?[ \t]*(.*)$/i;
const MAX_TEXT = 2000;

/**
 * @typedef {object} Note
 * @property {number} id
 * @property {string} body
 * @property {string} createdAt   ISO time
 * @property {string} author      username
 * @property {boolean} [system]
 */

/**
 * @typedef {object} Question
 * @property {number} noteId
 * @property {string} askedBy
 * @property {string} askedAt
 * @property {string} text
 * @property {string} detail                       the lines between the question and the options
 * @property {{n: number, text: string}[]} options
 * @property {{n: number | null, text: string} | null} recommendation
 */

/**
 * @typedef {object} Answer
 * @property {number} noteId
 * @property {string} by
 * @property {string} at
 * @property {number | null} choice
 * @property {string} text
 */

/**
 * Parse one comment as a question, or return null.
 * @param {Note} note
 * @returns {Question | null}
 */
export function parseQuestion(note) {
    const body = String(note.body || "").slice(0, 20000);
    const match = QUESTION.exec(body);
    if (!match) return null;
    const after = body.slice(match.index + match[0].length).split(/\r?\n/);
    /** @type {{n: number, text: string}[]} */
    const options = [];
    const detail = [];
    let inOptions = false;
    for (const line of after) {
        if (/^[ \t]*Recommendation:/i.test(line)) break;
        if (/^[ \t]*Options:[ \t]*$/i.test(line)) {
            inOptions = true;
            continue;
        }
        const option = OPTION.exec(line);
        if (option && (inOptions || options.length)) {
            options.push({ n: Number(option[1]), text: clip(option[2].trim()) });
        } else if (!inOptions && line.trim()) {
            detail.push(line.trim());
        }
    }
    const rec = RECOMMENDATION.exec(body);
    return {
        noteId: note.id,
        askedBy: note.author,
        askedAt: note.createdAt,
        text: clip(match[1].trim()) || "(no question text)",
        detail: clip(detail.join("\n")),
        options,
        recommendation: rec ? { n: rec[1] ? Number(rec[1]) : null, text: clip(rec[2].trim()) } : null,
    };
}

/**
 * Parse one comment as an answer, or return null.
 * @param {Note} note
 * @returns {Answer | null}
 */
export function parseAnswer(note) {
    const body = String(note.body || "").slice(0, 20000);
    const match = ANSWER.exec(body);
    if (!match) return null;
    const value = match[1].trim();
    const choice = ANSWER_CHOICE.exec(value);
    return {
        noteId: note.id,
        by: note.author,
        at: note.createdAt,
        choice: choice ? Number(choice[1]) : null,
        text: clip(choice ? choice[2].trim() || value : value),
    };
}

/**
 * The open question of an issue: the latest "Decision needed" comment, with the first answer
 * given after it (if any).
 * @param {Note[]} notes
 * @returns {{question: Question, answer: Answer | null} | null}
 */
export function latestDecision(notes) {
    const sorted = notes.filter((n) => !n.system).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id - b.id);
    let question = null;
    let index = -1;
    sorted.forEach((note, i) => {
        const parsed = parseQuestion(note);
        if (parsed) {
            question = parsed;
            index = i;
        }
    });
    if (!question) return null;
    for (const note of sorted.slice(index + 1)) {
        const answer = parseAnswer(note);
        if (answer) return { question, answer };
    }
    return { question, answer: null };
}

/**
 * The comment the canvas posts for the human's answer.
 * @param {Question} question
 * @param {{choice?: number | null, note?: string}} input
 * @returns {string}
 */
export function answerBody(question, input) {
    const note = String(input.note || "").trim().slice(0, MAX_TEXT);
    let first;
    if (input.choice != null) {
        const option = question.options.find((o) => o.n === input.choice);
        if (!option) throw new RangeError(`option ${input.choice} does not exist`);
        first = `Decision: ${option.n}. ${option.text}`;
    } else {
        if (!note) throw new RangeError("choose an option or write an answer");
        return `Decision: ${note}\n\n_Answered from the gitlab-agent-board canvas._`;
    }
    return `${first}${note ? `\n\n${note}` : ""}\n\n_Answered from the gitlab-agent-board canvas._`;
}

/** @param {string} text */
function clip(text) {
    return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}
