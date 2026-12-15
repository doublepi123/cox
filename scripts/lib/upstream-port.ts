import { spawnSync } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const DISPOSITIONS = [
  "ported",
  "adapted",
  "equivalent",
  "excluded",
  "deferred",
  "pending-verification",
  "verified-automated",
] as const;
export type Disposition = (typeof DISPOSITIONS)[number];

export const OPEN_DISPOSITIONS: ReadonlySet<Disposition> = new Set([
  "deferred",
  "pending-verification",
]);

export const LEGACY_DISPOSITIONS: Readonly<Record<string, Disposition>> = {
  "implemented-verified": "adapted",
  "implemented-unverified": "pending-verification",
  superseded: "equivalent",
  already_present_verified: "equivalent",
  excluded_verified: "excluded",
  ported_with_exclusion: "adapted",
  ported_with_verified_exclusions: "adapted",
};

export function normalizeDisposition(value: string): Disposition | undefined {
  const trimmed = value.trim().toLowerCase();
  if ((DISPOSITIONS as ReadonlyArray<string>).includes(trimmed)) return trimmed as Disposition;
  return LEGACY_DISPOSITIONS[trimmed];
}

export const AREAS = [
  "orchestration",
  "workflows",
  "provider",
  "source-control",
  "server",
  "web",
  "desktop",
  "mobile",
  "shared",
  "tooling",
] as const;
export type Area = (typeof AREAS)[number];

