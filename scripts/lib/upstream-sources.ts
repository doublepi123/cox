// @effect-diagnostics globalFetch:off - Repository tooling runs as a plain Node script outside an Effect runtime.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const SOURCE_KINDS = ["git-ledger", "version", "data"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export interface OpenNote {
  readonly id: string;
  readonly summary: string;
}

export interface Pin {
  readonly name: string;
  readonly file: string;
  readonly constant?: string;
  readonly pattern?: string;
  readonly value: string;
}

interface RegistryBase {
  readonly basePin?: string;
  readonly reviewedThrough?: string | null;
  readonly includePrerelease?: boolean;
}

export type Registry = RegistryBase &
  (
    | { readonly type: "npm"; readonly package: string }
    | { readonly type: "go"; readonly module: string }
    | { readonly type: "git-tags"; readonly repo: string }
    | { readonly type: "git-head"; readonly repo: string }
  );

interface UpstreamBase {
  readonly name: string;
  readonly title: string;
  readonly repo: string;
  readonly license: string;
  readonly commitPrefix: string;
  readonly lastChecked: string;
}

export interface LedgerUpstream extends UpstreamBase {
  readonly kind: "git-ledger";
  readonly record: string;
}

export interface VersionUpstream extends UpstreamBase {
  readonly kind: "version";
  readonly sources: ReadonlyArray<Registry>;
  readonly pins: ReadonlyArray<Pin>;
  readonly reviewedThrough: string | null;
  readonly latestSeen: Readonly<Record<string, string>>;
  readonly checks: ReadonlyArray<string>;
  readonly open: ReadonlyArray<OpenNote>;
}

export interface DataSource {
  readonly kind: "data";
  readonly name: string;
  readonly title: string;
  readonly upstream: string;
  readonly file: string;
  readonly from?: string;
  readonly to?: string;
  readonly sha256: string;
  readonly upstreamRef: string | null;
  readonly claimedRef: string | null;
  readonly syncedOn: string | null;
  readonly lastCoxChange: string;
  readonly test: string | null;
  readonly open: ReadonlyArray<OpenNote>;
}

export type UpstreamSource = LedgerUpstream | VersionUpstream | DataSource;

export const CAPABILITY_DECISIONS = ["adopt", "defer", "not-applicable", "unchanged"] as const;
export type CapabilityDecision = (typeof CAPABILITY_DECISIONS)[number];

export interface CapabilityReview {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly decision: CapabilityDecision;
  readonly reason: string;
  readonly evidence: string;
}

export interface UpstreamSources {
  readonly upstreams: ReadonlyArray<UpstreamSource>;
  readonly capabilityReviews: ReadonlyArray<CapabilityReview>;
}

type Raw = Record<string, unknown>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SHA = /^[0-9a-f]{40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const NAME = /^[a-z0-9][a-z0-9-]*$/;
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HEAD_SOURCE = /^head [A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CAPABILITY_REVIEW_FIELDS = ["id", "source", "target", "decision", "reason", "evidence"];

function text(raw: Raw, key: string, at: string): string {
  const value = raw[key];
  if (typeof value !== "string" || value.length === 0)
    throw new Error(`${at}.${key} must be a string.`);
  return value;
}

function optionalText(raw: Raw, key: string, at: string): string | undefined {
  return raw[key] === undefined ? undefined : text(raw, key, at);
}

function nonBlank(raw: Raw, key: string, at: string): string {
  const value = raw[key];
  if (typeof value !== "string" || value.trim().length === 0)
    throw new Error(`${at}.${key} must be a nonblank string.`);
  return value;
}

function nullableText(raw: Raw, key: string, at: string): string | null {
  return raw[key] === null ? null : text(raw, key, at);
}

function matching(raw: Raw, key: string, at: string, pattern: RegExp, shape: string): string {
  const value = text(raw, key, at);
  if (!pattern.test(value)) throw new Error(`${at}.${key} must be ${shape}.`);
  return value;
}

function list(raw: Raw, key: string, at: string): Raw[] {
  const value = raw[key];
  if (!Array.isArray(value)) throw new Error(`${at}.${key} must be an array.`);
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object")
      throw new Error(`${at}.${key}[${index}] must be an object.`);
    return entry as Raw;
  });
}

