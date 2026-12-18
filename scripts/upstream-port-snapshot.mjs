#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const OID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function parse(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (!token.startsWith("--")) throw new Error(`unexpected argument ${token}`);
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("--"))
      throw new Error(`missing value for ${token}`);
    options[token.slice(2)] = value;
    index += 1;
  }
  return { command, options };
}

function runGit(repo, args, options = {}) {
  const result = spawnSync("git", args, {
    cwd: repo,
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: "0",
      GIT_TERMINAL_PROMPT: "0",
      ...options.env,
    },
    input: options.input,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${result.status}): ${result.stderr.trim()}`);
  }
  return result.stdout;
}

function repoPath(value) {
  if (!value) throw new Error("--repo is required");
  return resolve(value);
}

function resolveCommit(repo, ref, name) {
  if (!valueText(ref)) throw new Error(`--${name} is required`);
  if (!OID.test(ref)) throw new Error(`--${name} must be a full lowercase Git object ID`);
  return runGit(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).trim();
}

function valueText(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function snapshotTree(repo, base) {
  const head = runGit(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).trim();
  if (head !== base) throw new Error(`worktree HEAD ${head} does not equal fixed base ${base}`);
  const temporary = mkdtempSync(join(tmpdir(), "cox-port-snapshot-"));
  const indexFile = join(temporary, "index");
  const env = { GIT_INDEX_FILE: indexFile };
  try {
    runGit(repo, ["read-tree", base], { env });
    runGit(repo, ["add", "-A", "--", "."], { env });
    const tree = runGit(repo, ["write-tree"], { env }).trim();
    if (!OID.test(tree)) throw new Error(`git write-tree returned invalid tree ${tree}`);
    const after = runGit(repo, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).trim();
    if (after !== base) throw new Error(`worktree HEAD changed during snapshot (${after})`);
    return tree;
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function paths(repo, args) {
  return runGit(repo, args).split("\0").filter(Boolean);
}

function snapshot(repo, options) {
  const base = resolveCommit(repo, options.base, "base");
  const baseTree = runGit(repo, ["rev-parse", "--verify", "--quiet", `${base}^{tree}`]).trim();
  const tree = snapshotTree(repo, base);
  const changedFiles = paths(repo, [
    "diff-tree",
    "--no-commit-id",
    "--name-only",
    "-r",
    "-z",
    baseTree,
    tree,
  ]);
  const untrackedFiles = paths(repo, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return {
    ok: true,
    mode: "snapshot",
    repo,
    base,
    head: base,
    baseTree,
    tree,
    fingerprint: tree,
    changedFiles,
    untrackedFiles,
  };
}

function verifyWorktree(repo, options) {
  const base = resolveCommit(repo, options.base, "base");
  const tree = resolveTree(repo, options.tree);
  const actual = snapshotTree(repo, base);
  if (actual !== tree) {
    throw new Error(`worktree tree ${actual} does not match approved tree ${tree}`);
  }
  return { ok: true, mode: "verify-worktree", repo, base, tree, fingerprint: tree };
}

function resolveTree(repo, value) {
  if (!valueText(value)) throw new Error("--tree is required");
  if (!OID.test(value)) throw new Error("--tree must be a full lowercase Git object ID");
  const resolved = runGit(repo, ["rev-parse", "--verify", "--quiet", `${value}^{tree}`]).trim();
  if (resolved !== value) throw new Error(`--tree ${value} is not a tree object`);
  return resolved;
}

function verifyCommit(repo, options) {
  const base = resolveCommit(repo, options.base, "base");
  const tree = resolveTree(repo, options.tree);
  const commit = resolveCommit(repo, options.commit, "commit");
  const actualTree = runGit(repo, ["rev-parse", "--verify", "--quiet", `${commit}^{tree}`]).trim();
  if (actualTree !== tree) {
    throw new Error(`commit ${commit} tree ${actualTree} does not match approved tree ${tree}`);
  }
  const ancestor = spawnSync("git", ["merge-base", "--is-ancestor", base, commit], {
    cwd: repo,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8",
  });
  if (ancestor.error) throw ancestor.error;
  if (ancestor.status !== 0) {
    throw new Error(`commit ${commit} does not descend from approved base ${base}`);
  }
  return { ok: true, mode: "verify-commit", repo, base, tree, commit, fingerprint: tree };
}

function readManifest(repo, commit, path) {
  const parsed = JSON.parse(runGit(repo, ["show", `${commit}:${path}`]));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path} at ${commit} is not a JSON object`);
  }
  return parsed;
}

