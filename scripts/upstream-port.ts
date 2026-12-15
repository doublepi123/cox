import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  describeCommits,
  ledgerSkeleton,
  listRange,
  parseSyncRecord,
  planLanes,
  preflight,
  resolveCommit,
  runGit,
  verifySyncRecord,
  type SyncRecord,
  type UpstreamCommit,
} from "./lib/upstream-port.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const defaultRecord = "docs/upstream-sync.json";

const usage = `Usage: node scripts/upstream-port.ts <command> [options]

Commands:
  status     Show the synced upstream SHA, open items and pending upstream commits.
  verify     Check that the audit ledgers cover every upstream commit through the synced SHA.
  plan       Enumerate the next range, group it into lanes, preflight each patch and
             write a ledger skeleton to a scratch directory.
  preflight  Recheck the patches of a lane file or SHA list against a Cox ref.

Options:
  --record <path>    Sync record, relative to --repo (default ${defaultRecord})
  --repo <path>      Git checkout holding Cox and the upstream remote (default this checkout)
  --base <ref>       Range start for plan (default: syncedThrough from the record)
  --head <ref>       Range end for plan and status (default: <remote>/<branch> from the record)
  --limit <n>        Plan only the oldest n commits of the range
  --cox <ref>        Cox ref for presence checks and preflight (default HEAD)
  --lane-size <n>    Maximum commits per lane (default 60)
  --out <dir>        New or empty scratch directory (default: a new directory under the system temp dir)
  --lane <file>      preflight: lane JSON written by plan
  --shas <list>      preflight: comma-separated upstream SHAs
  --no-preflight     plan: skip patch checks
`;

function readRecord(root: string, path: string): SyncRecord {
  return parseSyncRecord(NodeFS.readFileSync(NodePath.resolve(root, path), "utf8"));
}

function positiveInteger(value: string | undefined, fallback: number, name: string) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value) || Number(value) < 1)
    throw new Error(`${name} must be a positive integer.`);
  return Number(value);
}

function scratchDirectory(repo: string, requested: string | undefined): string {
  if (requested === undefined) {
    return NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cox-upstream-port-"));
  }
  const out = NodePath.resolve(requested);
  const relative = NodePath.relative(repo, out);
  if (!relative.startsWith("..") && !NodePath.isAbsolute(relative)) {
    const ignored = runGit(repo, ["check-ignore", "-q", "--no-index", relative || "."]);
    if (ignored.status !== 0) {
      throw new Error(
        `${out} is inside the checkout and not ignored by Git; choose another --out.`,
      );
    }
  }
  if (NodeFS.existsSync(out) && NodeFS.readdirSync(out).length > 0) {
    throw new Error(
      `${out} is not empty; choose a new --out so results from different runs do not mix.`,
    );
  }
  NodeFS.mkdirSync(out, { recursive: true });
  return out;
}

