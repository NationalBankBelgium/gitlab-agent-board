// Module hooks for the tests: resolve the SDK import to the stand-in in this folder.
const SDK = "@github/copilot-sdk/extension";

/**
 * @param {string} specifier
 * @param {any} context
 * @param {(specifier: string, context: any) => Promise<any>} next
 */
export async function resolve(specifier, context, next) {
    if (specifier === SDK) return { url: new URL("./copilot-sdk.mjs", import.meta.url).href, shortCircuit: true };
    return next(specifier, context);
}
