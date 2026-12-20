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
import {
  compareCommits,
  compareVersions,
  defaultLookupIO,
  describeCommitHead,
  lookupRelease,
  lookupRemoteHead,
  newerVersions,
  parseUpstreamSources,
  readPin,
  reviewBase,
  verifyUpstreamSources,
  type LedgerUpstream,
  type LookupIO,
  type Release,
  type UpstreamSource,
  type UpstreamSources,
  type VersionUpstream,
} from "./lib/upstream-sources.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");
const defaultRecord = "docs/upstream-sync.json";
const defaultSources = "docs/upstreams.json";

const usage = `Usage: node scripts/upstream-port.ts <command> [options]

Commands:
  status     Show every upstream: T3's synced SHA, open items and pending commits, and each
             version upstream's pins against the latest published version.
  verify     Check that the T3 audit ledgers cover every upstream commit through the synced
             SHA, that each version pin in ${defaultSources} equals the value in code and that
             hand-copied upstream data still has its recorded fingerprint.
  plan       Enumerate the next range of a git-ledger upstream, group it into lanes, preflight
             each patch and write a ledger skeleton to a scratch directory.
  preflight  Recheck the patches of a lane file or SHA list against a Cox ref.

Options:
  --upstream <name>  Limit status and verify to one upstream; plan and preflight take a
                     git-ledger upstream (default t3)
  --sources <path>   Upstream list, relative to --repo (default ${defaultSources})
  --offline          status: skip registry and GitHub lookups
  --record <path>    T3 sync record, relative to --repo (default: the record named in
                     ${defaultSources}, else ${defaultRecord})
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

function readSources(root: string, path: string, required: boolean): UpstreamSources | undefined {
  const full = NodePath.resolve(root, path);
  if (!required && !NodeFS.existsSync(full)) return undefined;
  return parseUpstreamSources(NodeFS.readFileSync(full, "utf8"));
}

function githubRepo(url: string): string | undefined {
  return /^https:\/\/github\.com\/([^/]+\/[^/]+?)(?:\.git)?$/.exec(url)?.[1];
}

function verifyLedger(repo: string, record: SyncRecord): boolean {
  const report = verifySyncRecord(repo, repo, record);
  for (const round of report.rounds) {
    const counts = Object.entries(round.counts)
      .map(([key, count]) => `${key} ${count}`)
      .join(", ");
    const carried = round.carried > 0 ? `, ${round.carried} carried` : "";
    console.log(`${round.date}: ${round.range} in range, ${round.rows} rows${carried} (${counts})`);
  }
  console.log(`open: ${report.open.length}`);
  for (const problem of report.problems) console.error(`problem: ${problem}`);
  console.log(report.ok ? `OK through ${record.syncedThrough}` : "FAILED");
  return report.ok;
}

async function ledgerStatus(
  repo: string,
  entry: LedgerUpstream | undefined,
  record: SyncRecord,
  requestedHead: string | undefined,
  io: LookupIO | undefined,
): Promise<boolean> {
  const upstreamRef = requestedHead ?? `${record.upstream.remote}/${record.upstream.branch}`;
  if (entry) {
    console.log(
      `${entry.name} (git-ledger) ${entry.title}, ${entry.repo}, ${entry.license}, ${entry.commitPrefix}, last checked ${entry.lastChecked}`,
    );
  }
  console.log(`syncedThrough ${record.syncedThrough}`);
  let ok = true;
  try {
    const head = resolveCommit(repo, upstreamRef);
    console.log(`${upstreamRef} ${head}`);
    console.log(`pending ${listRange(repo, record.syncedThrough, head).length}`);
  } catch (error) {
    ok = false;
    console.log(
      `${upstreamRef} unavailable (${error instanceof Error ? error.message : String(error)}); run git fetch ${record.upstream.remote}`,
    );
  }
  const github = entry?.repo ?? githubRepo(record.upstream.url);
  if (github && io) {
    const remote = await lookupRemoteHead(github, record.upstream.branch, record.syncedThrough, io);
    if (remote.error) console.log(`github ${record.upstream.branch} unavailable (${remote.error})`);
    else {
      const ahead = remote.aheadBy === undefined ? "" : `, ${remote.aheadBy} after syncedThrough`;
      console.log(`github ${record.upstream.branch} ${remote.sha}${ahead}`);
    }
  }
  console.log(`open ${record.open.length}`);
  for (const item of record.open) {
    console.log(`  ${item.sha.slice(0, 12)} ${item.disposition} ${item.subject}`);
  }
  return ok;
}

async function versionStatus(
  repo: string,
  entry: VersionUpstream,
  sources: UpstreamSources,
  io: LookupIO | undefined,
): Promise<void> {
  const base = reviewBase(entry);
  const releases: Release[] = [];
  for (const registry of io ? entry.sources : []) releases.push(await lookupRelease(registry, io!));
  console.log(
    `${entry.name} (version) ${entry.title}, ${entry.repo}, ${entry.license}, ${entry.commitPrefix}`,
  );
  const pins = entry.pins.map((pin) => {
    const found = readPin(repo, pin);
    const drift =
      found.problem !== undefined
        ? ` (code: ${found.problem})`
        : found.value !== pin.value
          ? ` (code has ${found.value})`
          : "";
    return `${pin.name} ${pin.value}${drift}`;
  });
  console.log(`  pins: ${pins.join(", ")}`);
  console.log(
    `  reviewed through: ${entry.reviewedThrough ?? `none recorded (review from ${base})`}`,
  );
  console.log(`  last checked ${entry.lastChecked}`);
  if (!io) console.log("  registries: skipped (--offline)");
  for (const [index, release] of releases.entries()) {
    if (release.error || !release.latest) {
      console.log(`  ${release.source}: unavailable (${release.error ?? "no version"})`);
      continue;
    }
    const registry = entry.sources[index]!;
    const from = reviewBase(entry, registry);
    const seen = entry.latestSeen[release.source];
    if (registry.type === "git-head") {
      const changed = from !== release.latest;
      const sinceSeen =
        seen === undefined
          ? ", not seen before"
          : seen === release.latest
            ? `, unchanged since ${seen} seen on ${entry.lastChecked}`
            : `, changed after ${seen} seen on ${entry.lastChecked}`;
      const comparison = changed
        ? await compareCommits(registry.repo, from, release.latest, io!)
        : undefined;
      console.log(
        describeCommitHead(
          release.source,
          release.branch,
          from,
          release.latest,
          comparison,
          sinceSeen,
        ),
      );
      continue;
    }
    const versions = release.versions ?? [];
    const includePrerelease = registry.includePrerelease === true;
    const sinceSeen =
      seen === undefined
        ? ", not seen before"
        : `, ${newerVersions(versions, seen, release.latest, includePrerelease).length} after ${seen} seen on ${entry.lastChecked}`;
    const kind = includePrerelease ? "releases (including prereleases)" : "stable releases";
    const older =
      compareVersions(release.latest, from) < 0
        ? "; latest is older than the review base, not an update"
        : "";
    const note = release.note ? `; ${release.note}` : "";
    console.log(
      `  ${release.source}: latest ${release.latest}, ${newerVersions(versions, from, release.latest, includePrerelease).length} ${kind} after ${from}${sinceSeen}${older}${note}`,
    );
  }
  for (const data of sources.upstreams) {
    if (data.kind !== "data" || data.upstream !== entry.name) continue;
    const ref = data.upstreamRef ?? `upstream ref unknown, claimed ${data.claimedRef ?? "nothing"}`;
    console.log(`  data ${data.name}: ${data.file}, ${ref}`);
    for (const item of data.open) console.log(`    open ${item.id}: ${item.summary}`);
  }
  for (const item of entry.open) console.log(`  open ${item.id}: ${item.summary}`);
}

function selectLedger(
  sources: UpstreamSources | undefined,
  name: string,
): LedgerUpstream | undefined {
  if (!sources) {
    if (name !== "t3") throw new Error(`Unknown upstream ${JSON.stringify(name)}.`);
    return undefined;
  }
  const entry = sources.upstreams.find((candidate) => candidate.name === name);
  if (!entry) throw new Error(`Unknown upstream ${JSON.stringify(name)}.`);
  if (entry.kind !== "git-ledger") {
    throw new Error(
      `${name} is a ${entry.kind} upstream; plan and preflight only take git-ledger upstreams. Follow its section of docs/upstream-porting-runbook.md.`,
    );
  }
  return entry;
}

export async function main(argv: ReadonlyArray<string>): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      record: { type: "string" },
      sources: { type: "string" },
      upstream: { type: "string" },
      offline: { type: "boolean", default: false },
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
  const sources = readSources(repo, values.sources ?? defaultSources, values.sources !== undefined);
  const recordFor = (entry: LedgerUpstream | undefined) =>
    readRecord(repo, values.record ?? entry?.record ?? defaultRecord);

  if (command === "verify" || command === "status") {
    const only = values.upstream;
    const entries: ReadonlyArray<UpstreamSource> = sources?.upstreams ?? [];
    if (
      only !== undefined &&
      !(sources ? entries.some((entry) => entry.name === only) : only === "t3")
    ) {
      throw new Error(`Unknown upstream ${JSON.stringify(only)}.`);
    }
    const named = entries.find((entry) => entry.name === only);
    const shown = command === "status" && named?.kind === "data" ? named.upstream : only;
    const ledgers = sources
      ? entries.filter(
          (entry): entry is LedgerUpstream =>
            entry.kind === "git-ledger" && (shown === undefined || entry.name === shown),
        )
      : [undefined];
    const versions = entries.filter(
      (entry): entry is VersionUpstream =>
        entry.kind === "version" && (shown === undefined || entry.name === shown),
    );

    if (command === "verify") {
      let ok = true;
      for (const entry of ledgers) {
        if (entry && ledgers.length + versions.length > 1) console.log(`${entry.name}:`);
        ok = verifyLedger(repo, recordFor(entry)) && ok;
      }
      if (sources) {
        const report = verifyUpstreamSources(repo, sources, only);
        for (const line of report.checked) console.log(line);
        for (const problem of report.problems) console.error(`problem: ${problem}`);
        if (report.checked.length > 0 || report.problems.length > 0) {
          console.log(report.ok ? "upstreams OK" : "upstreams FAILED");
        }
        ok = report.ok && ok;
      }
      return ok ? 0 : 1;
    }

    const io = values.offline ? undefined : defaultLookupIO;
    let ok = true;
    for (const entry of ledgers) {
      ok = (await ledgerStatus(repo, entry, recordFor(entry), values.head, io)) && ok;
    }
    for (const entry of versions) {
      if (ledgers.length > 0 || entry !== versions[0]) console.log("");
      await versionStatus(repo, entry, sources!, io);
    }
    return ok ? 0 : 1;
  }

  const record = recordFor(selectLedger(sources, values.upstream ?? "t3"));
  const upstreamRef = `${record.upstream.remote}/${record.upstream.branch}`;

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
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
