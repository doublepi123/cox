import { expect, it } from "@effect/vitest";
import type {
  DesktopComputerAction,
  DesktopComputerImage,
  DesktopNativeCommand,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";
import { ComputerProgramToolkit } from "./program.ts";
import {
  ComputerProgramInput,
  executeProgram,
  type ProgramDeps,
  type SavedScreenshot,
} from "./programRuntime.ts";

const decode = Schema.decodeUnknownSync(ComputerProgramInput);

const windowRecord = (overrides: Record<string, unknown> = {}) => ({
  id: "w1",
  app: "Fixture",
  title: "Form",
  pid: 10,
  focused: false,
  identity: { windowNumber: "w1", pid: 10, processStart: 5 },
  ...overrides,
});

const nodeRecord = (overrides: Record<string, unknown> = {}) => ({
  ref: "r1",
  role: "AXButton",
  nativeRole: "AXButton",
  title: "Save",
  value: null,
  enabled: true,
  ...overrides,
});

const image: DesktopComputerImage = {
  mimeType: "image/png",
  data: "iVBORw0KGgo=",
  width: 2,
  height: 1,
  frameId: "f1",
};

interface FakeOptions {
  readonly threadId?: string;
  readonly windows?: () => unknown;
  readonly nodes?: () => unknown;
  readonly formResult?: () => unknown;
  readonly clipboardText?: string;
  readonly artifact?: SavedScreenshot;
}

let nextThread = 0;

const makeFake = (options: FakeOptions = {}) => {
  const actions: Array<DesktopComputerAction> = [];
  const natives: Array<DesktopNativeCommand> = [];
  const saved: Array<DesktopComputerImage> = [];
  const deps: ProgramDeps = {
    threadId: options.threadId ?? `program-thread-${(nextThread += 1)}`,
    action: (action) => {
      actions.push(action);
      switch (action.kind) {
        case "windows":
          return Effect.succeed({ result: options.windows?.() ?? [windowRecord()] });
        case "uiTree":
          return Effect.succeed({ result: options.nodes?.() ?? [nodeRecord()] });
        case "fillForm":
          return Effect.succeed({
            result: options.formResult?.() ?? {
              status: "completed",
              completed: action.fields.length,
              remaining: 0,
              window: { id: action.windowId },
            },
          });
        case "screenshot":
          return Effect.succeed({ result: {}, image });
        default:
          return Effect.succeed({ result: "ok" });
      }
    },
    native: (command) => {
      natives.push(command);
      if (command.op === "clipboard_read")
        return Effect.succeed({ result: options.clipboardText ?? "clip" });
      return Effect.succeed({ result: "ok" });
    },
    saveScreenshot: (captured) => {
      saved.push(captured);
      return Effect.succeed(
        options.artifact ?? {
          artifactId: "a1",
          sha256: "hash",
          screenshotPath: "/tmp/a.png",
        },
      );
    },
  };
  return { deps, actions, natives, saved };
};

it("rejects implicit focus changes before a program starts", () => {
  const window = { window_var: "w" };
  for (const step of [
    { op: "menu", window, path: ["File", "Save"] },
    { op: "window_action", window, action: "activate" },
    { op: "launch", app: "Fixture" },
    { op: "paste", window, text: "value" },
    { op: "file_dialog", window, mode: "folder" },
  ]) {
    expect(() => decode({ program: [step] })).toThrow();
    expect(() => decode({ program: [{ ...step, delivery: "background" }] })).toThrow();
    expect(() => decode({ program: [{ ...step, delivery: "foreground" }] })).not.toThrow();
  }
});

it("exposes a bounded flat computer program schema", () => {
  expect(ComputerProgramToolkit.tools["computer_program"]).toBeDefined();
  const set = { op: "set", var: "a", value: 1 };
  expect(() => decode({ program: Array.from({ length: 41 }, () => set) })).toThrow();
  expect(() => decode({ program: [{ op: "goto", to: 0 }] })).toThrow();
  expect(() => decode({ program: [set, { op: "goto", to: 2 }] })).toThrow();
  expect(() => decode({ program: [{ op: "clipboard_write" }] })).toThrow();
  expect(() => decode({ program: [{ op: "set", var: "1bad", value: 1 }] })).toThrow();
  expect(() =>
    decode({
      program: [
        {
          op: "wait",
          condition: { kind: "var_equals", var: "a", value: 1 },
          timeout_ms: 5001,
        },
      ],
    }),
  ).toThrow();
});

it.effect("keeps writes uncertain until asserted and resumes without replay", () =>
  Effect.gen(function* () {
    let title = "Home";
    const fake = makeFake({ windows: () => [windowRecord({ title })] });
    const program = decode({
      program: [
        { op: "window", var: "w", app: "Fixture" },
        { op: "click", window: { window_var: "w" }, x: 5, y: 5 },
        {
          op: "assert",
          condition: { kind: "window_title", window: { window_var: "w" }, title: "Form" },
        },
      ],
    });
    const first = yield* executeProgram(program, fake.deps);
    expect(first.status).toBe("uncertain");
    expect(fake.actions.filter((action) => action.kind === "windows")).toEqual([
      { kind: "windows" },
      { kind: "windows", recheckWindowId: "w1" },
      { kind: "windows" },
    ]);
    expect(first.receipts).toHaveLength(1);
    expect(first.receipts[0]).toMatchObject({
      step: 1,
      op: "click",
      status: "uncertain",
    });
    const token = first.continuationToken;
    if (token === undefined) throw new TypeError("Expected a continuation token.");
    expect(fake.actions.filter((action) => action.kind === "click")).toHaveLength(1);

    title = "Form";
    const second = yield* executeProgram({ ...program, resume_token: token }, fake.deps);
    expect(second.status).toBe("verified");
    expect(second.continuationToken).toBeUndefined();
    expect(second.receipts[0]).toMatchObject({ status: "verified" });
    expect(fake.actions.filter((action) => action.kind === "click")).toHaveLength(1);

    const reused = yield* executeProgram({ ...program, resume_token: token }, fake.deps);
    expect(reused).toMatchObject({ status: "blocked", failure: { code: "stale-ref" } });
    expect(fake.actions.filter((action) => action.kind === "click")).toHaveLength(1);
  }),
);

it.effect("rechecks window identity before reusing a bound window", () =>
  Effect.gen(function* () {
    let windowsCalls = 0;
    const fake = makeFake({
      windows: () => {
        windowsCalls += 1;
        const pid = windowsCalls === 1 ? 10 : 11;
        return [
          windowRecord({
            pid,
            identity: { windowNumber: "w1", pid, processStart: 5 },
          }),
        ];
      },
    });
    const program = decode({
      program: [
        { op: "window", var: "w", app: "Fixture" },
        { op: "click", window: { window_var: "w" }, x: 5, y: 5 },
      ],
    });
    const out = yield* executeProgram(program, fake.deps);
    expect(out).toMatchObject({ status: "blocked", failure: { code: "stale-ref" } });
    expect(fake.actions.at(-1)).toEqual({ kind: "windows", recheckWindowId: "w1" });
    expect(fake.actions.filter((action) => action.kind === "click")).toHaveLength(0);
  }),
);

it.effect("checks blank AX values locally without accepting unknown or nonempty fields", () =>
  Effect.gen(function* () {
    const program = decode({
      program: [
        { op: "window", var: "w", app: "Fixture" },
        {
          op: "assert",
          condition: {
            kind: "control_exists",
            control: { window: { window_var: "w" }, title: "City", value: "" },
          },
        },
      ],
    });
    for (const [props, expected] of [
      [{ value: null }, "verified"],
      [{ value: "" }, "verified"],
      [{ value: "Paris" }, "blocked"],
      [{ value: null, evidence: { value: "unknown" } }, "blocked"],
      [{ value: null, secure: true }, "blocked"],
    ] as const) {
      const fake = makeFake({
        nodes: () => [nodeRecord({ title: "City", role: "AXTextField", ...props })],
      });
      expect((yield* executeProgram(program, fake.deps)).status).toBe(expected);
      expect(fake.actions.at(-1)).toMatchObject({ kind: "uiTree", title: "City" });
      expect(fake.actions.at(-1)).not.toHaveProperty("value");
    }
  }),
);

it.effect("treats a partially applied form as uncertain and never replays it", () =>
  Effect.gen(function* () {
    const fake = makeFake({
      formResult: () => ({
        status: "blocked",
        completed: 0,
        remaining: 1,
        mayHaveChanged: true,
        failure: { code: "ax-action-failed", message: "The app did not reflect the value." },
      }),
    });
    const program = decode({
      program: [
        { op: "window", var: "w", app: "Fixture" },
        { op: "form", window: { window_var: "w" }, fields: [{ title: "Name", value: "Ada" }] },
        {
          op: "assert",
          condition: { kind: "window_title", window: { window_var: "w" }, title: "Form" },
        },
      ],
    });
    const first = yield* executeProgram(program, fake.deps);
    expect(first.status).toBe("uncertain");
    expect(first.failure?.code).toBe("ax-action-failed");
    expect(first.receipts[0]).toMatchObject({ step: 1, op: "form", status: "uncertain" });
    const token = first.continuationToken;
    if (token === undefined) throw new TypeError("Expected a continuation token.");
    expect(fake.actions.filter((action) => action.kind === "fillForm")).toHaveLength(1);

    const second = yield* executeProgram({ ...program, resume_token: token }, fake.deps);
    expect(second.status).toBe("verified");
    expect(fake.actions.filter((action) => action.kind === "fillForm")).toHaveLength(1);
  }),
);

it.effect("never retains sensitive clipboard text and scopes continuation tokens", () =>
  Effect.gen(function* () {
    let title = "Home";
    const fake = makeFake({
      windows: () => [windowRecord({ title })],
      clipboardText: "hunter2-secret",
    });
    const program = decode({
      program: [
        { op: "window", var: "w", app: "Fixture" },
        { op: "clipboard_read", var: "secret" },
        { op: "clipboard_write", text: { var: "secret" } },
        {
          op: "assert",
          condition: { kind: "window_title", window: { window_var: "w" }, title: "Form" },
        },
      ],
    });
    const first = yield* executeProgram(program, fake.deps);
    expect(first.status).toBe("uncertain");
    expect(JSON.stringify(first)).not.toContain("hunter2-secret");
    const token = first.continuationToken;
    if (token === undefined) throw new TypeError("Expected a continuation token.");
    expect(fake.natives.filter((command) => command.op === "clipboard_write")).toHaveLength(1);

    const wrongThread = yield* executeProgram(
      { ...program, resume_token: token },
      { ...fake.deps, threadId: "other-thread" },
    );
    expect(wrongThread).toMatchObject({ status: "blocked", failure: { code: "stale-ref" } });
    expect(fake.natives.filter((command) => command.op === "clipboard_write")).toHaveLength(1);

    title = "Form";
    const second = yield* executeProgram({ ...program, resume_token: token }, fake.deps);
    expect(second.status).toBe("verified");
    expect(fake.natives.filter((command) => command.op === "clipboard_write")).toHaveLength(1);
  }),
);

it.effect("branches and enforces loop limits", () =>
  Effect.gen(function* () {
    const fake = makeFake();
    const skip = decode({
      program: [
        { op: "set", var: "go", value: true },
        {
          op: "branch",
          when: { kind: "var_equals", var: "go", value: true },
          to: 3,
        },
        { op: "set", var: "skipped", value: 1 },
        { op: "assert", condition: { kind: "var_equals", var: "go", value: true } },
      ],
    });
    expect((yield* executeProgram(skip, fake.deps)).status).toBe("verified");

    const loop = decode({
      program: [
        { op: "set", var: "x", value: 0 },
        { op: "goto", to: 2 },
        { op: "goto", to: 1 },
      ],
    });
    const out = yield* executeProgram(loop, fake.deps);
    expect(out.status).toBe("blocked");
    expect(out.failure?.code).toBe("invalid");
    expect(out.executed).toBeLessThanOrEqual(256);
  }),
);

it.effect("stops at the program deadline", () =>
  Effect.gen(function* () {
    const fake = makeFake();
    const program = decode({
      timeout_ms: 1000,
      program: [
        {
          op: "wait",
          condition: { kind: "window_title", window: { window_id: "w1" }, title: "Missing" },
          timeout_ms: 5000,
        },
      ],
    });
    const fiber = yield* Effect.forkChild(executeProgram(program, fake.deps));
    yield* Effect.yieldNow;
    yield* TestClock.adjust("2000 millis");
    const out = yield* Fiber.join(fiber);
    expect(out).toMatchObject({ status: "blocked", failure: { code: "timeout" } });
  }),
);

const scrollWindow = { window_var: "w" };
const scrollSteps = [
  { op: "window", var: "w", app: "Fixture" },
  { op: "screenshot", window: scrollWindow, save: false },
  {
    op: "scroll",
    window: scrollWindow,
    x: 1,
    y: 0,
    dx: 0,
    dy: 600,
    expect: { kind: "control_exists", control: { window: scrollWindow, title: "Bottom" } },
  },
] as const;

it.effect("checks a fresh frame and verifies a delayed scroll locally without repeating it", () =>
  Effect.gen(function* () {
    let reads = 0;
    const fake = makeFake({ nodes: () => (++reads >= 3 ? [nodeRecord({ title: "Bottom" })] : []) });
    const fiber = yield* Effect.forkChild(
      executeProgram(decode({ program: scrollSteps }), fake.deps),
    );
    yield* TestClock.adjust("200 millis");
    const out = yield* Fiber.join(fiber);
    expect(out.status).toBe("verified");
    expect(fake.actions.filter((a) => a.kind === "scroll")).toEqual([
      { kind: "scroll", windowId: "w1", frameId: "f1", x: 1, y: 0, dx: 0, dy: 600 },
    ]);
    expect(fake.saved).toHaveLength(0);
    expect(reads).toBe(3);
  }),
);

it.effect("can run another program after a scroll and a reset to a null AX field", () =>
  Effect.gen(function* () {
    const fake = makeFake();
    let city: string | null = null;
    let atBottom = false;
    const deps: ProgramDeps = {
      ...fake.deps,
      action: (action) => {
        if (action.kind === "uiTree") {
          fake.actions.push(action);
          const nodes = [
            nodeRecord({ ref: "city", title: "City", role: "AXTextField", value: city }),
            nodeRecord({ ref: "reset", title: "Reset" }),
            ...(atBottom ? [nodeRecord({ title: "Bottom" })] : []),
          ];
          // The native value filter only considers string-valued nodes.
          const result = nodes.filter(
            (node) => action.value === undefined || node.value === action.value,
          );
          return Effect.succeed({ result });
        }
        if (action.kind === "scroll") atBottom = true;
        if (action.kind === "element" && action.ref === "city") city = action.value ?? null;
        if (action.kind === "element" && action.ref === "reset") {
          city = null;
          atBottom = false;
        }
        return fake.deps.action(action);
      },
    };
    const field = { window: scrollWindow, title: "City" };
    const hasCity = (value: string) => ({ kind: "control_exists", control: { ...field, value } });
    const [win, shot, scroll] = scrollSteps;
    const program = decode({
      program: [
        win,
        { op: "assert", condition: hasCity("") },
        {
          op: "element",
          action: "setValue",
          control: field,
          value: "Paris",
          expect: hasCity("Paris"),
        },
        shot,
        scroll,
        {
          op: "element",
          action: "press",
          control: { window: scrollWindow, title: "Reset" },
          expect: hasCity(""),
        },
      ],
    });
    for (let round = 0; round < 3; round++) {
      const out = yield* executeProgram(program, deps);
      expect(out.status).toBe("verified");
      expect(out.continuationToken).toBeUndefined();
    }
    expect(fake.actions.filter((a) => a.kind === "scroll")).toHaveLength(3);
    expect(fake.actions.filter((a) => a.kind === "element")).toHaveLength(6);
  }),
);

it.effect("refuses a missing, stale or out-of-bounds frame and a satisfied postcondition", () =>
  Effect.gen(function* () {
    const [win, shot, scroll] = scrollSteps;
    for (const program of [
      [win, scroll],
      [win, shot, { op: "windows" }, scroll],
      [win, shot, { ...scroll, x: 2 }],
      scrollSteps,
    ]) {
      const fake = makeFake({ nodes: () => [nodeRecord({ title: "Bottom" })] });
      const out = yield* executeProgram(decode({ program }), fake.deps);
      expect(out.status).toBe("blocked");
      expect(fake.actions.some((a) => a.kind === "scroll")).toBe(false);
    }
    expect(() =>
      decode({ program: [win, shot, { ...scroll, window: { window_var: "other" } }] }),
    ).toThrow();
  }),
);

it.effect("binds resumed scroll verification to the original process without replay", () =>
  Effect.gen(function* () {
    let atBottom = false;
    let processStart = 5;
    const fake = makeFake({
      nodes: () => (atBottom ? [nodeRecord({ title: "Bottom" })] : []),
      windows: () => [windowRecord({ processStart })],
    });
    const input = decode({ program: scrollSteps });
    const fiber = yield* Effect.forkChild(executeProgram(input, fake.deps));
    yield* TestClock.adjust("200 millis");
    const first = yield* Fiber.join(fiber);
    expect(first.status).toBe("uncertain");
    atBottom = true;
    processStart++;
    const next = yield* executeProgram(
      { ...input, resume_token: first.continuationToken },
      fake.deps,
    );
    expect(next.failure?.code).toBe("stale-ref");
    processStart--;
    const done = yield* executeProgram(
      { ...input, resume_token: next.continuationToken },
      fake.deps,
    );
    expect(done.status).toBe("verified");
    expect(fake.actions.filter((a) => a.kind === "scroll")).toHaveLength(1);
  }),
);

it.effect("runs a form, nested dialogs and a verified scroll in one bounded program", () =>
  Effect.gen(function* () {
    const w = scrollWindow;
    const states = ["Pending", "Review", "Details", "Confirm", "Result", "Bottom"];
    let stage = 0;
    const fake = makeFake({
      nodes: () => [nodeRecord({ title: states[stage], ref: "node" + stage })],
    });
    const action = fake.deps.action;
    const expectControl = (title: string) => ({
      kind: "control_exists",
      control: { window: w, title },
    });
    const program = decode({
      program: [
        scrollSteps[0],
        { op: "assert", condition: expectControl("Pending") },
        {
          op: "form",
          window: w,
          fields: [
            { title: "Item", value: "Alpha" },
            { title: "City", value: "Paris" },
          ],
          expect: expectControl("Review"),
        },
        ...["Review", "Details", "Confirm"].map((title, i) => ({
          op: "element",
          control: { window: w, title },
          action: "press",
          delivery: "foreground",
          expect: expectControl(states[i + 2]!),
        })),
        scrollSteps[1],
        { ...scrollSteps[2], delivery: "foreground" },
      ],
    });
    const result = yield* executeProgram(program, {
      ...fake.deps,
      action: (request) => {
        if (request.kind === "element") expect(request.ref).toBe("node" + stage);
        if (request.kind === "element" || request.kind === "scroll")
          expect(request.delivery).toBe("foreground");
        expect(request.kind).not.toBe("foreground");
        if (["fillForm", "element", "scroll"].includes(request.kind)) stage++;
        return action(request);
      },
    });
    expect(result.status).toBe("verified");
    expect(result.receipts.map((entry) => entry.op)).toEqual([
      "form",
      "element",
      "element",
      "element",
      "scroll",
    ]);
    expect(stage).toBe(5);
    expect(fake.saved).toHaveLength(0);
  }),
);

it.effect("refuses a replacement process between the screenshot and scroll", () =>
  Effect.gen(function* () {
    let n = 0;
    const fake = makeFake({
      nodes: () => [],
      windows: () => [
        windowRecord(++n < 4 ? {} : { identity: { windowNumber: "w1", pid: 10, processStart: 6 } }),
      ],
    });
    const out = yield* executeProgram(decode({ program: scrollSteps }), fake.deps);
    expect(out.failure?.code).toBe("stale-ref");
    expect(fake.actions.some((a) => a.kind === "scroll")).toBe(false);
  }),
);

it.effect("saves screenshots through the artifact callback without retaining image data", () =>
  Effect.gen(function* () {
    const fake = makeFake();
    const program = decode({
      program: [
        { op: "window", var: "w", app: "Fixture" },
        { op: "screenshot", window: { window_var: "w" }, var: "shot" },
        {
          op: "assert",
          condition: { kind: "var_equals", var: "shot", value: "a1" },
        },
      ],
    });
    const out = yield* executeProgram(program, fake.deps);
    expect(out.status).toBe("verified");
    expect(fake.saved).toHaveLength(1);
    expect(out.artifacts).toEqual([
      {
        step: 1,
        status: "saved",
        artifactId: "a1",
        sha256: "hash",
        screenshotPath: "/tmp/a.png",
      },
    ]);
    expect(JSON.stringify(out)).not.toContain("iVBORw0KGgo");
  }),
);

it.effect("records a failed screenshot save without retaining image data", () =>
  Effect.gen(function* () {
    const fake = makeFake({ artifact: { saveError: "quota" } });
    const program = decode({
      program: [
        { op: "window", var: "w", app: "Fixture" },
        { op: "screenshot", window: { window_var: "w" }, var: "shot" },
      ],
    });
    const out = yield* executeProgram(program, fake.deps);
    expect(out.status).toBe("blocked");
    expect(out.failure?.code).toBe("capture-failed");
    expect(out.artifacts).toEqual([{ step: 1, status: "failed", saveError: "quota" }]);
    expect(JSON.stringify(out)).not.toContain("iVBORw0KGgo");
  }),
);

it.effect("does not verify an unasserted write even when resumed", () =>
  Effect.gen(function* () {
    const fake = makeFake();
    const program = decode({
      program: [
        { op: "window", var: "w", app: "Fixture" },
        { op: "click", window: { window_var: "w" }, x: 5, y: 5 },
      ],
    });
    const first = yield* executeProgram(program, fake.deps);
    expect(first.status).toBe("uncertain");
    expect(first.failure?.message).toContain("unverified writes");
    const token = first.continuationToken;
    if (token === undefined) throw new TypeError("Expected a continuation token.");
    const second = yield* executeProgram({ ...program, resume_token: token }, fake.deps);
    expect(second.status).toBe("uncertain");
    expect(fake.actions.filter((action) => action.kind === "click")).toHaveLength(1);
  }),
);

it.effect("keeps writes uncertain when postconditions do not read target state", () =>
  Effect.gen(function* () {
    const fake = makeFake();
    const program = decode({
      program: [
        { op: "set", var: "flag", value: true },
        { op: "window", var: "w", app: "Fixture" },
        {
          op: "click",
          window: { window_var: "w" },
          x: 5,
          y: 5,
          expect: { kind: "var_equals", var: "flag", value: true },
        },
        { op: "assert", condition: { kind: "var_equals", var: "flag", value: true } },
      ],
    });
    const out = yield* executeProgram(program, fake.deps);
    expect(out.status).toBe("uncertain");
    expect(out.receipts[0]).toMatchObject({ step: 2, op: "click", status: "uncertain" });
  }),
);

it.effect("resolves bound controls with a fresh reference", () =>
  Effect.gen(function* () {
    let uiCalls = 0;
    const fake = makeFake({
      nodes: () => {
        uiCalls += 1;
        return [nodeRecord({ ref: `r${uiCalls}` })];
      },
    });
    const program = decode({
      program: [
        { op: "window", var: "w", app: "Fixture" },
        {
          op: "control",
          var: "save",
          query: { window: { window_var: "w" }, role: "AXButton", title: "Save" },
        },
        { op: "element", control: { control_var: "save" }, action: "click" },
        {
          op: "assert",
          condition: { kind: "control_exists", control: { control_var: "save" } },
        },
      ],
    });
    const out = yield* executeProgram(program, fake.deps);
    expect(out.status).toBe("verified");
    const element = fake.actions.find((action) => action.kind === "element");
    expect(element).toMatchObject({ kind: "element", ref: "r2", action: "click" });
    expect(fake.actions.filter((action) => action.kind === "uiTree")).toHaveLength(3);
  }),
);