function strings(raw: Raw, key: string, at: string): string[] {
  const value = raw[key];
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string" || entry.length === 0)
  ) {
    throw new Error(`${at}.${key} must be an array of strings.`);
  }
  return value as string[];
}

function textRecord(raw: Raw, key: string, at: string): Record<string, string> {
  const value = raw[key];
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.values(value).some((entry) => typeof entry !== "string" || entry.length === 0)
  ) {
    throw new Error(`${at}.${key} must map source names to versions.`);
  }
  return value as Record<string, string>;
}

function openNotes(raw: Raw, at: string): OpenNote[] {
  return list(raw, "open", at).map((entry, index) => ({
    id: text(entry, "id", `${at}.open[${index}]`),
    summary: text(entry, "summary", `${at}.open[${index}]`),
  }));
}

function parsePin(raw: Raw, at: string): Pin {
  const constant = optionalText(raw, "constant", at);
  const pattern = optionalText(raw, "pattern", at);
  if ((constant === undefined) === (pattern === undefined)) {
    throw new Error(`${at} must name exactly one of constant or pattern.`);
  }
  if (pattern !== undefined) {
    let groups: number;
    try {
      groups = new RegExp(`${pattern}|`).exec("")!.length - 1;
    } catch (error) {
      throw new Error(`${at}.pattern is not a regular expression.`, { cause: error });
    }
    if (groups !== 1) throw new Error(`${at}.pattern must have exactly one capture group.`);
  }
  return {
    name: text(raw, "name", at),
    file: text(raw, "file", at),
    ...(constant === undefined ? {} : { constant }),
    ...(pattern === undefined ? {} : { pattern }),
    value: text(raw, "value", at),
  };
}

function parseRegistry(raw: Raw, at: string): Registry {
  const type = text(raw, "type", at);
  const basePin = optionalText(raw, "basePin", at);
  const includePrerelease = raw.includePrerelease;
  if (includePrerelease !== undefined && typeof includePrerelease !== "boolean") {
    throw new Error(`${at}.includePrerelease must be a boolean.`);
  }
  const base = {
    ...(basePin === undefined ? {} : { basePin }),
    ...(raw.reviewedThrough === undefined
      ? {}
      : { reviewedThrough: nullableText(raw, "reviewedThrough", at) }),
    ...(includePrerelease === undefined ? {} : { includePrerelease }),
  };
  if (type === "npm") return { type, package: text(raw, "package", at), ...base };
  if (type === "go") return { type, module: text(raw, "module", at), ...base };
  if (type === "git-tags") return { type, repo: text(raw, "repo", at), ...base };
  if (type === "git-head") return { type, repo: text(raw, "repo", at), ...base };
  throw new Error(`${at}.type must be npm, go, git-tags or git-head.`);
}

