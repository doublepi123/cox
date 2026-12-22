import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const workflowPath = new URL("../.openchamber/workflows/upstream-port.js", import.meta.url);
const helperPath = new URL("../scripts/upstream-port-snapshot.mjs", import.meta.url);
const source = await readFile(workflowPath, "utf8");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const FLASH = "us/deepseek-flash";
const GPT = "us/gpt-6.3-astra";
const COX_BASE = "a".repeat(40);
const MERGE_COMMIT = "d".repeat(40);
const RELEASE_COMMIT = "e".repeat(40);
const UPSTREAMS = ["t3", "omo", "omp", "pi", "opencode", "cliproxyapi", "dsh"];
const REQUIRED_GATES = [
  "node scripts/upstream-port.ts verify",
  "pnpm typecheck",
  "pnpm test",
  "pnpm build",
];
const FLASH_PHASES = new Set([
  "Prepare",
  "Check",
  "Setup",
  "Implement",
  "Repair",
  "Integrate",
  "Test",
  "Merge",
  "Release",
]);
const GPT_PHASES = new Set(["Scope", "Review", "Audit"]);
const SOURCE_DEFS = {
  t3: [
    {
      source: "github main",
      type: "github",
      line: "main",
      primary: true,
      base: "b".repeat(40),
      target: "c".repeat(40),
      newCount: 2,
    },
  ],
  omo: [
    {
      source: "npm omo-ai",
      type: "npm",
      line: "main",
      primary: true,
      base: "5.1.141",
      target: "5.1.148",
      newCount: 3,
    },
    {
      source: "tags code-yeongyu/oh-my-openagent",
      type: "tags",
      line: "main",
      primary: false,
      base: "5.1.141",
      target: "5.1.148",
      newCount: 3,
    },
  ],
  omp: [
    {
      source: "npm @oh-my-pi/pi-coding-agent",
      type: "npm",
      line: "main",
      primary: true,
      base: "19.8.1",
      target: "19.9.0",
      newCount: 1,
    },
    {
      source: "tags can1357/oh-my-pi",
      type: "tags",
      line: "main",
      primary: false,
      base: "19.8.1",
      target: "19.9.0",
      newCount: 1,
    },
  ],
  pi: [
    {
      source: "npm @earendil-works/pi-coding-agent",
      type: "npm",
      line: "main",
      primary: true,
      base: "0.80.5",
      target: "1.10.0",
      newCount: 5,
    },
    {
      source: "tags earendil-works/pi",
      type: "tags",
      line: "main",
      primary: false,
      base: "0.80.5",
      target: "1.10.0",
      newCount: 5,
    },
  ],
  opencode: [
    {
      source: "npm opencode-ai",
      type: "npm",
      line: "v1",
      primary: true,
      base: "1.19.6",
      target: "1.19.7",
      newCount: 1,
    },
    {
      source: "npm @opencode/cli",
      type: "npm",
      line: "v2",
      primary: true,
      base: "2.6.3",
      target: "2.6.4",
      newCount: 1,
    },
    {
      source: "npm @opencode-ai/sdk",
      type: "npm",
      line: "v1",
      primary: true,
      base: "1.19.6",
      target: "1.19.7",
      newCount: 1,
    },
    {
      source: "npm @opencode/client",
      type: "npm",
      line: "v2",
      primary: true,
      base: "2.6.3",
      target: "2.6.4",
      newCount: 1,
    },
    {
      source: "tags anomalyco/opencode",
      type: "tags",
      line: "v2",
      primary: false,
      base: "2.6.3",
      target: "2.6.4",
      newCount: 1,
    },
  ],
  cliproxyapi: [
    {
      source: "go github.com/router-for-me/CLIProxyAPI/v8",
      type: "go",
      line: "main",
      primary: true,
      base: "v8.0.53",
      target: "v8.1.31",
      newCount: 4,
    },
    {
      source: "tags router-for-me/CLIProxyAPI",
      type: "tags",
      line: "main",
      primary: false,
      base: "v8.0.53",
      target: "v8.1.31",
      newCount: 4,
    },
  ],
  dsh: [
    {
      source: "npm @deepseek-ai/dsh",
      type: "npm",
      line: "version",
      primary: true,
      base: "0.2.2-rc.5",
      target: "0.3.0-rc.4",
      newCount: 9,
    },
    {
      source: "head AndPuQing/dsh-acp-plus",
      type: "head",
      line: "commit",
      primary: true,
      base: "d595dae88948b14484c09a72eab71fcbf6fcb4e2",
      target: "6f5e0411c500488f692f64770a6d469fe9d2409a",
      newCount: 3,
    },
  ],
};

function treeId(value) {
  return value.toString(16).padStart(40, "0");
}

function sourceUpdated(name, source, scenario) {
  const key = `${name}:${source}`;
  if (scenario.sourceUpdates && Object.hasOwn(scenario.sourceUpdates, key))
    return scenario.sourceUpdates[key];
  return (scenario.updates ?? ["omo"]).includes(name);
}

function updatedNames(scenario) {
  return UPSTREAMS.filter((name) =>
    SOURCE_DEFS[name].some((item) => item.primary && sourceUpdated(name, item.source, scenario)),
  );
}

function capabilitiesFor(name, scenario) {
  if (scenario.capabilities && Object.hasOwn(scenario.capabilities, name))
    return scenario.capabilities[name];
  if (name === "omp") {
    return [
      {
        id: "omp-command-metadata",
        kind: "rpc",
        sinceVersion: "19.9.0",
        decision: "not-applicable",
        reason: "命令元数据由 commands.ts 处理",
      },
    ];
  }
  if (name === "dsh") {
    return [
      {
        id: "dsh-acp-capabilities",
        kind: "acp",
        sinceVersion: "0.3.0-rc.4",
        decision: "adopt",
        reason: "ACP 新能力",
      },
    ];
  }
  return undefined;
}

function buildCheck(name, root, scenario) {
  const sourceResults = SOURCE_DEFS[name].map((def) => {
    const updated = sourceUpdated(name, def.source, scenario);
    const base = {
      source: def.source,
      base: def.base,
      target: updated ? def.target : def.base,
      newCount: updated ? def.newCount : 0,
      unavailable: false,
      error: "",
    };
    if (def.type === "head") {
      base.comparison =
        base.base === base.target
          ? {
              status: "identical",
              aheadBy: 0,
              behindBy: 0,
              baseVerified: true,
              targetVerified: true,
            }
          : {
              status: "ahead",
              aheadBy: base.newCount,
              behindBy: 0,
              baseVerified: true,
              targetVerified: true,
            };
      if (scenario.dshComparison) base.comparison = { ...scenario.dshComparison };
    }
    const override = scenario.sourceOverrides?.[`${name}:${def.source}`];
    const result = override ? { ...base, ...override } : base;
    const alias = scenario.sourceAliases?.[`${name}:${def.source}`];
    return alias ? { ...result, source: alias } : result;
  });
  const custom = scenario.checkCustom?.[name];
  if (custom === "missing") sourceResults.pop();
  if (custom === "duplicate") sourceResults.push({ ...sourceResults[0] });
  if (custom === "unavailable" || custom === "exit0Unavailable") {
    sourceResults[0] = {
      ...sourceResults[0],
      unavailable: true,
      error: "status printed unavailable (timeout)",
    };
  }
  if (custom === "countMismatch") {
    sourceResults[0] = {
      ...sourceResults[0],
      target: `${sourceResults[0].target}-drift`,
      newCount: 0,
    };
  }
  if (custom === "badSha") {
    sourceResults[0] = { ...sourceResults[0], base: "not-a-full-sha" };
  }
  if (custom === "duplicateAlias") {
    const tags = sourceResults.find((entry) => entry.source.startsWith("tags "));
    if (tags) sourceResults.push({ ...tags, source: tags.source.replace(/^tags /, "git-tags ") });
  }
  const capabilities = capabilitiesFor(name, scenario);
  return {
    upstream: name,
    ok: true,
    sourceResults,
    ...(capabilities ? { capabilities } : {}),
    recommendation:
      name === "dsh" && scenario.dshRecommendation ? scenario.dshRecommendation : "follow",
    summary: `${name} 检查摘要`,
    impact: "medium",
    licenseBoundary: name === "omo" ? "SUL：只取行为和数据，不复制实现代码" : "保持许可证与署名",
    recordPlan: name === "t3" ? "逐条台账与同步记录" : "版本、数据、开放项与审计说明",
    evidence: [`${root}/checks/${name}/check.md`],
    problems: [],
    ...(name === "dsh"
      ? {
          compatibility: scenario.dshCompatibility ?? {
            node: "compatible",
            peer: "compatible",
            provider: "compatible",
          },
        }
      : {}),
  };
}

async function runWorkflow(scenario = {}) {
  const state = {
    root: null,
    checks: {},
    selected: [],
    laneFp: {},
    laneCounter: 0,
    integrationFp: treeId(5000),
    integrationCounter: 0,
    events: [],
    calls: [],
    asks: [],
    logs: [],
    stepCalls: [],
    active: 0,
    maxActive: 0,
    responses: new Map(),
    respondedIds: [],
    askAnswers: {},
    replayedAgents: [],
    replayedAsks: [],
  };
  const mergeAnswers = scenario.mergeAnswers ? [...scenario.mergeAnswers] : null;
  const releaseAnswers = scenario.releaseAnswers ? [...scenario.releaseAnswers] : null;
  const stepCache = scenario.stepCache ?? new Map();

  const step = (name, fn) => {
    state.stepCalls.push(name);
    if (stepCache.has(name)) return stepCache.get(name);
    const value = fn();
    stepCache.set(name, value);
    return value;
  };
  const parallel = (items) => Promise.all(items.map((fn) => Promise.resolve().then(fn)));
  const log = (message) => state.logs.push(String(message));
  const agent = async (prompt, options) => {
    assert.equal(typeof prompt, "string");
    assert.ok(prompt.length > 0);
    assert.ok(options && typeof options === "object");
    assert.equal(typeof options.id, "string");
    assert.ok(options.id.length > 0);
    assert.equal(typeof options.label, "string");
    assert.ok(options.label.length > 0);
    assert.equal(typeof options.schema, "object");
    assert.ok(FLASH_PHASES.has(options.phase) || GPT_PHASES.has(options.phase));
    if (FLASH_PHASES.has(options.phase)) assert.equal(options.model, FLASH, `${options.id} model`);
    if (GPT_PHASES.has(options.phase)) assert.equal(options.model, GPT, `${options.id} model`);
    const laneRepair = /^repair-(.+)-r(\d+)$/.exec(options.id);
    if (laneRepair) {
      const round = Number(laneRepair[2]);
      assert.equal(
        options.forkFrom,
        round === 1 ? `impl-${laneRepair[1]}` : `repair-${laneRepair[1]}-r${round - 1}`,
      );
    } else {
      const integrationRepair = /^integration-repair-(\d+)$/.exec(options.id);
      if (integrationRepair) {
        const round = Number(integrationRepair[1]);
        assert.equal(
          options.forkFrom,
          round === 1 ? "integration-assemble" : `integration-repair-${round - 1}`,
        );
      } else {
        assert.equal(options.forkFrom, undefined);
      }
    }
    state.active += 1;
    state.maxActive = Math.max(state.maxActive, state.active);
    state.calls.push({
      id: options.id,
      phase: options.phase,
      model: options.model,
      prompt,
      options,
    });
    state.events.push({ type: "agent", id: options.id, phase: options.phase });
    await Promise.resolve();
    let result = null;
    try {
      const replay = scenario.replayCache?.responses;
      if (replay && Object.hasOwn(replay, options.id)) {
        state.replayedAgents.push(options.id);
        result = replay[options.id];
      } else {
        result = await respond(options, prompt, state, scenario);
        state.respondedIds.push(options.id);
        state.responses.set(options.id, result);
      }
    } finally {
      state.active -= 1;
    }
    return result;
  };
  const ask = async (question, options) => {
    assert.equal(typeof question, "string");
    assert.ok(question.length > 0);
    assert.ok(question.length < 2000, `ask too long: ${question.length}`);
    assert.ok(question.length < 600, `ask should be short: ${question.length}`);
    assert.ok(Array.isArray(options.choices) && options.choices.length > 0);
    const kind = question.includes("拟发布版本")
      ? "release"
      : question.includes("合入主干")
        ? "merge"
        : "other";
    state.asks.push({ kind, question, choices: [...options.choices] });
    state.events.push({ type: "ask", kind });
    if (scenario.replayCache?.asks && Object.hasOwn(scenario.replayCache.asks, kind)) {
      state.replayedAsks.push(kind);
      state.askAnswers[kind] = scenario.replayCache.asks[kind];
      return scenario.replayCache.asks[kind];
    }
    let answer = null;
    if (kind === "merge") {
      answer =
        mergeAnswers && mergeAnswers.length > 0
          ? mergeAnswers.shift()
          : { choice: "合入主干并推送", note: "" };
    } else if (kind === "release") {
      answer =
        releaseAnswers && releaseAnswers.length > 0
          ? releaseAnswers.shift()
          : { choice: "批准本次发布", note: "" };
    }
    state.askAnswers[kind] = answer;
    return answer;
  };
  const body = source.replace(
    /^export const meta =/m,
    "const meta = globalThis.__upstreamPortMeta =",
  );
  const fn = new AsyncFunction("agent", "ask", "step", "parallel", "log", "args", body);
  const result = await fn(agent, ask, step, parallel, log, scenario.args ?? {});
  const meta = globalThis.__upstreamPortMeta;
  delete globalThis.__upstreamPortMeta;
  assert.ok(state.calls.length <= 200, `too many agent calls: ${state.calls.length}`);
  assert.ok(state.maxActive <= 8, `too much concurrency: ${state.maxActive}`);
  return { result, meta, ...state };
}

