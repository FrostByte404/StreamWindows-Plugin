// Check the distribution layout and, when present, the installer's own metadata reader.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

const [, , root, client, mode] = process.argv;
assert.ok(["Vencord", "Equicord"].includes(client));
const equicord = client === "Equicord";
const url = "https://github.com/FrostByte404/StreamWindows-Plugin";
const plugin = join(root, "src/userplugins/StreamWindows-Plugin");
const read = path => readFileSync(path, "utf8");
const withInstaller = equicord || mode === "--installer";
if (withInstaller) {
    const installer = join(root, equicord ? "src/equicordplugins/userpluginInstaller.dev" : "src/userplugins/userpluginInstaller");
    const native = read(join(installer, "native.ts"));
    const patterns = native.slice(native.indexOf(equicord ? "const COMMENTS =" : "const PLUGIN_META_REGEX ="), native.indexOf("const vencordPath ="));
    const reader = native.slice(native.indexOf("async function getPluginMeta("), native.indexOf("async function cloneRepo("));
    const { getPluginMeta, match } = runInNewContext(
        stripTypeScriptTypes(patterns + reader + "\n({getPluginMeta, match: url.match(CLONE_LINK_REGEX)})"),
        { url, join, readdirSync, readFileSync }
    );
    assert.equal(match[0], url);
    assert.equal(match[3], "StreamWindows-Plugin");
    const metadata = await getPluginMeta(plugin);
    assert.equal(metadata.name, "StreamWindows");
    assert.ok(metadata.description);
    assert.equal(metadata.remote, url);
    assert.equal(metadata.usesNative, true);
    assert.equal(metadata.usesPreSend, false);
    console.log(metadata);
}

const dist = join(root, equicord ? "dist/desktop" : "dist");
const renderer = read(join(dist, "renderer.js"));
const patcher = read(join(dist, "patcher.js"));
const { tag } = JSON.parse(read(join(plugin, ".github/release.json")));
if (withInstaller) assert.ok(renderer.includes("UserpluginInstaller"));
assert.ok(renderer.includes("StreamWindows " + tag.slice(1)));
assert.ok(renderer.includes("vc-stream-windows-manager"));
const marker = renderer.match(/SW_RENDERER_(\d+_RELEASE)/)?.[1];
assert.ok(marker && patcher.includes("SW_NATIVE_" + marker));
assert.ok(patcher.includes("StreamWindows"));
console.log("Verified", client, withInstaller ? "with UserpluginInstaller" : "direct install", "and native helper for", tag);
