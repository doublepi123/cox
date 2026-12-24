import * as NodeServices from "@effect/platform-node/NodeServices";
import { it, expect } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import {
  MemoryCaptureSettings,
  ModelServiceConfig,
  ModelServiceId,
  ProjectId,
  type ServerSettings,
} from "@t3tools/contracts";
import { captureProject, maintainProject } from "./MemoryMaintenance.ts";
import {
  readMaintenance,
  readKnowledge,
  writeMaintenance,
  writeKnowledge,
} from "./ProjectKnowledge.ts";
import { configureCapture, reserveCapture, captureDirections } from "./capturePolicy.ts";
import { MemoryAnalysisError } from "./memoryAnalysisError.ts";

const at = "2026-12-23T09:00:00.000Z";
const now = Date.parse(at);
const model = { serviceId: "fixture", modelId: "small" };
const settings = { enabled: true, history: false, model, dailyLimit: 1 };
const decode = Schema.decodeUnknownSync(ModelServiceConfig);
const services = (baseUrl = "https://example.test"): ServerSettings["modelServices"] => ({
  [ModelServiceId.make("fixture")]: decode({
    name: "Offline",
    baseUrl,
    protocol: "openai-chat",
    models: [{ id: "small" }, { id: "medium" }],
  }),
});
const turn = {
  id: "turn",
  at: "2026-12-23T09:01:00.000Z",
  threadId: "thread",
  user: "Project uses pnpm",
  assistant: "Confirmed.",
  previous: {
    at: "2026-12-22T08:59:00.000Z",
    user: "Older text",
    assistant: "Old message",
    failed: false,
  },
};
const fact = { title: "Package manager", body: "The project uses pnpm." };
const fact2 = { title: "Test runner", body: "The project uses vitest." };
const batch = Array.from({ length: 5 }, (_, i) => ({
  ...turn,
  id: `turn-${i + 1}`,
  at: `2026-12-23T09:0${i + 1}:00.000Z`,
  user: `Project uses pnpm ${i + 1}`,
}));
const readBatch = (turns: readonly (typeof batch)[number][] = batch) => {
  let reads = 0;
  return {
    reads: () => reads,
    read: async (cursor: { at: string; id: string }) => {
      reads++;
      return cursor.id === turns.at(-1)?.id ? [] : turns;
    },
  };
};

async function setup(
  cleanup: (f: () => Promise<void>) => void,
  patch: { history?: boolean; dailyLimit?: number } = {},
) {
  const fs = await Effect.runPromise(
    Effect.service(FileSystem.FileSystem).pipe(Effect.provide(NodeServices.layer)),
  );
  const stateDir = await Effect.runPromise(fs.makeTempDirectory({ prefix: "capture-project-" }));
  cleanup(() => Effect.runPromise(fs.remove(stateDir, { recursive: true, force: true })));
  const scope = { stateDir, workspaceRoot: stateDir, projectId: ProjectId.make("project") };
  const initial = await readMaintenance(scope);
  expect(initial.state.capture).toBeUndefined();
  const configured = {
    ...settings,
    history: patch.history ?? settings.history,
    dailyLimit: patch.dailyLimit ?? settings.dailyLimit,
  };
  await Effect.runPromise(
    maintainProject(
      scope,
      {
        projectId: scope.projectId,
        revision: initial.state.revision,
        action: { type: "capture", settings: configured, serviceRevision: 0 },
      },
      services(),
      now,
    ),
  );
  return scope;
}

