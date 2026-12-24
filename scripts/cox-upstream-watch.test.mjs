import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const watchPath = new URL("../skills/cox-workflows/upstream-watch.ts", import.meta.url);
const UPSTREAMS = ["t3", "omo", "omp", "pi", "opencode", "cliproxyapi", "dsh"];
const DEFAULT_VERDICTS = {
  t3: "wait",
  omo: "follow",
  omp: "wait",
  pi: "skip",
  opencode: "wait",
  cliproxyapi: "skip",
  dsh: "follow",
};
const EFFECT_RUN = Symbol("fixture-effect-run");
let loadCounter = 0;

function dshSources() {
  return [
    {
      source: "npm @deepseek-ai/dsh",
      kind: "version",
      base: "0.2.2-rc.5",
      target: "0.3.0-rc.4",
      newCount: 9,
      newSinceLastCheck: 1,
    },
    {
      source: "head AndPuQing/dsh-acp-plus",
      kind: "commit",
      base: "d595dae88948b14484c09a72eab71fcbf6fcb4e2",
      target: "6f5e0411c500488f692f64770a6d469fe9d2409a",
      newCount: 3,
      newSinceLastCheck: 1,
      comparison: {
        status: "ahead",
        aheadBy: 3,
        behindBy: 0,
        baseVerified: true,
        targetVerified: true,
      },
    },
  ];
}

function dshCheck(overrides = {}) {
  return {
    upstream: "dsh",
    pinned: "npm 0.2.2-rc.5 / acp-plus pinned commit",
    reviewBase: "0.2.2-rc.5",
    latest: "0.3.0-rc.4",
    newCount: 9,
    newSinceLastCheck: 1,
    changes: [],
    risk: "medium",
    recommendation: "follow",
    reason: "DSH 有新版本，兼容性检查通过。",
    sourcesRead: ["source"],
    problems: "",
    sourceResults: dshSources(),
    compatibility: { node: "compatible", peer: "compatible", provider: "compatible" },
    adaptations: [
      {
        id: "dsh-acp-capabilities",
        kind: "acp",
        sinceVersion: "0.3.0-rc.4",
        summary: "ACP 新能力",
      },
    ],
    ...overrides,
  };
}

function baseCheck(name) {
  if (name === "dsh") return dshCheck();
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
    ...(name === "omp"
      ? {
          adaptations: [
            {
              id: "omp-role-chains",
              kind: "data",
              sinceVersion: "19.9.0",
              summary: "角色链数据更新",
            },
          ],
        }
      : {}),
  };
}

function makeEffect(run) {
  return {
    [EFFECT_RUN]: run,
    *[Symbol.iterator]() {
      return yield run();
    },
  };
}

async function runEffect(effect) {
  if (effect && typeof effect[EFFECT_RUN] === "function") return effect[EFFECT_RUN]();
  if (effect && typeof effect.then === "function") return effect;
  if (effect && typeof effect[Symbol.iterator] === "function") return drive(effect);
  return effect;
}

function drive(generator) {
  return new Promise((resolve, reject) => {
    const settle = (method, value) => {
      let step;
      try {
        step = generator[method](value);
      } catch (error) {
        reject(error);
        return;
      }
      if (step.done) {
        resolve(step.value);
        return;
      }
      runEffect(step.value).then(
        (nextValue) => settle("next", nextValue),
        (error) => settle("throw", error),
      );
    };
    settle("next", undefined);
  });
}

function makeSchema() {
  const schema = {
    String: { type: "string" },
    Number: { type: "number" },
    Int: { type: "integer" },
    Boolean: { type: "boolean" },
    Json: { type: "json" },
    Void: { type: "void" },
    Null: { type: "null" },
    Struct: (fields) => {
      const properties = {};
      const required = [];
      for (const [key, value] of Object.entries(fields)) {
        if (value && value.optional) {
          const rest = { ...value };
          delete rest.optional;
          properties[key] = rest;
        } else {
          properties[key] = value;
          required.push(key);
        }
      }
      return { type: "object", properties, required };
    },
    Array: (items) => ({ type: "array", items }),
    Literals: (values) => ({ enum: values }),
    Literal: (value) => ({ const: value }),
    optional: (inner) => ({ ...inner, optional: true }),
    NullOr: (inner) => ({ anyOf: [{ type: "null" }, inner] }),
  };
  return schema;
}

