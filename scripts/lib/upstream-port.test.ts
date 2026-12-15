import { execFileSync } from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  describeCommits,
  ledgerSkeleton,
  listRange,
  normalizeDisposition,
  parseSyncRecord,
  planLanes,
  preflight,
  verifySyncRecord,
} from "./upstream-port.ts";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cox-upstream-port-test-"));
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: root, encoding: "utf8" },
    ).trim();
  const write = (relative: string, contents: string) => {
    NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, relative)), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(root, relative), contents);
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "upstream");
  write("apps/web/x.ts", "one\n");
  write("packages/shared/s.ts", "s\n");
  const fork = commit("fork point");
  write("apps/web/x.ts", "two\n");
  const web = commit("fix(web): two (#1)");
  write("apps/mobile-nitro/n.ts", "nitro\n");
  const nitro = commit("fix(mobile): nitro (#2)");
  write("packages/shared/s.ts", "s2\n");
  const shared = commit("fix(shared): s2 (#3)");
  git("checkout", "-q", "--orphan", "cox");
  git("rm", "-rq", "--cached", ".");
  NodeFS.rmSync(NodePath.join(root, "apps"), { recursive: true, force: true });
  write("apps/web/x.ts", "one\n");
  write("packages/shared/s.ts", "s2\n");
  write("cox.txt", "cox\n");
  const cox = commit("cox");
  return { root, git, write, commit, fork, web, nitro, shared, cox };
}

