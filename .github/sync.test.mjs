import { test } from "node:test";
import assert from "node:assert/strict";
import { checkRelease, validateManifest } from "./sync.mjs";

const current = { tag: "v1.1.2" };
const release = { tag_name: "v1.1.2", draft: false, prerelease: false, published_at: "2026-12-17" };

test("accept a repeat run and forward patch, minor and major releases", () => {
    checkRelease(release);
    for (const tag_name of ["v1.1.2", "v1.1.10", "v1.2.0", "v2.0.0"])
        checkRelease({ ...release, tag_name }, current);
});

test("reject drafts, previews, unofficial tags and downgrades", () => {
    for (const change of [{ draft: true }, { prerelease: true }, { published_at: null },
        { tag_name: "v1.1.3-beta" }, { tag_name: "main" }, { tag_name: "v1.0.20" }])
        assert.throws(() => checkRelease({ ...release, ...change }, current));
});

test("only allow unique root plugin sources including the native helper", () => {
    const files = "index.ts\nnative.ts\nui.tsx\nstyle.css";
    assert.equal(validateManifest(files).length, 4);
    assert.throws(() => validateManifest("index.ts"));
    for (const extra of ["../old.ts", "UI.tsx", "run.cmd", ".github/other.ts", "folder/file.ts", "ui.tsx"])
        assert.throws(() => validateManifest(files + "\n" + extra));
});