it("requires a chosen model, maintains independent cursors and respects daily and weekly limits", () => {
  const valid = Schema.is(MemoryCaptureSettings);
  expect(valid({ ...settings, model: null })).toBe(false);
  expect(valid({ ...settings, dailyLimit: 21 })).toBe(false);
  const initial = configureCapture(
    undefined,
    { ...settings, history: true },
    "https://example.test",
    at,
    0,
  );
  expect(captureDirections(initial, at)).toEqual(["history", "new"]);
  const reserved = reserveCapture(initial, at, "history");
  expect(reserved.older).toEqual(initial.older);
  expect(reserved.next).toEqual(initial.next);
  expect(reserved.historyAt).toBeNull();
  expect(reserved.since).toBe(initial.since);
  expect(reserved.view.usedToday).toBe(0);
  expect(reserved.view.saved).toBe(0);
  expect(reserved.view.lastTitles).toEqual([]);
  const reservedNew = reserveCapture(initial, at, "new");
  expect(reservedNew.next).toEqual(initial.next);
  expect(reservedNew.older).toEqual(initial.older);
  expect(reservedNew.view.usedToday).toBe(0);
  expect(captureDirections(reserved, at)).toEqual([]);
  expect(captureDirections(reserved, "2026-12-24T09:00:00.000Z")).toEqual(["history", "new"]);
  expect(captureDirections(reserved, "2026-12-30T09:00:00.000Z")).toEqual(["history", "new"]);
});

it("leaves capture state untouched when a poll has no eligible turns", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished, { history: true, dailyLimit: 5 });
  const first = await captureProject(
    scope,
    now + 120000,
    async () => [turn],
    async () => services(),
    async () => [fact],
  );
  expect(first).toBeNull();
  const before = await readMaintenance(scope);
  expect(before.capture?.historyAt).toBe("2026-12-23T09:02:00.000Z");
  let extractCalls = 0;
  const diagnostic = await captureProject(
    scope,
    now + 8 * 86400000,
    async () => [],
    async () => services(),
    async () => {
      extractCalls++;
      return [fact2];
    },
  );
  expect(diagnostic).toBeNull();
  expect(extractCalls).toBe(0);
  const after = await readMaintenance(scope);
  expect(after.state.revision).toBe(before.state.revision);
  expect(after.capture).toEqual(before.capture);
  expect(after.capture?.view.lastRunAt).toBe(before.capture?.view.lastRunAt);
  expect(after.capture?.historyAt).toBe(before.capture?.historyAt);
  expect(after.entries).toEqual(before.entries);
});

it("returns structured warning and failure diagnostics without leaked text", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  const warning = await captureProject(
    scope,
    now + 120000,
    readBatch().read,
    async () => services(),
    async (_turns, _entries, _model, _services, onWarning) => {
      onWarning?.({ code: "validation_rejected", rejected: 2 });
      return [fact];
    },
  );
  expect(warning).toEqual({
    kind: "warning",
    projectId: scope.projectId,
    direction: "new",
    code: "validation_rejected",
    rejected: 2,
  });
  expect(JSON.stringify(warning)).not.toContain(batch[0]!.user);

  const failedScope = await setup(onTestFinished);
  const failure = await captureProject(
    failedScope,
    now + 120000,
    async () => [turn],
    async () => services(),
    async () => {
      throw new Error(`upstream body: secret token ${turn.user}`);
    },
  );
  expect(failure).toEqual({
    kind: "failure",
    projectId: failedScope.projectId,
    direction: "new",
    code: "request_failed",
    details: {},
  });
  const serialized = JSON.stringify(failure);
  expect(serialized).not.toContain("secret");
  expect(serialized).not.toContain("upstream body");
  expect(serialized).not.toContain(turn.user);
  expect((await readMaintenance(failedScope)).capture?.view.error).toBe(
    "Memory capture failed: request_failed",
  );
});