function parseEntry(raw: Raw, at: string): UpstreamSource {
  const kind = text(raw, "kind", at);
  const name = matching(raw, "name", at, NAME, "lowercase letters, digits and dashes");
  const title = text(raw, "title", at);
  if (kind === "data") {
    const from = optionalText(raw, "from", at);
    const to = optionalText(raw, "to", at);
    return {
      kind,
      name,
      title,
      upstream: text(raw, "upstream", at),
      file: text(raw, "file", at),
      ...(from === undefined ? {} : { from }),
      ...(to === undefined ? {} : { to }),
      sha256: matching(raw, "sha256", at, SHA256, "a lowercase SHA-256 hex digest"),
      upstreamRef: nullableText(raw, "upstreamRef", at),
      claimedRef: nullableText(raw, "claimedRef", at),
      syncedOn: raw.syncedOn === null ? null : matching(raw, "syncedOn", at, DATE, "YYYY-MM-DD"),
      lastCoxChange: matching(raw, "lastCoxChange", at, SHA, "a full 40-character lowercase SHA"),
      test: nullableText(raw, "test", at),
      open: openNotes(raw, at),
    };
  }
  const base = {
    name,
    title,
    repo: text(raw, "repo", at),
    license: text(raw, "license", at),
    commitPrefix: text(raw, "commitPrefix", at),
    lastChecked: matching(raw, "lastChecked", at, DATE, "YYYY-MM-DD"),
  };
  if (kind === "git-ledger") return { ...base, kind, record: text(raw, "record", at) };
  if (kind === "version") {
    const pins = list(raw, "pins", at).map((entry, index) =>
      parsePin(entry, `${at}.pins[${index}]`),
    );
    const sources = list(raw, "sources", at).map((entry, index) =>
      parseRegistry(entry, `${at}.sources[${index}]`),
    );
    for (const [index, source] of sources.entries()) {
      if (source.basePin !== undefined && !pins.some((pin) => pin.name === source.basePin)) {
        throw new Error(`${at}.sources[${index}].basePin names no pin of ${name}.`);
      }
    }
    return {
      ...base,
      kind,
      sources,
      pins,
      reviewedThrough: nullableText(raw, "reviewedThrough", at),
      latestSeen: textRecord(raw, "latestSeen", at),
      checks: strings(raw, "checks", at),
      open: openNotes(raw, at),
    };
  }
  throw new Error(`${at}.kind must be one of ${SOURCE_KINDS.join(", ")}.`);
}

function parseCapabilityReview(
  raw: unknown,
  at: string,
  sourceKinds: ReadonlyMap<string, "commit" | "version">,
): CapabilityReview {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error(`${at} must be an object.`);
  const entry = raw as Raw;
  for (const key of Object.keys(entry)) {
    if (!CAPABILITY_REVIEW_FIELDS.includes(key))
      throw new Error(`${at}.${key} is not a capability review field.`);
  }
  for (const key of CAPABILITY_REVIEW_FIELDS) {
    if (!(key in entry)) throw new Error(`${at}.${key} is required.`);
  }
  const id = matching(entry, "id", at, KEBAB, "a lowercase kebab id");
  const source = text(entry, "source", at);
  const kind = sourceKinds.get(source) ?? (HEAD_SOURCE.test(source) ? "commit" : undefined);
  if (kind === undefined) {
    throw new Error(`${at}.source must be a canonical source label or head owner/repo.`);
  }
  const target = text(entry, "target", at);
  if (kind === "commit") {
    if (!SHA.test(target)) {
      throw new Error(
        `${at}.target must be a full 40-character lowercase commit SHA for ${source}.`,
      );
    }
  } else if (target !== target.trim() || parseVersion(target) === undefined) {
    throw new Error(`${at}.target must be a strict SemVer version for ${source}.`);
  }
  const decision = text(entry, "decision", at);
  if (!(CAPABILITY_DECISIONS as ReadonlyArray<string>).includes(decision)) {
    throw new Error(`${at}.decision must be one of ${CAPABILITY_DECISIONS.join(", ")}.`);
  }
  return {
    id,
    source,
    target,
    decision: decision as CapabilityDecision,
    reason: nonBlank(entry, "reason", at),
    evidence: nonBlank(entry, "evidence", at),
  };
}

