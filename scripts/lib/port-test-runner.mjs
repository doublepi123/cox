import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, mkdtempSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { digest, parallelism, partition } from "./port-test-inputs.mjs";

export const testEnv = {
  ...process.env,
  TZ: "UTC",
  LANG: "C.UTF-8",
  LC_ALL: "C.UTF-8",
  CI: "true",
};

function directory(root, suite) {
  return join(root, suite === "server" ? "apps/server" : "apps/web");
}

export function atomicJson(path, value) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  renameSync(tmp, path);
}

async function vp(root, suite, args, log) {
  const descriptor = openSync(log, "wx", 0o600);
  try {
    const child = spawn(
      process.execPath,
      [join(root, "node_modules/vite-plus/bin/vp"), "test", ...args],
      {
        cwd: directory(root, suite),
        env: testEnv,
        stdio: ["ignore", descriptor, descriptor],
      },
    );
    return await new Promise((resolveExit, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolveExit(code ?? 1));
    });
  } finally {
    closeSync(descriptor);
  }
}

function project(suite) {
  return suite === "server" ? [] : ["--project", suite === "web-unit" ? "unit" : "browser"];
}

export async function discover(root, suite, dir, count) {
  const output = join(dir, `${suite}.json`);
  const log = join(dir, `${suite}.log`);
  if (await vp(root, suite, ["list", "--filesOnly", ...project(suite), "--json", output], log)) {
    throw new Error(`Discovery failed: ${log}`);
  }
  const files = JSON.parse(readFileSync(output, "utf8")).map((entry) => {
    const path = relative(directory(root, suite), entry.file).replaceAll("\\", "/");
    if (!path || path.startsWith("../") || path.startsWith("-"))
      throw new Error(`Unexpected file ${path}`);
    return path;
  });
  return partition(suite, files, count);
}

export function checkReport(report, files, cwd) {
  const expected = new Set(files.map((file) => resolve(cwd, file)));
  if (!Array.isArray(report?.testResults)) return false;
  if (report.success !== true || report.numFailedTests !== 0 || report.numFailedTestSuites !== 0)
    return false;
  for (const item of report.testResults) {
    if (
      typeof item?.name !== "string" ||
      !expected.delete(resolve(cwd, item.name)) ||
      !["passed", "pending", "skipped"].includes(item.status)
    )
      return false;
  }
  return expected.size === 0 && report.testResults.length === files.length;
}

export function validReceipt(receipt, key, shard, root) {
  if (!receipt || receipt.key !== key || receipt.exit !== 0) return false;
  try {
    const report = readFileSync(receipt.report);
    return (
      digest(report) === receipt.hash &&
      digest(readFileSync(receipt.log)) === receipt.logHash &&
      checkReport(JSON.parse(report), shard.files, directory(root, shard.suite))
    );
  } catch {
    return false;
  }
}

export async function execute({ root, stateDir, input, shard, workers, run = vp }) {
  const { suite, files, id, sensitive } = shard;
  const key = digest(JSON.stringify([input, shard, workers, testEnv.LANG, testEnv.TZ, testEnv.CI]));
  const receiptPath = join(stateDir, `${id}-${key}.json`);
  let old;
  try {
    old = JSON.parse(readFileSync(receiptPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  if (validReceipt(old, key, shard, root)) {
    console.log(`[cached] ${id}`);
    return { ...old, cached: true };
  }
  const attempts = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const folder = mkdtempSync(join(stateDir, `${id}-`));
    const report = join(folder, "report.json");
    const log = join(folder, "run.log");
    const concurrency = sensitive || attempt ? 1 : parallelism(suite, workers);
    const args = [
      "run",
      ...project(suite),
      "--fileParallelism",
      `--maxWorkers=${concurrency}`,
      "--reporter=json",
      `--outputFile.json=${report}`,
      ...files.map((file) => resolve(directory(root, suite), file)),
    ];
    console.log(
      `[run] ${id} ${files.length} files, ${concurrency} workers, attempt ${attempt + 1}`,
    );
    const start = Date.now();
    const exit = await run(root, suite, args, log);
    const entry = { exit, log, report, durationMs: Date.now() - start };
    attempts.push(entry);
    let data;
    try {
      data = readFileSync(report);
      if (exit === 0 && checkReport(JSON.parse(data), files, directory(root, suite))) {
        const receipt = {
          key,
          id,
          exit,
          report,
          log,
          hash: digest(data),
          logHash: digest(readFileSync(log)),
          attempts,
        };
        atomicJson(receiptPath, receipt);
        console.log(`[pass] ${id} ${entry.durationMs}ms`);
        return receipt;
      }
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    console.error(`[failed] ${id} exit=${exit}, inspect ${report}, ${log}`);
    if (exit === 0 && data) break;
  }
  return { id, key, exit: 1, attempts };
}