it("filters pre-consent context, saves only new facts and supports undo without replaying turns", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  let calls = 0;
  const run = () =>
    captureProject(
      scope,
      now + 120000,
      async (cursor) => (cursor.id === turn.id ? [] : [turn]),
      async () => services(),
      async (turns) => {
        calls++;
        expect(turns[0]?.previous).toBeUndefined();
        return [fact, fact, { title: "Other name", body: fact.body }];
      },
    );
  await Promise.all([run(), run()]);
  expect(calls).toBe(1);
  expect((await readKnowledge(scope)).entries).toMatchObject([
    { ...fact, author: "agent", kind: "memory", personal: false },
  ]);
  const { state, capture } = await readMaintenance(scope);
  expect(capture?.next.id).toBe(turn.id);
  expect(state.capture?.lastTitles).toEqual([fact.title]);
  await writeMaintenance(scope, state.revision, { type: "undo" });
  expect((await readMaintenance(scope)).state.capture?.lastTitles).toEqual([]);
  await run();
  expect(calls).toBe(1);
  expect((await readKnowledge(scope)).entries).toEqual([]);
});

it("refuses a redirected service, preserves the daily limit and stops when memory is disabled", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  let attempts = 0;
  const run = () =>
    captureProject(
      scope,
      now + 120000,
      async () => [turn],
      async () => services("https://different.test"),
      async () => {
        attempts++;
        return [fact];
      },
    );
  await run();
  expect((await readMaintenance(scope)).state.capture?.error).toMatch(/failed/);
  expect(attempts).toBe(0);
  for (const memoryEnabled of [false, true])
    await writeKnowledge(
      scope,
      (await readKnowledge(scope)).revision,
      { type: "settings", memoryEnabled },
      "user",
    );
  const { capture } = await readMaintenance(scope);
  expect(capture?.view.settings.enabled).toBe(false);
  expect(capture?.view.usedToday).toBe(0);
  expect(capture?.next).toEqual({ at, id: "" });
  expect(capture?.older).toEqual({ at, id: "" });
  expect(capture?.historyAt).toBeNull();
});

it("requires renewed consent for a service revision change even at the same URL", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  const current = services();
  const key = ModelServiceId.make("fixture");
  let calls = 0;
  await captureProject(
    scope,
    now + 120000,
    async () => [turn],
    async () => ({ [key]: { ...current[key]!, revision: 2 } }),
    async () => {
      calls++;
      return [fact];
    },
  );
  expect(calls).toBe(0);
  expect((await readMaintenance(scope)).state.capture?.error).toMatch(/failed/);
});

it("allows disabling with a missing service and never sends after revocation", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  let calls = 0;
  await captureProject(
    scope,
    now + 120000,
    async () => [turn],
    async () => {
      const { state } = await readMaintenance(scope);
      await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: state.revision,
            action: { type: "capture", settings: { ...settings, enabled: false } },
          },
          {},
          now + 120001,
        ),
      );
      return services();
    },
    async () => {
      calls++;
      return [fact];
    },
  );
  expect(calls).toBe(0);
  const { state, capture } = await readMaintenance(scope);
  expect(capture?.view.settings.enabled).toBe(false);
  await expect(
    Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId: scope.projectId,
          revision: state.revision,
          action: { type: "capture", settings, serviceRevision: 1 },
        },
        services(),
        now + 130000,
      ),
    ),
  ).rejects.toThrow();
  const later = configureCapture(
    capture,
    { ...settings, history: true },
    "https://example.test",
    turn.at,
    0,
  );
  expect(later.older.at).toBe(at);
  expect(later.since).toBe(turn.at);
});

