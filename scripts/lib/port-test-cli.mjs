import { parseArgs } from "node:util";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { fingerprint, suites } from "./port-test-inputs.mjs";
import { atomicJson, discover, execute } from "./port-test-runner.mjs";

export async function runTests(root, args) {
  const { values } = parseArgs({
    args,
    options: {
      "state-dir": { type: "string" },
      suite: { type: "string", default: "all" },
      workers: { type: "string", default: "6" },
      shards: { type: "string", default: "8" },
      plan: { type: "boolean" },
    },
  });
  const selected = values.suite === "all" ? suites : [values.suite];
  const workers = Number(values.workers);
  const count = Number(values.shards);
  if (
    !isAbsolute(values["state-dir"] ?? "") ||
    !selected.every((s) => suites.includes(s)) ||
    ![workers, count].every((n) => Number.isInteger(n) && n > 0 && n <= 64)
  ) {
    throw new Error(
      "Use --state-dir <absolute path outside checkout> [--suite all|server|web-unit|web-browser] [--workers 1..64] [--shards 1..64] [--plan]",
    );
  }
  mkdirSync(values["state-dir"], { recursive: true, mode: 0o700 });
  const stateDir = realpathSync(values["state-dir"]);
  if (!relative(root, stateDir).startsWith(`..${sep}`))
    throw new Error("Keep test receipts outside the checkout");
  const folder = mkdtempSync(join(stateDir, "plan-"));
  const input = fingerprint(root);
  const shards = [];
  for (const suite of selected) shards.push(...(await discover(root, suite, folder, count)));
  atomicJson(join(folder, "manifest.json"), { input, selected, workers, shards });
  console.log(`Manifest: ${folder}/manifest.json`);
  if (values.plan) return 0;
  const results = [];
  for (const shard of shards)
    results.push(await execute({ root, stateDir, input, shard, workers }));
  const unchanged = input === fingerprint(root);
  const failed = results.filter((r) => r.exit !== 0);
  const cached = results.filter((r) => r.cached);
  const success = unchanged && !failed.length && results.length === shards.length;
  atomicJson(join(folder, "summary.json"), { input, unchanged, success, results });
  console.log(
    `${results.length} shards, ${cached.length} cached, ${failed.length} failed, unchanged=${unchanged}`,
  );
  return success ? 0 : 1;
}