function writeJson(path: string, value: unknown) {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function summarize(records: ReadonlyArray<{ verdict: string }>) {
  const counts: Record<string, number> = {};
  for (const record of records) counts[record.verdict] = (counts[record.verdict] ?? 0) + 1;
  return counts;
}

export function main(argv: ReadonlyArray<string>): number {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      record: { type: "string", default: defaultRecord },
      repo: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      limit: { type: "string" },
      cox: { type: "string", default: "HEAD" },
      "lane-size": { type: "string" },
      out: { type: "string" },
      lane: { type: "string" },
      shas: { type: "string" },
      "no-preflight": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const command = positionals[0];
  if (values.help || command === undefined) {
    process.stdout.write(usage);
    return command === undefined && !values.help ? 2 : 0;
  }
  const repo = NodePath.resolve(values.repo ?? repoRoot);
  const record = readRecord(repo, values.record);
  const upstreamRef = `${record.upstream.remote}/${record.upstream.branch}`;

  if (command === "verify") {
    const report = verifySyncRecord(repo, repo, record);
    for (const round of report.rounds) {
      const counts = Object.entries(round.counts)
        .map(([key, count]) => `${key} ${count}`)
        .join(", ");
      const carried = round.carried > 0 ? `, ${round.carried} carried` : "";
      console.log(
        `${round.date}: ${round.range} in range, ${round.rows} rows${carried} (${counts})`,
      );
    }
    console.log(`open: ${report.open.length}`);
    for (const problem of report.problems) console.error(`problem: ${problem}`);
    console.log(report.ok ? `OK through ${record.syncedThrough}` : "FAILED");
    return report.ok ? 0 : 1;
  }

  if (command === "status") {
    const head = resolveCommit(repo, values.head ?? upstreamRef);
    const pending = listRange(repo, record.syncedThrough, head);
    console.log(`syncedThrough ${record.syncedThrough}`);
    console.log(`${values.head ?? upstreamRef} ${head}`);
    console.log(`pending ${pending.length}`);
    console.log(`open ${record.open.length}`);
    for (const item of record.open) {
      console.log(`  ${item.sha.slice(0, 12)} ${item.disposition} ${item.subject}`);
    }
    return 0;
  }

  if (command === "plan") {
    const base = resolveCommit(repo, values.base ?? record.syncedThrough);
    const fullHead = resolveCommit(repo, values.head ?? upstreamRef);
    const cox = resolveCommit(repo, values.cox);
    const range = listRange(repo, base, fullHead);
    const limit = positiveInteger(values.limit, range.length, "--limit");
    const shas = range.slice(0, limit);
    const head = shas.at(-1) ?? base;
    const out = scratchDirectory(repo, values.out);
    const commits = describeCommits(repo, shas, cox);
    const lanes = planLanes(commits, positiveInteger(values["lane-size"], 60, "--lane-size"));
    const crossArea = Object.fromEntries(
      commits
        .filter((commit) => commit.areas.length > 1)
        .map((commit) => [commit.sha, commit.areas]),
    );
    const checks = values["no-preflight"]
      ? []
      : preflight(repo, cox, shas, NodePath.join(out, "preflight.index"));
    const byVerdict = new Map(checks.map((check) => [check.sha, check]));
    const withChecks = (commit: UpstreamCommit) => ({
      ...commit,
      preflight: byVerdict.get(commit.sha)?.verdict,
    });
    writeJson(NodePath.join(out, "commits.json"), commits.map(withChecks));
    for (const lane of lanes) {
      writeJson(NodePath.join(out, "lanes", `${lane.name}.json`), lane.commits.map(withChecks));
    }
    writeJson(NodePath.join(out, "cross-area.json"), crossArea);
    if (!values["no-preflight"]) writeJson(NodePath.join(out, "preflight.json"), checks);
    NodeFS.writeFileSync(NodePath.join(out, "commits.tsv"), ledgerSkeleton(commits));
    const summary = {
      base,
      head,
      upstreamHead: fullHead,
      cox,
      commits: commits.length,
      remaining: range.length - shas.length,
      merges: commits.filter((commit) => commit.merge).length,
      lanes: Object.fromEntries(lanes.map((lane) => [lane.name, lane.commits.length])),
      crossArea: Object.keys(crossArea).length,
      hinted: commits.filter((commit) => commit.hints.length > 0).length,
      preflight: values["no-preflight"] ? null : summarize(checks),
      out,
    };
    writeJson(NodePath.join(out, "plan.json"), summary);
    console.log(JSON.stringify(summary, null, 2));
    return 0;
  }

  if (command === "preflight") {
    const cox = resolveCommit(repo, values.cox);
    const shas = values.lane
      ? (JSON.parse(NodeFS.readFileSync(values.lane, "utf8")) as Array<{ sha: string }>).map(
          (entry) => entry.sha,
        )
      : (values.shas ?? "").split(",").filter(Boolean);
    if (shas.length === 0) throw new Error("preflight needs --lane or --shas.");
    const resolved = shas.map((sha) => resolveCommit(repo, sha));
    const out = scratchDirectory(repo, values.out);
    const checks = preflight(repo, cox, resolved, NodePath.join(out, "preflight.index"));
    writeJson(NodePath.join(out, "preflight.json"), checks);
    console.log(JSON.stringify({ cox, checks: checks.length, ...summarize(checks), out }, null, 2));
    return 0;
  }

  process.stderr.write(`Unknown command ${JSON.stringify(command)}.\n${usage}`);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