export function parseUpstreamSources(source: string): UpstreamSources {
  const raw = JSON.parse(source) as Raw;
  const upstreams = list(raw, "upstreams", "upstreams.json").map((entry, index) =>
    parseEntry(entry, `upstreams[${index}]`),
  );
  const names = new Set<string>();
  for (const entry of upstreams) {
    if (names.has(entry.name))
      throw new Error(`upstream name ${entry.name} is used more than once.`);
    names.add(entry.name);
  }
  for (const entry of upstreams) {
    if (entry.kind !== "data") continue;
    const parent = upstreams.find((candidate) => candidate.name === entry.upstream);
    if (!parent || parent.kind === "data") {
      throw new Error(
        `data ${entry.name} names ${entry.upstream}, which is not a git-ledger or version upstream.`,
      );
    }
  }
  const sourceKinds = new Map<string, "commit" | "version">();
  for (const entry of upstreams) {
    if (entry.kind === "version") {
      for (const registry of entry.sources) {
        const kind = registry.type === "git-head" ? "commit" : "version";
        const label = registryLabel(registry);
        const existing = sourceKinds.get(label);
        if (existing !== undefined && existing !== kind) {
          throw new Error(`capability source ${label} has conflicting kinds.`);
        }
        sourceKinds.set(label, kind);
      }
    } else if (entry.kind === "git-ledger") {
      sourceKinds.set("github main", "commit");
    }
  }
  const capabilityReviews: CapabilityReview[] = [];
  if (raw.capabilityReviews !== undefined) {
    if (!Array.isArray(raw.capabilityReviews)) {
      throw new Error("capabilityReviews must be an array.");
    }
    const ids = new Set<string>();
    for (const [index, entry] of raw.capabilityReviews.entries()) {
      const review = parseCapabilityReview(entry, `capabilityReviews[${index}]`, sourceKinds);
      if (ids.has(review.id)) {
        throw new Error(`capability review id ${review.id} is used more than once.`);
      }
      ids.add(review.id);
      capabilityReviews.push(review);
    }
  }
  return { upstreams, capabilityReviews };
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function pinPattern(pin: Pin): RegExp {
  return pin.constant === undefined
    ? new RegExp(pin.pattern!, "g")
    : new RegExp(`\\b${escapeRegExp(pin.constant)}\\s*=\\s*["'\`]([^"'\`]+)["'\`]`, "g");
}

export function readPin(
  root: string,
  pin: Pin,
): { readonly value?: string; readonly problem?: string } {
  const path = NodePath.join(root, pin.file);
  if (!NodeFS.existsSync(path)) return { problem: `${pin.file} does not exist` };
  const matches = [...NodeFS.readFileSync(path, "utf8").matchAll(pinPattern(pin))];
  const what = pin.constant ?? `/${pin.pattern}/`;
  if (matches.length !== 1)
    return { problem: `${what} matches ${matches.length} times in ${pin.file}, expected once` };
  const value = matches[0]![1];
  if (value === undefined)
    return { problem: `${what} matched but captured nothing in ${pin.file}` };
  return { value };
}

export function dataRegion(contents: string, from?: string, to?: string): string {
  const start = from === undefined ? 0 : contents.indexOf(from);
  if (start === -1) throw new Error(`start marker ${JSON.stringify(from)} not found`);
  if (from !== undefined && contents.indexOf(from, start + 1) !== -1) {
    throw new Error(`start marker ${JSON.stringify(from)} occurs more than once`);
  }
  const end = to === undefined ? contents.length : contents.indexOf(to, start);
  if (end === -1)
    throw new Error(`end marker ${JSON.stringify(to)} not found after the start marker`);
  return contents.slice(start, end);
}

export function dataFingerprint(
  root: string,
  data: Pick<DataSource, "file" | "from" | "to">,
): string {
  const region = dataRegion(
    NodeFS.readFileSync(NodePath.join(root, data.file), "utf8"),
    data.from,
    data.to,
  );
  return createHash("sha256").update(region.replaceAll(/\s+/g, " ").trim()).digest("hex");
}

export interface SourcesReport {
  readonly ok: boolean;
  readonly problems: ReadonlyArray<string>;
  readonly checked: ReadonlyArray<string>;
}

export function verifyUpstreamSources(
  root: string,
  sources: UpstreamSources,
  only?: string,
): SourcesReport {
  const problems: string[] = [];
  const checked: string[] = [];
  for (const entry of sources.upstreams) {
    if (
      only !== undefined &&
      entry.name !== only &&
      !(entry.kind === "data" && entry.upstream === only)
    )
      continue;
    if (entry.kind === "git-ledger") {
      if (!NodeFS.existsSync(NodePath.join(root, entry.record))) {
        problems.push(`${entry.name}: record ${entry.record} does not exist.`);
      }
      continue;
    }
    if (entry.kind === "version") {
      for (const pin of entry.pins) {
        const found = readPin(root, pin);
        if (found.problem) problems.push(`${entry.name}.${pin.name}: ${found.problem}.`);
        else if (found.value !== pin.value) {
          problems.push(
            `${entry.name}.${pin.name}: ${pin.file} has ${found.value}, the record has ${pin.value}. Update docs/upstreams.json after reviewing the change.`,
          );
        }
      }
      checked.push(`${entry.name}: ${entry.pins.length} pins`);
      continue;
    }
    if (entry.test !== null && !NodeFS.existsSync(NodePath.join(root, entry.test))) {
      problems.push(`${entry.name}: test ${entry.test} does not exist.`);
    }
    let fingerprint: string;
    try {
      fingerprint = dataFingerprint(root, entry);
    } catch (error) {
      problems.push(
        `${entry.name}: ${entry.file}: ${error instanceof Error ? error.message : String(error)}.`,
      );
      continue;
    }
    if (fingerprint !== entry.sha256) {
      problems.push(
        `${entry.name}: ${entry.file} changed (sha256 ${fingerprint}, recorded ${entry.sha256}). Record the upstream ref the data now follows, then update sha256.`,
      );
    }
    checked.push(`${entry.name}: data fingerprint`);
  }
  return { ok: problems.length === 0, problems, checked };
}

const VERSION_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

export function parseVersion(
  value: string,
): { readonly parts: number[]; readonly pre: string } | undefined {
  const match = VERSION_PATTERN.exec(value.trim());
  if (!match) return undefined;
  const pre = match[4] ?? "";
  if (pre.split(".").some((id) => /^\d+$/.test(id) && !/^(0|[1-9]\d*)$/.test(id))) {
    return undefined;
  }
  return { parts: [Number(match[1]), Number(match[2]), Number(match[3])], pre };
}

function comparePrerelease(left: string, right: string): number {
  if (left === right) return 0;
  if (left === "") return 1;
  if (right === "") return -1;
  const a = left.split(".");
  const b = right.split(".");
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index];
    const y = b[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) {
      if (x.length !== y.length) return Math.sign(x.length - y.length);
      return x < y ? -1 : 1;
    }
    if (xNumeric) return -1;
    if (yNumeric) return 1;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

export function compareVersions(left: string, right: string): number {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (!a || !b) {
    throw new Error(`Not strict SemVer: ${!a ? JSON.stringify(left) : JSON.stringify(right)}`);
  }
  for (let index = 0; index < 3; index += 1) {
    const difference = a.parts[index]! - b.parts[index]!;
    if (difference !== 0) return Math.sign(difference);
  }
  return comparePrerelease(a.pre, b.pre);
}

export function stableVersions(values: ReadonlyArray<string>): string[] {
  return channelVersions(values, false);
}

function channelVersions(values: ReadonlyArray<string>, includePrerelease: boolean): string[] {
  return values
    .filter((value) => {
      const parsed = parseVersion(value);
      return parsed !== undefined && (includePrerelease || parsed.pre === "");
    })
    .toSorted(compareVersions);
}

export function newerVersions(
  values: ReadonlyArray<string>,
  base: string,
  through?: string,
  includePrerelease = false,
): string[] {
  return channelVersions(values, includePrerelease).filter(
    (value) =>
      compareVersions(value, base) > 0 &&
      (through === undefined || compareVersions(value, through) <= 0),
  );
}

export function registryLabel(registry: Registry): string {
  if (registry.type === "npm") return `npm ${registry.package}`;
  if (registry.type === "go") return `go ${registry.module}`;
  if (registry.type === "git-head") return `head ${registry.repo}`;
  return `tags ${registry.repo}`;
}

export interface Release {
  readonly source: string;
  readonly latest?: string;
  readonly versions?: ReadonlyArray<string>;
  readonly branch?: string;
  readonly note?: string;
  readonly error?: string;
}

export interface LookupIO {
  readonly run: (command: string, args: ReadonlyArray<string>) => Promise<string>;
  readonly fetch: (
    url: string,
    accept?: string,
  ) => Promise<{ readonly status: number; readonly body: string }>;
}

const LOOKUP_TIMEOUT_MS = 30_000;

export const defaultLookupIO: LookupIO = {
  run: (command, args) =>
    new Promise((resolve, reject) => {
      execFile(
        command,
        [...args],
        {
          timeout: LOOKUP_TIMEOUT_MS,
          maxBuffer: 64 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
        },
        (error, stdout, stderr) => {
          if (!error) return resolve(stdout);
          const reason = error.killed
            ? `timed out after ${LOOKUP_TIMEOUT_MS / 1000}s`
            : stderr.trim().split("\n").at(-1) || `exit ${String(error.code ?? "unknown")}`;
          reject(new Error(`${command} ${args[0] ?? ""}: ${reason}`));
        },
      );
    }),
  fetch: async (url, accept) => {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
      headers: { "user-agent": "cox-upstream-port", ...(accept ? { accept } : {}) },
    });
    return { status: response.status, body: await response.text() };
  },
};

