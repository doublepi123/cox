import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { availableParallelism, freemem, loadavg, release } from "node:os";
import { join } from "node:path";

export const suites = ["server", "web-unit", "web-browser"];
const isolated = new Set([
  "src/preview/ServerBrowser.test.ts",
  "src/components/ChatView.browser.test.tsx",
  "src/components/DiffPanel.browser.test.tsx",
  "src/components/files/FilePreviewPanel.browser.test.tsx",
  "src/components/Sidebar.header.touch.browser.test.tsx",
]);
const weights = JSON.parse(
  readFileSync(
    new URL("../../apps/server/src/testUtils/shardWeights.json", import.meta.url),
    "utf8",
  ),
);

export function parallelism(
  suite,
  cap,
  cpus = availableParallelism(),
  free = freemem(),
  load = loadavg()[0],
) {
  const ceiling = { server: 4, "web-unit": 6, "web-browser": 2 }[suite];
  const cpuBudget = Math.floor((cpus - load / 2) / 2);
  const memoryBudget = Math.floor(free / (2 * 1024 ** 3));
  return Math.max(1, Math.min(cap, ceiling, cpuBudget, memoryBudget));
}

export function partition(suite, files, count) {
  if (!files.length || new Set(files).size !== files.length)
    throw new Error(`Invalid inventory: ${suite}`);
  const sensitive = files.filter((file) => isolated.has(file)).sort();
  const regular = files.filter((file) => !isolated.has(file));
  const weight = (file) => (suite === "server" ? (weights[file] ?? 0.6) : 1);
  const pairs = Map.groupBy(regular, (file) => file.replace(/(\.[jt]s)x$/, "$1"));
  const groups = Array.from({ length: Math.min(count, pairs.size) }, () => ({
    load: 0,
    files: [],
  }));
  const ranked = Array.from(pairs.values(), (paths) => ({
    paths: paths.sort(),
    weight: paths.reduce((sum, path) => sum + weight(path), 0),
  }));
  for (const pair of ranked.sort(
    (a, b) => b.weight - a.weight || a.paths[0].localeCompare(b.paths[0], "en"),
  )) {
    const group = groups.reduce((best, entry) => (entry.load < best.load ? entry : best));
    group.load += pair.weight;
    group.files.push(...pair.paths);
  }
  return [
    ...sensitive.map((file) => ({ files: [file], sensitive: true })),
    ...groups.map((group) => ({ files: group.files.sort(), sensitive: false })),
  ].map((group, i) => ({
    ...group,
    suite,
    id: `${suite}-${i + 1}`,
  }));
}

export function digest(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function fingerprint(root) {
  const git = (args) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 32 * 1024 ** 2 });
  const files = git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])
    .split("\0")
    .filter(Boolean);
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify([
      root,
      git(["rev-parse", "HEAD"]),
      process.execPath,
      process.version,
      process.arch,
      process.platform,
      release(),
    ]),
  );
  for (const key of Object.keys(process.env).sort()) {
    if (/^(COX_|VITE_|VITEST_|PLAYWRIGHT_|NODE_ENV$|NODE_OPTIONS$|PATH$|HOME$)/.test(key)) {
      hash.update(JSON.stringify([key, process.env[key]]));
    }
  }
  for (const file of ["node_modules/.modules.yaml", "node_modules/.pnpm/lock.yaml"]) {
    const path = join(root, file);
    if (lstatSync(path, { throwIfNoEntry: false })) hash.update(digest(readFileSync(path)));
  }
  for (const file of [...new Set(files)].sort()) {
    if (
      /^\.omo\/evidence\/task-12-(reconnecting-(mobile|desktop)|reconnect-zh-mobile|terminal-(locked|mobile|desktop))\.png$/.test(
        file,
      )
    )
      continue;
    const path = join(root, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) throw new Error(`Unsupported input: ${file}`);
    const data = stat ? digest(readFileSync(path)) : null;
    hash.update(JSON.stringify([file, stat?.mode, data]));
  }
  return hash.digest("hex");
}
