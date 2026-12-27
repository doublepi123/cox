import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fingerprint, parallelism, partition } from "./lib/port-test-inputs.mjs";
import { checkReport, execute } from "./lib/port-test-runner.mjs";

function sandbox(t) {
  const dir = mkdtempSync(join(tmpdir(), "port-shard-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("plans are deterministic, exhaustive and keep sensitive and touch files alone", () => {
  const files = [
    "src/components/ChatView.browser.test.tsx",
    "src/components/Sidebar.header.touch.browser.test.tsx",
    "a",
    "b",
    "c",
  ];
  const groups = partition("web-browser", files, 2);
  assert.deepEqual(groups, partition("web-browser", files.toReversed(), 2));
  assert.deepEqual(groups.flatMap((group) => group.files).sort(), files.toSorted());
  for (const file of files.slice(0, 2))
    assert.deepEqual(groups.find((group) => group.files.includes(file)).files, [file]);
  assert.throws(() => partition("server", ["x", "x"], 1));
  assert.throws(() => partition("server", [], 1));
  assert.equal(parallelism("web-browser", 6, 16, 10e9, 0), 2);
  assert.equal(parallelism("server", 6, 16, 1e9, 0), 1);
  assert.equal(parallelism("server", 6, 16, 16e9, 0), 4);
});

test("a ts substring filter never takes its tsx peer from another shard", () => {
  const files = ["src/foo.test.ts", "src/foo.test.tsx"];
  const split = partition("web-unit", files, 2);
  assert.equal(split.length, 1);
  assert.deepEqual(split[0].files, files);
  assert.deepEqual(partition("web-unit", [...files, "other.test.ts"], 2)[0].files, files);
  assert.deepEqual(partition("web-unit", files, 1)[0].files, files);
});

test("both tracked and untracked contents invalidate cached evidence", (t) => {
  const root = sandbox(t);
  const git = (...args) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  writeFileSync(join(root, "tracked"), "1");
  git("add", "tracked");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-qm",
    "fixture",
  );
  const original = fingerprint(root);
  writeFileSync(join(root, "extra"), "2");
  const added = fingerprint(root);
  assert.notEqual(original, added);
  writeFileSync(join(root, "extra"), "3");
  const modified = fingerprint(root);
  assert.notEqual(added, modified);
  writeFileSync(join(root, "tracked"), "4");
  assert.notEqual(modified, fingerprint(root));
});

test("a failed shard is retried without re-executing a verified peer and corrupt reports are rejected", async (t) => {
  const root = sandbox(t);
  const stateDir = join(root, "receipts");
  mkdirSync(stateDir);
  let broken = true;
  const calls = [];
  const run = async (_, suite, args, log) => {
    const file = args.at(-1);
    calls.push(file);
    const report = args.find((arg) => arg.startsWith("--outputFile.json=")).split("=")[1];
    writeFileSync(log, suite);
    writeFileSync(
      report,
      JSON.stringify({
        success: true,
        numFailedTests: 0,
        numFailedTestSuites: 0,
        testResults: [{ name: file, status: "passed" }],
      }),
    );
    return broken && file.endsWith("b") ? 1 : 0;
  };
  const shards = partition("server", ["a", "b"], 2);
  const start = (shard) => execute({ root, input: "fixed", workers: 2, shard, stateDir, run });
  const first = await start(shards[0]);
  assert.equal((await start(shards[1])).exit, 1);
  broken = false;
  calls.length = 0;
  assert.ok((await start(shards[0])).cached);
  assert.equal((await start(shards[1])).exit, 0);
  assert.deepEqual(calls, [join(root, "apps/server/b")]);
  writeFileSync(first.report, "{}");
  await start(shards[0]);
  assert.equal(calls.length, 2);
  const partial = {
    success: true,
    numFailedTests: 0,
    numFailedTestSuites: 0,
    testResults: [{ name: "a", status: "passed" }],
  };
  assert.equal(checkReport(partial, ["a", "b"], root), false);
  assert.equal(checkReport(partial, ["b"], root), false);
  assert.equal(checkReport({ ...partial, testResults: null }, ["a"], root), false);
  assert.equal(checkReport({ ...partial, testResults: [null] }, ["a"], root), false);
  assert.equal(
    checkReport({ ...partial, testResults: [{ status: "passed" }] }, ["a"], root),
    false,
  );
  const changed = await execute({
    root,
    input: "fixed",
    workers: 1,
    shard: shards[0],
    stateDir,
    run,
  });
  assert.equal(changed.exit, 0);
  assert.ok(!changed.cached);
});