for (const direction of ["new", "history"] as const) {
  it(`keeps a failed five-turn ${direction} batch through cooldown and retries after a model change`, async ({
    onTestFinished,
  }) => {
    const scope = await setup(onTestFinished, { history: direction === "history" });
    const before = (await readMaintenance(scope)).capture!;
    const source = readBatch();
    const seen: string[][] = [];
    let fail = true;
    const run = (time: string) =>
      captureProject(
        scope,
        Date.parse(time),
        source.read,
        async () => services(),
        async (turns) => {
          seen.push(turns.map((t) => t.id));
          if (fail) throw new MemoryAnalysisError("http_status", { httpStatus: 403 });
          return [fact];
        },
      );
    await run("2026-12-23T09:02:00.000Z");
    let current = await readMaintenance(scope);
    expect(current.capture?.view.error).toBe("Memory capture failed: http_status (HTTP 403)");
    expect(current.capture?.view.usedToday).toBe(0);
    expect(current.capture?.view.saved).toBe(0);
    expect(current.capture?.next).toEqual(before.next);
    expect(current.capture?.older).toEqual(before.older);
    expect(current.capture?.historyAt).toBeNull();
    expect(current.entries).toEqual([]);
    expect(seen).toEqual([batch.map((t) => t.id)]);
    const failedReads = source.reads();
    await run("2026-12-23T09:12:00.000Z");
    expect(source.reads()).toBe(failedReads);
    expect(seen).toHaveLength(1);
    const blocked = await readMaintenance(scope);
    expect(blocked.capture?.view.error).toBe("Memory capture failed: http_status (HTTP 403)");
    expect(blocked.capture?.view.usedToday).toBe(0);
    expect(blocked.capture?.view.saved).toBe(0);
    expect(blocked.capture?.next).toEqual(before.next);
    expect(blocked.capture?.older).toEqual(before.older);
    expect(blocked.capture?.historyAt).toBeNull();
    await Effect.runPromise(
      maintainProject(
        scope,
        {
          projectId: scope.projectId,
          revision: current.state.revision,
          action: {
            type: "capture",
            settings: {
              ...settings,
              history: direction === "history",
              model: { serviceId: "fixture", modelId: "medium" },
            },
            serviceRevision: 0,
          },
        },
        services(),
        Date.parse("2026-12-23T09:13:00.000Z"),
      ),
    );
    fail = false;
    await run("2026-12-23T09:15:00.000Z");
    current = await readMaintenance(scope);
    expect(current.capture?.view.error).toBeNull();
    expect(current.capture?.view.usedToday).toBe(1);
    expect(current.capture?.view.saved).toBe(1);
    expect(current.capture?.view.lastTitles).toEqual([fact.title]);
    expect(current.capture?.view.settings.model?.modelId).toBe("medium");
    expect(current.entries).toMatchObject([
      { ...fact, author: "agent", kind: "memory", personal: false },
    ]);
    expect(seen).toEqual([batch.map((t) => t.id), batch.map((t) => t.id)]);
    expect(source.reads()).toBeGreaterThan(failedReads);
    if (direction === "history") {
      expect(current.capture?.older).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
      expect(current.capture?.next).toEqual(before.next);
      expect(current.capture?.historyAt).toBe("2026-12-23T09:15:00.000Z");
    } else {
      expect(current.capture?.next).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
      expect(current.capture?.older).toEqual(before.older);
      expect(current.capture?.historyAt).toBeNull();
    }
  });

  it(`treats an empty ${direction} batch extraction as a successful capture`, async ({
    onTestFinished,
  }) => {
    const scope = await setup(onTestFinished, { history: direction === "history" });
    const before = (await readMaintenance(scope)).capture!;
    const source = readBatch();
    let seen = 0;
    await captureProject(
      scope,
      now + 120000,
      source.read,
      async () => services(),
      async (turns) => {
        seen = turns.length;
        return [];
      },
    );
    const after = await readMaintenance(scope);
    expect(seen).toBe(5);
    expect(after.capture?.view.error).toBeNull();
    expect(after.capture?.view.usedToday).toBe(1);
    expect(after.capture?.view.saved).toBe(0);
    expect(after.capture?.view.lastTitles).toEqual([]);
    expect(after.entries).toEqual([]);
    if (direction === "history") {
      expect(after.capture?.older).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
      expect(after.capture?.next).toEqual(before.next);
      expect(after.capture?.historyAt).toBe("2026-12-23T09:02:00.000Z");
    } else {
      expect(after.capture?.next).toEqual({ at: batch.at(-1)!.at, id: batch.at(-1)!.id });
      expect(after.capture?.older).toEqual(before.older);
      expect(after.capture?.historyAt).toBeNull();
    }
  });
}

