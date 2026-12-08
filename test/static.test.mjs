// Static checks of the source: what the extension may import, start and reach. They read the files and
// never run them, like a reviewer would.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SDK = "@github/copilot-sdk/extension";

async function sources() {
    const lib = (await readdir(path.join(ROOT, "lib"))).filter((f) => f.endsWith(".mjs")).map((f) => `lib/${f}`);
    const files = ["extension.mjs", ...lib];
    // Block comments hold JSDoc types such as import("node:http").Server, which load nothing at run time.
    return Promise.all(files.map(async (file) => ({ file, text: (await readFile(path.join(ROOT, file), "utf8")).replace(/\/\*[\s\S]*?\*\//g, "") })));
}

test("imports only Node built-ins, the SDK and its own files", async () => {
    for (const { file, text } of await sources()) {
        for (const [, spec] of text.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm)) {
            assert.ok(spec.startsWith("node:") || spec.startsWith("./") || spec.startsWith("../") || spec === SDK || spec === "./extension.json", `${file} imports ${spec}`);
        }
        assert.doesNotMatch(text, /\bimport\s*\(|\brequire\s*\(/, `${file}: no dynamic import or require`);
    }
});

test("starts processes only in lib/glab.mjs, only glab, without a shell", async () => {
    for (const { file, text } of await sources()) {
        if (file === "lib/glab.mjs") {
            assert.match(text, /execFile\("glab", args, \{[^}]*shell: false/);
            assert.doesNotMatch(text, /\b(exec|spawn|execSync|spawnSync|fork)\(/);
        } else {
            assert.doesNotMatch(text, /child_process|worker_threads|node:vm/, `${file} must not start processes`);
        }
        assert.doesNotMatch(text, /\beval\(|new Function\(/, `${file}: no eval`);
    }
});

test("listens on the loopback interface only and reaches no other host", async () => {
    const all = await sources();
    const server = all.find((s) => s.file === "lib/server.mjs")?.text ?? "";
    assert.match(server, /\.listen\(0, "127\.0\.0\.1"/);
    for (const { file, text } of all) {
        if (file !== "lib/server.mjs") assert.doesNotMatch(text, /\.listen\(|node:net|node:dgram|node:https?["']/, `${file} must not open sockets`);
        const hosts = [...text.matchAll(/https?:\/\/([\w.-]+)/g)].map((m) => m[1]);
        const allowed = new Set(["127.0.0.1", "www.w3.org", "gitlab.example.com"]);
        assert.deepEqual(hosts.filter((h) => !allowed.has(h)), [], `${file} names hosts`);
    }
});

test("has no runtime dependencies and no install scripts", async () => {
    const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
    assert.equal(pkg.dependencies, undefined, "nothing is installed where Copilot runs the extension");
    assert.deepEqual(Object.keys(pkg.devDependencies ?? {}).sort(), ["@types/node", "typescript"], "development tools only: the type check");
    for (const script of ["preinstall", "install", "postinstall", "prepare"]) assert.equal(pkg.scripts?.[script], undefined);
});