async function respond(options, prompt, state, scenario) {
  const id = options.id;
  if (id === "prepare") {
    const token = /Unique run id\/port token: ([A-Za-z0-9-]+)/.exec(prompt)?.[1];
    assert.ok(token, "prepare prompt must carry unique run id");
    if (scenario.prepareFailure === "null") return null;
    if (scenario.prepareFailure === "empty") return {};
    const root = scenario.prepareBadRoot
      ? "/tmp/opencode/evil;rm"
      : `/home/test/.cache/cox-work/port-${token}-fix001`;
    state.root = scenario.prepareBadRoot ? null : root;
    return {
      ok: true,
      root,
      repo: "/home/lcy/code/cox",
      coxBase: COX_BASE,
      branch: "main",
      initialStatus: scenario.prepareDirty ? " M apps/server/src/example.ts" : "",
      evidence: `${root}/evidence/baseline.txt`,
      problems: [],
    };
  }
  if (id.startsWith("check-")) {
    const name = id.slice("check-".length);
    if (scenario.failCheck === name) {
      if (scenario.failCheckKind === "problems") {
        return { ...buildCheck(name, state.root, scenario), problems: ["lookup unavailable"] };
      }
      if (scenario.failCheckKind === "empty") return {};
      if (scenario.failCheckKind === "okFalse") {
        return {
          ...buildCheck(name, state.root, scenario),
          ok: false,
          problems: ["lookup unavailable"],
        };
      }
      return null;
    }
    const check = buildCheck(name, state.root, scenario);
    state.checks[name] = check;
    return check;
  }
  if (id === "scope") {
    if (scenario.scopeFailure === "null") return null;
    if (scenario.scopeFailure === "empty") return {};
    if (scenario.scopeFailure === "problems") {
      return {
        report: "有缺失",
        noUpdate: false,
        selected: [],
        skipped: [],
        problems: ["证据缺失"],
      };
    }
    const updated = updatedNames(scenario);
    const requested = scenario.scopeSelect ?? updated;
    if (scenario.scopeFailure === "badWhitelist") {
      return {
        report: "选择未知上游",
        noUpdate: false,
        selected: [
          { upstream: "cursor", plan: "p", recordPlan: "r", licenseBoundary: "l", checks: ["c"] },
        ],
        skipped: updated.map((name) => ({ upstream: name, reason: "x" })),
        problems: [],
      };
    }
    if (scenario.scopeFailure === "selectNoUpdate") {
      const unupdated = UPSTREAMS.find((name) => !updated.includes(name));
      return {
        report: "选择无更新上游",
        noUpdate: false,
        selected: [
          {
            upstream: unupdated,
            plan: "p",
            recordPlan: "r",
            licenseBoundary: "l",
            checks: ["c"],
          },
        ],
        skipped: updated.map((name) => ({ upstream: name, reason: "x" })),
        problems: [],
      };
    }
    const selected = updated
      .filter((name) => requested.includes(name))
      .map((name) => ({
        upstream: name,
        plan: `按范围移植 ${name} 的固定来源线改动`,
        recordPlan: "按手册更新台账与记录",
        licenseBoundary: name === "omo" ? "SUL：只取行为和数据" : "保持许可与署名",
        checks: ["node scripts/upstream-port.ts verify"],
        adoptions:
          scenario.scopeAdoptions?.[name] ??
          (state.checks[name]?.capabilities ?? [])
            .filter((cap) => cap.decision === "adopt")
            .map((cap) => cap.id),
      }));
    const skipped = updated
      .filter((name) => !requested.includes(name))
      .map((name) => ({
        upstream: name,
        reason: "本轮暂不跟进",
        ...(scenario.scopeSkippedAdoptions?.[name]
          ? { adoptions: scenario.scopeSkippedAdoptions[name] }
          : {}),
      }));
    state.selected = selected.map((entry) => entry.upstream);
    return {
      report: `本轮范围判断：选择 ${state.selected.join("、") || "无"}。`,
      noUpdate: updated.length === 0,
      selected,
      skipped,
      problems: [],
    };
  }
  if (id === "setup-worktrees") {
    if (scenario.setupFailure === "null") return null;
    if (scenario.setupFailure === "empty") return {};
    const selectedNames =
      /selected upstreams \(validated\): ([^.]+)\./
        .exec(prompt)?.[1]
        ?.split(", ")
        .filter(Boolean) ?? state.selected;
    state.selected = selectedNames;
    return {
      ok: true,
      integrationWorktree: `${state.root}/integration`,
      lanes: selectedNames.map((name) => ({
        upstream: name,
        worktree: `${state.root}/lanes/${name}`,
        head: COX_BASE,
      })),
      evidence: `${state.root}/evidence/worktrees.txt`,
      problems: [],
    };
  }
  if (id.startsWith("impl-")) {
    const name = id.slice("impl-".length);
    if (scenario.implementFailure === "null") return null;
    if (scenario.implementFailure === "problems") {
      return {
        upstream: name,
        worktree: `${state.root}/lanes/${name}`,
        head: COX_BASE,
        ok: false,
        summary: "",
        fingerprint: "",
        changedFiles: [],
        untrackedFiles: [],
        tests: [],
        redTests: [],
        recordsUpdated: [],
        licenseBoundary: "",
        evidence: [],
        problems: ["无法完成"],
      };
    }
    state.laneFp[name] = treeId(1000 + state.laneCounter);
    state.laneCounter += 1;
    const greenExit = scenario.implementGreenFail ? 1 : 0;
    return {
      upstream: name,
      worktree: `${state.root}/lanes/${name}`,
      head: COX_BASE,
      ok: true,
      summary: `实现 ${name}`,
      fingerprint: state.laneFp[name],
      changedFiles: ["apps/server/src/example.ts"],
      untrackedFiles: ["docs/upstream-audit-2026-12-18/commits.tsv"],
      tests: scenario.implementMissingTests
        ? []
        : [
            {
              command: "pnpm --filter @t3tools/provider-omo test",
              exitCode: greenExit,
              evidence: `${state.root}/evidence/${name}/green.log`,
            },
          ],
      redTests: scenario.implementMissingRedTests
        ? []
        : [
            {
              command: "pnpm --filter @t3tools/provider-omo test -- red",
              exitCode: 1,
              evidence: `${state.root}/evidence/${name}/red.log`,
              note: "预期红测在修复前失败",
            },
          ],
      recordsUpdated: ["docs/upstreams.json"],
      licenseBoundary: "保持许可与边界",
      evidence: [`${state.root}/evidence/${name}/implementation.log`],
      problems: [],
    };
  }
  if (id.startsWith("review-")) {
    const match = /^review-(.+)-r(\d+)$/.exec(id);
    const name = match[1];
    const round = Number(match[2]);
    if (scenario.reviewFailure === name && round === 0) return null;
    const plan = scenario.reviewPlan?.[name] ?? [];
    const verdict = plan[round] ?? plan.at(-1) ?? "approve";
    const review = {
      upstream: name,
      worktree: `${state.root}/lanes/${name}`,
      head: COX_BASE,
      fingerprint: scenario.reviewWrongFingerprint ? treeId(999999) : state.laneFp[name],
      verdict,
      summary: verdict === "approve" ? `审核通过 ${name}` : `审核拒绝 ${name} 第 ${round + 1} 轮`,
      blockingIssues: verdict === "reject" ? [`仍有未修复阻塞项 ${round + 1}`] : [],
      requiredFixes: verdict === "reject" ? ["修复阻塞项并重跑测试"] : [],
      checksVerified: ["green.log"],
      evidence: [`${state.root}/evidence/${name}/review-${round}.md`],
      problems: [],
    };
    const override = scenario.reviewOverrides?.[`${name}:${round}`];
    return override ? { ...review, ...override } : review;
  }
  if (id.startsWith("repair-")) {
    const match = /^repair-(.+)-r(\d+)$/.exec(id);
    const name = match[1];
    const round = Number(match[2]);
    if (scenario.repairFailure === name && round === 1) return null;
    state.laneFp[name] = treeId(2000 + state.laneCounter);
    state.laneCounter += 1;
    return {
      upstream: name,
      worktree: `${state.root}/lanes/${name}`,
      head: COX_BASE,
      ok: true,
      summary: `返修摘要 ${name} 第 ${round} 轮`,
      repairedIssues: [`已修复独立审核阻塞项 ${round}`],
      fingerprint: state.laneFp[name],
      changedFiles: ["apps/server/src/example.ts"],
      untrackedFiles: ["docs/upstream-audit-2026-12-18/commits.tsv"],
      tests: [
        {
          command: "pnpm --filter @t3tools/provider-omo test",
          exitCode: 0,
          evidence: `${state.root}/evidence/${name}/repair-${round}/green.log`,
        },
      ],
      redTests: [
        {
          command: "pnpm --filter @t3tools/provider-omo test -- red",
          exitCode: 1,
          evidence: `${state.root}/evidence/${name}/repair-${round}/red.log`,
          note: "预期红测",
        },
      ],
      evidence: [`${state.root}/evidence/${name}/repair-${round}/repair.log`],
      problems: [],
    };
  }
  if (id === "integration-assemble") {
    if (scenario.integrationFailure === "null") return null;
    state.integrationFp = treeId(5000);
    return {
      ok: true,
      head: COX_BASE,
      fingerprint: state.integrationFp,
      changedFiles: ["apps/server/src/example.ts"],
      untrackedFiles: ["docs/upstream-audit-2026-12-18/commits.tsv"],
      laneCoverage: state.selected.map((name) => ({
        upstream: name,
        head: COX_BASE,
        fingerprint: state.laneFp[name],
      })),
      evidence: [`${state.root}/evidence/integration/manifest.json`],
      problems: [],
    };
  }
  if (id.startsWith("integration-test-")) {
    const round = Number(id.slice("integration-test-".length));
    if (scenario.testFailure === "null") return null;
    const plan = scenario.testPlan ?? [];
    const ok = plan[round] ?? true;
    const fingerprint =
      scenario.testWrongFingerprint || scenario.testFailure === "fingerprint"
        ? treeId(999999)
        : state.integrationFp;
    const commands = REQUIRED_GATES.map((gate) => ({
      command: gate,
      exitCode: ok ? 0 : gate === (scenario.testFailGate ?? "pnpm test") ? 1 : 0,
      evidence: `${state.root}/evidence/integration/test-${round}/${gate.replaceAll(/[^a-z]+/g, "-")}.log`,
    }));
    if (scenario.testMissingGate) {
      const index = commands.findIndex((entry) => entry.command === scenario.testMissingGate);
      if (index >= 0) commands.splice(index, 1);
    }
    if (scenario.testBaselineLint === round || scenario.testBaselineLint === true) {
      commands.push({
        command: "pnpm lint",
        exitCode: 1,
        evidence: `${state.root}/evidence/integration/test-${round}/lint.log`,
      });
      return {
        ok: true,
        head: COX_BASE,
        fingerprint,
        commands,
        baselineFailures: [
          {
            command: "pnpm lint",
            exitCode: 1,
            evidence: `${state.root}/evidence/integration/test-${round}/lint.log`,
            baselineEvidence: `${state.root}/evidence/integration/base-lint.log`,
            reason: "固定基准上未改动文件已有 lint 失败",
          },
        ],
        evidence: [`${state.root}/evidence/integration/test-${round}`],
        problems: [],
      };
    }
    if (scenario.testArbitraryBaseline) {
      const target = commands.find((entry) => entry.command === "pnpm build");
      target.exitCode = 1;
      return {
        ok: true,
        head: COX_BASE,
        fingerprint,
        commands,
        baselineFailures: [
          {
            command: "pnpm build",
            exitCode: 1,
            evidence: target.evidence,
            baselineEvidence: "base-build.log",
            reason: "试图用任意基线豁免抵消构建失败",
          },
        ],
        evidence: [`${state.root}/evidence/integration/test-${round}`],
        problems: [],
      };
    }
    return {
      ok,
      head: COX_BASE,
      fingerprint,
      commands,
      baselineFailures: [],
      evidence: [`${state.root}/evidence/integration/test-${round}`],
      problems: ok ? [] : ["联合测试/构建失败"],
    };
  }
  if (id.startsWith("integration-repair-")) {
    const round = Number(id.slice("integration-repair-".length));
    if (scenario.integrationRepairFailure === "null") return null;
    state.integrationFp = treeId(6000 + state.integrationCounter);
    state.integrationCounter += 1;
    return {
      ok: true,
      head: COX_BASE,
      fingerprint: state.integrationFp,
      summary: `集成返修摘要 第 ${round} 轮`,
      repairedIssues: [`修复集成测试失败 ${round}`],
      evidence: [`${state.root}/evidence/integration/repair-${round}/repair.log`],
      problems: [],
    };
  }
  if (id === "audit-final") {
    if (scenario.auditFailure === "null") return null;
    const reject = scenario.auditReject === true;
    return {
      verdict: reject ? "reject" : "approve",
      head: COX_BASE,
      base: COX_BASE,
      fingerprint: state.integrationFp,
      summary: reject
        ? "最终审核发现阻塞问题，未同意合入。"
        : "最终独立审核通过：范围、记录、许可边界、测试与构建证据一致。",
      askSummary: `本次移植 ${state.selected.join("、")}，修复上游行为并补充测试与记录；风险已写入详细报告。`,
      blockingIssues: reject ? ["最终审核发现遗漏"] : [],
      checksConfirmed: REQUIRED_GATES,
      recordsConfirmed: ["docs/upstreams.json"],
      licenseBoundaryConfirmed: true,
      evidence: [`${state.root}/evidence/audit.md`],
      problems: [],
    };
  }
  if (id === "merge-main") {
    if (scenario.mergeFailure === "null") return null;
    if (scenario.mergeFailure === "empty") return {};
    const base = {
      ok: true,
      status: "merged-pushed",
      commit: MERGE_COMMIT,
      base: COX_BASE,
      fingerprint: state.integrationFp,
      remoteMain: MERGE_COMMIT,
      branch: "main",
      version: "0.2.94",
      message: "已合入主干并推送",
      evidence: [`${state.root}/evidence/merge-state.json`],
      problems: [],
    };
    const result = { ...base, ...scenario.mergeOutcome };
    result.base = COX_BASE;
    result.fingerprint = state.integrationFp;
    result.evidence = [`${state.root}/evidence/merge-state.json`];
    return result;
  }
  if (id === "release-preflight") {
    if (scenario.preflightFailure === "null") return null;
    if (scenario.preflightFailure === "empty") return {};
    const base = {
      ok: true,
      version: "0.2.95",
      tag: "v0.2.95",
      commit: MERGE_COMMIT,
      base: COX_BASE,
      fingerprint: state.integrationFp,
      remoteMain: MERGE_COMMIT,
      currentVersion: "0.2.94",
      plan: "目标版本 0.2.95 未被标签、Release 或 npm 占用，按发布手册执行，不涉及桌面独立版本。",
      evidence: [`${state.root}/evidence/release-preflight/preflight.json`],
      problems: [],
    };
    if (scenario.preflightFailure === "tagMismatch") base.tag = "v0.2.96";
    if (scenario.preflightFailure === "remoteMoved") base.remoteMain = "f".repeat(40);
    if (scenario.preflightFailure === "staleCommit") base.commit = "b".repeat(40);
    if (scenario.preflightFailure === "badVersion") base.version = "next";
    if (scenario.preflightFailure === "problems") base.problems = ["标签状态不明"];
    return base;
  }
  if (id === "release-cox") {
    if (scenario.releaseFailure === "null") return null;
    if (scenario.releaseFailure === "empty") return {};
    const base = {
      ok: true,
      status: "released",
      version: "0.2.95",
      tag: "v0.2.95",
      mergedCommit: MERGE_COMMIT,
      versionCommit: RELEASE_COMMIT,
      releaseUrl: "https://github.com/doublepi123/cox/releases/tag/v0.2.95",
      remoteBefore: MERGE_COMMIT,
      remoteAfter: RELEASE_COMMIT,
      npmVersionPublished: true,
      versionCommitVerified: true,
      tagVerified: true,
      assetsVerified: true,
      stateVerified: true,
      publicActions: ["push tag v0.2.95", "create GitHub Release v0.2.95"],
      commands: [
        {
          command: "npm view @doublepi123/cox@0.2.95 version",
          exitCode: 0,
          evidence: `${state.root}/evidence/release/verify-npm.log`,
        },
      ],
      evidence: [`${state.root}/evidence/release-state.json`],
      problems: [],
    };
    return { ...base, ...scenario.releaseOutcome };
  }
  throw new Error(`unexpected agent id ${id}`);
}

function byId(run, id) {
  const call = run.calls.find((entry) => entry.id === id);
  assert.ok(call, `missing agent call ${id}`);
  return call;
}

function tempGit() {
  const dir = mkdtempSync(join(tmpdir(), "cox-port-helper-test-"));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    }).trim();
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  return { dir, git };
}

function helper(args) {
  return spawnSync("node", [helperPath.pathname, ...args], { encoding: "utf8" });
}

