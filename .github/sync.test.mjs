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

test("branch and pull request builds cannot publish and action versions are immutable", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("workflows/sync.yml", import.meta.url), "utf8").replaceAll("\r", "");
    assert.match(source, /\n  pull_request:\n    branches: \[main\]/);
    assert.doesNotMatch(source, /pull_request_target/);
    const [check, publish] = source.split("\n  publish:\n");
    assert.doesNotMatch(check, /contents: write/);
    assert.match(check, /persist-credentials: false/);
    assert.match(publish, /if: .*github\.ref == 'refs\/heads\/main'.*github\.event_name != 'pull_request'.*needs\.check\.outputs\.changed == 'true'/);
    assert.match(publish, /git push --atomic/);
    for (const [, action] of source.matchAll(/uses: (\S+)/g))
        assert.match(action, /^actions\/[\w-]+@[0-9a-f]{40}$/);
    assert.match(readFileSync(new URL("dependabot.yml", import.meta.url), "utf8"), /package-ecosystem: github-actions/);
});

test("a release dispatch must match both the latest tag and the fetched commit", async () => {
    const { checkDispatch } = await import("./sync.mjs");
    const tag = release.tag_name, commit = "a".repeat(40);
    checkDispatch(tag, commit, "", "");
    checkDispatch(tag, commit, tag, commit);
    for (const pins of [[tag, ""], ["", commit], ["v1.1.3", commit], [tag, "b".repeat(40)]])
        assert.throws(() => checkDispatch(tag, commit, ...pins), /dispatch/);
});

test("real Git staging limits updates to the manifest and rejects changed tags or altered plugin files", async t => {
    const { execFileSync, spawnSync } = await import("node:child_process");
    const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { fileURLToPath, pathToFileURL } = await import("node:url");
    const root = mkdtempSync(join(tmpdir(), "sw-sync-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const source = join(root, "source"), plugin = join(root, "plugin");
    const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid",
        "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8" }).trim();
    const commit = dir => { git(dir, "add", "."); git(dir, "commit", "-qm", "fixture"); };
    for (const dir of [source, plugin]) {
        mkdirSync(dir);
        git(dir, "init", "-q");
    }
    mkdirSync(join(source, "streamWindows"));
    mkdirSync(join(plugin, ".github"));
    writeFileSync(join(source, "plugin-files.txt"), "index.ts\nnative.ts\n");
    writeFileSync(join(source, "README.md"), "source");
    writeFileSync(join(plugin, "README.md"), "distribution");
    for (const name of ["index.ts", "native.ts"]) writeFileSync(join(source, "streamWindows", name), "release " + name);
    commit(source);
    commit(plugin);
    const tag = release.tag_name;
    git(source, "tag", tag);
    const sha = git(source, "rev-parse", "HEAD");
    const stage = (expected = sha) => spawnSync(process.execPath, [fileURLToPath(new URL("./sync.mjs", import.meta.url))], {
        cwd: plugin, encoding: "utf8", env: { ...process.env, GIT_ALLOW_PROTOCOL: "file", GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "url." + pathToFileURL(source).href + ".insteadOf",
            GIT_CONFIG_VALUE_0: "https://github.com/FrostByte404/StreamWindows.git",
            GITHUB_OUTPUT: "", RELEASE: JSON.stringify(release), EXPECTED_TAG: tag, EXPECTED_COMMIT: expected }
    });
    assert.match(stage("b".repeat(40)).stderr, /dispatch/);
    assert.equal(git(plugin, "status", "--porcelain"), "");
    const result = stage();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(git(plugin, "diff", "--cached", "--name-only"), ".github/release.json\nindex.ts\nnative.ts");
    assert.equal(readFileSync(join(plugin, "README.md"), "utf8"), "distribution");
    assert.equal(git(plugin, "rev-parse", ":native.ts"), git(source, "rev-parse", "HEAD:streamWindows/native.ts"));
    git(plugin, "commit", "-qm", "publish");
    git(plugin, "checkout-index", "-a");
    assert.match(stage().stdout, /changed: false/);
    writeFileSync(join(plugin, "native.ts"), "user edit");
    commit(plugin);
    assert.match(stage().stderr, /no longer match/);
    git(plugin, "restore", "--staged", ".");
    writeFileSync(join(source, "README.md"), "repoint");
    commit(source);
    git(source, "tag", "-f", tag);
    assert.match(stage(git(source, "rev-parse", "HEAD")).stderr, /changed commits/);
});