async function runWatch(scenario = {}) {
  const payload = scenario.payload ?? { project: "/repo/cox", askNext: false };
  const state = {
    active: 0,
    maxActive: 0,
    calls: [],
    asks: [],
    logs: [],
    titles: [],
    tags: [],
    steps: [],
    triggers: [],
    definitions: [],
    networkCalls: 0,
  };
  const stepCache = new Map();
  const schema = makeSchema();
  const Option = {
    isNone: (value) => value === undefined || value === null || value._tag === "None",
    isSome: (value) => !Option.isNone(value),
  };
  const verdicts = { ...DEFAULT_VERDICTS, ...scenario.reviewVerdicts };

  const respond = async (name) => {
    if (name === "audit") {
      if (scenario.auditError) throw new Error(scenario.auditError);
      return {
        report:
          scenario.report ??
          "上游周报：本周检查了 Cox 依赖的七个项目。\n\n- OMO Native：建议跟进，有新版本。\n- DSH：建议跟进，版本与提交分开记录。\n\n总体：优先跟进 OMO Native；其余先等等。",
        ...verdicts,
      };
    }
    const upstream = name.startsWith("check-") ? name.slice(6) : name;
    if (scenario.checkErrors && Object.hasOwn(scenario.checkErrors, upstream)) {
      throw new Error(scenario.checkErrors[upstream]);
    }
    const source = scenario.checkResults?.[upstream];
    return typeof source === "function" ? source(upstream) : (source ?? baseCheck(upstream));
  };

  const agentEffect = (isTry) => (name, options) =>
    makeEffect(async () => {
      state.calls.push({ name, options });
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      try {
        await Promise.resolve();
        const thread = { threadId: `fixture-${name}` };
        try {
          const value = await respond(name);
          return isTry ? { outcome: "done", value, thread } : { value, thread };
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          if (isTry) return { outcome: "failed", reason, thread };
          throw error;
        }
      } finally {
        state.active -= 1;
      }
    });

  const agent = Object.assign(agentEffect(false), { try: agentEffect(true) });
  const step = (name, options, code) =>
    makeEffect(async () => {
      state.steps.push({ name, options });
      if (stepCache.has(name)) return stepCache.get(name);
      const value = await runEffect(code);
      stepCache.set(name, value);
      return value;
    });
  const ask = (name, options) =>
    makeEffect(async () => {
      state.asks.push({
        name,
        title: options.title,
        choices: [...options.choices],
      });
      const answer = Array.isArray(scenario.askAnswers)
        ? scenario.askAnswers.shift()
        : scenario.askAnswer;
      return answer === undefined
        ? { _tag: "None" }
        : { _tag: "Some", value: { choice: answer, note: "" } };
    });
  const log = (name, message) =>
    makeEffect(async () => {
      state.logs.push({ name, message });
    });
  const title = (value) =>
    makeEffect(async () => {
      state.titles.push(value);
    });
  const tags = (values) =>
    makeEffect(async () => {
      state.tags.push([...values]);
    });
  const every = (interval) => {
    const trigger = { kind: "schedule", id: `every:${interval}`, interval };
    state.triggers.push(trigger);
    return trigger;
  };
  const stop = (reason) =>
    makeEffect(async () => {
      throw new Error(`WORKFLOW_STOP: ${reason}`);
    });
  const workflow = (name, options, body) => {
    const definition = { name, options, body };
    state.definitions.push(definition);
    return definition;
  };

  const Effect = {
    fn: (...args) => {
      const body = typeof args[0] === "string" ? args[1] : args[0];
      return (...callArgs) => drive(body(...callArgs));
    },
    sync: (fn) => makeEffect(async () => fn()),
    succeed: (value) => makeEffect(async () => value),
    all: (effects, options = {}) =>
      makeEffect(async () => {
        const limit = options.concurrency ?? effects.length;
        const results = new Array(effects.length);
        let cursor = 0;
        const workers = Array.from({ length: Math.min(limit, effects.length) }, async () => {
          while (true) {
            const index = cursor;
            cursor += 1;
            if (index >= effects.length) return;
            results[index] = await runEffect(effects[index]);
          }
        });
        await Promise.all(workers);
        return results;
      }),
  };
  const Cox = {
    workflow,
    agent,
    ask,
    step,
    log,
    title,
    tags,
    every,
    stop,
    Tick: schema.Struct({ scheduledAt: schema.String }),
  };

  const keys = ["Cox", "Effect", "Schema", "Option"];
  const previous = new Map(keys.map((key) => [key, globalThis[key]]));
  const previousFetch = globalThis.fetch;
  globalThis.fetch = () => {
    state.networkCalls += 1;
    throw new Error("offline fixture: network is disabled");
  };
  Object.assign(globalThis, { Cox, Effect, Schema: schema, Option });
  try {
    const url = new URL(watchPath);
    url.searchParams.set("fixture", String((loadCounter += 1)));
    const module = await import(url.href);
    assert.equal(state.definitions.length, 1);
    const definition = state.definitions[0];
    assert.equal(definition, module.default);
    const result = await definition.body(payload, { id: "fixture-run-0001" });
    const checkCalls = state.calls.filter((call) => call.name.startsWith("check-"));
    const auditCalls = state.calls.filter((call) => call.name === "audit");
    return { ...state, result, definition, checkCalls, auditCalls };
  } finally {
    for (const key of keys) {
      if (previous.get(key) === undefined) delete globalThis[key];
      else globalThis[key] = previous.get(key);
    }
    globalThis.fetch = previousFetch;
  }
}