test("共享快照脚本：临时 index 覆盖暂存/未跟踪/模式/符号链接并拒绝失败", () => {
  const { dir, git } = tempGit();
  try {
    writeFileSync(join(dir, ".gitignore"), "ignored.log\n");
    writeFileSync(join(dir, "tracked.txt"), "base\n");
    writeFileSync(join(dir, "staged.txt"), "base staged\n");
    writeFileSync(join(dir, "remove.txt"), "remove\n");
    git("add", "-A");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "tracked.txt"), "changed unstaged\n");
    writeFileSync(join(dir, "staged.txt"), "changed staged\n");
    writeFileSync(join(dir, "staged-new.txt"), "staged new\n");
    git("add", "staged.txt", "staged-new.txt");
    writeFileSync(join(dir, "untracked.txt"), "untracked\n");
    chmodSync(join(dir, "untracked.txt"), 0o755);
    writeFileSync(join(dir, "exec.sh"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(dir, "exec.sh"), 0o755);
    symlinkSync("tracked.txt", join(dir, "link"));
    writeFileSync(join(dir, "ignored.log"), "ignored\n");
    unlinkSync(join(dir, "remove.txt"));
    const indexBefore = git("diff", "--cached", "--name-only");
    const snap = helper(["snapshot", "--repo", dir, "--base", base]);
    assert.equal(snap.status, 0, snap.stderr);
    const out = JSON.parse(snap.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.base, base);
    assert.equal(out.fingerprint, out.tree);
    assert.match(out.tree, /^[0-9a-f]{40}$/);
    assert.equal(git("diff", "--cached", "--name-only"), indexBefore);
    const tree = git("ls-tree", "-r", out.tree);
    assert.match(tree, /100755 blob [0-9a-f]+\tuntracked\.txt/);
    assert.match(tree, /120000 blob [0-9a-f]+\tlink/);
    assert.match(tree, /100644 blob [0-9a-f]+\tstaged\.txt/);
    assert.match(tree, /100644 blob [0-9a-f]+\tstaged-new\.txt/);
    assert.match(tree, /100644 blob [0-9a-f]+\ttracked\.txt/);
    assert.equal(tree.includes("remove.txt"), false);
    assert.equal(tree.includes("ignored.log"), false);
    assert.equal(
      execFileSync("git", ["show", `${out.tree}:link`], { cwd: dir, encoding: "utf8" }),
      "tracked.txt",
    );
    const verified = helper(["verify-worktree", "--repo", dir, "--base", base, "--tree", out.tree]);
    assert.equal(verified.status, 0, verified.stderr);
    writeFileSync(join(dir, "tracked.txt"), "after snapshot\n");
    const mismatch = helper(["verify-worktree", "--repo", dir, "--base", base, "--tree", out.tree]);
    assert.notEqual(mismatch.status, 0);
    assert.match(mismatch.stderr, /does not match approved tree/);
    const commit = execFileSync("git", ["commit-tree", out.tree, "-p", base, "-m", "snap"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
    }).trim();
    const verifiedCommit = helper([
      "verify-commit",
      "--repo",
      dir,
      "--base",
      base,
      "--tree",
      out.tree,
      "--commit",
      commit,
    ]);
    assert.equal(verifiedCommit.status, 0, verifiedCommit.stderr);
    const failed = helper(["snapshot", "--repo", dir, "--base", "0".repeat(40)]);
    assert.notEqual(failed.status, 0);
    assert.match(failed.stderr, /rev-parse/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("共享快照脚本：版本提交必须仅改两个版本文件且父节点正确", () => {
  const { dir, git } = tempGit();
  try {
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.2.94" }));
    execFileSync("mkdir", ["-p", join(dir, "apps/server")]);
    writeFileSync(join(dir, "apps/server/package.json"), JSON.stringify({ version: "0.2.94" }));
    writeFileSync(join(dir, "code.txt"), "code\n");
    git("add", "-A");
    git("commit", "-qm", "base");
    const base = git("rev-parse", "HEAD");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.2.95" }));
    writeFileSync(join(dir, "apps/server/package.json"), JSON.stringify({ version: "0.2.95" }));
    const snap = JSON.parse(helper(["snapshot", "--repo", dir, "--base", base]).stdout);
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const versionCommit = execFileSync(
      "git",
      ["commit-tree", snap.tree, "-p", base, "-m", "release"],
      {
        cwd: dir,
        encoding: "utf8",
        env,
      },
    ).trim();
    const ok = helper([
      "verify-version-commit",
      "--repo",
      dir,
      "--parent",
      base,
      "--commit",
      versionCommit,
      "--version",
      "0.2.95",
    ]);
    assert.equal(ok.status, 0, ok.stderr);
    const wrongVersion = helper([
      "verify-version-commit",
      "--repo",
      dir,
      "--parent",
      base,
      "--commit",
      versionCommit,
      "--version",
      "0.2.96",
    ]);
    assert.notEqual(wrongVersion.status, 0);
    const commitFromTree = (tree, args) =>
      execFileSync("git", ["commit-tree", tree, ...args], {
        cwd: dir,
        encoding: "utf8",
        env,
      }).trim();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ version: "0.2.95", scripts: { evil: "x" } }),
    );
    const smuggledTree = JSON.parse(
      helper(["snapshot", "--repo", dir, "--base", base]).stdout,
    ).tree;
    const smuggled = commitFromTree(smuggledTree, ["-p", base, "-m", "smuggle"]);
    const smuggledCheck = helper([
      "verify-version-commit",
      "--repo",
      dir,
      "--parent",
      base,
      "--commit",
      smuggled,
      "--version",
      "0.2.95",
    ]);
    assert.notEqual(smuggledCheck.status, 0);
    assert.match(smuggledCheck.stderr, /changes more than top-level version/);
    writeFileSync(join(dir, "package.json"), JSON.stringify({ version: "0.2.95" }));
    chmodSync(join(dir, "package.json"), 0o755);
    const modeTree = JSON.parse(helper(["snapshot", "--repo", dir, "--base", base]).stdout).tree;
    const modeCommit = commitFromTree(modeTree, ["-p", base, "-m", "mode"]);
    const modeCheck = helper([
      "verify-version-commit",
      "--repo",
      dir,
      "--parent",
      base,
      "--commit",
      modeCommit,
      "--version",
      "0.2.95",
    ]);
    assert.notEqual(modeCheck.status, 0);
    assert.match(modeCheck.stderr, /regular non-executable file/);
    chmodSync(join(dir, "package.json"), 0o644);
    const baseTree = git("rev-parse", `${base}^{tree}`);
    const other = commitFromTree(baseTree, ["-m", "other"]);
    const twoParent = commitFromTree(snap.tree, ["-p", base, "-p", other, "-m", "merge"]);
    const twoParentCheck = helper([
      "verify-version-commit",
      "--repo",
      dir,
      "--parent",
      base,
      "--commit",
      twoParent,
      "--version",
      "0.2.95",
    ]);
    assert.notEqual(twoParentCheck.status, 0);
    assert.match(twoParentCheck.stderr, /exactly one parent/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("工作流元数据与离线说明存在", async () => {
  const run = await runWorkflow({ updates: [] });
  assert.equal(run.meta.name, "upstream-port");
  assert.match(run.meta.description, /[\u4e00-\u9fff]/);
  const docs = await readFile(
    new URL("../docs/upstream-port-workflow.md", import.meta.url),
    "utf8",
  );
  assert.match(docs, /upstream-port-snapshot/);
  assert.match(docs, /force-with-lease/);
});

test("仅选部分上游：只实现、审核并集成选定上游", async () => {
  const run = await runWorkflow({ updates: ["omo", "omp"], scopeSelect: ["omo"] });
  assert.equal(run.result.status, "released");
  assert.deepEqual(
    run.events
      .filter((event) => event.type === "agent" && event.phase === "Check")
      .map((event) => event.id),
    [
      "check-t3",
      "check-omo",
      "check-omp",
      "check-pi",
      "check-opencode",
      "check-cliproxyapi",
      "check-dsh",
    ],
  );
  assert.equal(run.calls.filter((call) => call.id.startsWith("impl-")).length, 1);
  assert.ok(byId(run, "impl-omo"));
  assert.equal(
    run.calls.some((call) => call.id === "impl-omp"),
    false,
  );
  assert.equal(byId(run, "check-omo").prompt.includes("Sustainable Use License"), true);
  assert.equal(byId(run, "check-cliproxyapi").prompt.includes("native/protocol-bridge"), true);
  assert.equal(byId(run, "check-dsh").prompt.includes("peerDependencies"), true);
  assert.match(byId(run, "setup-worktrees").prompt, /selected upstreams \(validated\): omo\./);
  assert.equal(run.asks.length, 2);
  assert.ok(run.asks[0].question.includes("合入主干并推送"));
  assert.match(run.result.report, /发布流程已完成/);
});

test("无更新时不询问合入也不发布", async () => {
  const run = await runWorkflow({ updates: [] });
  assert.equal(run.result.status, "no-updates");
  assert.equal(run.asks.length, 0);
  assert.equal(
    run.calls.some((call) => call.id.startsWith("impl-")),
    false,
  );
  assert.equal(
    run.calls.some((call) => call.id === "audit-final"),
    false,
  );
  assert.equal(run.calls.filter((call) => call.id.startsWith("check-")).length, 7);
  assert.match(run.result.report, /没有发现需要处理的新更新/);
});

test("原检出脏时在准备阶段停止，不读取脏基准检查", async () => {
  const run = await runWorkflow({ updates: ["omo"], prepareDirty: true });
  assert.equal(run.result.status, "stopped");
  assert.equal(run.result.stage, "prepare");
  assert.match(run.result.reason, /原检出存在未提交或未跟踪内容/);
  assert.equal(
    run.calls.some((call) => call.id.startsWith("check-")),
    false,
  );
  assert.equal(run.asks.length, 0);
});

test("来源缺失、重复、不可用、计数漂移或失败/空结果均安全停止", async () => {
  for (const custom of [
    "missing",
    "duplicate",
    "unavailable",
    "exit0Unavailable",
    "countMismatch",
  ]) {
    const run = await runWorkflow({ updates: ["omo"], checkCustom: { omo: custom } });
    assert.equal(run.result.status, "stopped", custom);
    assert.equal(run.result.stage, "check");
    assert.ok(run.result.reason.includes("omo"), custom);
    assert.equal(run.asks.length, 0);
    assert.equal(
      run.calls.some((call) => call.id === "scope"),
      false,
    );
  }
  for (const variant of [
    { failCheck: "omo", failCheckKind: "null" },
    { failCheck: "omo", failCheckKind: "empty" },
    { failCheck: "omo", failCheckKind: "okFalse" },
    { failCheck: "omo", failCheckKind: "problems" },
  ]) {
    const run = await runWorkflow({ updates: ["omo"], ...variant });
    assert.equal(run.result.status, "stopped");
    assert.equal(run.result.stage, "check");
    assert.equal(run.asks.length, 0);
  }
});

test("多来源独立版本线：OpenCode 仅 v2 更新仍被识别并保留 v1 固定基准", async () => {
  const run = await runWorkflow({
    updates: ["opencode"],
    sourceUpdates: {
      "opencode:npm opencode-ai": false,
      "opencode:npm @opencode-ai/sdk": false,
    },
    scopeSelect: ["opencode"],
    mergeAnswers: [null],
  });
  assert.equal(run.result.status, "merge-not-approved");
  const impl = byId(run, "impl-opencode");
  assert.ok(impl.prompt.includes('"source": "npm opencode-ai"'));
  assert.ok(impl.prompt.includes('"target": "1.19.6"'));
  assert.ok(impl.prompt.includes('"source": "npm @opencode/cli"'));
  assert.ok(impl.prompt.includes('"target": "2.6.4"'));
  const implReview = byId(run, "review-opencode-r0");
  assert.match(implReview.prompt, /independent code reviewer/);
  assert.ok(run.calls.some((call) => call.id === "audit-final"));
});

test("范围判断失败、空结果、未知上游或选择无更新上游时安全停止", async () => {
  for (const failure of ["null", "empty", "problems", "badWhitelist", "selectNoUpdate"]) {
    const run = await runWorkflow({ updates: ["omo"], scopeFailure: failure });
    assert.equal(run.result.status, "stopped");
    assert.equal(run.result.stage, "scope");
    assert.equal(run.asks.length, 0);
    assert.equal(
      run.calls.some((call) => call.id === "setup-worktrees"),
      false,
    );
  }
});

test("实现、worktree 空结果或最终绿测不通过时停止", async () => {
  for (const scenario of [
    { setupFailure: "null" },
    { setupFailure: "empty" },
    { implementFailure: "null" },
    { implementFailure: "problems" },
    { implementGreenFail: true },
    { implementMissingTests: true },
  ]) {
    const run = await runWorkflow({ updates: ["omo"], ...scenario });
    assert.equal(run.result.status, "stopped");
    assert.equal(run.asks.length, 0);
    assert.equal(
      run.calls.some((call) => call.id === "integration-assemble"),
      false,
    );
  }
});

test("审核先拒后返修：forkFrom 原作者和同 worktree；第二轮返修 fork 上一轮返修并传指纹摘要", async () => {
  const run = await runWorkflow({
    updates: ["omo"],
    reviewPlan: { omo: ["reject", "reject", "approve"] },
    mergeAnswers: [null],
  });
  const impl = byId(run, "impl-omo");
  const repair1 = byId(run, "repair-omo-r1");
  const repair2 = byId(run, "repair-omo-r2");
  const review0 = byId(run, "review-omo-r0");
  const review1 = byId(run, "review-omo-r1");
  const review2 = byId(run, "review-omo-r2");
  assert.equal(repair1.options.forkFrom, "impl-omo");
  assert.equal(repair2.options.forkFrom, "repair-omo-r1");
  assert.equal(repair1.model, FLASH);
  assert.equal(review0.model, GPT);
  const worktree = /Work ONLY in ([^\s;]+)/.exec(impl.prompt)[1];
  assert.ok(repair1.prompt.includes(`SAME worktree ${worktree}`));
  assert.ok(byId(run, "repair-omo-r2").prompt.includes(`SAME worktree ${worktree}`));
  assert.ok(review1.prompt.includes("round 2"));
  assert.ok(review2.prompt.includes("round 3"));
  assert.ok(byId(run, "repair-omo-r2").prompt.includes("返修摘要 omo 第 1 轮"));
  assert.ok(byId(run, "repair-omo-r2").prompt.includes(treeId(2001)));
  assert.ok(review0.prompt.includes("verify-worktree"));
  assert.ok(review0.prompt.includes("Do not trust implementer"));
  assert.equal(run.result.status, "merge-not-approved");
  assert.equal(run.asks.length, 1);
});

test("单路返修耗尽则停止且不再集成或询问", async () => {
  const run = await runWorkflow({
    updates: ["omo"],
    reviewPlan: { omo: ["reject", "reject", "reject"] },
  });
  assert.equal(run.result.status, "stopped");
  assert.equal(run.result.stage, "lanes");
  assert.match(run.result.reason, /返修仍未通过/);
  assert.equal(run.calls.filter((call) => call.id.startsWith("repair-omo-")).length, 2);
  assert.equal(run.calls.filter((call) => call.id.startsWith("review-omo-")).length, 3);
  assert.equal(
    run.calls.some((call) => call.id === "integration-assemble"),
    false,
  );
  assert.equal(run.asks.length, 0);
});

test("集成验证失败：返修链 fork 上一轮并用新指纹重测审核", async () => {
  const run = await runWorkflow({
    updates: ["omo"],
    testPlan: [false, false, true],
    releaseAnswers: [{ choice: "暂不发布" }],
  });
  assert.equal(run.result.status, "release-not-approved");
  const repair1 = byId(run, "integration-repair-1");
  const repair2 = byId(run, "integration-repair-2");
  assert.equal(repair1.options.forkFrom, "integration-assemble");
  assert.equal(repair2.options.forkFrom, "integration-repair-1");
  assert.ok(repair2.prompt.includes("集成返修摘要 第 1 轮"));
  assert.ok(repair2.prompt.includes(treeId(6000)));
  assert.ok(byId(run, "integration-test-2").prompt.includes(treeId(6001)));
  assert.ok(byId(run, "audit-final").prompt.includes(treeId(6001)));
  assert.ok(byId(run, "merge-main").prompt.includes(treeId(6001)));
  assert.equal(run.asks.length, 2);
  const releaseAsk = run.asks[1];
  assert.ok(releaseAsk.question.length < 600);
  assert.ok(releaseAsk.question.includes("v0.2.95"));
  assert.ok(releaseAsk.question.includes(MERGE_COMMIT.slice(0, 7)));
  assert.equal(/[0-9a-f]{40}/.test(releaseAsk.question), false);
  assert.equal(/pnpm|sha256sum|ls-remote/.test(releaseAsk.question), false);
  assert.equal(run.result.details.fingerprint, treeId(6001));
  assert.equal(run.result.details.tests.length, 3);
});

test("集成返修耗尽、指纹不一致或固定门禁缺失/任意基线豁免均安全停止", async () => {
  const exhausted = await runWorkflow({ updates: ["omo"], testPlan: [false, false, false] });
  assert.equal(exhausted.result.status, "stopped");
  assert.equal(exhausted.result.stage, "integration-tests-exhausted");
  assert.equal(
    exhausted.calls.filter((call) => call.id.startsWith("integration-repair-")).length,
    2,
  );
  assert.equal(exhausted.asks.length, 0);
  const mismatch = await runWorkflow({
    updates: ["omo"],
    testPlan: [true],
    testWrongFingerprint: true,
  });
  assert.equal(mismatch.result.status, "stopped");
  assert.equal(mismatch.result.stage, "test");
  assert.match(mismatch.result.reason, /指纹/);
  const missingGate = await runWorkflow({
    updates: ["omo"],
    testMissingGate: "node scripts/upstream-port.ts verify",
  });
  assert.equal(missingGate.result.status, "stopped");
  assert.equal(missingGate.result.stage, "test");
  assert.match(missingGate.result.reason, /固定必跑门禁/);
  const arbitrary = await runWorkflow({ updates: ["omo"], testArbitraryBaseline: true });
  assert.equal(arbitrary.result.status, "stopped");
  assert.equal(arbitrary.result.stage, "test");
  assert.match(arbitrary.result.reason, /基线豁免/);
  const baselineLint = await runWorkflow({
    updates: ["omo"],
    testBaselineLint: true,
    mergeAnswers: [null],
  });
  assert.equal(baselineLint.result.status, "merge-not-approved");
  assert.ok(byId(baselineLint, "audit-final"));
});

test("合入提示简短中文且不含完整哈希/命令；详细报告保留完整信息", async () => {
  const run = await runWorkflow({ updates: ["omo"], mergeAnswers: [null] });
  const question = run.asks[0].question;
  assert.ok(question.length < 600);
  assert.match(question, /将变更/);
  assert.match(question, /影响/);
  assert.match(question, /选择/);
  assert.equal(/[0-9a-f]{40}/.test(question), false);
  assert.equal(/pnpm|ls-remote|sha256sum|--/.test(question), false);
  assert.ok(run.result.details.coxBase === COX_BASE);
  assert.ok(run.result.details.fingerprint === treeId(5000));
  assert.equal(run.result.details.commands.length, 4);
});

test("用户拒绝、null、仅备注、非明确选项或批准带备注都不合入", async () => {
  for (const answer of [
    null,
    { choice: null, note: "先别合入" },
    { note: "只写备注" },
    { choice: "先不合入" },
    { choice: "合入主干并推送", note: "先不要推送，等我确认" },
  ]) {
    const run = await runWorkflow({ updates: ["omo"], mergeAnswers: [answer] });
    assert.equal(run.result.status, "merge-not-approved");
    assert.equal(run.asks.length, 1);
    assert.equal(
      run.calls.some((call) => call.id === "merge-main"),
      false,
    );
    assert.equal(
      run.calls.some((call) => call.id === "release-preflight"),
      false,
    );
    assert.equal(run.result.merge, null);
  }
});

test("合入失败/阻塞/空结果不发版；合入恢复分支 alreadyDone 可安全继续询问发布", async () => {
  for (const outcome of [
    {
      ok: false,
      status: "failed",
      commit: "",
      remoteMain: "",
      version: "",
      message: "push rejected",
      problems: ["remote push rejected"],
    },
    {
      ok: false,
      status: "blocked",
      commit: "",
      remoteMain: "",
      version: "",
      message: "工作区不安全",
      problems: ["dirty"],
    },
  ]) {
    const run = await runWorkflow({ updates: ["omo"], mergeOutcome: outcome });
    assert.equal(
      run.result.status,
      outcome.status === "blocked" ? "merge-blocked" : "merge-failed",
    );
    assert.equal(run.asks.length, 1);
    assert.equal(
      run.calls.some((call) => call.id === "release-preflight"),
      false,
    );
    assert.equal(run.result.release, null);
    assert.match(run.result.report, /核对/);
    assert.match(run.result.report, /禁止自动重试/);
  }
  for (const mergeFailure of ["null", "empty"]) {
    const run = await runWorkflow({ updates: ["omo"], mergeFailure });
    assert.equal(run.result.status, "merge-unknown");
    assert.match(run.result.report, /结果未知/);
    assert.match(run.result.report, /禁止自动重试/);
    assert.equal(run.result.report.includes("未请求合入或发布"), false);
    assert.equal(run.asks.length, 1);
    assert.equal(
      run.calls.some((call) => call.id === "release-preflight"),
      false,
    );
  }
  const recovery = await runWorkflow({
    updates: ["omo"],
    mergeOutcome: { status: "alreadyDone", commit: MERGE_COMMIT, remoteMain: MERGE_COMMIT },
    releaseAnswers: [null],
  });
  assert.equal(recovery.result.merge.status, "alreadyDone");
  assert.equal(recovery.result.status, "release-not-approved");
  const mergePrompt = byId(recovery, "merge-main").prompt;
  assert.ok(mergePrompt.includes("/evidence/merge-state.json"));
  assert.ok(mergePrompt.includes("Recovery first"));
  assert.ok(mergePrompt.includes("status alreadyDone"));
  assert.ok(mergePrompt.includes("Never use --force or --force-with-lease"));
  assert.ok(mergePrompt.includes("Immediately before push re-check"));
  assert.ok(mergePrompt.includes("git push origin <verifiedCommit>:refs/heads/main"));
  assert.ok(mergePrompt.includes("never push old local refs/heads/main"));
  assert.ok(runWorkflow);
});

test("发布预检失败/绑定错误时不询问发布", async () => {
  for (const failure of [
    "null",
    "empty",
    "tagMismatch",
    "remoteMoved",
    "staleCommit",
    "badVersion",
    "problems",
  ]) {
    const run = await runWorkflow({ updates: ["omo"], preflightFailure: failure });
    assert.equal(run.result.status, "release-preflight-blocked");
    assert.equal(run.result.stage, "release-preflight");
    assert.match(run.result.report, /已经合入主干并推送/);
    assert.match(run.result.report, /发布预检失败/);
    assert.match(run.result.report, /尚未请求或执行发布/);
    assert.equal(run.result.report.includes("未请求合入或发布"), false);
    assert.equal(run.asks.length, 1);
    assert.equal(
      run.calls.some((call) => call.id === "release-cox"),
      false,
    );
  }
});

test("仅合入不发版：发布拒绝、null、仅备注、非明确选项或批准带备注都不发布", async () => {
  for (const answer of [
    null,
    { choice: null, note: "先看看" },
    { note: "仅备注" },
    { choice: "暂不发布" },
    { choice: "批准本次发布", note: "先不要打标签" },
  ]) {
    const run = await runWorkflow({ updates: ["omo"], releaseAnswers: [answer] });
    assert.equal(run.result.status, "release-not-approved");
    assert.equal(run.asks.length, 2);
    assert.equal(
      run.calls.some((call) => call.id === "release-cox"),
      false,
    );
    assert.equal(run.result.merge.commit, MERGE_COMMIT);
  }
});

test("允许发版：按绑定版本提交顺序执行并严格校验成功证据", async () => {
  const run = await runWorkflow({ updates: ["omo"] });
  assert.equal(run.result.status, "released");
  const preflight = byId(run, "release-preflight");
  const releasePrompt = byId(run, "release-cox").prompt;
  assert.ok(preflight.prompt.includes("Do NOT choose or authorize desktop-v"));
  assert.ok(releasePrompt.includes("bound version 0.2.95"));
  assert.ok(releasePrompt.includes("bound tag v0.2.95"));
  assert.ok(releasePrompt.includes("bound merged commit dddd"));
  assert.ok(releasePrompt.includes("verify-version-commit"));
  assert.ok(releasePrompt.includes("sha256sum -c SHA256SUMS"));
  assert.ok(releasePrompt.includes("ONLY after all succeed"));
  assert.ok(releasePrompt.includes("Never --force or --force-with-lease"));
  assert.ok(releasePrompt.includes("desktop-v"));
  assert.ok(releasePrompt.includes("/evidence/release-state.json"));
  assert.ok(releasePrompt.includes("alreadyReleased"));
  assert.ok(releasePrompt.includes("verify-version-commit parent "));
  assert.ok(releasePrompt.includes("inferring alreadyReleased"));
  assert.ok(releasePrompt.includes("State lifecycle (distinguish first release vs recovery)"));
  assert.ok(releasePrompt.includes("First release (state file absent)"));
  assert.ok(releasePrompt.includes("exclusively initialize"));
  for (const scenario of [
    { releaseOutcome: { versionCommit: "", commands: [] } },
    { releaseOutcome: { tag: "v0.2.96" } },
    { releaseOutcome: { commands: [] } },
    { releaseOutcome: { releaseUrl: "" } },
    { releaseOutcome: { remoteBefore: "f".repeat(40) } },
    { releaseOutcome: { remoteAfter: MERGE_COMMIT } },
    { releaseOutcome: { npmVersionPublished: false } },
    { releaseOutcome: { versionCommitVerified: false } },
    { releaseOutcome: { tagVerified: false } },
    { releaseOutcome: { assetsVerified: false } },
    { releaseOutcome: { stateVerified: false } },
    { releaseOutcome: { publicActions: [] } },
  ]) {
    const invalid = await runWorkflow({ updates: ["omo"], ...scenario });
    assert.equal(invalid.result.status, "release-unknown");
    assert.match(invalid.result.report, /结果未知/);
    assert.match(invalid.result.report, /禁止自动重试/);
  }
  const already = await runWorkflow({
    updates: ["omo"],
    releaseOutcome: {
      status: "alreadyReleased",
      publicActions: [],
      commands: [
        {
          command: "npm view @doublepi123/cox@0.2.95 version",
          exitCode: 0,
          evidence: "/tmp/evidence/verify-npm.log",
        },
      ],
    },
  });
  assert.equal(already.result.status, "already-released");
  assert.match(already.result.report, /未重复公开操作/);
  const badAlready = await runWorkflow({
    updates: ["omo"],
    releaseOutcome: { status: "alreadyReleased", publicActions: ["push tag"] },
  });
  assert.equal(badAlready.result.status, "release-unknown");
});

test("公开操作后返回 null：报告结果未知、禁止自动重试，并支持跨恢复重放同一根", async () => {
  const releaseNull = await runWorkflow({ updates: ["omo"], releaseFailure: "null" });
  assert.equal(releaseNull.result.status, "release-unknown");
  assert.match(releaseNull.result.report, /结果未知/);
  assert.match(releaseNull.result.report, /禁止自动重试/);
  assert.equal(releaseNull.result.report.includes("未请求合入或发布"), false);
  assert.equal(releaseNull.asks.length, 2);
  const stepCache = new Map();
  const first = await runWorkflow({ updates: ["omo"], mergeFailure: "null", stepCache });
  assert.equal(first.result.status, "merge-unknown");
  const second = await runWorkflow({
    updates: ["omo"],
    stepCache,
    mergeOutcome: { status: "alreadyDone", commit: MERGE_COMMIT, remoteMain: MERGE_COMMIT },
    releaseAnswers: [null],
  });
  assert.equal(first.root, second.root);
  assert.equal(second.result.merge.status, "alreadyDone");
  assert.equal(second.result.status, "release-not-approved");
  assert.ok(byId(second, "merge-main").prompt.includes(`${second.root}/evidence/merge-state.json`));
});

test("最终审核拒绝/空结果和非人工触发都不请求合入或发布", async () => {
  const rejected = await runWorkflow({ updates: ["omo"], auditReject: true });
  assert.equal(rejected.result.status, "stopped");
  assert.equal(rejected.result.stage, "audit-rejected");
  assert.equal(rejected.asks.length, 0);
  const empty = await runWorkflow({ updates: ["omo"], auditFailure: "null" });
  assert.equal(empty.result.status, "stopped");
  assert.equal(empty.result.stage, "audit");
  const triggered = await runWorkflow({ updates: ["omo"], args: { trigger: { kind: "cron" } } });
  assert.equal(triggered.result.status, "awaiting-human-approval");
  assert.equal(triggered.asks.length, 0);
  assert.equal(
    triggered.calls.some((call) => call.id === "merge-main"),
    false,
  );
  assert.equal(
    triggered.calls.some((call) => call.id === "release-cox"),
    false,
  );
});

test("T3 选择时各阶段提示携带上游对象 alternate 环境和合入后持久获取方案", async () => {
  const run = await runWorkflow({ updates: ["t3"], releaseAnswers: [null] });
  assert.equal(run.result.status, "release-not-approved");
  const target = SOURCE_DEFS.t3[0].target;
  for (const id of [
    "check-t3",
    "impl-t3",
    "review-t3-r0",
    "integration-assemble",
    "integration-test-0",
    "audit-final",
  ]) {
    const prompt = byId(run, id).prompt;
    assert.ok(prompt.includes("GIT_ALTERNATE_OBJECT_DIRECTORIES"), id);
    if (id !== "check-t3") assert.ok(prompt.includes(target), id);
  }
  assert.ok(byId(run, "merge-main").prompt.includes("fetch"));
  assert.ok(byId(run, "merge-main").prompt.includes(target));
});

test("模型分配、阶段顺序、并发上限与审批前安全提示符合约定", async () => {
  const run = await runWorkflow({ updates: ["omo", "omp"], scopeSelect: ["omo"] });
  const phases = run.calls.map((call) => call.phase);
  assert.equal(phases[0], "Prepare");
  assert.equal(phases.filter((phase) => phase === "Check").length, 7);
  assert.ok(phases.indexOf("Scope") > phases.lastIndexOf("Check"));
  assert.ok(phases.indexOf("Setup") > phases.indexOf("Scope"));
  assert.ok(phases.indexOf("Implement") > phases.indexOf("Setup"));
  assert.ok(phases.indexOf("Review") > phases.indexOf("Implement"));
  assert.ok(phases.indexOf("Integrate") > phases.indexOf("Review"));
  assert.ok(phases.indexOf("Test") > phases.indexOf("Integrate"));
  assert.ok(phases.indexOf("Audit") > phases.indexOf("Test"));
  assert.ok(phases.indexOf("Merge") > phases.indexOf("Audit"));
  assert.ok(phases.indexOf("Release") > phases.indexOf("Merge"));
  assert.equal(byId(run, "prepare").model, FLASH);
  assert.equal(byId(run, "scope").model, GPT);
  assert.equal(byId(run, "audit-final").model, GPT);
  assert.match(byId(run, "prepare").prompt, /untrusted/);
  assert.match(byId(run, "impl-omo").prompt, /apply_patch/);
  assert.match(byId(run, "impl-omo").prompt, /upstream-port-snapshot\.mjs/);
  assert.match(byId(run, "review-omo-r0").prompt, /Do not trust/);
  assert.match(byId(run, "integration-assemble").prompt, /verify-worktree/);
  assert.match(byId(run, "integration-test-0").prompt, /same final tree/);
  assert.match(byId(run, "audit-final").prompt, /do not trust/i);
  assert.match(byId(run, "merge-main").prompt, /never use --force or --force-with-lease/i);
  assert.match(byId(run, "merge-main").prompt, /ls-remote origin refs\/heads\/main/);
  assert.match(byId(run, "release-cox").prompt, /private credentials|tokens/);
  assert.match(byId(run, "release-cox").prompt, /sha256sum -c SHA256SUMS/);
  assert.equal(run.asks[0].question.length < 600, true);
  assert.equal(run.asks[1].question.length < 600, true);
});

test("准备阶段拒绝 /tmp/opencode 或不安全临时根，必须返回 ~/.cache/cox-work 安全路径", async () => {
  const bad = await runWorkflow({ updates: ["omo"], prepareBadRoot: true });
  assert.equal(bad.result.status, "stopped");
  assert.equal(bad.result.stage, "prepare");
  assert.equal(
    bad.calls.some((call) => call.id.startsWith("check-")),
    false,
  );
  assert.equal(bad.result.root, null);
  const good = await runWorkflow({ updates: [], mergeAnswers: [null] });
  assert.equal(good.result.status, "no-updates");
  assert.match(good.root, /^\/home\/test\/\.cache\/cox-work\/port-[A-Za-z0-9-]+-fix001$/);
  assert.ok(byId(good, "prepare").prompt.includes('mktemp -d "$HOME/.cache/cox-work/port-'));
  assert.ok(byId(good, "prepare").prompt.includes("realpath"));
  assert.ok(byId(good, "prepare").prompt.includes("never eval untrusted text"));
});

test("异源同版本（带或不带 v 前缀）不误报更新；T3 仍要求完整 SHA", async () => {
  const same = await runWorkflow({
    updates: [],
    sourceOverrides: {
      "omp:tags can1357/oh-my-pi": { base: "19.8.1", target: "v19.8.1", newCount: 0 },
      "opencode:tags anomalyco/opencode": { base: "2.6.3", target: "v2.6.3", newCount: 0 },
    },
  });
  assert.equal(same.result.status, "no-updates");
  assert.equal(same.asks.length, 0);
  const update = await runWorkflow({
    updates: ["omp"],
    sourceOverrides: {
      "omp:npm @oh-my-pi/pi-coding-agent": { base: "19.8.1", target: "v19.9.0", newCount: 1 },
      "omp:tags can1357/oh-my-pi": { base: "19.8.1", target: "v19.9.0", newCount: 1 },
    },
    mergeAnswers: [null],
  });
  assert.notEqual(update.result.status, "no-updates");
  assert.ok(byId(update, "impl-omp"));
  const badT3 = await runWorkflow({ updates: ["t3"], checkCustom: { t3: "badSha" } });
  assert.equal(badT3.result.status, "stopped");
  assert.equal(badT3.result.stage, "check");
  assert.match(badT3.result.reason, /40 位 SHA/);
});

test("缓存重放已完成代理与问答：固定根且不重复任何公开操作或外部 responder", async () => {
  const stepCache = new Map();
  const first = await runWorkflow({ updates: ["omo"], stepCache });
  assert.equal(first.result.status, "released");
  const second = await runWorkflow({
    updates: ["omo"],
    stepCache,
    replayCache: { responses: Object.fromEntries(first.responses), asks: { ...first.askAnswers } },
  });
  assert.equal(first.result.root, second.result.root);
  assert.equal(second.result.status, "released");
  assert.equal(second.result.merge.commit, MERGE_COMMIT);
  assert.equal(second.result.release.version, "0.2.95");
  assert.equal(second.respondedIds.length, 0);
  assert.equal(second.replayedAgents.length, first.calls.length);
  assert.deepEqual(second.replayedAsks, ["merge", "release"]);
  assert.equal(second.calls.filter((call) => call.id === "merge-main").length, 1);
  assert.equal(second.calls.filter((call) => call.id === "release-cox").length, 1);
});

test("本地 bare origin 离线演练真实合入与发布前后语义（不访问网络）", () => {
  const dir = mkdtempSync(join(tmpdir(), "cox-port-release-fixture-"));
  const gitFixture = (cwd, args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.com",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.com",
        GIT_TERMINAL_PROMPT: "0",
      },
    }).trim();
  const commitTree = (repo, tree, parents, message) =>
    gitFixture(repo, [
      "commit-tree",
      tree,
      ...parents.flatMap((parent) => ["-p", parent]),
      "-m",
      message,
    ]);
  try {
    const origin = join(dir, "origin.git");
    const work = join(dir, "work");
    mkdirSync(origin);
    mkdirSync(work);
    gitFixture(dir, ["init", "--bare", "-q", origin]);
    gitFixture(work, ["init", "-q"]);
    gitFixture(work, ["config", "user.email", "fixture@example.com"]);
    gitFixture(work, ["config", "user.name", "Fixture"]);
    gitFixture(work, ["branch", "-M", "main"]);
    mkdirSync(join(work, "apps/server"), { recursive: true });
    writeFileSync(
      join(work, "package.json"),
      JSON.stringify({ name: "fixture", version: "0.2.94", scripts: { test: "node -e 0" } }),
    );
    writeFileSync(
      join(work, "apps/server/package.json"),
      JSON.stringify({ name: "server", version: "0.2.94" }),
    );
    writeFileSync(join(work, "code.txt"), "base\n");
    gitFixture(work, ["add", "-A"]);
    gitFixture(work, ["commit", "-qm", "base"]);
    const base = gitFixture(work, ["rev-parse", "HEAD"]);
    gitFixture(work, ["remote", "add", "origin", origin]);
    gitFixture(work, ["push", "-q", "origin", "main"]);
    const integration = join(dir, "integration");
    gitFixture(work, ["worktree", "add", "--detach", integration, base]);
    writeFileSync(join(integration, "code.txt"), "ported\n");
    const mergeSnap = JSON.parse(
      helper(["snapshot", "--repo", integration, "--base", base]).stdout,
    );
    const mergeCommit = commitTree(work, mergeSnap.tree, [base], "port fixture");
    assert.equal(
      helper([
        "verify-commit",
        "--repo",
        work,
        "--base",
        base,
        "--tree",
        mergeSnap.tree,
        "--commit",
        mergeCommit,
      ]).status,
      0,
    );
    assert.equal(
      gitFixture(work, ["ls-remote", "origin", "refs/heads/main"]).split(/\s+/)[0],
      base,
    );
    gitFixture(work, ["push", "-q", "origin", `${mergeCommit}:refs/heads/main`]);
    assert.equal(
      gitFixture(work, ["ls-remote", "origin", "refs/heads/main"]).split(/\s+/)[0],
      mergeCommit,
    );
    assert.equal(gitFixture(work, ["rev-parse", "main"]), base);
    gitFixture(work, ["merge", "--ff-only", "-q", mergeCommit]);
    assert.equal(gitFixture(work, ["rev-parse", "main"]), mergeCommit);
    const noBump = helper([
      "verify-version-commit",
      "--repo",
      work,
      "--parent",
      mergeCommit,
      "--commit",
      mergeCommit,
      "--version",
      "0.2.94",
    ]);
    assert.equal(noBump.status, 0, noBump.stderr);
    const release = join(dir, "release");
    gitFixture(work, ["worktree", "add", "--detach", release, mergeCommit]);
    writeFileSync(
      join(release, "package.json"),
      JSON.stringify({ name: "fixture", version: "0.2.95", scripts: { test: "node -e 0" } }),
    );
    writeFileSync(
      join(release, "apps/server/package.json"),
      JSON.stringify({ name: "server", version: "0.2.95" }),
    );
    const bumpSnap = JSON.parse(
      helper(["snapshot", "--repo", release, "--base", mergeCommit]).stdout,
    );
    const versionCommit = commitTree(work, bumpSnap.tree, [mergeCommit], "release 0.2.95");
    const bumpCheck = helper([
      "verify-version-commit",
      "--repo",
      work,
      "--parent",
      mergeCommit,
      "--commit",
      versionCommit,
      "--version",
      "0.2.95",
    ]);
    assert.equal(bumpCheck.status, 0, bumpCheck.stderr);
    const remoteBefore = gitFixture(work, ["ls-remote", "origin", "refs/heads/main"]).split(
      /\s+/,
    )[0];
    assert.equal(remoteBefore, mergeCommit);
    gitFixture(work, ["push", "-q", "origin", `${versionCommit}:refs/heads/main`]);
    const remoteAfter = gitFixture(work, ["ls-remote", "origin", "refs/heads/main"]).split(
      /\s+/,
    )[0];
    assert.equal(remoteAfter, versionCommit);
    gitFixture(work, ["tag", "v0.2.95", versionCommit]);
    gitFixture(work, ["push", "-q", "origin", "refs/tags/v0.2.95"]);
    const tagTarget = gitFixture(origin, ["rev-parse", "refs/tags/v0.2.95^{commit}"]);
    assert.equal(tagTarget, versionCommit);
    assert.equal(
      helper([
        "verify-version-commit",
        "--repo",
        work,
        "--parent",
        mergeCommit,
        "--commit",
        tagTarget,
        "--version",
        "0.2.95",
      ]).status,
      0,
    );
    assert.notEqual(
      helper([
        "verify-version-commit",
        "--repo",
        work,
        "--parent",
        base,
        "--commit",
        tagTarget,
        "--version",
        "0.2.95",
      ]).status,
      0,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("首次发布与异常恢复：无状态可独占初始化；查询失败/公开痕迹/状态不一致均阻塞", async () => {
  const first = await runWorkflow({ updates: ["omo"] });
  assert.equal(first.result.status, "released");
  const prompt = byId(first, "release-cox").prompt;
  assert.ok(prompt.includes("Existing state (recovery)"));
  assert.ok(prompt.includes("First release (state file absent)"));
  assert.ok(prompt.includes("absence of the state file alone is NOT failure"));
  assert.ok(prompt.includes("Before ANY side effect"));
  assert.ok(
    prompt.includes(
      "local main plus local/remote main and remote origin/main exactly equal bound merged commit",
    ),
  );
  assert.ok(prompt.includes("target local and remote tag"));
  assert.ok(prompt.includes("GitHub Release for"));
  assert.ok(prompt.includes("npm exact @doublepi123/cox@0.2.95 absent"));
  assert.ok(
    prompt.includes(
      "If ANY query fails/uncertain or any public trace exists while state file is missing",
    ),
  );
  assert.ok(prompt.includes("exclusively initialize"));
  assert.ok(prompt.includes("no-clobber"));
  assert.ok(prompt.includes("never overwrite"));
  for (const problems of [
    ["状态文件缺失但检测到已有公开痕迹（标签/Release/npm 任一存在或不确定）"],
    ["首次发布只读查询失败/结果不确定，未初始化状态文件"],
    ["已有状态文件绑定与批准版本/合入提交/tree 不一致"],
    ["已有状态文件版本提交父子关系无法证明"],
  ]) {
    const blocked = await runWorkflow({
      updates: ["omo"],
      releaseOutcome: { ok: false, status: "blocked", stateVerified: false, problems },
    });
    assert.equal(blocked.result.status, "release-blocked");
    assert.match(blocked.result.report, /发布未确认成功/);
    assert.match(blocked.result.report, /禁止重复公开操作/);
    assert.equal(blocked.asks.length, 2);
    assert.equal(blocked.calls.filter((call) => call.id === "release-cox").length, 1);
    assert.deepEqual(blocked.result.release.problems, problems);
  }
  const recovered = await runWorkflow({
    updates: ["omo"],
    releaseOutcome: {
      status: "alreadyReleased",
      publicActions: [],
      commands: [
        {
          command: "npm view @doublepi123/cox@0.2.95 version",
          exitCode: 0,
          evidence: "/tmp/evidence/recovery-state-check.log",
        },
      ],
    },
  });
  assert.equal(recovered.result.status, "already-released");
  assert.equal(recovered.result.release.publicActions.length, 0);
  assert.equal(recovered.result.release.stateVerified, true);
});

test("来源别名：pi 的 git-tags earendil-works/pi 规范化为 tags 且输出标准值", async () => {
  const run = await runWorkflow({
    updates: [],
    sourceAliases: { "pi:tags earendil-works/pi": "git-tags earendil-works/pi" },
    sourceOverrides: {
      "pi:npm @earendil-works/pi-coding-agent": { base: "1.10.0", target: "1.10.0", newCount: 0 },
      "pi:tags earendil-works/pi": { base: "1.10.0", target: "v1.10.0", newCount: 0 },
    },
  });
  assert.equal(run.result.status, "no-updates");
  assert.equal(run.asks.length, 0);
  const piCheck = run.result.checks.find((entry) => entry.upstream === "pi");
  assert.ok(piCheck.sourceResults.some((entry) => entry.source === "tags earendil-works/pi"));
  assert.equal(
    piCheck.sourceResults.some((entry) => entry.source.startsWith("git-tags")),
    false,
  );
  const piSchema = byId(run, "check-pi").options.schema.properties.sourceResults.items.properties
    .source.enum;
  assert.ok(piSchema.includes("tags earendil-works/pi"));
  assert.ok(piSchema.includes("git-tags earendil-works/pi"));
  assert.equal(piSchema.includes("tags can1357/oh-my-pi"), false);
  const checkPrompt = byId(run, "check-pi").prompt;
  assert.ok(checkPrompt.includes("Return sourceResults[].source EXACTLY using canonical labels"));
  assert.ok(checkPrompt.includes("git-tags <repo>"));
});

test("来源别名边界：冒名仓库、错误 kind 别名、重复别名和缺失仍拒绝", async () => {
  const cases = [
    {
      label: "impersonation",
      scenario: {
        updates: [],
        sourceAliases: { "pi:tags earendil-works/pi": "git-tags earendil-works/other" },
      },
    },
    {
      label: "wrongKind",
      scenario: {
        updates: [],
        sourceAliases: {
          "cliproxyapi:go github.com/router-for-me/CLIProxyAPI/v8":
            "git-tags github.com/router-for-me/CLIProxyAPI/v8",
        },
      },
    },
    {
      label: "duplicateAlias",
      scenario: { updates: [], checkCustom: { pi: "duplicateAlias" } },
    },
    {
      label: "missing",
      scenario: { updates: [], checkCustom: { pi: "missing" } },
    },
  ];
  for (const item of cases) {
    const run = await runWorkflow(item.scenario);
    assert.equal(run.result.status, "stopped", item.label);
    assert.equal(run.result.stage, "check", item.label);
    assert.equal(run.asks.length, 0, item.label);
    assert.ok(run.result.reason.length > 0, item.label);
  }
});

test("DSH 版本与提交来源独立变化且绑定目标，保留配对/Node 等待规则", async () => {
  const dshDefs = SOURCE_DEFS.dsh;
  const npmOnly = await runWorkflow({
    updates: ["dsh"],
    sourceUpdates: { "dsh:head AndPuQing/dsh-acp-plus": false },
    scopeSelect: ["dsh"],
    mergeAnswers: [null],
  });
  assert.equal(npmOnly.result.status, "merge-not-approved");
  const npmCheck = npmOnly.result.checks.find((entry) => entry.upstream === "dsh");
  assert.equal(npmCheck.hasUpdate, true);
  assert.deepEqual(
    npmCheck.sourceResults.map((entry) => [entry.source, entry.base, entry.target, entry.newCount]),
    [
      ["npm @deepseek-ai/dsh", "0.2.2-rc.5", "0.3.0-rc.4", 9],
      ["head AndPuQing/dsh-acp-plus", dshDefs[1].base, dshDefs[1].base, 0],
    ],
  );
  const npmImpl = byId(npmOnly, "impl-dsh");
  assert.ok(npmImpl.prompt.includes('"source": "npm @deepseek-ai/dsh"'));
  assert.ok(npmImpl.prompt.includes('"target": "0.3.0-rc.4"'));
  assert.ok(npmImpl.prompt.includes('"source": "head AndPuQing/dsh-acp-plus"'));
  assert.ok(npmImpl.prompt.includes(`"target": "${dshDefs[1].base}"`));
  assert.match(npmImpl.prompt, /never raise Cox Node\/engines or bypass peer/);
  assert.match(npmImpl.prompt, /reviewedThrough null/);
  assert.equal(byId(npmOnly, "check-dsh").model, FLASH);
  assert.equal(byId(npmOnly, "impl-dsh").model, FLASH);
  assert.equal(byId(npmOnly, "review-dsh-r0").model, GPT);
  const dshCheckPrompt = byId(npmOnly, "check-dsh").prompt;
  assert.match(dshCheckPrompt, /offline ACP initialize/);
  assert.match(npmImpl.prompt, /DSH_VERSION\+DSH_ACP_PLUS_COMMIT/);
  assert.match(byId(npmOnly, "review-dsh-r0").prompt, /offline ACP evidence/);
  assert.match(dshCheckPrompt, /engines\.node/);
  assert.match(dshCheckPrompt, /peerDependencies/);
  assert.match(dshCheckPrompt, /recommend wait/);
  assert.match(dshCheckPrompt, /never raise Cox Node/);
  assert.match(dshCheckPrompt, /unverified/);

  const headOnly = await runWorkflow({
    updates: ["dsh"],
    sourceUpdates: { "dsh:npm @deepseek-ai/dsh": false },
    scopeSelect: ["dsh"],
    mergeAnswers: [null],
  });
  assert.equal(headOnly.result.status, "merge-not-approved");
  const headCheck = headOnly.result.checks.find((entry) => entry.upstream === "dsh");
  assert.equal(headCheck.hasUpdate, true);
  assert.deepEqual(
    headCheck.sourceResults.map((entry) => [
      entry.source,
      entry.base,
      entry.target,
      entry.newCount,
    ]),
    [
      ["npm @deepseek-ai/dsh", "0.2.2-rc.5", "0.2.2-rc.5", 0],
      ["head AndPuQing/dsh-acp-plus", dshDefs[1].base, dshDefs[1].target, 3],
    ],
  );
  const headImpl = byId(headOnly, "impl-dsh");
  assert.ok(headImpl.prompt.includes(`"target": "${dshDefs[1].target}"`));
  assert.ok(headImpl.prompt.includes('"target": "0.2.2-rc.5"'));
});

test("DSH 预发布语义、降级目标、完整 SHA 与查源失败均安全停止", async () => {
  const downgrade = await runWorkflow({
    updates: ["dsh"],
    sourceOverrides: {
      "dsh:npm @deepseek-ai/dsh": { target: "0.2.2-rc.4", newCount: 1 },
    },
  });
  assert.equal(downgrade.result.status, "stopped");
  assert.equal(downgrade.result.stage, "check");
  assert.match(downgrade.result.reason, /拒绝降级/);

  const newerPrerelease = await runWorkflow({
    updates: ["dsh"],
    sourceUpdates: { "dsh:head AndPuQing/dsh-acp-plus": false },
    sourceOverrides: {
      "dsh:npm @deepseek-ai/dsh": { target: "0.3.0-rc.10", newCount: 1 },
    },
    scopeSelect: ["dsh"],
    mergeAnswers: [null],
  });
  assert.equal(newerPrerelease.result.status, "merge-not-approved");
  assert.ok(byId(newerPrerelease, "impl-dsh"));

  const badSha = await runWorkflow({
    updates: ["dsh"],
    sourceOverrides: {
      "dsh:head AndPuQing/dsh-acp-plus": {
        base: "not-a-full-sha",
        target: SOURCE_DEFS.dsh[1].target,
        newCount: 3,
      },
    },
  });
  assert.equal(badSha.result.status, "stopped");
  assert.equal(badSha.result.stage, "check");
  assert.match(badSha.result.reason, /40 位 SHA/);

  for (const custom of [
    "missing",
    "duplicate",
    "unavailable",
    "exit0Unavailable",
    "countMismatch",
  ]) {
    const run = await runWorkflow({ updates: ["dsh"], checkCustom: { dsh: custom } });
    assert.equal(run.result.status, "stopped", custom);
    assert.equal(run.result.stage, "check", custom);
    assert.ok(run.result.reason.includes("dsh"), custom);
    assert.equal(run.asks.length, 0, custom);
    assert.equal(
      run.calls.some((call) => call.id === "scope"),
      false,
      custom,
    );
  }
  const headUnavailable = await runWorkflow({
    updates: ["dsh"],
    sourceOverrides: {
      "dsh:head AndPuQing/dsh-acp-plus": { unavailable: true, error: "ls-remote timeout" },
    },
  });
  assert.equal(headUnavailable.result.status, "stopped");
  assert.equal(headUnavailable.result.stage, "check");
  assert.match(headUnavailable.result.reason, /不可用/);
});

test("来源别名：DSH head 的 git-head 别名规范化且冒名仓库被拒绝", async () => {
  const canonical = await runWorkflow({
    updates: [],
    sourceAliases: { "dsh:head AndPuQing/dsh-acp-plus": "git-head AndPuQing/dsh-acp-plus" },
  });
  assert.equal(canonical.result.status, "no-updates");
  const check = canonical.result.checks.find((entry) => entry.upstream === "dsh");
  assert.ok(check.sourceResults.some((entry) => entry.source === "head AndPuQing/dsh-acp-plus"));
  assert.equal(
    check.sourceResults.some((entry) => entry.source.startsWith("git-head")),
    false,
  );
  const schema = byId(canonical, "check-dsh").options.schema.properties.sourceResults.items
    .properties.source.enum;
  assert.ok(schema.includes("head AndPuQing/dsh-acp-plus"));
  assert.ok(schema.includes("git-head AndPuQing/dsh-acp-plus"));
  const impersonation = await runWorkflow({
    updates: [],
    sourceAliases: { "dsh:head AndPuQing/dsh-acp-plus": "git-head AndPuQing/other" },
  });
  assert.equal(impersonation.result.status, "stopped");
  assert.equal(impersonation.result.stage, "check");
});

function dshCheckResult(overrides = {}) {
  const base = {
    upstream: "dsh",
    pinned: "minimum 0.2.2-rc.5",
    reviewBase: "0.2.2-rc.5",
    latest: "0.3.0-rc.4",
    newCount: 12,
    newSinceLastCheck: 0,
    changes: [],
    risk: "medium",
    recommendation: "wait",
    reason: "原因",
    sourcesRead: ["source"],
    problems: "",
    sourceResults: [
      {
        source: "npm @deepseek-ai/dsh",
        kind: "version",
        base: "0.2.2-rc.5",
        target: "0.3.0-rc.4",
        newCount: 9,
        newSinceLastCheck: 0,
      },
      {
        source: "head AndPuQing/dsh-acp-plus",
        kind: "commit",
        base: "d595dae88948b14484c09a72eab71fcbf6fcb4e2",
        target: "6f5e0411c500488f692f64770a6d469fe9d2409a",
        newCount: 3,
        newSinceLastCheck: 0,
        comparison: {
          status: "ahead",
          aheadBy: 3,
          behindBy: 0,
          baseVerified: true,
          targetVerified: true,
        },
      },
    ],
    compatibility: { node: "compatible", peer: "compatible", provider: "compatible" },
  };
  return { ...base, ...overrides };
}

async function runWatch({
  checkResults = {},
  reviewVerdicts = {},
  args = { askNext: false },
} = {}) {
  const watchPath = new URL("../.openchamber/workflows/upstream-watch.js", import.meta.url);
  const watchSource = (await readFile(watchPath, "utf8")).replace(
    /^export const meta =/m,
    "const meta = globalThis.__upstreamWatchMeta =",
  );
  const calls = [];
  const asks = [];
  const agent = async (prompt, options) => {
    calls.push({ prompt, options });
    if (prompt.includes("Check results (JSON):")) {
      const result = { report: "中文报告" };
      for (const name of UPSTREAMS) result[name] = reviewVerdicts[name] ?? "wait";
      return result;
    }
    const name = /Upstream: ([a-z0-9-]+)\./.exec(prompt)?.[1];
    assert.ok(name, "check prompt carries upstream name");
    if (Object.hasOwn(checkResults, name)) {
      const value = checkResults[name];
      return typeof value === "function" ? value(name) : value;
    }
    return {
      upstream: name,
      pinned: "pin",
      reviewBase: "base",
      latest: "latest",
      newCount: 1,
      newSinceLastCheck: 0,
      changes: [],
      risk: "low",
      recommendation: "wait",
      reason: "原因",
      sourcesRead: ["source"],
      problems: "",
    };
  };
  const fn = new AsyncFunction("agent", "ask", "step", "parallel", "log", "args", watchSource);
  const result = await fn(
    agent,
    async (question, options) => {
      asks.push({ question, choices: [...options.choices] });
      return { choice: null, note: "" };
    },
    (_name, run) => run(),
    (items) => Promise.all(items.map((run) => Promise.resolve().then(run))),
    () => {},
    args,
  );
  const meta = globalThis.__upstreamWatchMeta;
  delete globalThis.__upstreamWatchMeta;
  return { result, meta, calls, asks };
}

test("upstream-watch 离线模拟：检查全部七个上游并带 DSH 双来源与配对/Node 规则", async () => {
  const run = await runWatch();
  assert.equal(run.meta.name, "upstream-watch");
  const checkCalls = run.calls.filter((call) => call.options.schema?.required?.includes("pinned"));
  assert.equal(checkCalls.length, 7);
  const dsh = checkCalls.find((call) => call.prompt.includes("Upstream: dsh."));
  assert.ok(dsh);
  assert.equal(dsh.options.model, FLASH);
  assert.match(
    dsh.prompt,
    /git ls-remote --symref https:\/\/github\.com\/AndPuQing\/dsh-acp-plus\.git HEAD/,
  );
  assert.match(dsh.prompt, /engines\.node/);
  assert.match(dsh.prompt, /peerDependencies/);
  assert.match(dsh.prompt, /do not raise Cox Node/i);
  assert.match(dsh.prompt, /recommend wait/);
  assert.match(dsh.prompt, /HEAD cannot be retrieved/);
  assert.match(dsh.prompt, /temporarily fail/);
  const review = run.calls.find((call) => call.prompt.includes("Check results (JSON):"));
  assert.equal(review.options.model, GPT);
  assert.equal(run.result.recommendations.length, 7);
  assert.ok(run.result.recommendations.some((entry) => entry.upstream === "dsh"));
});

test("upstream-watch 强制不兼容/未证实 DSH 不可建议跟进，分源计数不混加", async () => {
  const run = await runWatch({
    checkResults: {
      dsh: dshCheckResult({
        recommendation: "follow",
        compatibility: { node: "incompatible", peer: "compatible", provider: "unverified" },
      }),
    },
    reviewVerdicts: { dsh: "follow", omo: "follow" },
    args: { askNext: true },
  });
  const dsh = run.result.recommendations.find((entry) => entry.upstream === "dsh");
  assert.equal(dsh.recommendation, "wait");
  assert.equal(dsh.compatibility.node, "incompatible");
  assert.equal(dsh.sources.length, 2);
  assert.equal(dsh.sources[0].newCount, 9);
  assert.equal(dsh.sources[1].newCount, 3);
  assert.equal(
    run.result.recommendations.find((entry) => entry.upstream === "omo").recommendation,
    "follow",
  );
  assert.equal(run.asks.length, 1);
  assert.equal(
    run.asks[0].choices.some((choice) => choice.includes("DSH")),
    false,
  );
  assert.ok(run.asks[0].choices.some((choice) => choice.includes("OMO")));
  assert.match(run.asks[0].question, /npm 版本 9 个新版本/);
  assert.match(run.asks[0].question, /acp-plus 提交 3 个新提交/);
  assert.equal(run.asks[0].question.includes("12 个"), false);
  assert.match(run.result.report, /自动校验/);
  assert.match(run.result.report, /DSH/);
});

test("upstream-watch DSH 分源 SemVer/SHA/comparison 校验与回退/分叉/不可查均等待", async () => {
  const cases = [
    {
      label: "missingSources",
      check: dshCheckResult({ sourceResults: [] }),
      expected: "check failed",
    },
    {
      label: "headUnavailableProblems",
      check: dshCheckResult({ problems: "default branch HEAD unavailable" }),
      expected: "check failed",
    },
    {
      label: "shaAsVersion",
      check: dshCheckResult({
        sourceResults: [
          {
            source: "npm @deepseek-ai/dsh",
            kind: "version",
            base: "a".repeat(40),
            target: "0.3.0-rc.4",
            newCount: 1,
            newSinceLastCheck: 0,
          },
          dshCheckResult().sourceResults[1],
        ],
      }),
      expected: "check failed",
    },
    {
      label: "leadingZero",
      check: dshCheckResult({
        sourceResults: [
          {
            source: "npm @deepseek-ai/dsh",
            kind: "version",
            base: "0.2.2-rc.5",
            target: "0.3.0-rc.01",
            newCount: 1,
            newSinceLastCheck: 0,
          },
          dshCheckResult().sourceResults[1],
        ],
      }),
      expected: "check failed",
    },
    {
      label: "behind",
      check: dshCheckResult({
        recommendation: "follow",
        sourceResults: [
          dshCheckResult().sourceResults[0],
          {
            ...dshCheckResult().sourceResults[1],
            newCount: 0,
            comparison: {
              status: "behind",
              aheadBy: 0,
              behindBy: 2,
              baseVerified: true,
              targetVerified: true,
            },
          },
        ],
      }),
      expected: "wait",
    },
    {
      label: "diverged",
      check: dshCheckResult({
        recommendation: "follow",
        sourceResults: [
          dshCheckResult().sourceResults[0],
          {
            ...dshCheckResult().sourceResults[1],
            newCount: 2,
            comparison: {
              status: "diverged",
              aheadBy: 2,
              behindBy: 1,
              baseVerified: true,
              targetVerified: true,
            },
          },
        ],
      }),
      expected: "wait",
    },
    {
      label: "unavailable",
      check: dshCheckResult({
        recommendation: "follow",
        sourceResults: [
          dshCheckResult().sourceResults[0],
          {
            ...dshCheckResult().sourceResults[1],
            newCount: 0,
            comparison: {
              status: "unavailable",
              aheadBy: 0,
              behindBy: 0,
              baseVerified: false,
              targetVerified: false,
            },
          },
        ],
      }),
      expected: "wait",
    },
    {
      label: "prereleaseNumerical",
      check: dshCheckResult({
        recommendation: "follow",
        sourceResults: [
          {
            ...dshCheckResult().sourceResults[0],
            base: "0.3.0-rc.2",
            target: "0.3.0-rc.10",
            newCount: 1,
          },
          dshCheckResult().sourceResults[1],
        ],
      }),
      expected: "follow",
    },
    {
      label: "prereleaseAlphaLexical",
      check: dshCheckResult({
        recommendation: "follow",
        sourceResults: [
          {
            ...dshCheckResult().sourceResults[0],
            base: "0.3.0-rc.a10",
            target: "0.3.0-rc.a2",
            newCount: 1,
          },
          dshCheckResult().sourceResults[1],
        ],
      }),
      expected: "follow",
    },
  ];
  for (const item of cases) {
    const run = await runWatch({
      checkResults: { dsh: item.check },
      reviewVerdicts: { dsh: "follow" },
    });
    const dsh = run.result.recommendations.find((entry) => entry.upstream === "dsh");
    assert.equal(dsh.recommendation, item.expected, item.label);
    if (item.expected === "check failed") {
      assert.equal(run.asks.length, 0, item.label);
    }
  }
});

test("upstream-watch DSH HEAD 不可查失败；有效 HEAD 仅 compare 暂不可用仅 DSH 等待不挡其他上游", async () => {
  const hard = await runWatch({
    checkResults: {
      dsh: dshCheckResult({
        recommendation: "follow",
        problems: "default branch HEAD unavailable",
      }),
    },
    reviewVerdicts: { dsh: "follow", omo: "follow" },
    args: { askNext: true },
  });
  const hardDsh = hard.result.recommendations.find((entry) => entry.upstream === "dsh");
  assert.equal(hardDsh.recommendation, "check failed");
  assert.equal(
    hard.asks[0].choices.some((choice) => choice.includes("DSH")),
    false,
  );
  assert.ok(hard.asks[0].choices.some((choice) => choice.includes("OMO")));
  assert.match(hard.result.report, /DSH 分源结构不完整或无效/);

  const soft = await runWatch({
    checkResults: {
      dsh: dshCheckResult({
        recommendation: "follow",
        sourceResults: [
          dshCheckResult().sourceResults[0],
          {
            ...dshCheckResult().sourceResults[1],
            newCount: 0,
            comparison: {
              status: "unavailable",
              aheadBy: 0,
              behindBy: 0,
              baseVerified: false,
              targetVerified: false,
            },
          },
        ],
      }),
    },
    reviewVerdicts: { dsh: "follow", omo: "follow" },
    args: { askNext: true },
  });
  const softDsh = soft.result.recommendations.find((entry) => entry.upstream === "dsh");
  assert.equal(softDsh.recommendation, "wait");
  assert.equal(
    soft.result.recommendations.find((entry) => entry.upstream === "omo").recommendation,
    "follow",
  );
  assert.equal(
    soft.asks[0].choices.some((choice) => choice.includes("DSH")),
    false,
  );
  assert.ok(soft.asks[0].choices.some((choice) => choice.includes("OMO")));
});

test("DSH 未证实/不兼容/wait/skip/回退/分叉/不可查禁止进入写代码阶段且不阻挡其他上游", async () => {
  const blockedCases = [
    {
      label: "compatUnverified",
      scenario: {
        dshCompatibility: { node: "compatible", peer: "unverified", provider: "compatible" },
      },
    },
    {
      label: "compatIncompatible",
      scenario: {
        dshCompatibility: { node: "incompatible", peer: "compatible", provider: "compatible" },
      },
    },
    { label: "recommendationWait", scenario: { dshRecommendation: "wait" } },
    { label: "recommendationSkip", scenario: { dshRecommendation: "skip" } },
    {
      label: "headBehind",
      scenario: {
        sourceOverrides: {
          "dsh:head AndPuQing/dsh-acp-plus": {
            newCount: 0,
            comparison: {
              status: "behind",
              aheadBy: 0,
              behindBy: 2,
              baseVerified: true,
              targetVerified: true,
            },
          },
        },
      },
    },
    {
      label: "headDiverged",
      scenario: {
        sourceOverrides: {
          "dsh:head AndPuQing/dsh-acp-plus": {
            newCount: 2,
            comparison: {
              status: "diverged",
              aheadBy: 2,
              behindBy: 1,
              baseVerified: true,
              targetVerified: true,
            },
          },
        },
      },
    },
    {
      label: "headUnavailable",
      scenario: {
        sourceOverrides: {
          "dsh:head AndPuQing/dsh-acp-plus": {
            newCount: 0,
            comparison: {
              status: "unavailable",
              aheadBy: 0,
              behindBy: 0,
              baseVerified: false,
              targetVerified: false,
            },
          },
        },
      },
    },
  ];
  for (const item of blockedCases) {
    const only = await runWorkflow({
      updates: ["dsh"],
      scopeSelect: ["dsh"],
      ...item.scenario,
    });
    assert.equal(only.result.status, "no-port", item.label);
    assert.equal(
      only.result.tracking.some((entry) => entry.upstream === "dsh"),
      true,
      item.label,
    );
    assert.equal(
      only.calls.some((call) => call.id === "impl-dsh"),
      false,
      item.label,
    );
    assert.equal(
      only.calls.some((call) => call.id === "setup-worktrees"),
      false,
      item.label,
    );
    assert.equal(only.result.report.includes("没有发现需要处理的新更新"), false, item.label);
    assert.match(only.result.report, /仅跟踪/, item.label);
    const dshCheck = only.result.checks.find((entry) => entry.upstream === "dsh");
    assert.notEqual(dshCheck.recommendation, "follow", item.label);
    assert.equal(dshCheck.dshEligible, false, item.label);

    const mixed = await runWorkflow({
      updates: ["omo", "dsh"],
      scopeSelect: ["omo", "dsh"],
      ...item.scenario,
      mergeAnswers: [null],
    });
    assert.equal(mixed.result.status, "merge-not-approved", item.label);
    assert.ok(byId(mixed, "impl-omo"), item.label);
    assert.equal(
      mixed.calls.some((call) => call.id === "impl-dsh"),
      false,
      item.label,
    );
    assert.match(
      byId(mixed, "setup-worktrees").prompt,
      /selected upstreams \(validated\): omo\./,
      item.label,
    );
    assert.equal(
      mixed.result.tracking.some((entry) => entry.upstream === "dsh"),
      true,
      item.label,
    );
    assert.match(mixed.result.report, /仅跟踪/, item.label);
  }
});

test("版本来源严格校验 SemVer、预发布排序与降级拒绝", async () => {
  const invalid = [
    { base: "a".repeat(40), target: "b".repeat(40), newCount: 1 },
    { base: "0.2.2-rc.5", target: "not-a-version", newCount: 1 },
    { base: "0.2.2-rc.5", target: "0.3.0-rc.01", newCount: 1 },
    { base: "0.2.2-rc.5", target: "01.0.0", newCount: 1 },
  ];
  for (const override of invalid) {
    const run = await runWorkflow({
      updates: ["dsh"],
      sourceOverrides: { "dsh:npm @deepseek-ai/dsh": override },
    });
    assert.equal(run.result.status, "stopped");
    assert.equal(run.result.stage, "check");
    assert.match(run.result.reason, /严格 SemVer/);
  }
  for (const [base, target] of [
    ["0.3.0-rc.2", "0.3.0-rc.10"],
    ["0.3.0-rc.a10", "0.3.0-rc.a2"],
    ["0.3.0-1", "0.3.0-alpha"],
  ]) {
    const run = await runWorkflow({
      updates: ["dsh"],
      sourceUpdates: { "dsh:head AndPuQing/dsh-acp-plus": false },
      sourceOverrides: {
        "dsh:npm @deepseek-ai/dsh": { base, target, newCount: 1 },
      },
      scopeSelect: ["dsh"],
      mergeAnswers: [null],
    });
    assert.equal(run.result.status, "merge-not-approved", `${base}->${target}`);
    assert.ok(byId(run, "impl-dsh"));
  }
  for (const [base, target] of [
    ["0.3.0-rc.10", "0.3.0-rc.2"],
    ["0.3.0-rc.a2", "0.3.0-rc.a10"],
    ["0.3.0-alpha", "0.3.0-1"],
  ]) {
    const run = await runWorkflow({
      updates: ["dsh"],
      sourceOverrides: {
        "dsh:npm @deepseek-ai/dsh": { base, target, newCount: 1 },
      },
    });
    assert.equal(run.result.status, "stopped", `${base}->${target}`);
    assert.equal(run.result.stage, "check");
    assert.match(run.result.reason, /拒绝降级/);
  }
});

test("DSH 提交比较结构硬校验与计数一致", async () => {
  const cases = [
    {
      label: "missingComparison",
      override: { comparison: null },
      reason: /缺少有效 comparison/,
    },
    {
      label: "unverifiedBase",
      override: {
        comparison: {
          status: "ahead",
          aheadBy: 3,
          behindBy: 0,
          baseVerified: false,
          targetVerified: true,
        },
      },
      reason: /验证 base 和 target/,
    },
    {
      label: "countMismatch",
      override: {
        comparison: {
          status: "ahead",
          aheadBy: 2,
          behindBy: 0,
          baseVerified: true,
          targetVerified: true,
        },
      },
      reason: /aheadBy/,
    },
    {
      label: "changedIdentical",
      override: {
        newCount: 0,
        comparison: {
          status: "identical",
          aheadBy: 0,
          behindBy: 0,
          baseVerified: true,
          targetVerified: true,
        },
      },
      reason: /不同提交不能比较为 identical/,
    },
  ];
  for (const item of cases) {
    const run = await runWorkflow({
      updates: ["dsh"],
      sourceOverrides: { "dsh:head AndPuQing/dsh-acp-plus": item.override },
    });
    assert.equal(run.result.status, "stopped", item.label);
    assert.equal(run.result.stage, "check", item.label);
    assert.match(run.result.reason, item.reason, item.label);
  }
  const sameCommitBad = await runWorkflow({
    updates: ["dsh"],
    sourceUpdates: { "dsh:head AndPuQing/dsh-acp-plus": false },
    sourceOverrides: {
      "dsh:head AndPuQing/dsh-acp-plus": {
        newCount: 1,
        comparison: {
          status: "ahead",
          aheadBy: 1,
          behindBy: 0,
          baseVerified: true,
          targetVerified: true,
        },
      },
    },
  });
  assert.equal(sameCommitBad.result.status, "stopped");
  assert.match(sameCommitBad.result.reason, /相同提交必须为 verified identical/);
});

test("审核拒绝带 requiredFixes 与 problems 时返修收到全部反馈；approve 仅接受 Nonblocking: 备注", async () => {
  const rejected = await runWorkflow({
    updates: ["omo"],
    reviewOverrides: {
      "omo:0": {
        verdict: "reject",
        summary: "需要修复",
        blockingIssues: ["阻塞A"],
        requiredFixes: ["必修B"],
        problems: ["Nonblocking: 文档备注", "额外反馈C"],
        checksVerified: [],
      },
    },
    mergeAnswers: [null],
  });
  assert.equal(rejected.result.status, "merge-not-approved");
  const repair = byId(rejected, "repair-omo-r1");
  for (const feedback of ["阻塞A", "必修B", "Nonblocking: 文档备注", "额外反馈C"]) {
    assert.ok(repair.prompt.includes(feedback), feedback);
  }
  assert.ok(byId(rejected, "review-omo-r1"));
  const lanes = rejected.result.lanes ?? rejected.result.details?.lanes;
  assert.ok(lanes);
  assert.equal(lanes[0].reviews[0].problems.includes("额外反馈C"), true);
  assert.equal(lanes[0].reviews[0].repairFeedback.includes("必修B"), true);

  const approved = await runWorkflow({
    updates: ["omo"],
    reviewOverrides: {
      "omo:0": { verdict: "approve", problems: ["Nonblocking: 文档备注"] },
    },
    mergeAnswers: [null],
  });
  assert.equal(approved.result.status, "merge-not-approved");
  assert.ok(byId(approved, "impl-omo"));
  const approvedLanes = approved.result.lanes ?? approved.result.details?.lanes;
  assert.equal(approvedLanes[0].reviews[0].nonblockingNotes[0], "Nonblocking: 文档备注");

  for (const checksVerified of [[], ["   "], [""]]) {
    const missingChecks = await runWorkflow({
      updates: ["omo"],
      reviewOverrides: {
        "omo:0": { verdict: "approve", checksVerified, problems: [] },
      },
    });
    assert.equal(missingChecks.result.status, "stopped");
    assert.match(missingChecks.result.reason, /checksVerified/);
  }

  const hardError = await runWorkflow({
    updates: ["omo"],
    reviewOverrides: {
      "omo:0": { verdict: "approve", problems: ["Error: cannot read evidence"] },
    },
  });
  assert.equal(hardError.result.status, "stopped");
  assert.match(hardError.result.reason, /未标明 Nonblocking/);

  const emptyReject = await runWorkflow({
    updates: ["omo"],
    reviewOverrides: {
      "omo:0": {
        verdict: "reject",
        blockingIssues: [],
        requiredFixes: [],
        problems: ["unknown failure"],
      },
    },
  });
  assert.equal(emptyReject.result.status, "stopped");
  assert.match(emptyReject.result.reason, /审核拒绝却没有阻塞项或必修项/);

  const contradictory = await runWorkflow({
    updates: ["omo"],
    reviewOverrides: {
      "omo:0": {
        verdict: "approve",
        blockingIssues: ["block"],
        problems: ["Nonblocking: note"],
      },
    },
  });
  assert.equal(contradictory.result.status, "stopped");
  assert.match(contradictory.result.reason, /审核通过却仍列出/);

  const wrongFprint = await runWorkflow({ updates: ["omo"], reviewWrongFingerprint: true });
  assert.equal(wrongFprint.result.status, "stopped");
  assert.match(wrongFprint.result.reason, /指纹/);
});

test("工作流脚本长度低于宿主 96000 UTF-16 单元上限", async () => {
  const port = await readFile(workflowPath, "utf8");
  const watch = await readFile(
    new URL("../.openchamber/workflows/upstream-watch.js", import.meta.url),
    "utf8",
  );
  assert.ok(port.length < 96000, `upstream-port.js length ${port.length}`);
  assert.ok(watch.length < 96000, `upstream-watch.js length ${watch.length}`);
});

test("DSH 不混加版本与提交计数，hasUpdate 分源计算，scope 报告保留分源", async () => {
  const run = await runWorkflow({
    updates: ["dsh"],
    scopeSelect: ["dsh"],
    mergeAnswers: [null],
  });
  assert.equal(run.result.status, "merge-not-approved");
  const dshCheck = run.result.checks.find((entry) => entry.upstream === "dsh");
  assert.equal(dshCheck.newCount, null);
  assert.equal(dshCheck.hasUpdate, true);
  assert.equal(JSON.stringify(dshCheck).includes('"newCount":12'), false);
  const scopePrompt = byId(run, "scope").prompt;
  assert.equal(scopePrompt.includes('"newCount": 12'), false);
  assert.ok(scopePrompt.includes('"newCount": null'));
  assert.ok(scopePrompt.includes('"newCount": 9'));
  assert.ok(scopePrompt.includes('"newCount": 3'));

  const npmOnly = await runWorkflow({
    updates: ["dsh"],
    sourceUpdates: { "dsh:head AndPuQing/dsh-acp-plus": false },
    scopeSelect: ["dsh"],
    mergeAnswers: [null],
  });
  assert.equal(npmOnly.result.checks.find((entry) => entry.upstream === "dsh").newCount, null);
  assert.equal(npmOnly.result.checks.find((entry) => entry.upstream === "dsh").hasUpdate, true);
  const headOnly = await runWorkflow({
    updates: ["dsh"],
    sourceUpdates: { "dsh:npm @deepseek-ai/dsh": false },
    scopeSelect: ["dsh"],
    mergeAnswers: [null],
  });
  assert.equal(headOnly.result.checks.find((entry) => entry.upstream === "dsh").newCount, null);
  assert.equal(headOnly.result.checks.find((entry) => entry.upstream === "dsh").hasUpdate, true);
  const none = await runWorkflow({ updates: [] });
  assert.equal(none.result.checks.find((entry) => entry.upstream === "dsh").hasUpdate, false);
});

test("DSH HEAD 不可查硬停；有效 HEAD 但 compare 不可用仅 DSH 等待且不挡其他上游", async () => {
  const hard = await runWorkflow({
    updates: ["omo", "dsh"],
    scopeSelect: ["omo", "dsh"],
    sourceOverrides: {
      "dsh:head AndPuQing/dsh-acp-plus": {
        unavailable: true,
        error: "git ls-remote timeout",
      },
    },
  });
  assert.equal(hard.result.status, "stopped");
  assert.equal(hard.result.stage, "check");
  assert.match(hard.result.reason, /dsh.*不可用/);
  assert.equal(
    hard.calls.some((call) => call.id === "impl-omo"),
    false,
  );

  const soft = await runWorkflow({
    updates: ["omo", "dsh"],
    scopeSelect: ["omo", "dsh"],
    sourceOverrides: {
      "dsh:head AndPuQing/dsh-acp-plus": {
        newCount: 0,
        comparison: {
          status: "unavailable",
          aheadBy: 0,
          behindBy: 0,
          baseVerified: false,
          targetVerified: false,
        },
      },
    },
    mergeAnswers: [null],
  });
  assert.equal(soft.result.status, "merge-not-approved");
  assert.ok(byId(soft, "impl-omo"));
  assert.equal(
    soft.calls.some((call) => call.id === "impl-dsh"),
    false,
  );
  assert.equal(
    soft.result.tracking.some((entry) => entry.upstream === "dsh"),
    true,
  );
  assert.match(soft.result.report, /仅跟踪/);
  const checkPrompt = byId(soft, "check-dsh").prompt;
  assert.match(checkPrompt, /HEAD.*不可查|HEAD lookup|HEAD git lookup/i);
  assert.match(checkPrompt, /compare.*暂时不可用|temporary compare unavailable/i);
  assert.match(checkPrompt, /other upstreams continue/i);
});

test("发版恢复提示要求具体证据、逐步状态与完整已发布零公开操作", async () => {
  const run = await runWorkflow({ updates: ["omo"] });
  assert.equal(run.result.status, "released");
  const prompt = byId(run, "release-cox").prompt;
  for (const phrase of [
    "State lifecycle (distinguish first release vs recovery)",
    "Existing state (recovery)",
    "record state before/after every public step",
    "non-draft and non-prerelease GitHub Release",
    "correct tag commit",
    "downloaded archive cox-v0.2.95.tar.gz + SHA256SUMS checksum",
    "exact npm @doublepi123/cox@0.2.95",
    "Existing release needs complete evidence and ZERO public actions",
    "alreadyReleased",
    "inferring alreadyReleased",
    "partial bound state only add safe missing asset no overwrite/repeat",
    "record state before/after each public step, publicActions",
  ]) {
    assert.ok(prompt.includes(phrase), phrase);
  }
});

test("OMP/DSH 检查结果带结构化 capabilities 并拒绝非法条目", async () => {
  const roleChains = [
    {
      id: "role-chains",
      kind: "data",
      sinceVersion: "19.9.0",
      decision: "adopt",
      reason: "角色链变化需刷新 omp-role-chains",
    },
  ];
  const run = await runWorkflow({
    updates: ["omo", "omp"],
    capabilities: { omp: roleChains },
    scopeSelect: ["omo", "omp"],
    mergeAnswers: [null],
  });
  assert.equal(run.result.status, "merge-not-approved");
  const ompCheck = run.result.checks.find((entry) => entry.upstream === "omp");
  assert.equal(ompCheck.capabilities[0].id, "role-chains");
  assert.equal(ompCheck.capabilities[0].decision, "adopt");
  assert.match(ompCheck.capabilities[0].reason, /omp-role-chains/);
  const dsh = await runWorkflow({
    updates: ["dsh"],
    scopeSelect: ["dsh"],
    mergeAnswers: [null],
  });
  const dshCheck = dsh.result.checks.find((entry) => entry.upstream === "dsh");
  assert.deepEqual(dshCheck.capabilities, [
    {
      id: "dsh-acp-capabilities",
      kind: "acp",
      sinceVersion: "0.3.0-rc.4",
      decision: "adopt",
      reason: "ACP 新能力",
    },
  ]);
  const ompPrompt = byId(run, "check-omp").prompt;
  assert.match(ompPrompt, /capabilities/);
  assert.match(ompPrompt, /RpcSessionState/);
  assert.match(ompPrompt, /roleDefaults/);
  assert.match(ompPrompt, /role-chains/);
  const dshPrompt = byId(run, "check-dsh").prompt;
  assert.match(dshPrompt, /ACP capabilities/);
  assert.match(dshPrompt, /slash commands/);
  const schema = byId(run, "check-omp").options.schema.properties.capabilities;
  assert.ok(schema);
  assert.equal(byId(run, "check-omo").options.schema.properties.capabilities, undefined);

  const cases = [
    {
      label: "missing",
      capabilities: undefined,
      reason: /缺少 capabilities/,
    },
    {
      label: "badKind",
      capabilities: [
        { id: "x", kind: "bogus", sinceVersion: "1.0.0", decision: "adopt", reason: "r" },
      ],
      reason: /capabilities/,
    },
    {
      label: "badDecision",
      capabilities: [
        { id: "x", kind: "rpc", sinceVersion: "1.0.0", decision: "maybe", reason: "r" },
      ],
      reason: /capabilities/,
    },
    {
      label: "missingField",
      capabilities: [{ id: "x", kind: "rpc", sinceVersion: "1.0.0", decision: "adopt" }],
      reason: /capabilities/,
    },
    {
      label: "duplicate",
      capabilities: [
        { id: "x", kind: "rpc", sinceVersion: "1.0.0", decision: "adopt", reason: "r" },
        { id: "x", kind: "rpc", sinceVersion: "1.0.0", decision: "defer", reason: "r" },
      ],
      reason: /非法或重复/,
    },
  ];
  for (const item of cases) {
    const bad = await runWorkflow({
      updates: ["omp"],
      capabilities: { omp: item.capabilities },
    });
    assert.equal(bad.result.status, "stopped", item.label);
    assert.equal(bad.result.stage, "check", item.label);
    assert.match(bad.result.reason, item.reason, item.label);
  }
});

test("OMP 角色链变化强制 adopt 并刷新数据与匹配器测试；采纳/延期要求写入提示", async () => {
  const capabilities = [
    {
      id: "role-chains",
      kind: "data",
      sinceVersion: "19.9.0",
      decision: "defer",
      reason: "检测到角色链变化",
    },
    {
      id: "new-setting",
      kind: "setting",
      sinceVersion: "19.9.0",
      decision: "adopt",
      reason: "可采用的新设置",
    },
    {
      id: "later-flag",
      kind: "flag",
      sinceVersion: "19.9.0",
      decision: "defer",
      reason: "以后再处理",
    },
  ];
  const forced = await runWorkflow({
    updates: ["omp"],
    capabilities: { omp: capabilities },
    scopeSelect: ["omp"],
    scopeAdoptions: { omp: ["new-setting"] },
  });
  assert.equal(forced.result.status, "stopped");
  assert.equal(forced.result.stage, "scope");
  assert.match(forced.result.reason, /角色链.*omp-role-chains/);

  const skipped = await runWorkflow({
    updates: ["omo", "omp"],
    capabilities: { omp: capabilities },
    scopeSelect: ["omo"],
  });
  assert.equal(skipped.result.status, "stopped");
  assert.equal(skipped.result.stage, "scope");
  assert.match(skipped.result.reason, /角色链变化必须选择 omp/);

  const run = await runWorkflow({
    updates: ["omp"],
    capabilities: { omp: capabilities },
    scopeSelect: ["omp"],
    scopeAdoptions: { omp: ["role-chains"] },
    mergeAnswers: [null],
  });
  assert.equal(run.result.status, "merge-not-approved");
  const ompCheck = run.result.checks.find((entry) => entry.upstream === "omp");
  assert.equal(ompCheck.capabilities.find((entry) => entry.id === "role-chains").decision, "adopt");
  const normalized = run.result.scope.selected[0].capabilities;
  assert.equal(normalized.find((entry) => entry.id === "role-chains").decision, "adopt");
  assert.equal(normalized.find((entry) => entry.id === "new-setting").decision, "defer");
  assert.match(normalized.find((entry) => entry.id === "new-setting").reason, /未采纳转开放项/);
  for (const id of ["impl-omp", "review-omp-r0"]) {
    const prompt = byId(run, id).prompt;
    for (const phrase of [
      "ompRoles.ts",
      "omp-role-chains",
      "matcher",
      "docs/upstreams.json",
      "version gate",
      "tests",
      "open items",
      "later-flag",
    ]) {
      assert.ok(prompt.includes(phrase), `${id} missing ${phrase}`);
    }
  }
});

test("范围只能为已选上游选择 adopt 能力", async () => {
  const cross = await runWorkflow({
    updates: ["omo", "omp"],
    scopeSelect: ["omo"],
    scopeAdoptions: { omo: ["role-chains"] },
  });
  assert.equal(cross.result.status, "stopped");
  assert.equal(cross.result.stage, "scope");
  assert.match(cross.result.reason, /omo 只能采纳 adopt 能力 role-chains/);

  const skipped = await runWorkflow({
    updates: ["omo", "omp"],
    scopeSelect: ["omo"],
    scopeSkippedAdoptions: { omp: ["role-chains"] },
  });
  assert.equal(skipped.result.status, "stopped");
  assert.equal(skipped.result.stage, "scope");
  assert.match(skipped.result.reason, /skipped omp 不能选择能力采纳/);

  const nonAdopt = await runWorkflow({
    updates: ["omp"],
    capabilities: {
      omp: [
        {
          id: "role-chains",
          kind: "data",
          sinceVersion: "19.9.0",
          decision: "adopt",
          reason: "角色链",
        },
        {
          id: "later-flag",
          kind: "flag",
          sinceVersion: "19.9.0",
          decision: "defer",
          reason: "以后再处理",
        },
      ],
    },
    scopeSelect: ["omp"],
    scopeAdoptions: { omp: ["role-chains", "later-flag"] },
  });
  assert.equal(nonAdopt.result.status, "stopped");
  assert.equal(nonAdopt.result.stage, "scope");
  assert.match(nonAdopt.result.reason, /只能采纳 adopt 能力 later-flag/);
});

test("DSH 能力未确认兼容时禁止采纳，仅降为 defer 开放项", async () => {
  const blocked = await runWorkflow({
    updates: ["omo", "dsh"],
    scopeSelect: ["omo", "dsh"],
    dshCompatibility: { node: "unverified", peer: "compatible", provider: "compatible" },
    mergeAnswers: [null],
  });
  assert.equal(blocked.result.status, "merge-not-approved");
  assert.ok(byId(blocked, "impl-omo"));
  assert.equal(
    blocked.calls.some((call) => call.id === "impl-dsh"),
    false,
  );
  const dshCheck = blocked.result.checks.find((entry) => entry.upstream === "dsh");
  assert.equal(dshCheck.capabilities[0].decision, "defer");
  assert.match(dshCheck.capabilities[0].reason, /未确认兼容/);
  assert.ok(blocked.result.tracking.some((entry) => entry.upstream === "dsh"));
  assert.equal(
    blocked.result.tracking.find((entry) => entry.upstream === "dsh").reason.includes("仅跟踪"),
    true,
  );

  const allowed = await runWorkflow({
    updates: ["dsh"],
    scopeSelect: ["dsh"],
    mergeAnswers: [null],
  });
  assert.equal(allowed.result.status, "merge-not-approved");
  const dshAllowedCheck = allowed.result.checks.find((entry) => entry.upstream === "dsh");
  assert.equal(dshAllowedCheck.capabilities[0].decision, "adopt");
  const prompt = byId(allowed, "impl-dsh").prompt;
  assert.ok(prompt.includes("docs/upstreams.json"));
  assert.ok(prompt.includes("version gate"));
  assert.ok(prompt.includes("dsh-acp-capabilities"));
});

test("upstream-watch 单列 OMP/DSH 适配机会且不混入兼容性与版本计数", async () => {
  const ompResult = {
    upstream: "omp",
    pinned: "19.8.6",
    reviewBase: "19.8.6",
    latest: "19.8.7",
    newCount: 1,
    newSinceLastCheck: 0,
    changes: [],
    risk: "low",
    recommendation: "wait",
    reason: "原因",
    sourcesRead: ["source"],
    problems: "",
    adaptations: [
      {
        id: "new-plan",
        kind: "rpc",
        sinceVersion: "19.8.7",
        summary: "新的计划命令",
      },
    ],
  };
  const dshResult = dshCheckResult({
    recommendation: "follow",
    compatibility: { node: "incompatible", peer: "compatible", provider: "compatible" },
    adaptations: [
      {
        id: "dsh-slash",
        kind: "acp",
        sinceVersion: "0.3.0-rc.4",
        summary: "新的斜杠命令",
      },
    ],
  });
  const run = await runWatch({
    checkResults: { omp: ompResult, dsh: dshResult },
    reviewVerdicts: { dsh: "follow", omp: "wait", omo: "follow" },
    args: { askNext: true },
  });
  const omp = run.result.recommendations.find((entry) => entry.upstream === "omp");
  const dsh = run.result.recommendations.find((entry) => entry.upstream === "dsh");
  assert.equal(omp.adaptations[0].id, "new-plan");
  assert.equal(dsh.adaptations[0].id, "dsh-slash");
  assert.equal(dsh.adaptations[0].kind, "acp");
  assert.equal(dsh.recommendation, "wait");
  assert.equal(dsh.sources[0].newCount, 9);
  assert.equal(dsh.sources[1].newCount, 3);
  assert.equal(dsh.compatibility.node, "incompatible");
  assert.equal(
    dsh.adaptations.some((item) => "newCount" in item),
    false,
  );
  assert.match(run.result.report, /可借鉴的新能力/);
  assert.match(run.result.report, /new-plan/);
  assert.match(run.result.report, /dsh-slash/);
  assert.match(run.asks[0].question, /npm 版本 9 个新版本/);
  assert.match(run.asks[0].question, /acp-plus 提交 3 个新提交/);
  assert.equal(run.asks[0].question.includes("12 个"), false);
  assert.equal(
    run.asks[0].choices.some((choice) => choice.includes("DSH")),
    false,
  );
  const checkCalls = run.calls.filter((call) => call.options.schema?.required?.includes("pinned"));
  for (const name of ["omp", "dsh"]) {
    const call = checkCalls.find((entry) => entry.prompt.includes(`Upstream: ${name}.`));
    assert.ok(call);
    assert.match(call.prompt, /adaptations/);
    assert.match(call.prompt, /keep them separate/i);
  }
});
