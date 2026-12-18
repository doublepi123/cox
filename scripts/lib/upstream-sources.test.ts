import { spawnSync } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  compareVersions,
  dataFingerprint,
  goProxyPath,
  lookupRelease,
  lookupRemoteHead,
  newerVersions,
  parseUpstreamSources,
  readPin,
  reviewBase,
  verifyUpstreamSources,
  type LookupIO,
} from "./upstream-sources.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "../..");
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

function workspace() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cox-upstream-sources-test-"));
  roots.push(root);
  const write = (relative: string, contents: string) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, relative)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, relative), contents);
  };
  write("src/compat.ts", 'export const TOOL_MINIMUM_VERSION = "1.2.3";\n');
  write("ci.yml", 'tool-version: ["1.2.3", "latest"]\n');
  write(
    "data.ts",
    'const before = 1;\nexport const CHAINS = [\n  { model: "a" },\n];\nexport function after() {}\n',
  );
  return { root, write };
}

function sources(extra: Record<string, unknown> = {}, data: Record<string, unknown> = {}) {
  return {
    upstreams: [
      {
        name: "tool",
        title: "Tool",
        kind: "version",
        repo: "example/tool",
        license: "MIT",
        commitPrefix: "sync(tool)",
        lastChecked: "2026-12-18",
        sources: [{ type: "npm", package: "tool" }],
        pins: [
          {
            name: "minimum",
            file: "src/compat.ts",
            constant: "TOOL_MINIMUM_VERSION",
            value: "1.2.3",
          },
          {
            name: "ci",
            file: "ci.yml",
            pattern: 'tool-version: \\["([^"]+)", "latest"\\]',
            value: "1.2.3",
          },
        ],
        reviewedThrough: null,
        latestSeen: { "npm tool": "1.2.4" },
        checks: ["pnpm test"],
        open: [],
        ...extra,
      },
      {
        name: "tool-chains",
        title: "Tool chains",
        kind: "data",
        upstream: "tool",
        file: "data.ts",
        from: "export const CHAINS",
        to: "export function after",
        sha256: "0".repeat(64),
        upstreamRef: null,
        claimedRef: "1.2.0",
        syncedOn: null,
        lastCoxChange: "a".repeat(40),
        test: null,
        open: [{ id: "tool-chains-ref", summary: "unknown ref" }],
        ...data,
      },
    ],
  };
}

function withFingerprint(root: string, extra: Record<string, unknown> = {}) {
  const sha256 = dataFingerprint(root, {
    file: "data.ts",
    from: "export const CHAINS",
    to: "export function after",
  });
  return sources(extra, { sha256 });
}

function fakeIO(
  run: Record<string, string>,
  fetches: Record<string, { status: number; body: string }> = {},
): LookupIO {
  return {
    run: async (command, args) => {
      const key = [command, ...args].join(" ");
      const output = run[key];
      if (output === undefined) throw new Error(`offline: ${key}`);
      return output;
    },
    fetch: async (url) => fetches[url] ?? { status: 404, body: "" },
  };
}

