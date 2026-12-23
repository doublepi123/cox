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
    models: [{ id: "small" }],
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

async function setup(cleanup: (f: () => Promise<void>) => void) {
  const fs = await Effect.runPromise(
    Effect.service(FileSystem.FileSystem).pipe(Effect.provide(NodeServices.layer)),
  );
  const stateDir = await Effect.runPromise(fs.makeTempDirectory({ prefix: "capture-project-" }));
  cleanup(() => Effect.runPromise(fs.remove(stateDir, { recursive: true, force: true })));
  const scope = { stateDir, workspaceRoot: stateDir, projectId: ProjectId.make("project") };
  const initial = await readMaintenance(scope);
  expect(initial.state.capture).toBeUndefined();
  await Effect.runPromise(
    maintainProject(
      scope,
      {
        projectId: scope.projectId,
        revision: initial.state.revision,
        action: { type: "capture", settings, serviceRevision: 0 },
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
  const previous = { id: "previous", at: turn.previous.at };
  const reserved = reserveCapture(initial, at, "history", previous);
  expect(reserved.older).toEqual(previous);
  expect(reserved.next).toEqual(initial.next);
  expect(captureDirections(reserved, at)).toEqual([]);
  expect(captureDirections(reserved, "2026-12-24T09:00:00.000Z")).toEqual(["new"]);
  expect(captureDirections(reserved, "2026-12-30T09:00:00.000Z")).toEqual(["history", "new"]);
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
  expect(capture?.view.usedToday).toBe(1);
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