export function goProxyPath(module: string): string {
  return module.replaceAll(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
}

function failure(source: string, error: unknown): Release {
  return { source, error: error instanceof Error ? error.message : String(error) };
}

export async function lookupRelease(registry: Registry, io: LookupIO): Promise<Release> {
  if (registry.type === "npm") {
    const source = registryLabel(registry);
    try {
      const raw = JSON.parse(
        await io.run("npm", ["view", registry.package, "dist-tags.latest", "versions", "--json"]),
      ) as Raw;
      const versions = Array.isArray(raw.versions) ? raw.versions.map(String) : [];
      const latest =
        typeof raw["dist-tags.latest"] === "string" ? raw["dist-tags.latest"] : undefined;
      return latest ? { source, latest, versions } : { source, error: "no latest dist-tag" };
    } catch (error) {
      return failure(source, error);
    }
  }
  if (registry.type === "git-tags") {
    const source = registryLabel(registry);
    try {
      const output = await io.run("git", [
        "-c",
        "protocol.version=2",
        "ls-remote",
        "--tags",
        "--refs",
        `https://github.com/${registry.repo}.git`,
      ]);
      const versions = output
        .split("\n")
        .map((line) => /\trefs\/tags\/(.+)$/.exec(line)?.[1])
        .filter((tag): tag is string => tag !== undefined && parseVersion(tag) !== undefined);
      const latest = registry.includePrerelease
        ? channelVersions(versions, true).at(-1)
        : stableVersions(versions).at(-1);
      return latest ? { source, latest, versions } : { source, error: "no version tags" };
    } catch (error) {
      return failure(source, error);
    }
  }
  if (registry.type === "git-head") {
    const source = registryLabel(registry);
    try {
      const output = await io.run("git", [
        "-c",
        "protocol.version=2",
        "ls-remote",
        "--symref",
        `https://github.com/${registry.repo}.git`,
        "HEAD",
      ]);
      const lines = output
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean);
      const symrefs = lines.filter((line) => line.startsWith("ref: "));
      const heads = lines.filter((line) => !line.startsWith("ref: ") && line.endsWith("\tHEAD"));
      const branch =
        symrefs.length === 1 ? /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(symrefs[0]!)?.[1] : undefined;
      const sha = heads.length === 1 ? /^([0-9a-f]{40})\tHEAD$/.exec(heads[0]!)?.[1] : undefined;
      if (!branch || !sha) return { source, error: "no unique default branch HEAD" };
      return { source, latest: sha, versions: [], branch };
    } catch (error) {
      return failure(source, error);
    }
  }
  const source = registryLabel(registry);
  try {
    const base = `https://proxy.golang.org/${goProxyPath(registry.module)}/@v`;
    const listed = await io.fetch(`${base}/list`);
    if (listed.status !== 200) return { source, error: `proxy returned ${listed.status}` };
    const versions = listed.body.split("\n").filter(Boolean);
    const latest = stableVersions(versions).at(-1);
    if (!latest) return { source, error: "no stable versions" };
    const major = /^(.*)\/v(\d+)$/.exec(registry.module);
    const next = major ? `${major[1]}/v${Number(major[2]) + 1}` : `${registry.module}/v2`;
    let nextVersion = "";
    try {
      const probe = await io.fetch(`https://proxy.golang.org/${goProxyPath(next)}/@latest`);
      if (probe.status === 200) nextVersion = String((JSON.parse(probe.body) as Raw).Version ?? "");
    } catch {
      nextVersion = "";
    }
    return nextVersion
      ? { source, latest, versions, note: `new major module ${next} ${nextVersion}` }
      : { source, latest, versions };
  } catch (error) {
    return failure(source, error);
  }
}

