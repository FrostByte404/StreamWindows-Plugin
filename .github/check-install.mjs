// Exercise Equicord's real clone URL matcher and metadata reader without opening Discord.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { runInNewContext } from "node:vm";

const root = process.argv[2];
const url = "https://github.com/FrostByte404/StreamWindows-Plugin";
const plugin = join(root, "src/userplugins/StreamWindows-Plugin");
const installer = join(root, "src/equicordplugins/userpluginInstaller.dev");
const read = path => readFileSync(path, "utf8");
const native = read(join(installer, "native.ts"));
const patterns = native.slice(native.indexOf("const COMMENTS ="), native.indexOf("const vencordPath ="));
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

const renderer = read(join(root, "dist/desktop/renderer.js"));
const patcher = read(join(root, "dist/desktop/patcher.js"));
const { tag } = JSON.parse(read(join(plugin, ".github/release.json")));
assert.ok(renderer.includes("UserpluginInstaller"));
assert.ok(renderer.includes("StreamWindows " + tag.slice(1)));
assert.ok(renderer.includes("vc-stream-windows-manager"));
const marker = renderer.match(/SW_RENDERER_(\d+_RELEASE)/)?.[1];
assert.ok(marker && patcher.includes("SW_NATIVE_" + marker));
assert.ok(patcher.includes("StreamWindows"));
console.log("Verified Equicord dev renderer and native helper for", tag);