function cli(root: string, ...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [NodePath.join(repoRoot, "scripts/upstream-port.ts"), ...args, "--repo", root],
    { encoding: "utf8" },
  );
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("upstream sources", () => {
  it("rejects malformed records", () => {
    const duplicate = sources();
    duplicate.upstreams.push({ ...duplicate.upstreams[0]! });
    expect(() => parseUpstreamSources(JSON.stringify(duplicate))).toThrow("used more than once");
    expect(() =>
      parseUpstreamSources(JSON.stringify(sources({}, { upstream: "missing" }))),
    ).toThrow("not a git-ledger or version upstream");
    expect(() =>
      parseUpstreamSources(
        JSON.stringify(
          sources({ pins: [{ name: "x", file: "f", value: "1", constant: "A", pattern: "(a)" }] }),
        ),
      ),
    ).toThrow("exactly one of constant or pattern");
    expect(() =>
      parseUpstreamSources(
        JSON.stringify(sources({ pins: [{ name: "x", file: "f", value: "1", pattern: "a" }] })),
      ),
    ).toThrow("exactly one capture group");
    expect(() => parseUpstreamSources(JSON.stringify(sources({ latestSeen: "1.2.4" })))).toThrow(
      "must map source names to versions",
    );
  });

  it("fails verification when a pin in code differs from the record", () => {
    const { root, write } = workspace();
    const record = parseUpstreamSources(JSON.stringify(withFingerprint(root)));
    expect(verifyUpstreamSources(root, record)).toEqual({
      ok: true,
      problems: [],
      checked: ["tool: 2 pins", "tool-chains: data fingerprint"],
    });

    write("src/compat.ts", 'export const TOOL_MINIMUM_VERSION = "1.3.0";\n');
    write("ci.yml", 'tool-version: ["1.2.3", "1.2.3"]\n');
    expect(verifyUpstreamSources(root, record).problems).toEqual([
      "tool.minimum: src/compat.ts has 1.3.0, the record has 1.2.3. Update docs/upstreams.json after reviewing the change.",
      'tool.ci: /tool-version: \\["([^"]+)", "latest"\\]/ matches 0 times in ci.yml, expected once.',
    ]);

    write(
      "src/compat.ts",
      'export const TOOL_MINIMUM_VERSION = "1.2.3";\nconst TOOL_MINIMUM_VERSION = "1.2.3";\n',
    );
    expect(verifyUpstreamSources(root, record, "tool").problems[0]).toContain("matches 2 times");
  });

  it("ties hand-copied data to its fingerprint and ignores whitespace-only changes", () => {
    const { root, write } = workspace();
    const record = parseUpstreamSources(JSON.stringify(withFingerprint(root)));
    write(
      "data.ts",
      'const before = 2;\nexport const CHAINS = [ { model: "a" },\n];\nexport function after() { return 1; }\n',
    );
    expect(verifyUpstreamSources(root, record, "tool-chains").ok).toBe(true);

    write("data.ts", 'export const CHAINS = [{ model: "b" }];\nexport function after() {}\n');
    const changed = verifyUpstreamSources(root, record, "tool-chains");
    expect(changed.ok).toBe(false);
    expect(changed.problems[0]).toMatch(
      /^tool-chains: data\.ts changed \(sha256 [0-9a-f]{64}, recorded /,
    );

    write("data.ts", "export function after() {}\n");
    expect(verifyUpstreamSources(root, record, "tool").problems).toEqual([
      'tool-chains: data.ts: start marker "export const CHAINS" not found.',
    ]);
  });

  it("orders versions and counts only stable releases up to the latest tag", () => {
    expect(compareVersions("v1.10.0", "1.9.9")).toBe(1);
    expect(compareVersions("1.0.0-beta.2", "1.0.0")).toBe(-1);
    expect(
      newerVersions(
        ["1.0.0", "1.1.0", "1.2.0-beta.1", "v1.2.0", "1.3.0", "nightly"],
        "1.0.0",
        "1.2.0",
      ),
    ).toEqual(["1.1.0", "v1.2.0"]);
    expect(goProxyPath("github.com/router-for-me/CLIProxyAPI/v8")).toBe(
      "github.com/router-for-me/!c!l!i!proxy!a!p!i/v8",
    );
  });

  it("reads npm, Go proxy and Git tag releases and reports lookups that fail", async () => {
    const io = fakeIO(
      {
        "npm view tool dist-tags.latest versions --json": JSON.stringify({
          "dist-tags.latest": "1.2.4",
          versions: ["1.2.3", "1.2.4", "1.2.5"],
        }),
        "git -c protocol.version=2 ls-remote --tags --refs https://github.com/example/tool.git":
          "a\trefs/tags/v1.2.3\nb\trefs/tags/v1.3.0\nc\trefs/tags/nightly\nd\trefs/tags/v2.0.0-rc.1\n",
      },
      {
        "https://proxy.golang.org/example.com/!tool/v8/@v/list": {
          status: 200,
          body: "v8.0.1\nv8.0.2\n",
        },
        "https://proxy.golang.org/example.com/!tool/v9/@latest": {
          status: 200,
          body: JSON.stringify({ Version: "v9.0.0" }),
        },
      },
    );
    expect(await lookupRelease({ type: "npm", package: "tool" }, io)).toEqual({
      source: "npm tool",
      latest: "1.2.4",
      versions: ["1.2.3", "1.2.4", "1.2.5"],
    });
    expect(await lookupRelease({ type: "git-tags", repo: "example/tool" }, io)).toEqual({
      source: "tags example/tool",
      latest: "v1.3.0",
      versions: ["v1.2.3", "v1.3.0", "v2.0.0-rc.1"],
    });
    expect(await lookupRelease({ type: "go", module: "example.com/Tool/v8" }, io)).toEqual({
      source: "go example.com/Tool/v8",
      latest: "v8.0.2",
      versions: ["v8.0.1", "v8.0.2"],
      note: "new major module example.com/Tool/v9 v9.0.0",
    });
    expect(await lookupRelease({ type: "npm", package: "other" }, io)).toEqual({
      source: "npm other",
      error: "offline: npm view other dist-tags.latest versions --json",
    });
  });

  it("takes each source's review base from its own pin or review", () => {
    const record = parseUpstreamSources(
      JSON.stringify(
        sources({
          sources: [
            { type: "npm", package: "tool" },
            { type: "npm", package: "tool-next", basePin: "ci" },
            { type: "npm", package: "tool-next-client", basePin: "ci", reviewedThrough: "2.1.0" },
          ],
          pins: [
            { name: "ci", file: "ci.yml", pattern: "v(\\S+)", value: "2.0.0" },
            {
              name: "minimum",
              file: "src/compat.ts",
              constant: "TOOL_MINIMUM_VERSION",
              value: "1.2.3",
            },
          ],
        }),
      ),
    );
    const entry = record.upstreams[0]!;
    if (entry.kind !== "version") throw new Error("expected a version upstream");
    expect(entry.sources.map((source) => reviewBase(entry, source))).toEqual([
      "1.2.3",
      "2.0.0",
      "2.1.0",
    ]);
    expect(reviewBase({ ...entry, reviewedThrough: "1.4.0" }, entry.sources[0])).toBe("1.4.0");
    expect(() =>
      parseUpstreamSources(
        JSON.stringify(sources({ sources: [{ type: "npm", package: "tool", basePin: "nope" }] })),
      ),
    ).toThrow("basePin names no pin of tool");
  });

  it("reports a pin pattern that matches without capturing", () => {
    const { root } = workspace();
    expect(
      readPin(root, {
        name: "x",
        file: "ci.yml",
        pattern: "tool-version(?:: (nothing))?",
        value: "1",
      }),
    ).toEqual({ problem: "/tool-version(?:: (nothing))?/ matched but captured nothing in ci.yml" });
  });

  it("keeps a Go module's versions when the next-major probe fails", async () => {
    const io: LookupIO = {
      run: async () => "",
      fetch: async (url) => {
        if (url.endsWith("/@v/list")) return { status: 200, body: "v1.0.0\nv1.1.0\n" };
        if (url === "https://proxy.golang.org/example.com/tool/v2/@latest")
          return { status: 200, body: "{" };
        throw new Error("offline");
      },
    };
    expect(await lookupRelease({ type: "go", module: "example.com/tool" }, io)).toEqual({
      source: "go example.com/tool",
      latest: "v1.1.0",
      versions: ["v1.0.0", "v1.1.0"],
    });
  });

  it("reads the GitHub head and how far it is past the synced commit", async () => {
    const sha = "b".repeat(40);
    const base = "a".repeat(40);
    const io = fakeIO(
      {},
      {
        "https://api.github.com/repos/example/tool/commits/main": { status: 200, body: `${sha}\n` },
        [`https://api.github.com/repos/example/tool/compare/${base}...${sha}?per_page=1`]: {
          status: 200,
          body: JSON.stringify({ ahead_by: 7 }),
        },
      },
    );
    expect(await lookupRemoteHead("example/tool", "main", base, io)).toEqual({ sha, aheadBy: 7 });
    expect(await lookupRemoteHead("example/missing", "main", base, io)).toEqual({
      error: "GitHub returned 404",
    });
  });

  it("runs verify, status and plan from the command line for a version upstream", () => {
    const { root, write } = workspace();
    write("docs/upstreams.json", JSON.stringify(withFingerprint(root)));
    const verified = cli(root, "verify");
    expect(verified.status).toBe(0);
    expect(verified.stdout).toContain("upstreams OK");

    write("src/compat.ts", 'export const TOOL_MINIMUM_VERSION = "1.3.0";\n');
    const failed = cli(root, "verify", "--upstream", "tool");
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain(
      "problem: tool.minimum: src/compat.ts has 1.3.0, the record has 1.2.3.",
    );
    expect(failed.stdout).toContain("upstreams FAILED");

    const status = cli(root, "status", "--offline");
    expect(status.status).toBe(0);
    expect(status.stdout).toContain("pins: minimum 1.2.3 (code has 1.3.0), ci 1.2.3");
    expect(status.stdout).toContain("reviewed through: none recorded (review from 1.2.3)");
    expect(status.stdout).toContain(
      "data tool-chains: data.ts, upstream ref unknown, claimed 1.2.0",
    );

    const plan = cli(root, "plan", "--upstream", "tool");
    expect(plan.status).toBe(1);
    expect(plan.stderr).toContain(
      "tool is a version upstream; plan and preflight only take git-ledger upstreams.",
    );
    expect(cli(root, "status", "--upstream", "nope", "--offline").stderr).toContain(
      'Unknown upstream "nope".',
    );
    const data = cli(root, "status", "--upstream", "tool-chains", "--offline");
    expect(data.status).toBe(0);
    expect(data.stdout).toContain("tool (version) Tool");
    expect(data.stdout).toContain("open tool-chains-ref: unknown ref");
  });

  it("keeps the repository record in step with the pins and data in code", () => {
    const record = parseUpstreamSources(
      NodeFS.readFileSync(NodePath.join(repoRoot, "docs/upstreams.json"), "utf8"),
    );
    expect(verifyUpstreamSources(repoRoot, record).problems).toEqual([]);
    expect(record.upstreams.map((entry) => `${entry.kind}:${entry.name}`)).toEqual([
      "git-ledger:t3",
      "version:omo",
      "data:omo-role-chains",
      "data:omo-model-profiles",
      "data:omo-icon",
      "version:omp",
      "version:pi",
      "version:opencode",
      "version:cliproxyapi",
    ]);
  });
});