export interface CommitComparison {
  readonly status: "ahead" | "behind" | "diverged" | "identical" | "unavailable";
  readonly aheadBy: number;
  readonly behindBy: number;
  readonly baseVerified: boolean;
  readonly targetVerified: boolean;
  readonly error?: string;
}

function comparisonUnavailable(error: string): CommitComparison {
  return {
    status: "unavailable",
    aheadBy: 0,
    behindBy: 0,
    baseVerified: false,
    targetVerified: false,
    error,
  };
}

export async function compareCommits(
  repo: string,
  base: string,
  targetSha: string,
  io: LookupIO,
): Promise<CommitComparison> {
  if (!SHA.test(base) || !SHA.test(targetSha)) return comparisonUnavailable("invalid commit SHA");
  try {
    const verifyCommit = async (sha: string) => {
      const response = await io.fetch(
        `https://api.github.com/repos/${repo}/commits/${sha}`,
        "application/vnd.github.sha",
      );
      if (response.status !== 200) return `commit ${sha.slice(0, 12)} returned ${response.status}`;
      if (response.body.trim() !== sha) return `commit ${sha.slice(0, 12)} mismatch`;
      return undefined;
    };
    const baseError = await verifyCommit(base);
    if (baseError) return comparisonUnavailable(baseError);
    const targetError = await verifyCommit(targetSha);
    if (targetError) return comparisonUnavailable(targetError);
    const response = await io.fetch(
      `https://api.github.com/repos/${repo}/compare/${base}...${targetSha}?per_page=1`,
      "application/vnd.github+json",
    );
    if (response.status !== 200) {
      return comparisonUnavailable(`compare returned ${response.status}`);
    }
    const raw = JSON.parse(response.body) as Raw;
    const status = raw.status;
    const aheadBy = raw.ahead_by;
    const behindBy = raw.behind_by;
    if (
      !["ahead", "behind", "diverged", "identical"].includes(String(status)) ||
      typeof aheadBy !== "number" ||
      !Number.isInteger(aheadBy) ||
      aheadBy < 0 ||
      typeof behindBy !== "number" ||
      !Number.isInteger(behindBy) ||
      behindBy < 0
    ) {
      return comparisonUnavailable("compare returned incomplete data");
    }
    if (status === "ahead" && !(aheadBy > 0 && behindBy === 0))
      return comparisonUnavailable("compare ahead counts inconsistent");
    if (status === "behind" && !(aheadBy === 0 && behindBy > 0))
      return comparisonUnavailable("compare behind counts inconsistent");
    if (status === "diverged" && !(aheadBy > 0 && behindBy > 0))
      return comparisonUnavailable("compare diverged counts inconsistent");
    if (status === "identical" && !(aheadBy === 0 && behindBy === 0))
      return comparisonUnavailable("compare identical counts inconsistent");
    if (base === targetSha && status !== "identical")
      return comparisonUnavailable("compare disagrees with identical commits");
    if (base !== targetSha && status === "identical")
      return comparisonUnavailable("compare reported identical for different commits");
    return {
      status: status as "ahead" | "behind" | "diverged" | "identical",
      aheadBy,
      behindBy,
      baseVerified: true,
      targetVerified: true,
    };
  } catch (error) {
    return comparisonUnavailable(error instanceof Error ? error.message : String(error));
  }
}