test("executes all seven deterministic checks, bounded fanout, phases, logs and project-default models offline", async () => {
  const run = await runWatch();
  assert.equal(run.networkCalls, 0);
  assert.equal(run.definition.name, "upstream-watch");
  assert.equal(run.definition.options.version, 1);
  assert.deepEqual(run.definition.options.phases, ["Check", "Audit", "Report"]);
  assert.equal(run.definition.options.triggers.length, 1);
  assert.equal(run.definition.options.triggers[0].kind, "schedule");
  assert.equal(run.definition.options.triggers[0].interval, "7 days");
  const stepPhases = run.definition.options.stepPhases;
  for (const name of UPSTREAMS) assert.equal(stepPhases[`check-${name}`], "Check");
  assert.equal(stepPhases.collect, "Check");
  assert.equal(stepPhases.audit, "Audit");
  assert.equal(stepPhases["assemble-report"], "Report");
  assert.equal(stepPhases.choices, "Report");
  assert.equal(stepPhases["ask-next"], "Report");

  assert.equal(run.checkCalls.length, 7);
  assert.deepEqual(
    run.checkCalls.map((call) => call.name).sort(),
    UPSTREAMS.map((name) => `check-${name}`).sort(),
  );
  assert.ok(run.maxActive <= 3, `concurrency ${run.maxActive} should be bounded to 3`);
  assert.ok(run.maxActive >= 2, `fanout should run in parallel, saw ${run.maxActive}`);
  assert.equal(run.auditCalls.length, 1);
  for (const call of [...run.checkCalls, ...run.auditCalls]) {
    assert.equal(call.options.model, undefined);
    assert.equal(call.options.project, "/repo/cox");
  }

  const dshCall = run.checkCalls.find((call) => call.name === "check-dsh");
  assert.ok(dshCall);
  assert.match(
    dshCall.options.brief,
    /git ls-remote --symref https:\/\/github\.com\/AndPuQing\/dsh-acp-plus\.git HEAD/,
  );
  assert.match(dshCall.options.brief, /engines\.node/);
  assert.match(dshCall.options.brief, /peerDependencies/);
  assert.match(dshCall.options.brief, /do not raise Cox Node/i);
  assert.match(dshCall.options.brief, /never add their counts together/i);
  const schema = dshCall.options.returns;
  assert.ok(schema.required.includes("pinned"));
  assert.ok(schema.required.includes("problems"));
  assert.ok(schema.properties.sourceResults);
  assert.ok(schema.properties.compatibility);
  assert.ok(schema.properties.adaptations);

  const auditCall = run.auditCalls[0];
  assert.match(auditCall.options.brief, /Check results \(JSON\):/);
  assert.match(auditCall.options.brief, /Never add npm version counts to commit counts/);
  assert.match(auditCall.options.brief, /plain, simple Chinese/);

  assert.deepEqual(
    run.steps.map((entry) => entry.name),
    ["collect", "assemble-report", "choices"],
  );
  assert.deepEqual(
    run.logs.map((entry) => entry.name),
    ["start", "checks-complete", "audit-complete", "report-ready", "ask-next"],
  );
  assert.equal(run.titles.length, 1);
  assert.match(run.titles[0], /^Upstream watch manual/);
  assert.deepEqual(run.tags, [["upstream-watch", "read-only"]]);
  assert.equal(run.asks.length, 0);

  assert.equal(run.result.recommendations.length, 7);
  assert.deepEqual(
    run.result.recommendations.map((entry) => entry.upstream),
    UPSTREAMS,
  );
  assert.equal(run.result.scheduled, false);
  assert.equal(run.result.decision, null);
  assert.match(run.result.report, /上游周报/);
  assert.match(run.result.report, /\| 上游 \| 标识 \| 类型 \| 起始版本 \| 说明 \|/);
  assert.match(run.result.report, /dsh-acp-capabilities/);
  assert.match(run.result.report, /omp-role-chains/);
  assert.equal(run.result.adaptations.length, 2);
  const dsh = run.result.recommendations.find((entry) => entry.upstream === "dsh");
  assert.equal(dsh.recommendation, "follow");
  assert.equal(dsh.newCount, null);
  assert.equal(dsh.sources.length, 2);
  assert.equal(dsh.sources[0].newCount, 9);
  assert.equal(dsh.sources[1].newCount, 3);
});

