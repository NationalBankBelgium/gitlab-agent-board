// A stand-in for the extension SDK that Copilot provides at run time, for the tests.
export class CanvasError extends Error {
    /**
     * @param {string} code
     * @param {string} message
     */
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

/** @param {any} definition */
export function createCanvas(definition) {
    const g = /** @type {any} */ (globalThis);
    g.__copilotCanvases = [...(g.__copilotCanvases ?? []), definition];
    return definition;
}

/** @param {any} options */
export async function joinSession(options) {
    const g = /** @type {any} */ (globalThis);
    g.__copilotSession = options;
    g.__copilotSent = [];
    return { log: async () => {}, send: async (/** @type {string} */ prompt) => g.__copilotSent.push(prompt) };
}