export function describeCommitHead(
  source: string,
  branch: string | undefined,
  base: string,
  targetSha: string,
  comparison: CommitComparison | undefined,
  sinceSeen = "",
): string {
  const branchText = branch ? ` default branch ${branch}` : "";
  if (base === targetSha) {
    return `  ${source}:${branchText} head ${targetSha}, matches ${base}${sinceSeen}`;
  }
  if (!comparison || comparison.status === "unavailable") {
    const error = comparison?.error ?? "not compared";
    return `  ${source}:${branchText} head ${targetSha}, moved from ${base}${sinceSeen}; comparison unavailable (${error}); not confirmed forward, wait (not an upgrade target)`;
  }
  if (comparison.status === "ahead") {
    return `  ${source}:${branchText} head ${targetSha}, ahead of ${base} by ${comparison.aheadBy}, behind 0, base and target verified${sinceSeen}`;
  }
  if (comparison.status === "behind") {
    return `  ${source}:${branchText} head ${targetSha}, behind ${base} by ${comparison.behindBy}, ahead 0, base and target verified${sinceSeen}; rollback, wait (not an upgrade target)`;
  }
  if (comparison.status === "diverged") {
    return `  ${source}:${branchText} head ${targetSha}, diverged from ${base} (ahead ${comparison.aheadBy}, behind ${comparison.behindBy}), base and target verified${sinceSeen}; wait (not an upgrade target)`;
  }
  return `  ${source}:${branchText} head ${targetSha}, identical to ${base}${sinceSeen}`;
}