it("rolls the daily capture count over at UTC midnight and keeps successful progress", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished, { dailyLimit: 1 });
  const nextTurn = { ...turn, id: "turn-2", at: "2026-12-24T00:00:00.000Z" };
  let calls = 0;
  const run = (time: string) =>
    captureProject(
      scope,
      Date.parse(time),
      async (cursor) => (cursor.id === "" ? [turn] : cursor.id === turn.id ? [nextTurn] : []),
      async () => services(),
      async (turns) => {
        calls++;
        return turns[0]?.id === turn.id ? [fact] : [fact2];
      },
    );
  await run("2026-12-23T23:59:50.000Z");
  let current = await readMaintenance(scope);
  expect(current.capture?.view.usedToday).toBe(1);
  expect(current.capture?.next).toEqual({ at: turn.at, id: turn.id });
  expect(current.entries).toMatchObject([fact]);
  await run("2026-12-23T23:59:59.000Z");
  expect(calls).toBe(1);
  await run("2026-12-24T00:00:00.000Z");
  current = await readMaintenance(scope);
  expect(calls).toBe(2);
  expect(current.capture?.view.error).toBeNull();
  expect(current.capture?.view.usedToday).toBe(1);
  expect(current.capture?.view.saved).toBe(2);
  expect(current.capture?.next).toEqual({ at: nextTurn.at, id: nextTurn.id });
  expect(current.entries).toMatchObject([fact, fact2]);
});

it("does not apply a stale capture result over concurrent settings changes", async ({
  onTestFinished,
}) => {
  const scope = await setup(onTestFinished);
  const before = (await readMaintenance(scope)).capture!;
  let changed = false;
  const run = captureProject(
    scope,
    now + 120000,
    async () => [turn],
    async () => services(),
    async () => {
      const { state } = await readMaintenance(scope);
      await Effect.runPromise(
        maintainProject(
          scope,
          {
            projectId: scope.projectId,
            revision: state.revision,
            action: {
              type: "capture",
              settings: {
                ...settings,
                history: true,
                model: { serviceId: "fixture", modelId: "medium" },
              },
              serviceRevision: 0,
            },
          },
          services(),
          now + 120001,
        ),
      );
      changed = true;
      return [fact];
    },
  );
  await run.catch(() => undefined);
  expect(changed).toBe(true);
  const after = await readMaintenance(scope);
  expect(after.capture?.view.settings).toMatchObject({
    history: true,
    model: { serviceId: "fixture", modelId: "medium" },
  });
  expect(after.capture?.view.usedToday).toBe(0);
  expect(after.capture?.view.saved).toBe(0);
  expect(after.capture?.next).toEqual(before.next);
  expect(after.capture?.older).toEqual(before.older);
  expect(after.capture?.historyAt).toBeNull();
  expect(after.entries).toEqual([]);
});

for (const [cause, expected] of [
  [new Error("upstream body: secret token"), "Memory capture failed: request_failed"],
  [
    new MemoryAnalysisError("http_status", { httpStatus: 403 }),
    "Memory capture failed: http_status (HTTP 403)",
  ],
] as const) {
  it(`stores only a safe capture failure message for ${expected}`, async ({ onTestFinished }) => {
    const scope = await setup(onTestFinished);
    const before = (await readMaintenance(scope)).capture!;
    await captureProject(
      scope,
      now + 120000,
      async () => [turn],
      async () => services(),
      async () => {
        throw cause;
      },
    );
    const after = await readMaintenance(scope);
    expect(after.capture?.view.error).toBe(expected);
    expect(after.capture?.view.error).not.toContain("secret");
    expect(after.capture?.view.error).not.toContain("upstream body");
    expect(after.capture?.view.usedToday).toBe(0);
    expect(after.capture?.view.saved).toBe(0);
    expect(after.capture?.next).toEqual(before.next);
    expect(after.capture?.older).toEqual(before.older);
    expect(after.capture?.historyAt).toBeNull();
    expect(after.entries).toEqual([]);
  });
}