function withoutVersion(manifest) {
  const copy = { ...manifest };
  delete copy.version;
  return copy;
}

function sameJson(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((item, index) => sameJson(item, right[index]))
    );
  }
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => Object.hasOwn(right, key) && sameJson(left[key], right[key]))
  );
}

function treeEntry(repo, commit, path) {
  const entries = runGit(repo, ["ls-tree", "-z", commit, "--", path]).split("\0").filter(Boolean);
  if (entries.length !== 1) throw new Error(`${path} at ${commit} must exist exactly once`);
  const match = /^(\d{6}) (blob|tree|commit) ([0-9a-f]+)\t([\s\S]+)$/.exec(entries[0]);
  if (!match || match[4] !== path)
    throw new Error(`${path} at ${commit} has unexpected tree entry`);
  return { mode: match[1], type: match[2], oid: match[3] };
}

function verifyVersionCommit(repo, options) {
  const parent = resolveCommit(repo, options.parent, "parent");
  const commit = resolveCommit(repo, options.commit, "commit");
  const version = options.version;
  if (!valueText(version) || !VERSION.test(version)) throw new Error("--version must be a semver");
  let files = [];
  if (commit !== parent) {
    const parentLine = runGit(repo, ["rev-list", "--parents", "-n", "1", commit])
      .trim()
      .split(/\s+/);
    if (parentLine.length !== 2 || parentLine[1] !== parent) {
      throw new Error(`version commit ${commit} must have exactly one parent ${parent}`);
    }
    files = paths(repo, ["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", parent, commit]);
    const allowed = ["apps/server/package.json", "package.json"];
    if (files.length !== allowed.length || allowed.some((path) => !files.includes(path))) {
      throw new Error(
        `version commit must only change ${allowed.join(", ")}; got ${files.join(", ")}`,
      );
    }
  }
  for (const path of ["package.json", "apps/server/package.json"]) {
    const parentEntry = treeEntry(repo, parent, path);
    const commitEntry = treeEntry(repo, commit, path);
    if (parentEntry.mode !== "100644" || commitEntry.mode !== "100644") {
      throw new Error(`${path} must stay a regular non-executable file (100644)`);
    }
    const parentManifest = readManifest(repo, parent, path);
    const commitManifest = readManifest(repo, commit, path);
    if (commitManifest.version !== version) {
      throw new Error(
        `${path} at ${commit} has version ${commitManifest.version}, expected ${version}`,
      );
    }
    if (!sameJson(withoutVersion(parentManifest), withoutVersion(commitManifest))) {
      throw new Error(`${path} changes more than top-level version`);
    }
  }
  return { ok: true, mode: "verify-version-commit", repo, parent, commit, version, files };
}

function main() {
  const { command, options } = parse(process.argv.slice(2));
  const repo = repoPath(options.repo);
  if (command === "snapshot") return snapshot(repo, options);
  if (command === "verify-worktree") return verifyWorktree(repo, options);
  if (command === "verify-commit") return verifyCommit(repo, options);
  if (command === "verify-version-commit") return verifyVersionCommit(repo, options);
  throw new Error(`unknown command ${command ?? ""}`);
}

try {
  process.stdout.write(`${JSON.stringify(main(), null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