const AREA_RULES: ReadonlyArray<readonly [RegExp, Area]> = [
  [/^apps\/server\/src\/(orchestration|background)/, "orchestration"],
  [/^apps\/server\/src\/(workflows|scheduledTasks|scheduling)\//, "workflows"],
  [/^apps\/server\/src\/(provider|textGeneration)\//, "provider"],
  [/^packages\/(provider-|effect-acp|effect-codex)/, "provider"],
  [/^apps\/server\/src\/(git|sourceControl|vcs|pullRequest|review)\//, "source-control"],
  [/^packages\/source-control-/, "source-control"],
  [/^apps\/server\//, "server"],
  [/^apps\/web\//, "web"],
  [/^apps\/desktop\//, "desktop"],
  [/^apps\/mobile/, "mobile"],
  [/^packages\//, "shared"],
];

export function areaOf(path: string): Area {
  return AREA_RULES.find(([pattern]) => pattern.test(path))?.[1] ?? "tooling";
}

const TEST_PATH =
  /(\.|\/)(test|spec|story|browser\.test|e2e)\.[cm]?[jt]sx?$|\/__tests__\/|\/test\//;

export function primaryArea(files: ReadonlyArray<string>): Area {
  const source = files.filter((file) => !TEST_PATH.test(file));
  const counted = source.length > 0 ? source : files;
  const counts = new Map<Area, number>();
  for (const file of counted) counts.set(areaOf(file), (counts.get(areaOf(file)) ?? 0) + 1);
  let best: Area = "tooling";
  let bestCount = 0;
  for (const area of AREAS) {
    const count = counts.get(area) ?? 0;
    if (count > bestCount) {
      best = area;
      bestCount = count;
    }
  }
  return best;
}

export const EXCLUSION_HINTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^apps\/mobile-nitro\//, "upstream Nitro mobile app"],
  [/^apps\/(marketing|docs)\/|^site\//, "upstream marketing or docs site"],
  [/(^|\/)(relay|cloud)(\/|\.)|t3-?connect|clerk/i, "T3 Connect, relay or cloud"],
  [/(^|\/|[^a-z])wsl/i, "WSL integration"],
  [
    /(^|\/)(peer|device|guest|tailscale|ssh)(\/|\.)|simlock|deviceHub|linkedMachine/i,
    "linked machines or device hub",
  ],
  [/(^|\/)speech\/|voice|dictation|readAloud|read-aloud|audio-cpp/i, "voice or speech"],
  [/issue-?tracker|(^|\/)issue\/|jira|linear/i, "issue trackers"],
  [
    /^infra\/|^evals\/|^scripts\/(metrics|scenarios)\//,
    "upstream infrastructure or evaluation tooling",
  ],
  [/^\.github\//, "upstream CI or release workflows"],
];

export function exclusionHints(files: ReadonlyArray<string>, absent: ReadonlyArray<string>) {
  const hints = new Set<string>();
  for (const file of absent) {
    for (const [pattern, hint] of EXCLUSION_HINTS) if (pattern.test(file)) hints.add(hint);
  }
  if (files.length > 0 && absent.length === files.length)
    hints.add("no touched path exists in Cox");
  return [...hints];
}

export interface GitResult {
  readonly status: number;
  readonly stdout: Buffer;
  readonly stderr: string;
}

export function runGit(
  cwd: string,
  args: ReadonlyArray<string>,
  options: { readonly input?: Buffer; readonly env?: Readonly<Record<string, string>> } = {},
): GitResult {
  const result = spawnSync("git", args, {
    cwd,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", ...options.env },
    input: options.input,
    maxBuffer: 512 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  return {
    status: result.status ?? 1,
    stdout: result.stdout,
    stderr: result.stderr.toString("utf8"),
  };
}

export function gitText(cwd: string, args: ReadonlyArray<string>): string {
  const result = runGit(cwd, args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${result.status}): ${result.stderr.trim()}`);
  }
  return result.stdout.toString("utf8");
}

export function resolveCommit(cwd: string, ref: string): string {
  return gitText(cwd, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).trim();
}

export function listRange(cwd: string, base: string, head: string): string[] {
  return gitText(cwd, ["rev-list", "--reverse", "--topo-order", `${base}..${head}`])
    .split("\n")
    .filter(Boolean);
}

export interface UpstreamCommit {
  readonly sha: string;
  readonly date: string;
  readonly subject: string;
  readonly merge: boolean;
  readonly area: Area;
  readonly areas: ReadonlyArray<Area>;
  readonly files: ReadonlyArray<string>;
  readonly present: ReadonlyArray<string>;
  readonly absent: ReadonlyArray<string>;
  readonly hints: ReadonlyArray<string>;
}

export function describeCommits(
  cwd: string,
  shas: ReadonlyArray<string>,
  coxRef: string,
): UpstreamCommit[] {
  if (shas.length === 0) return [];
  const coxFiles = new Set(gitText(cwd, ["ls-tree", "-r", "--name-only", coxRef]).split("\n"));
  const log = gitText(cwd, [
    "show",
    "--no-renames",
    "--first-parent",
    "-m",
    "--name-only",
    "--format=%x1e%H%x1f%as%x1f%P%x1f%s",
    ...shas,
  ]);
  const byCommit = new Map<string, UpstreamCommit>();
  for (const block of log.split("\x1e").filter((entry) => entry.trim().length > 0)) {
    const [header = "", ...lines] = block.split("\n");
    const [sha = "", date = "", parents = "", subject = ""] = header.split("\x1f");
    if (byCommit.has(sha)) continue;
    const files = [...new Set(lines.map((line) => line.trim()).filter(Boolean))].sort();
    const present = files.filter((file) => coxFiles.has(file));
    const absent = files.filter((file) => !coxFiles.has(file));
    const areas = AREAS.filter((area) => files.some((file) => areaOf(file) === area));
    byCommit.set(sha, {
      sha,
      date,
      subject,
      merge: parents.split(" ").filter(Boolean).length > 1,
      area: primaryArea(files),
      areas,
      files,
      present,
      absent,
      hints: exclusionHints(files, absent),
    });
  }
  return shas.map((sha) => {
    const commit = byCommit.get(sha);
    if (!commit) throw new Error(`git show returned no entry for ${sha}.`);
    return commit;
  });
}

export interface Lane {
  readonly name: string;
  readonly area: Area;
  readonly commits: ReadonlyArray<UpstreamCommit>;
}

export function planLanes(commits: ReadonlyArray<UpstreamCommit>, maxSize: number): Lane[] {
  if (!Number.isInteger(maxSize) || maxSize < 1) throw new Error("Lane size must be at least 1.");
  const lanes: Lane[] = [];
  for (const area of AREAS) {
    const members = commits.filter((commit) => commit.area === area);
    const chunks = Math.ceil(members.length / maxSize);
    for (let index = 0; index < chunks; index += 1) {
      lanes.push({
        name: index === 0 ? area : `${area}-${index + 1}`,
        area,
        commits: members.slice(index * maxSize, (index + 1) * maxSize),
      });
    }
  }
  return lanes;
}

export type PreflightVerdict = "applies" | "already-present" | "conflicts" | "ambiguous" | "empty";

export interface PreflightRecord {
  readonly sha: string;
  readonly verdict: PreflightVerdict;
  readonly forward: boolean;
  readonly reverse: boolean;
  readonly reason: string;
}

export function preflight(
  cwd: string,
  coxRef: string,
  shas: ReadonlyArray<string>,
  indexFile: string,
): PreflightRecord[] {
  const env = { GIT_INDEX_FILE: NodePath.resolve(indexFile) };
  try {
    const read = runGit(cwd, ["read-tree", coxRef], { env });
    if (read.status !== 0) throw new Error(`git read-tree ${coxRef} failed: ${read.stderr.trim()}`);
    return shas.map((sha) => {
      const patch = runGit(cwd, [
        "show",
        "--format=",
        "--binary",
        "--no-color",
        "--no-renames",
        "--first-parent",
        "-m",
        sha,
      ]);
      if (patch.status !== 0) throw new Error(`git show ${sha} failed: ${patch.stderr.trim()}`);
      if (patch.stdout.length === 0) {
        return { sha, verdict: "empty", forward: false, reverse: false, reason: "no diff" };
      }
      const check = (reverse: boolean) =>
        runGit(cwd, ["apply", "--cached", "--check", ...(reverse ? ["--reverse"] : [])], {
          env,
          input: patch.stdout,
        });
      const forward = check(false);
      const reverse = check(true);
      const verdict: PreflightVerdict =
        forward.status === 0 && reverse.status === 0
          ? "ambiguous"
          : forward.status === 0
            ? "applies"
            : reverse.status === 0
              ? "already-present"
              : "conflicts";
      return {
        sha,
        verdict,
        forward: forward.status === 0,
        reverse: reverse.status === 0,
        reason: forward.status === 0 ? "" : (forward.stderr.split("\n")[0] ?? ""),
      };
    });
  } finally {
    NodeFS.rmSync(indexFile, { force: true });
  }
}

const SHA = /^[0-9a-f]{40}$/;

export interface SyncRound {
  readonly date: string;
  readonly base: string;
  readonly head: string;
  readonly ledger: string;
  readonly shaColumn: string;
  readonly dispositionColumn: string;
}

export interface OpenItem {
  readonly sha: string;
  readonly disposition: Disposition;
  readonly ledger: string;
  readonly subject: string;
}

export interface SyncRecord {
  readonly upstream: { readonly remote: string; readonly url: string; readonly branch: string };
  readonly forkPoint: string;
  readonly syncedThrough: string;
  readonly rounds: ReadonlyArray<SyncRound>;
  readonly open: ReadonlyArray<OpenItem>;
}

function expectSha(value: unknown, field: string): string {
  if (typeof value !== "string" || !SHA.test(value)) {
    throw new Error(`${field} must be a full 40-character lowercase SHA.`);
  }
  return value;
}

function expectString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`${field} must be a string.`);
  return value;
}

export function parseSyncRecord(text: string): SyncRecord {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const upstream = raw.upstream as Record<string, unknown> | undefined;
  if (!upstream || typeof upstream !== "object") throw new Error("upstream must be an object.");
  if (!Array.isArray(raw.rounds) || raw.rounds.length === 0) {
    throw new Error("rounds must list at least one audit round.");
  }
  if (!Array.isArray(raw.open)) throw new Error("open must be an array.");
  return {
    upstream: {
      remote: expectString(upstream.remote, "upstream.remote"),
      url: expectString(upstream.url, "upstream.url"),
      branch: expectString(upstream.branch, "upstream.branch"),
    },
    forkPoint: expectSha(raw.forkPoint, "forkPoint"),
    syncedThrough: expectSha(raw.syncedThrough, "syncedThrough"),
    rounds: raw.rounds.map((entry: Record<string, unknown>, index: number) => ({
      date: expectString(entry.date, `rounds[${index}].date`),
      base: expectSha(entry.base, `rounds[${index}].base`),
      head: expectSha(entry.head, `rounds[${index}].head`),
      ledger: expectString(entry.ledger, `rounds[${index}].ledger`),
      shaColumn: expectString(entry.shaColumn, `rounds[${index}].shaColumn`),
      dispositionColumn: expectString(
        entry.dispositionColumn,
        `rounds[${index}].dispositionColumn`,
      ),
    })),
    open: raw.open.map((entry: Record<string, unknown>, index: number) => {
      const disposition = normalizeDisposition(expectString(entry.disposition, `open[${index}]`));
      if (!disposition || !OPEN_DISPOSITIONS.has(disposition)) {
        throw new Error(`open[${index}].disposition must be an open disposition.`);
      }
      return {
        sha: expectSha(entry.sha, `open[${index}].sha`),
        disposition,
        ledger: expectString(entry.ledger, `open[${index}].ledger`),
        subject: expectString(entry.subject, `open[${index}].subject`),
      };
    }),
  };
}

export interface LedgerRow {
  readonly sha: string;
  readonly disposition: string;
  readonly cells: Readonly<Record<string, string>>;
}

export function readLedger(
  path: string,
  shaColumn: string,
  dispositionColumn: string,
): LedgerRow[] {
  const [header = "", ...lines] = NodeFS.readFileSync(path, "utf8").split(/\r?\n/);
  const columns = header.split("\t");
  const shaIndex = columns.indexOf(shaColumn);
  const dispositionIndex = columns.indexOf(dispositionColumn);
  if (shaIndex === -1 || dispositionIndex === -1) {
    throw new Error(`${path} lacks the ${shaColumn} or ${dispositionColumn} column.`);
  }
  return lines
    .filter((line) => line.length > 0)
    .map((line) => {
      const values = line.split("\t");
      return {
        sha: values[shaIndex] ?? "",
        disposition: values[dispositionIndex] ?? "",
        cells: Object.fromEntries(columns.map((column, index) => [column, values[index] ?? ""])),
      };
    });
}

export interface RoundReport {
  readonly date: string;
  readonly range: number;
  readonly rows: number;
  readonly carried: number;
  readonly counts: Readonly<Record<string, number>>;
}

export interface VerifyReport {
  readonly ok: boolean;
  readonly problems: ReadonlyArray<string>;
  readonly rounds: ReadonlyArray<RoundReport>;
  readonly open: ReadonlyArray<OpenItem>;
}

export function verifySyncRecord(cwd: string, root: string, record: SyncRecord): VerifyReport {
  const problems: string[] = [];
  const rounds: RoundReport[] = [];
  const open = new Map<string, OpenItem>();
  const everListed = new Set<string>();
  let expectedBase = record.forkPoint;
  for (const round of record.rounds) {
    if (round.base !== expectedBase) {
      problems.push(`${round.date}: base ${round.base} does not continue from ${expectedBase}.`);
    }
    expectedBase = round.head;
    let listed: string[];
    try {
      listed = listRange(cwd, round.base, round.head);
    } catch (error) {
      problems.push(
        `${round.date}: ${round.base}..${round.head} is not a range in this repository (${error instanceof Error ? error.message : String(error)}).`,
      );
      continue;
    }
    const range = new Set(listed);
    const rows = readLedger(
      NodePath.join(root, round.ledger),
      round.shaColumn,
      round.dispositionColumn,
    );
    const seen = new Set<string>();
    const counts: Record<string, number> = {};
    let carried = 0;
    for (const row of rows) {
      if (seen.has(row.sha)) problems.push(`${round.date}: ${row.sha} appears more than once.`);
      seen.add(row.sha);
      everListed.add(row.sha);
      const disposition = normalizeDisposition(row.disposition);
      if (!disposition) {
        problems.push(
          `${round.date}: ${row.sha} has unknown disposition ${JSON.stringify(row.disposition)}.`,
        );
        continue;
      }
      counts[disposition] = (counts[disposition] ?? 0) + 1;
      if (!range.has(row.sha)) {
        if (open.has(row.sha)) carried += 1;
        else problems.push(`${round.date}: ${row.sha} is outside the range and was not open.`);
      }
      if (OPEN_DISPOSITIONS.has(disposition)) {
        const subject =
          row.cells.subject ?? row.cells.upstream_subject ?? Object.values(row.cells)[2] ?? "";
        open.set(row.sha, { sha: row.sha, disposition, ledger: round.ledger, subject });
      } else {
        open.delete(row.sha);
      }
    }
    for (const sha of range) {
      if (!seen.has(sha)) problems.push(`${round.date}: ${sha} has no disposition.`);
    }
    rounds.push({ date: round.date, range: range.size, rows: rows.length, carried, counts });
  }
  if (expectedBase !== record.syncedThrough) {
    problems.push(
      `syncedThrough ${record.syncedThrough} is not the last round head ${expectedBase}.`,
    );
  }
  const recorded = new Map(record.open.map((item) => [item.sha, item]));
  for (const [sha, item] of open) {
    const listed = recorded.get(sha);
    if (!listed) problems.push(`open item ${sha} (${item.ledger}) is missing from the record.`);
    else if (listed.disposition !== item.disposition || listed.ledger !== item.ledger) {
      problems.push(`open item ${sha} is recorded as ${listed.disposition} in ${listed.ledger}.`);
    }
  }
  for (const sha of recorded.keys()) {
    if (open.has(sha)) continue;
    problems.push(
      everListed.has(sha)
        ? `recorded open item ${sha} is closed by a ledger.`
        : `recorded open item ${sha} appears in no ledger.`,
    );
  }
  return { ok: problems.length === 0, problems, rounds, open: [...open.values()] };
}

export const LEDGER_COLUMNS = [
  "upstream_sha",
  "decision",
  "subject",
  "rationale",
  "cox_changes",
  "reference_paths",
] as const;

export function ledgerSkeleton(commits: ReadonlyArray<UpstreamCommit>): string {
  const clean = (value: string) => value.replaceAll(/[\t\r\n]+/g, " ");
  const lines = commits.map((commit) =>
    [commit.sha, "", clean(commit.subject), "", "", commit.present.join(", ")].join("\t"),
  );
  return `${[LEDGER_COLUMNS.join("\t"), ...lines].join("\n")}\n`;
}
