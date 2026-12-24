import { assert, describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import type { PiRpcConnection, PiRpcRecord } from "@t3tools/provider-pi/server";
import { OMP_EXTENSION_SOURCE } from "./extension.ts";
import { createOmpOutput } from "./rpcOutput.ts";
import {
  OMP_CONTROL_CHALLENGE_ENV,
  OMP_CONTROL_INPUT_PREFIX,
  OMP_CONTROL_RESULT_PREFIX,
  createOmpExtensionControl,
  type OmpControlEditAction,
  type OmpExtensionControl,
  type OmpExtensionControlAction,
} from "./extensionControl.ts";

const TEST_CHALLENGE_ENV = "COX_OMP_TEST_EXTENSION_CONTROL_CHALLENGE";

const recordValue = (value: unknown): PiRpcRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as PiRpcRecord)
    : {};

type ControlOutcome =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly error: { readonly code?: string; readonly message?: string } };

const controlChallenge = (control: OmpExtensionControl) => {
  const challenge = control.env[OMP_CONTROL_CHALLENGE_ENV];
  if (challenge === undefined) throw new Error("Missing control challenge");
  return challenge;
};

const makeControl = (reply?: (envelope: PiRpcRecord) => ControlOutcome | undefined) => {
  const control = createOmpExtensionControl();
  const challenge = controlChallenge(control);
  const inputTitle = `${OMP_CONTROL_INPUT_PREFIX}${challenge}`;
  const resultPrefix = `${OMP_CONTROL_RESULT_PREFIX}${challenge}:`;
  const sent: PiRpcRecord[] = [];
  const respond = reply;
  const ready = (id: string) =>
    control.observe({
      type: "extension_ui_request",
      id,
      method: "input",
      title: inputTitle,
    });
  const notify = (id: string, outcome: ControlOutcome) =>
    control.observe({
      type: "extension_ui_request",
      id: `notify-${id}`,
      method: "notify",
      message: `${resultPrefix}${JSON.stringify({ v: 1, id, ...outcome })}`,
      notifyType: "info",
    });
  const send: PiRpcConnection["send"] = (record) =>
    Effect.sync(() => {
      sent.push(record);
      if (respond === undefined || record.type !== "extension_ui_response") return;
      if (typeof record.id !== "string" || typeof record.value !== "string") return;
      const envelope = recordValue(JSON.parse(record.value));
      if (typeof envelope.id !== "string") return;
      const outcome = respond(envelope);
      if (outcome !== undefined) notify(envelope.id, outcome);
    });
  return {
    control,
    challenge,
    inputTitle,
    resultPrefix,
    sent,
    ready,
    send,
  };
};

