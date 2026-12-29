// Build the distribution from a stable release tag. Do not run code from
// the source repository or copy its workflows, installers or build scripts.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const source = "https://github.com/FrostByte404/StreamWindows.git";
const stateFile = ".github/release.json";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

function version(tag) {
    if (typeof tag !== "string" || !/^v(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/.test(tag))
        throw Error("Expected a stable vMAJOR.MINOR.PATCH tag");
    return tag.slice(1).split(".").map(Number);
}

export function checkRelease(release, previous) {
    const next = version(release.tag_name);
    if (release.draft !== false || release.prerelease !== false || !release.published_at)
        throw Error("Only published stable releases can be synchronized");
    if (!previous) return;
    const before = version(previous.tag);
    const difference = next.map((n, i) => n - before[i]).find(n => n !== 0);
    if (difference < 0) throw Error("Refusing to downgrade the plugin");
}

export function validateManifest(manifest) {
    const files = manifest.trim().split(/\r?\n/);
    if (files.some(file => !/^[A-Za-z][A-Za-z0-9_-]*\.(?:tsx?|css)$/.test(file)) ||
        new Set(files.map(file => file.toLowerCase())).size !== files.length ||
        !files.includes("index.ts") || !files.includes("native.ts"))
        throw Error("Invalid plugin manifest");
    return files.sort();
}

export function checkDispatch(tag, commit, expectedTag, expectedCommit) {
    if ((expectedTag || expectedCommit) && (tag !== expectedTag || commit !== expectedCommit))
        throw Error("Release dispatch does not match the current stable tag and commit");
}

function stage(release) {
    const previous = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : null;
    checkRelease(release, previous);
    const tag = release.tag_name;
    git("fetch", "--no-tags", "--depth=1", source, "refs/tags/" + tag);
    const commit = git("rev-parse", "FETCH_HEAD^{commit}");
    checkDispatch(tag, commit, process.env.EXPECTED_TAG, process.env.EXPECTED_COMMIT);
    if (previous?.tag === tag && previous.commit !== commit)
        throw Error("The existing release tag changed commits");
    const files = validateManifest(git("show", commit + ":plugin-files.txt"));
    const tree = git("rev-parse", commit + ":streamWindows");
    const entries = git("ls-tree", tree).split("\n").map(line => {
        const match = /^100644 blob ([0-9a-f]{40})\t(.+)$/.exec(line);
        if (!match) throw Error("Unexpected source tree entry");
        return { oid: match[1], name: match[2] };
    });
    if (entries.map(e => e.name).sort().join("\n") !== files.join("\n"))
        throw Error("Source tree differs from release manifest");
    const old = git("ls-files", "--", "*.ts", "*.tsx", "*.css").split("\n").filter(Boolean);
    if (old.length) validateManifest(old.join("\n"));
    // Stage exact Git blobs. A release can only replace root plugin modules.
    for (const name of old) if (!files.includes(name)) git("update-index", "--force-remove", "--", name);
    for (const { oid, name } of entries) git("update-index", "--add", "--cacheinfo", "100644", oid, name);
    const state = { tag, commit, tree };
    writeFileSync(stateFile, JSON.stringify(state, null, 2) + "\n");
    git("add", "--", stateFile);
    const changed = git("diff", "--cached", "--name-only") !== "";
    if (previous?.tag === tag && changed) throw Error("Published plugin files no longer match the release");
    const result = { tag, commit, changed, candidate: git("write-tree") };
    console.log(result);
    if (process.env.GITHUB_OUTPUT) {
        for (const [key, value] of Object.entries(result))
            appendFileSync(process.env.GITHUB_OUTPUT, key + "=" + value + "\n");
    }
}

if (resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    if (git("status", "--porcelain")) throw Error("Start from a clean checkout");
    stage(JSON.parse(process.env.RELEASE));
}
