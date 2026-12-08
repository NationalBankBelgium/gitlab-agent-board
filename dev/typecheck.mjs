// Type-checks the JavaScript with TypeScript in strict mode (tsconfig.json), without a build step.
//
//   npm run typecheck
//
// TypeScript and the Node.js types are development tools only: they are installed into node_modules (not
// saved to package.json) the first time, or when the pinned versions change, and reused afterwards.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TOOLS = { typescript: "7.0.2", "@types/node": "24.19.4" };

/** @param {string} name */
function installed(name) {
    const file = path.join(ROOT, "node_modules", name, "package.json");
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).version : null;
}

const missing = Object.entries(TOOLS).filter(([name, version]) => installed(name) !== version);
if (missing.length) {
    const specs = missing.map(([name, version]) => `${name}@${version}`);
    console.log(`Installing ${specs.join(", ")} (development only, not saved)...`);
    execFileSync("npm", ["install", "--no-save", "--no-package-lock", "--no-audit", "--no-fund", "--ignore-scripts", ...specs], { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
}

const tsc = path.join(ROOT, "node_modules", "typescript", "bin", "tsc");
try {
    execFileSync(process.execPath, [tsc, "-p", path.join(ROOT, "tsconfig.json")], { cwd: ROOT, stdio: "inherit" });
} catch {
    process.exit(1);
}
