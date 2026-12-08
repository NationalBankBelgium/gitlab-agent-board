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
    /** @type {any} */ (globalThis).__copilotSession = options;
    return { log: async () => {} };
}