describe("upstream port tooling", () => {
  it("describes, groups and preflights a range without touching the checkout index", () => {
    const repo = fixture();
    repo.write("cox.txt", "staged change\n");
    repo.git("add", "cox.txt");
    const index = NodeFS.readFileSync(NodePath.join(repo.root, ".git/index"));
    const status = repo.git("status", "--porcelain");

    const shas = listRange(repo.root, repo.fork, repo.shared);
    expect(shas).toEqual([repo.web, repo.nitro, repo.shared]);
    const commits = describeCommits(repo.root, shas, repo.cox);
    expect(commits.map((commit) => commit.area)).toEqual(["web", "mobile", "shared"]);
    expect(commits[1]?.absent).toEqual(["apps/mobile-nitro/n.ts"]);
    expect(commits[1]?.hints).toEqual([
      "upstream Nitro mobile app",
      "no touched path exists in Cox",
    ]);
    expect(commits[0]?.hints).toEqual([]);
    expect(planLanes(commits, 1).map((lane) => lane.name)).toEqual(["web", "mobile", "shared"]);

    const scratch = NodeFS.mkdtempSync(
      NodePath.join(NodeOS.tmpdir(), "cox-upstream-port-scratch-"),
    );
    roots.push(scratch);
    const checks = preflight(repo.root, repo.cox, shas, NodePath.join(scratch, "check.index"));
    expect(checks.map((check) => check.verdict)).toEqual(["applies", "applies", "already-present"]);
    expect(NodeFS.existsSync(NodePath.join(scratch, "check.index"))).toBe(false);
    expect(NodeFS.readFileSync(NodePath.join(repo.root, ".git/index"))).toEqual(index);
    expect(repo.git("status", "--porcelain")).toBe(status);
    expect(ledgerSkeleton(commits).split("\n")[1]).toBe(
      `${repo.web}\t\tfix(web): two (#1)\t\t\tapps/web/x.ts`,
    );
  });

  it("verifies contiguous ledgers and tracks deferred commits until a later round closes them", () => {
    const repo = fixture();
    const header = "upstream_sha\tdecision\tsubject\n";
    repo.write(
      "ledgers/one.tsv",
      `${header}${repo.web}\tported\tfix(web): two (#1)\n${repo.nitro}\tdeferred\tfix(mobile): nitro (#2)\n`,
    );
    repo.write(
      "ledgers/two.tsv",
      `${header}${repo.shared}\talready_present_verified\tfix(shared): s2 (#3)\n${repo.nitro}\texcluded\tfix(mobile): nitro (#2)\n`,
    );
    const round = (base: string, head: string, ledger: string) => ({
      date: ledger,
      base,
      head,
      ledger: `ledgers/${ledger}.tsv`,
      shaColumn: "upstream_sha",
      dispositionColumn: "decision",
    });
    const record = parseSyncRecord(
      JSON.stringify({
        upstream: { remote: "upstream", url: "https://example.com/t3.git", branch: "main" },
        forkPoint: repo.fork,
        syncedThrough: repo.shared,
        rounds: [round(repo.fork, repo.nitro, "one"), round(repo.nitro, repo.shared, "two")],
        open: [],
      }),
    );
    const report = verifySyncRecord(repo.root, repo.root, record);
    expect(report.problems).toEqual([]);
    expect(report.rounds.map((entry) => entry.carried)).toEqual([0, 1]);

    const partial = verifySyncRecord(repo.root, repo.root, {
      ...record,
      syncedThrough: repo.nitro,
      rounds: record.rounds.slice(0, 1),
    });
    expect(partial.ok).toBe(false);
    expect(partial.open.map((item) => item.sha)).toEqual([repo.nitro]);
    expect(partial.problems).toEqual([
      `open item ${repo.nitro} (ledgers/one.tsv) is missing from the record.`,
    ]);

    const stray = verifySyncRecord(repo.root, repo.root, {
      ...record,
      open: [{ sha: repo.cox, disposition: "deferred", ledger: "ledgers/one.tsv", subject: "cox" }],
    });
    expect(stray.problems).toEqual([`recorded open item ${repo.cox} appears in no ledger.`]);

    const missing = verifySyncRecord(repo.root, repo.root, {
      ...record,
      rounds: [round(repo.fork, "a".repeat(40), "one"), ...record.rounds.slice(1)],
    });
    expect(missing.ok).toBe(false);
    expect(missing.problems[0]).toContain("is not a range in this repository");

    repo.write(
      "ledgers/one.tsv",
      `${header}${repo.web}\tported\tfix(web): two (#1)\n${repo.nitro}\tpending-verification\tfix(mobile): nitro (#2)\n`,
    );
    repo.write(
      "ledgers/two.tsv",
      `${header}${repo.shared}\tequivalent\tfix(shared): s2 (#3)\n${repo.nitro}\tverified-automated\tfix(mobile): nitro (#2)\n`,
    );
    const automated = verifySyncRecord(repo.root, repo.root, record);
    expect(automated.problems).toEqual([]);
    expect(automated.open).toEqual([]);

    repo.write("ledgers/two.tsv", `${header}${repo.nitro}\texcluded\tfix(mobile): nitro (#2)\n`);
    const gap = verifySyncRecord(repo.root, repo.root, record);
    expect(gap.problems).toEqual([`two: ${repo.shared} has no disposition.`]);
  });

  it("describes and preflights a merge by its first-parent diff", () => {
    const repo = fixture();
    repo.git("checkout", "-q", "-b", "side", repo.fork);
    repo.write("packages/shared/side.ts", "side\n");
    repo.commit("side");
    repo.git("checkout", "-q", "upstream");
    repo.git("-c", "user.name=Fixture", "merge", "-q", "--no-ff", "-m", "merge side", "side");
    const merge = repo.git("rev-parse", "HEAD");
    const [described] = describeCommits(repo.root, [merge], repo.cox);
    expect(described?.merge).toBe(true);
    expect(described?.files).toEqual(["packages/shared/side.ts"]);
    const scratch = NodeFS.mkdtempSync(
      NodePath.join(NodeOS.tmpdir(), "cox-upstream-port-scratch-"),
    );
    roots.push(scratch);
    const [check] = preflight(repo.root, repo.cox, [merge], NodePath.join(scratch, "check.index"));
    expect(check?.verdict).toBe("applies");
  });

  it("maps every historical disposition onto the unified vocabulary", () => {
    expect(normalizeDisposition("implemented-verified")).toBe("adapted");
    expect(normalizeDisposition("implemented-unverified")).toBe("pending-verification");
    expect(normalizeDisposition("superseded")).toBe("equivalent");
    expect(normalizeDisposition("ported_with_verified_exclusions")).toBe("adapted");
    expect(normalizeDisposition("excluded_verified")).toBe("excluded");
    expect(normalizeDisposition("Ported")).toBe("ported");
    expect(normalizeDisposition("verified-automated")).toBe("verified-automated");
    expect(normalizeDisposition("partly ported")).toBeUndefined();
  });
});
