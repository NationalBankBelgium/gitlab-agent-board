import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { NAME, ROOT, SHIPPED, buildPackage } from "../dev/package.mjs";

/** @param {string} dir @returns {Promise<string[]>} */
async function files(dir, base = dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...(await files(full, base)));
        else out.push(path.relative(base, full).split(path.sep).join("/"));
    }
    return out.sort();
}

test("builds the plugin and its marketplace with only the shipped files", async (t) => {
    const out = await mkdtemp(path.join(os.tmpdir(), "gab-dist-"));
    t.after(() => rm(out, { recursive: true, force: true }));
    const built = await buildPackage(out);
    const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));

    const plugin = JSON.parse(await readFile(path.join(built.plugin, "plugin.json"), "utf8"));
    assert.equal(plugin.$schema, "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
    assert.equal(plugin.name, NAME);
    assert.equal(plugin.version, pkg.version);
    assert.equal(plugin.license, pkg.license);
    for (const key of Object.keys(plugin)) {
        assert.ok(["$schema", "name", "version", "description", "author", "homepage", "repository", "license", "keywords", "extensions"].includes(key), `plugin.json: ${key} is not an Agent Plugins 1.0 field`);
    }

    const shipped = await files(built.plugin);
    const prefix = `com.github.copilot/extensions/${NAME}/`;
    assert.ok(shipped.includes("plugin.json"));
    assert.ok(shipped.includes(`${prefix}extension.mjs`));
    for (const file of shipped.filter((f) => f !== "plugin.json")) {
        assert.ok(file.startsWith(prefix), `${file} is outside the extension folder`);
        const top = file.slice(prefix.length).split("/")[0];
        assert.ok(SHIPPED.includes(top), `${file} is not in SHIPPED`);
    }
    assert.ok(!shipped.some((f) => /\/(test|dev|types|\.github|node_modules)\//.test(`/${f}`)), "no development files are shipped");

    const market = JSON.parse(await readFile(path.join(built.marketplace, ".github", "plugin", "marketplace.json"), "utf8"));
    assert.equal(market.name, NAME);
    assert.deepEqual(market.plugins.map((/** @type {any} */ p) => [p.name, p.version, p.source]), [[NAME, pkg.version, `./plugins/${NAME}`]]);
    assert.deepEqual(await files(path.join(built.marketplace, "plugins", NAME)), shipped);
});

test("the version is the latest changelog entry, and the README lists the shipped files", async () => {
    const pkg = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
    const changelog = await readFile(path.join(ROOT, "CHANGELOG.md"), "utf8");
    assert.equal(/^## \[(\d+\.\d+\.\d+)\]/m.exec(changelog)?.[1], pkg.version, "package.json version = latest CHANGELOG entry");
    const readme = await readFile(path.join(ROOT, "README.md"), "utf8");
    const listed = /<!-- shipped-files -->\s*\n([^\r\n]*)/.exec(readme)?.[1] ?? "";
    assert.deepEqual([...listed.matchAll(/`([^`]+)`/g)].map((m) => m[1].replace(/\/$/, "")).sort(), [...SHIPPED].sort(), "README shipped-files line = SHIPPED");
});