const loadExtension = async () => {
  const source = OMP_EXTENSION_SOURCE.replace(
    'import coxBridge from "./pi-t3-mcp-extension.ts";',
    "const coxBridge = async () => ({ ok: true });",
  ).replace(
    `const CONTROL_ENV = ${JSON.stringify(OMP_CONTROL_CHALLENGE_ENV)};`,
    `const CONTROL_ENV = ${JSON.stringify(TEST_CHALLENGE_ENV)};`,
  );
  const module = (await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`
  )) as { readonly default: (host: unknown) => Promise<unknown> };
  return module.default;
};

const makeUi = (control: OmpExtensionControl) => {
  const pending = new Map<string, (value: string | undefined) => void>();
  let serial = 0;
  const ui = {
    input: (title: string) => {
      serial += 1;
      const id = `ui-input-${serial}`;
      const { promise, resolve } = Promise.withResolvers<string | undefined>();
      pending.set(id, resolve);
      expect(
        control.observe({
          type: "extension_ui_request",
          id,
          method: "input",
          title,
        }),
      ).toBe(true);
      return promise;
    },
    notify: (message: string, type?: string) => {
      serial += 1;
      expect(
        control.observe({
          type: "extension_ui_request",
          id: `ui-notify-${serial}`,
          method: "notify",
          message,
          ...(type === undefined ? {} : { notifyType: type }),
        }),
      ).toBe(true);
    },
  };
  const send: PiRpcConnection["send"] = (record) =>
    Effect.sync(() => {
      if (
        record.type !== "extension_ui_response" ||
        typeof record.id !== "string" ||
        typeof record.value !== "string"
      )
        throw new Error("Unexpected extension control transport frame");
      const resolve = pending.get(record.id);
      pending.delete(record.id);
      if (resolve === undefined) throw new Error("Unexpected extension control input id");
      resolve(record.value);
    });
  return { ui, send };
};

const makeSessionManager = () => {
  const entries = new Map<
    string,
    {
      readonly id: string;
      readonly type: "message";
      readonly parentId: string | null;
      readonly message: Record<string, unknown>;
    }
  >([
    [
      "user-1",
      {
        id: "user-1",
        type: "message",
        parentId: null,
        message: {
          role: "user",
          content: [{ type: "text", text: "Question" }],
        },
      },
    ],
    [
      "assistant-1",
      {
        id: "assistant-1",
        type: "message",
        parentId: "user-1",
        message: {
          role: "assistant",
          api: "openai-completions",
          provider: "fixture",
          model: "fixture",
          content: [
            { type: "text", text: "Original answer" },
            { type: "toolCall", id: "call-1", name: "bash", arguments: {} },
          ],
          usage: {
            input: 42,
            output: 7,
            cacheRead: 3,
            cacheWrite: 2,
            cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1, total: 4 },
          },
          stopReason: "toolUse",
        },
      },
    ],
    [
      "off-branch",
      {
        id: "off-branch",
        type: "message",
        parentId: "user-1",
        message: {
          role: "assistant",
          api: "openai-completions",
          provider: "fixture",
          model: "fixture",
          content: [{ type: "text", text: "Other branch" }],
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
          stopReason: "stop",
        },
      },
    ],
  ]);
  let leafId = "assistant-1";
  const appended: Array<{
    readonly message: unknown;
    readonly parentId: string | null;
    readonly options: unknown;
  }> = [];
  const manager = {
    getSessionFile: () => "/session.jsonl",
    getLeafId: () => leafId,
    getEntry: (id: string) => entries.get(id),
    getBranch: () =>
      ["user-1", "assistant-1"]
        .map((id) => entries.get(id))
        .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined),
    appendMessageToBranch: (message: unknown, parentId: string | null, options?: unknown) => {
      appended.push({ message, parentId, options });
      const id = "assistant-edited";
      entries.set(id, {
        id,
        type: "message",
        parentId,
        message: recordValue(message),
      });
      return id;
    },
    setLeaf: (id: string) => {
      leafId = id;
    },
  };
  return { manager, entries, appended };
};

const makeMemoryBackend = (statusOverride?: Readonly<Record<string, unknown>>) => {
  const calls = { status: 0, searches: [] as string[], saves: [] as unknown[] };
  const memory = {
    status: async () => {
      calls.status += 1;
      return {
        backend: "local",
        active: true,
        writable: true,
        searchable: true,
        scope: "project-a",
        message: "ready",
        database: "/private/memory.db",
        lastMemory: "private memory text",
        ...statusOverride,
      };
    },
    search: async (query: string) => {
      calls.searches.push(query);
      return {
        backend: "local",
        query,
        count: 2,
        items: [
          { content: "First", source: "memory://first", score: 1, timestamp: "now" },
          { content: "Second" },
        ],
        message: "found",
        extra: "ignored",
      };
    },
    save: async (input: unknown) => {
      calls.saves.push(input);
      return {
        backend: "local",
        stored: 1,
        queued: false,
        message: "saved",
        ids: ["memory-1"],
      };
    },
  };
  return { memory, calls };
};

const loadExtensionHarness = async (options?: {
  readonly status?: Readonly<Record<string, unknown>>;
}) => {
  const control = createOmpExtensionControl();
  const challenge = controlChallenge(control);
  const previous = process.env[TEST_CHALLENGE_ENV];
  process.env[TEST_CHALLENGE_ENV] = challenge;
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  let challengePresentAfterFactory = false;
  try {
    const factory = await loadExtension();
    await factory({
      on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
        handlers.set(event, handler);
      },
    });
    challengePresentAfterFactory = process.env[TEST_CHALLENGE_ENV] !== undefined;
  } finally {
    if (previous === undefined) delete process.env[TEST_CHALLENGE_ENV];
    else process.env[TEST_CHALLENGE_ENV] = previous;
  }
  const session = makeSessionManager();
  const memory = makeMemoryBackend(options?.status);
  const transport = makeUi(control);
  const ctx = {
    mode: "rpc",
    agent: { kind: "main", id: "Main", name: "main", depth: 0 },
    ui: transport.ui,
    sessionManager: session.manager,
    memory: memory.memory,
  };
  const start = handlers.get("session_start");
  if (start === undefined) throw new Error("Extension did not register session_start");
  await start({ type: "session_start" }, ctx);
  return {
    control,
    send: transport.send,
    session,
    memory,
    challengePresentAfterFactory,
  };
};

describe("OMP extension control transport", () => {
  it("bounds tool previews before RPC and keeps sibling results flowing while the reader stalls", async () => {
    const control = createOmpExtensionControl();
    const challenge = controlChallenge(control);
    const output = createOmpOutput(challenge);
    const frames: PiRpcRecord[] = [];
    const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    const on = (name: string, handler: (event: unknown, ctx: unknown) => unknown) => {
      handlers.set(name, handler);
    };
    const previous = process.env[TEST_CHALLENGE_ENV];
    process.env[TEST_CHALLENGE_ENV] = challenge;
    try {
      const factory = await loadExtension();
      await factory({ on, events: { on } });
    } finally {
      if (previous === undefined) delete process.env[TEST_CHALLENGE_ENV];
      else process.env[TEST_CHALLENGE_ENV] = previous;
    }
    const send = (request: PiRpcRecord) => {
      const frame = { type: "extension_ui_request", ...request };
      if (control.observe(frame)) return;
      const decoded = output.decode(frame);
      if (decoded) frames.push(decoded);
    };
    const ack = Promise.withResolvers<string>();
    const ctx = {
      mode: "rpc",
      agent: { kind: "main" },
      ui: {
        notify: (message: string) => send({ method: "notify", message }),
        input: (title: string, placeholder?: string) => {
          send({ method: "input", title, placeholder, id: placeholder ? "preview" : "control" });
          return placeholder ? ack.promise : Promise.withResolvers<string>().promise;
        },
      },
    };
    const emit = (type: string, data: PiRpcRecord) => {
      const handler = handlers.get(type);
      assert(handler);
      return handler({ type, ...data }, ctx);
    };
    await emit("session_start", {});
    expect(output.enabled).toBe(true);
    const text = "界".repeat(350_000);
    const update = {
      toolCallId: "large",
      toolName: "bash",
      partialResult: { content: [{ type: "text", text }], details: { trace: text } },
    };
    emit("tool_execution_update", update);
    for (let index = 0; index < 300; index++) {
      emit("tool_execution_update", { ...update, toolCallId: "parallel" });
      emit("task:subagent:event", {
        id: "child",
        event: { type: "tool_execution_update", ...update },
      });
    }
    emit("task:subagent:event", {
      id: "sibling",
      event: { type: "message_end", message: { role: "assistant", content: "finished" } },
    });
    expect(frames).toMatchObject([
      {
        type: "cox.omp.preview",
        id: "preview",
        event: { toolCallId: "large", partialResult: { content: [{ text: "界".repeat(5461) }] } },
      },
      {
        type: "subagent_event",
        payload: { id: "sibling", event: { message: { content: "finished" } } },
      },
    ]);
    expect(Buffer.byteLength(JSON.stringify(frames))).toBeLessThan(17 * 1024);
    ack.resolve("ok");
    await ack.promise;
    emit("tool_execution_update", update);
    emit("tool_execution_update", { ...update, toolCallId: "parallel" });
    expect(frames[2]).toMatchObject({ event: { toolCallId: "parallel" } });
    const result = {
      type: "tool_execution_end",
      toolCallId: "large",
      result: { content: "local://1.log" },
    };
    expect(output.decode(result)).toBe(result);
  });

  it("accepts only its challenge handshake and sanitizes memory requests", async () => {
    const fixture = makeControl(() => ({
      ok: true,
      result: { backend: "local", active: true, writable: true, searchable: false },
    }));
    expect(
      fixture.control.observe({
        type: "extension_ui_request",
        id: "foreign",
        method: "input",
        title: `${fixture.inputTitle}-foreign`,
      }),
    ).toBe(false);
    expect(
      fixture.control.observe({
        type: "extension_ui_request",
        id: "notify-foreign",
        method: "notify",
        message: `${fixture.resultPrefix}not-json`,
      }),
    ).toBe(true);
    expect(fixture.control.observe({ type: "agent_start" })).toBe(false);
    expect(fixture.ready("ui-1")).toBe(true);
    const result = await Effect.runPromise(
      fixture.control.request(fixture.send, "/session.jsonl", {
        type: "memorySearch",
        query: "fixture query",
      }),
    );
    expect(result).toEqual({
      backend: "local",
      active: true,
      writable: true,
      searchable: false,
    });
    const written = recordValue(fixture.sent[0]);
    expect(written).toMatchObject({ type: "extension_ui_response", id: "ui-1" });
    const envelope = recordValue(JSON.parse(String(written.value)));
    expect(envelope).toMatchObject({
      v: 1,
      nativeThreadId: "/session.jsonl",
      action: { type: "memorySearch", query: "fixture query" },
    });
    expect(Object.keys(recordValue(envelope.action))).toEqual(["type", "query"]);
    expect(String(written.value)).not.toContain(fixture.challenge);
  });

  it("rejects unsupported actions before sending", async () => {
    const fixture = makeControl();
    const error = await Effect.runPromise(
      fixture.control
        .request(fixture.send, "/session.jsonl", { type: "inspect" })
        .pipe(Effect.asVoid, Effect.flip),
    );
    expect(error).toMatchObject({ _tag: "PiRpcError", errorCode: "unsupported" });
    expect(fixture.sent).toEqual([]);
  });

  it.effect("times out silenced controls and resets pending without losing the idle lease", () =>
    Effect.gen(function* () {
      const control = createOmpExtensionControl();
      const challenge = controlChallenge(control);
      const inputTitle = `${OMP_CONTROL_INPUT_PREFIX}${challenge}`;
      const resultPrefix = `${OMP_CONTROL_RESULT_PREFIX}${challenge}:`;
      const sent: PiRpcRecord[] = [];
      control.observe({
        type: "extension_ui_request",
        id: "ui-1",
        method: "input",
        title: inputTitle,
      });
      const written = yield* Deferred.make<void>();
      const pending = yield* control
        .request(
          (record) =>
            Effect.sync(() => {
              sent.push(record);
              Deferred.doneUnsafe(written, Effect.void);
            }),
          "/session.jsonl",
          { type: "memoryStatus" },
        )
        .pipe(Effect.asVoid, Effect.flip, Effect.forkChild);
      yield* Deferred.await(written);
      yield* TestClock.adjust(Duration.seconds(31));
      const timeout = yield* Fiber.join(pending);
      expect(timeout).toMatchObject({ _tag: "PiRpcError", errorCode: "timeout" });
      const timedOutEnvelope = recordValue(JSON.parse(String(recordValue(sent[0]).value)));
      control.observe({
        type: "extension_ui_request",
        id: "notify-late",
        method: "notify",
        message: `${resultPrefix}${JSON.stringify({ v: 1, id: timedOutEnvelope.id, ok: true, result: { backend: "late" } })}`,
      });
      control.observe({
        type: "extension_ui_request",
        id: "ui-2",
        method: "input",
        title: inputTitle,
      });
      const responded = yield* control.request(
        (record) =>
          Effect.sync(() => {
            sent.push(record);
            if (record.type !== "extension_ui_response" || typeof record.value !== "string") return;
            const envelope = recordValue(JSON.parse(record.value));
            control.observe({
              type: "extension_ui_request",
              id: "notify-next",
              method: "notify",
              message: `${resultPrefix}${JSON.stringify({ v: 1, id: envelope.id, ok: true, result: { backend: "next" } })}`,
            });
          }),
        "/session.jsonl",
        { type: "memoryStatus" },
      );
      expect(responded).toEqual({ backend: "next" });

      control.observe({
        type: "extension_ui_request",
        id: "ui-3",
        method: "input",
        title: inputTitle,
      });
      const resetWritten = yield* Deferred.make<void>();
      const pendingReset = yield* control
        .request(
          (record) =>
            Effect.sync(() => {
              sent.push(record);
              Deferred.doneUnsafe(resetWritten, Effect.void);
            }),
          "/session.jsonl",
          { type: "memoryStatus" },
        )
        .pipe(Effect.asVoid, Effect.flip, Effect.forkChild);
      yield* Deferred.await(resetWritten);
      control.reset();
      const reset = yield* Fiber.join(pendingReset);
      expect(reset).toMatchObject({ _tag: "PiRpcError", errorCode: "reset" });
      control.observe({
        type: "extension_ui_request",
        id: "ui-4",
        method: "input",
        title: inputTitle,
      });
      const afterReset = yield* control.request(
        (record) =>
          Effect.sync(() => {
            sent.push(record);
            if (record.type !== "extension_ui_response" || typeof record.value !== "string") return;
            const envelope = recordValue(JSON.parse(record.value));
            control.observe({
              type: "extension_ui_request",
              id: "notify-reset",
              method: "notify",
              message: `${resultPrefix}${JSON.stringify({ v: 1, id: envelope.id, ok: true, result: { backend: "reset-ok" } })}`,
            });
          }),
        "/session.jsonl",
        { type: "memoryStatus" },
      );
      expect(afterReset).toEqual({ backend: "reset-ok" });

      control.observe({
        type: "extension_ui_request",
        id: "ui-5",
        method: "input",
        title: inputTitle,
      });
      control.reset();
      const afterIdleReset = yield* control.request(
        (record) =>
          Effect.sync(() => {
            sent.push(record);
            if (record.type !== "extension_ui_response" || typeof record.value !== "string") return;
            const envelope = recordValue(JSON.parse(record.value));
            control.observe({
              type: "extension_ui_request",
              id: "notify-idle-reset",
              method: "notify",
              message: `${resultPrefix}${JSON.stringify({ v: 1, id: envelope.id, ok: true, result: { backend: "idle-reset-ok" } })}`,
            });
          }),
        "/session.jsonl",
        { type: "memoryStatus" },
      );
      expect(afterIdleReset).toEqual({ backend: "idle-reset-ok" });
    }),
  );
});

describe("OMP extension control actions", () => {
  it("filters memory fields and edits assistant branches without replaying tools or usage", async () => {
    const fixture = await loadExtensionHarness();
    expect(fixture.challengePresentAfterFactory).toBe(false);
    const request = (action: OmpExtensionControlAction) =>
      Effect.runPromise(fixture.control.request(fixture.send, "/session.jsonl", action));
    const status = await request({ type: "memoryStatus" });
    expect(status).toEqual({
      backend: "local",
      active: true,
      writable: true,
      searchable: true,
      scope: "project-a",
      message: "ready",
    });
    const search = await request({ type: "memorySearch", query: "fixture query" });
    expect(search).toEqual({
      backend: "local",
      active: true,
      writable: true,
      searchable: true,
      scope: "project-a",
      message: "found",
      items: [{ content: "First", source: "memory://first" }, { content: "Second" }],
    });
    const saved = await request({ type: "memorySave", content: "Remember fixture" });
    expect(saved).toEqual({
      backend: "local",
      active: true,
      writable: true,
      searchable: true,
      scope: "project-a",
      message: "saved",
      stored: 1,
      queued: false,
    });
    expect(fixture.memory.calls.searches).toEqual(["fixture query"]);
    expect(fixture.memory.calls.saves).toEqual(["Remember fixture"]);

    const unchanged = await request({
      type: "edit",
      entryId: "assistant-1",
      text: "Original answer",
      expectedLeafId: "assistant-1",
    });
    expect(unchanged).toEqual({ leafId: "assistant-1" });
    expect(fixture.session.appended).toHaveLength(0);
    const edit: OmpControlEditAction = {
      type: "edit",
      entryId: "assistant-1",
      text: "Edited answer",
      expectedLeafId: "assistant-1",
    };
    const edited = await request(edit);
    expect(edited).toEqual({ leafId: "assistant-edited" });
    expect(fixture.session.appended).toHaveLength(1);
    const append = fixture.session.appended[0];
    expect(append?.parentId).toBe("user-1");
    expect(append?.options).toEqual({ preserveActiveLeaf: true });
    const message = recordValue(append?.message);
    expect(message).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "Edited answer" }],
      api: "openai-completions",
      provider: "fixture",
      model: "fixture",
      stopReason: "stop",
    });
    expect(recordValue(message.usage)).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    });
    expect(Array.isArray(message.content) ? message.content.length : -1).toBe(1);
    expect(JSON.stringify(message)).not.toContain("toolCall");
    expect(JSON.stringify(message)).not.toContain("call-1");
    expect(fixture.session.manager.getLeafId()).toBe("assistant-1");
    expect(fixture.session.entries.get("assistant-1")?.message.stopReason).toBe("toolUse");
  });

  it("rejects stale leaves, other roles, off-branch entries and foreign sessions", async () => {
    const fixture = await loadExtensionHarness();
    const fail = async (action: OmpExtensionControlAction, nativeThreadId = "/session.jsonl") => {
      const error = await Effect.runPromise(
        fixture.control
          .request(fixture.send, nativeThreadId, action)
          .pipe(Effect.asVoid, Effect.flip),
      );
      expect(error._tag).toBe("PiRpcError");
      return error._tag === "PiRpcError" ? error : undefined;
    };
    const edit: OmpControlEditAction = {
      type: "edit",
      entryId: "assistant-1",
      text: "Edited answer",
      expectedLeafId: "assistant-1",
    };
    expect((await fail({ ...edit, expectedLeafId: "older-leaf" }))?.errorCode).toBe("stale_leaf");
    expect((await fail({ ...edit, entryId: "user-1" }))?.errorCode).toBe("not_assistant");
    expect((await fail({ ...edit, entryId: "off-branch" }))?.errorCode).toBe("not_assistant");
    expect((await fail(edit, "/other-session.jsonl"))?.errorCode).toBe("stale_session");
    expect(fixture.session.appended).toEqual([]);

    fixture.session.manager.setLeaf("other-leaf");
    expect((await fail(edit))?.errorCode).toBe("stale_leaf");
    fixture.session.manager.setLeaf("assistant-1");
  });

  it("rejects memory search and save when the backend status does not allow them", async () => {
    const inactive = await loadExtensionHarness({
      status: {
        backend: "off",
        active: false,
        writable: false,
        searchable: false,
        message: "Memory backend is off.",
        scope: undefined,
      },
    });
    const inactiveRequest = (action: OmpExtensionControlAction) =>
      Effect.runPromise(inactive.control.request(inactive.send, "/session.jsonl", action));
    const inactiveStatus = await inactiveRequest({ type: "memoryStatus" });
    expect(inactiveStatus).toEqual({
      backend: "off",
      active: false,
      writable: false,
      searchable: false,
      message: "Memory backend is off.",
    });
    for (const action of [
      { type: "memorySearch", query: "fixture" },
      { type: "memorySave", content: "Remember fixture" },
    ] as const) {
      const error = await Effect.runPromise(
        inactive.control
          .request(inactive.send, "/session.jsonl", action)
          .pipe(Effect.asVoid, Effect.flip),
      );
      expect(error).toMatchObject({
        _tag: "PiRpcError",
        errorCode: "memory_unavailable",
        detail: "Memory backend is off.",
      });
    }
    expect(inactive.memory.calls.searches).toEqual([]);
    expect(inactive.memory.calls.saves).toEqual([]);

    const readOnly = await loadExtensionHarness({
      status: { active: true, writable: false, searchable: true },
    });
    const readOnlySave = await Effect.runPromise(
      readOnly.control
        .request(readOnly.send, "/session.jsonl", {
          type: "memorySave",
          content: "Remember fixture",
        })
        .pipe(Effect.asVoid, Effect.flip),
    );
    expect(readOnlySave).toMatchObject({
      _tag: "PiRpcError",
      errorCode: "memory_unavailable",
    });
    expect(readOnly.memory.calls.saves).toEqual([]);

    const unsearchable = await loadExtensionHarness({
      status: { active: true, writable: true, searchable: false },
    });
    const unsearchableError = await Effect.runPromise(
      unsearchable.control
        .request(unsearchable.send, "/session.jsonl", {
          type: "memorySearch",
          query: "fixture",
        })
        .pipe(Effect.asVoid, Effect.flip),
    );
    expect(unsearchableError).toMatchObject({
      _tag: "PiRpcError",
      errorCode: "memory_unavailable",
    });
    expect(unsearchable.memory.calls.searches).toEqual([]);
  });

  it("starts the private channel only for main RPC sessions", async () => {
    let inputs = 0;
    const control = createOmpExtensionControl();
    const challenge = controlChallenge(control);
    const previous = process.env[TEST_CHALLENGE_ENV];
    process.env[TEST_CHALLENGE_ENV] = challenge;
    const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
    try {
      const factory = await loadExtension();
      await factory({
        on: (event: string, handler: (event: unknown, ctx: unknown) => unknown) => {
          handlers.set(event, handler);
        },
      });
    } finally {
      if (previous === undefined) delete process.env[TEST_CHALLENGE_ENV];
      else process.env[TEST_CHALLENGE_ENV] = previous;
    }
    const start = handlers.get("session_start");
    if (start === undefined) throw new Error("Extension did not register session_start");
    const session = makeSessionManager();
    const ui = {
      input: () => {
        inputs += 1;
        return Promise.withResolvers<string | undefined>().promise;
      },
      notify: () => {},
    };
    await start(
      { type: "session_start" },
      {
        mode: "rpc",
        agent: { kind: "sub", id: "child", name: "task", depth: 1 },
        ui,
        sessionManager: session.manager,
      },
    );
    await start(
      { type: "session_start" },
      {
        mode: "tui",
        agent: { kind: "main", id: "Main", name: "main", depth: 0 },
        ui,
        sessionManager: session.manager,
      },
    );
    expect(inputs).toBe(0);
    await start(
      { type: "session_start" },
      {
        mode: "rpc",
        agent: { kind: "main", id: "Main", name: "main", depth: 0 },
        ui,
        sessionManager: session.manager,
      },
    );
    expect(inputs).toBe(1);
  });
});