export interface RemoteHead {
  readonly sha?: string;
  readonly aheadBy?: number;
  readonly error?: string;
}

export async function lookupRemoteHead(
  repo: string,
  branch: string,
  base: string,
  io: LookupIO,
): Promise<RemoteHead> {
  try {
    const head = await io.fetch(
      `https://api.github.com/repos/${repo}/commits/${encodeURIComponent(branch)}`,
      "application/vnd.github.sha",
    );
    if (head.status !== 200) return { error: `GitHub returned ${head.status}` };
    const sha = head.body.trim();
    if (!SHA.test(sha)) return { error: "GitHub returned no commit SHA" };
    const compare = await io.fetch(
      `https://api.github.com/repos/${repo}/compare/${base}...${sha}?per_page=1`,
      "application/vnd.github+json",
    );
    if (compare.status !== 200) return { sha };
    const aheadBy = (JSON.parse(compare.body) as Raw).ahead_by;
    return typeof aheadBy === "number" ? { sha, aheadBy } : { sha };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function pinValue(entry: VersionUpstream, name: string): string | undefined {
  return entry.pins.find((pin) => pin.name === name)?.value;
}

export function reviewBase(entry: VersionUpstream, registry?: Registry): string {
  if (registry?.reviewedThrough) return registry.reviewedThrough;
  if (registry?.basePin !== undefined) return pinValue(entry, registry.basePin)!;
  return entry.reviewedThrough ?? pinValue(entry, "minimum") ?? entry.pins[0]?.value ?? "0.0.0";
}