test("uses project default models or two configured models", async () => {
  const configured = await runWatch({
    payload: {
      project: "/repo/cox",
      askNext: false,
      checkModel: { instanceId: "fixture", model: "checker" },
      reportModel: { instanceId: "fixture", model: "reporter" },
    },
  });
  for (const call of configured.checkCalls) {
    assert.deepEqual(call.options.model, { instanceId: "fixture", model: "checker" });
  }
  assert.deepEqual(configured.auditCalls[0].options.model, {
    instanceId: "fixture",
    model: "reporter",
  });
});

test("conservatively gates unsafe DSH decisions while keeping version and commit counts separate", async () => {
  const base = dshCheck();
  const [npm, head] = base.sourceResults;
  const cases = [
    {
      label: "incompatible compatibility",
      override: {
        recommendation: "follow",
        compatibility: { node: "incompatible", peer: "compatible", provider: "compatible" },
      },
      expected: "wait",
      overridden: true,
    },
    {
      label: "reported problems",
      override: { problems: "default branch HEAD unavailable" },
      expected: "check failed",
      overridden: false,
    },
    {
      label: "unavailable compare",
      override: {
        recommendation: "follow",
        sourceResults: [
          npm,
          {
            ...head,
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
      },
      expected: "wait",
      overridden: true,
    },
    {
      label: "behind commit",
      override: {
        recommendation: "follow",
        sourceResults: [
          npm,
          {
            ...head,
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
      },
      expected: "wait",
      overridden: true,
    },
    {
      label: "diverged commit",
      override: {
        recommendation: "follow",
        sourceResults: [
          npm,
          {
            ...head,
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
      },
      expected: "wait",
      overridden: true,
    },
    {
      label: "invalid leading zero semver",
      override: {
        recommendation: "follow",
        sourceResults: [{ ...npm, target: "0.3.0-rc.01", newCount: 1 }, head],
      },
      expected: "check failed",
      overridden: false,
    },
  ];

  for (const item of cases) {
    const run = await runWatch({
      payload: { project: "/repo/cox", askNext: true },
      checkResults: { dsh: dshCheck(item.override) },
      reviewVerdicts: { dsh: "follow", omo: "follow" },
      askAnswer: "先跟进 OMO Native（OMO 智能体）",
    });
    const dsh = run.result.recommendations.find((entry) => entry.upstream === "dsh");
    assert.equal(dsh.recommendation, item.expected, item.label);
    assert.equal(dsh.overridden, item.overridden, item.label);
    assert.notEqual(dsh.recommendation, "follow", item.label);
    assert.equal(
      run.result.recommendations.find((entry) => entry.upstream === "omo").recommendation,
      "follow",
      item.label,
    );
    assert.equal(run.asks.length, 1, item.label);
    assert.equal(
      run.asks[0].choices.some((choice) => choice.includes("DSH")),
      false,
      item.label,
    );
    assert.ok(
      run.asks[0].choices.some((choice) => choice.includes("OMO")),
      item.label,
    );
    assert.match(run.result.report, /自动校验/, item.label);
    assert.match(run.result.report, /DSH/, item.label);
    assert.equal(run.asks[0].title.includes("12 个"), false, item.label);
    if (dsh.recommendation === "wait") {
      assert.equal(dsh.sources.length, 2, item.label);
      assert.match(run.asks[0].title, /npm 版本 9 个新版本/, item.label);
      if (item.label === "incompatible compatibility") {
        assert.equal(dsh.sources[0].newCount, 9, item.label);
        assert.equal(dsh.sources[1].newCount, 3, item.label);
        assert.match(run.asks[0].title, /acp-plus 提交 3 个新提交/, item.label);
      }
    }
  }
});

test("manual runs ask by default and honor askNext=false; scheduled runs never prompt", async () => {
  const manual = await runWatch({
    payload: { project: "/repo/cox" },
    askAnswer: "按建议全部跟进",
  });
  assert.equal(manual.asks.length, 1);
  assert.equal(manual.asks[0].name, "ask-next");
  assert.ok(manual.asks[0].choices.includes("按建议全部跟进"));
  assert.ok(manual.asks[0].choices.some((choice) => choice.includes("DSH")));
  assert.ok(manual.asks[0].choices.some((choice) => choice.includes("OMO")));
  assert.ok(manual.asks[0].choices.includes("这次都先不跟进"));
  assert.match(manual.asks[0].title, /下一步想先跟进哪个项目/);
  assert.equal(manual.result.decision, "按建议全部跟进");
  assert.equal(manual.result.scheduled, false);
  const dsh = manual.result.recommendations.find((entry) => entry.upstream === "dsh");
  assert.equal(dsh.recommendation, "follow");
  assert.equal(dsh.overridden, false);

  const silent = await runWatch({
    payload: { project: "/repo/cox", askNext: false },
  });
  assert.equal(silent.asks.length, 0);
  assert.equal(silent.result.decision, null);

  const scheduled = await runWatch({
    payload: {
      project: "/repo/cox",
      askNext: true,
      scheduledAt: "2026-12-21T09:00:00.000Z",
    },
  });
  assert.equal(scheduled.asks.length, 0);
  assert.equal(scheduled.result.decision, null);
  assert.equal(scheduled.result.scheduled, true);
  assert.match(scheduled.titles[0], /2026-12-21/);
  assert.match(scheduled.result.report, /上游周报/);
  assert.equal(scheduled.checkCalls.length, 7);
});

test("failed checks and audit failure are reported conservatively without blocking the report", async () => {
  const failed = await runWatch({
    payload: { project: "/repo/cox", askNext: true },
    checkErrors: { t3: "lookup timed out" },
    auditError: "audit model offline",
  });
  assert.equal(failed.checkCalls.length, 7);
  assert.equal(failed.auditCalls.length, 1);
  assert.equal(failed.asks.length, 0);
  assert.equal(failed.result.recommendations.length, 7);
  const t3 = failed.result.recommendations.find((entry) => entry.upstream === "t3");
  assert.equal(t3.recommendation, "check failed");
  assert.match(t3.error, /lookup timed out/);
  for (const entry of failed.result.recommendations) {
    assert.equal(entry.recommendation, "check failed");
  }
  assert.match(failed.result.report, /审核未完成/);
  assert.match(failed.result.report, /未完成检查/);
  assert.match(failed.result.report, /审核代理未完成/);
});

test("is a self-contained deployable workflow file with no imports or live activity", async () => {
  const source = await readFile(watchPath, "utf8");
  assert.ok(source.length < 96_000, `workflow source length ${source.length}`);
  assert.equal(/^\s*import\s/m.test(source), false);
  assert.equal(source.includes('from "effect"'), false);
  assert.equal(source.includes("from 'effect'"), false);
});
