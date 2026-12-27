import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProviderInstanceId,
  ThreadId,
  type DesktopComputerRequest,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { McpSchema, McpServer } from "effect/ai";
import * as DesktopComputerLink from "../../../computer/DesktopComputerLink.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";

const threadId = ThreadId.make("native-computer-thread");
const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("native-computer-environment"),
  requestNamespace: "native-computer-session",
  thread: {
    threadId,
    providerSessionId: "native-computer-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(),
  issuedAt: 1,
};
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "native-computer-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "native-computer-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const listeners = new Set<(message: unknown) => void>();
const sent: Array<unknown> = [];
const deliver = (message: unknown) => {
  for (const listener of listeners) listener(message);
};
const isRequest = (message: unknown): message is DesktopComputerRequest =>
  typeof message === "object" &&
  message !== null &&
  "type" in message &&
  message.type === "cox:computer-request";
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 3]);
const image = {
  mimeType: "image/png",
  data: png.toString("base64"),
  width: 2,
  height: 1,
  frameId: "f1",
};
const channel: DesktopComputerLink.DesktopComputerChannel = {
  send: (message) => {
    sent.push(message);
    const request = message as DesktopComputerRequest;
    if (request.type !== "cox:computer-request") return true;
    if (
      request.action.kind === "native" &&
      request.action.command.op === "apps" &&
      request.action.command.query === "offline"
    )
      return false;
    if (
      request.action.kind === "native" &&
      request.action.command.op === "display_capture" &&
      request.action.command.displayId === "offline"
    )
      return false;
    queueMicrotask(() => {
      if (request.action.kind === "screenshot")
        deliver({
          type: "cox:computer-reply",
          id: request.id,
          ok: true,
          result: { frameId: "f1", width: 2, height: 1 },
          image,
        });
      else if (request.action.kind === "native" && request.action.command.op === "display_capture")
        deliver({
          type: "cox:computer-reply",
          id: request.id,
          ok: true,
          result: { frameId: "d1", width: 2, height: 1 },
          image: { ...image, frameId: "d1" },
        });
      else if (
        request.action.kind === "native" &&
        request.action.command.op === "wait_window" &&
        request.action.command.app === "missing"
      )
        deliver({
          type: "cox:computer-reply",
          id: request.id,
          ok: false,
          error: { code: "not-found", message: "No matching window appeared." },
        });
      else
        deliver({
          type: "cox:computer-reply",
          id: request.id,
          ok: true,
          result: {
            op: request.action.kind === "native" ? request.action.command.op : request.action.kind,
          },
        });
    });
    return true;
  },
  subscribe: (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

const layerComputerTest = McpHttpServer.layerComputerToolkit.pipe(
  Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
  Layer.provideMerge(DesktopComputerLink.layerChannel(channel, 1_000)),
  Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
);
const layerState = ServerConfig.layerTest(process.cwd(), { prefix: "cox-native-mcp-" }).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const layerTest = layerComputerTest.pipe(Layer.provideMerge(layerState));

const providerIds = ["omo", "omp", "codex", "dsh"] as const;
type ProviderId = (typeof providerIds)[number];
const providerThreadId = (provider: ProviderId) => ThreadId.make(`native-${provider}-thread`);
const providerShell = (provider: ProviderId): OrchestrationV2ThreadShell => {
  const id = providerThreadId(provider);
  const instanceId = ProviderInstanceId.make(provider);
  return {
    ...McpToolAccessTestkit.liveThreadShell(id),
    providerInstanceId: instanceId,
    modelSelection: { instanceId, model: "fixture" },
  };
};
const providerScope = (provider: ProviderId): McpInvocationContext.McpInvocationScope => ({
  ...invocation,
  requestNamespace: `native-${provider}-session`,
  thread: {
    threadId: providerThreadId(provider),
    providerSessionId: `native-${provider}-session`,
    providerInstanceId: ProviderInstanceId.make(provider),
  },
});
const layerWithThreads = (shells: ReadonlyMap<ThreadId, OrchestrationV2ThreadShell>) =>
  McpHttpServer.layerComputerToolkit.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(DesktopComputerLink.layerChannel(channel, 1_000)),
    Layer.provide(
      Layer.succeed(ThreadManagementService.ThreadManagementService, {
        getThreadShell: (id: ThreadId) => Effect.succeed(shells.get(id) ?? null),
      } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
    ),
  );

const call = (
  name: string,
  args: Record<string, unknown>,
  scope: McpInvocationContext.McpInvocationScope = invocation,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    return yield* server
      .callTool({ name, arguments: args })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
  });

const enabled = (name: string) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const entry = server.tools.find(({ tool }) => tool.name === name);
    expect(entry).toBeDefined();
    const visible = Context.getOrUndefined(entry!.annotations, McpSchema.EnabledWhen);
    return visible === undefined || visible({ protocolVersion: "2025-06-18", capabilities: {} });
  });

const enableNative = (native = true) => {
  for (const listener of listeners)
    listener({
      type: "cox:computer-availability",
      enabled: true,
      ready: true,
      missing: [],
      native,
    });
};

const savedArtifact = (result: { readonly structuredContent?: unknown }) => {
  const metadata = result.structuredContent;
  if (typeof metadata !== "object" || metadata === null) return undefined;
  if (!("artifactId" in metadata) || typeof metadata.artifactId !== "string") return undefined;
  if (!("screenshotPath" in metadata) || typeof metadata.screenshotPath !== "string")
    return undefined;
  return { artifactId: metadata.artifactId, screenshotPath: metadata.screenshotPath };
};

it.effect("advertises the native command schema without trusted png input", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const entry = server.tools.find(({ tool }) => tool.name === "computer_native");
    expect(entry).toBeDefined();
    const schema = JSON.stringify(entry!.tool.inputSchema);
    expect(schema).toContain("clipboard_write");
    expect(schema).not.toContain("pngBase64");
  }).pipe(Effect.provide(layerTest)),
);

it.effect("advertises and routes native commands only for internal desktop threads", () =>
  Effect.gen(function* () {
    enableNative(false);
    expect(yield* enabled("computer_native")).toBe(false);
    expect(
      yield* call("computer_native", { command: { op: "apps", query: "codex" } }).pipe(Effect.flip),
    ).toMatchObject({ _tag: "InvalidParams" });
    enableNative();
    expect(yield* enabled("computer_native")).toBe(true);
    const before = sent.length;
    const menu = { op: "menu", windowId: "42", path: ["File", "Save"] };
    const held = yield* call("computer_native", { command: menu });
    expect(held.isError).toBe(true);
    expect(JSON.stringify(held.content)).toContain("background-unavailable");
    expect(sent).toHaveLength(before);
    const selected = yield* call("computer_native", {
      command: { ...menu, delivery: "foreground" },
    });
    expect(selected.isError).not.toBe(true);
    expect(sent.at(-1)).toMatchObject({
      action: { kind: "native", command: { ...menu, delivery: "foreground" } },
    });
    const apps = yield* call("computer_native", { command: { op: "apps", query: "codex" } });
    expect(apps.isError).not.toBe(true);
    expect(sent.at(-1)).toMatchObject({
      action: { kind: "native", command: { op: "apps", query: "codex" } },
    });
    expect(
      yield* call(
        "computer_native",
        { command: { op: "apps" } },
        {
          ...invocation,
          client: { sessionId: "outside", label: "MCP", access: "full-access" },
        },
      ).pipe(Effect.flip),
    ).toMatchObject({ _tag: "InvalidParams" });
  }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "resolves saved clipboard artifacts into private png data and rejects bad artifacts",
  () =>
    Effect.gen(function* () {
      enableNative();
      const saved = savedArtifact(
        yield* call("computer_screenshot", { window_id: "42", save: true }),
      );
      if (!saved) return yield* Effect.die("Expected saved screenshot artifact");
      const before = sent.length;
      const written = yield* call("computer_native", {
        command: { op: "clipboard_write", artifactId: saved.artifactId, text: "caption" },
      });
      expect(written.isError).not.toBe(true);
      expect(sent.slice(before).find(isRequest)).toMatchObject({
        action: {
          kind: "native",
          pngBase64: png.toString("base64"),
          command: { op: "clipboard_write", artifactId: saved.artifactId, text: "caption" },
        },
      });
      const count = sent.length;
      const missing = yield* call("computer_native", {
        command: {
          op: "clipboard_write",
          artifactId: "00000000-0000-4000-8000-000000000000",
        },
      });
      expect(missing.isError).toBe(true);
      expect(sent).toHaveLength(count);
      const fs = yield* FileSystem.FileSystem;
      yield* fs.writeFile(saved.screenshotPath, Buffer.concat([png, Buffer.from("changed")]));
      const changed = yield* call("computer_native", {
        command: { op: "clipboard_write", artifactId: saved.artifactId },
      });
      expect(changed.isError).toBe(true);
      expect(sent).toHaveLength(count);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("saves display captures as private artifact metadata instead of image input", () =>
  Effect.gen(function* () {
    enableNative();
    const capture = yield* call("computer_native", {
      command: { op: "display_capture", displayId: "display-1" },
    });
    expect(capture.isError).not.toBe(true);
    const metadata = savedArtifact(capture);
    if (!metadata) return yield* Effect.die("Expected saved display capture artifact");
    expect(capture.structuredContent).toMatchObject({
      result: { frameId: "d1", width: 2, height: 1 },
      artifactId: metadata.artifactId,
      sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(capture.structuredContent)).not.toContain(png.toString("base64"));
    const fs = yield* FileSystem.FileSystem;
    expect(Buffer.from(yield* fs.readFile(metadata.screenshotPath))).toEqual(png);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("protects in-progress document writes from delete and clear", () =>
  Effect.gen(function* () {
    enableNative();
    const first = savedArtifact(
      yield* call("computer_screenshot", { window_id: "42", save: true }),
    );
    const second = savedArtifact(
      yield* call("computer_screenshot", { window_id: "42", save: true }),
    );
    if (!first || !second) return yield* Effect.die("Expected saved artifacts");
    const begin = yield* call("computer_screenshot_artifact", {
      action: "begin",
      artifact_id: first.artifactId,
      document: "guide",
      target: "figure-1",
    });
    expect(begin.isError).not.toBe(true);
    const denied = yield* call("computer_screenshot_artifact", {
      action: "delete",
      artifact_id: first.artifactId,
      confirm: true,
    });
    expect(denied.isError).toBe(true);
    const missingConfirm = yield* call("computer_screenshot_artifact", {
      action: "delete",
      artifact_id: second.artifactId,
    });
    expect(missingConfirm.isError).toBe(true);
    expect(missingConfirm.structuredContent).toMatchObject({
      error: { message: expect.stringContaining("confirm") },
    });
    const removed = yield* call("computer_screenshot_artifact", {
      action: "delete",
      artifact_id: second.artifactId,
      confirm: true,
    });
    expect(removed.isError).not.toBe(true);
    expect(removed.structuredContent).toMatchObject({ deleted: [second.artifactId] });
    const third = savedArtifact(
      yield* call("computer_screenshot", { window_id: "42", save: true }),
    );
    if (!third) return yield* Effect.die("Expected third saved artifact");
    const cleared = yield* call("computer_screenshot_artifact", {
      action: "clear",
      confirm: true,
    });
    expect(cleared.isError).not.toBe(true);
    expect(cleared.structuredContent).toMatchObject({
      deleted: [third.artifactId],
      skipped: [first.artifactId],
      quota: { usedArtifacts: 1 },
    });
    const listed = yield* call("computer_screenshot_artifact", { action: "list" });
    expect(listed.structuredContent).toMatchObject({
      artifacts: [expect.objectContaining({ artifactId: first.artifactId })],
      quota: { maxArtifacts: 50, usedArtifacts: 1 },
    });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("expires unprotected artifacts and enforces the per-thread quota", () =>
  Effect.gen(function* () {
    enableNative();
    const saved = savedArtifact(
      yield* call("computer_screenshot", { window_id: "42", save: true }),
    );
    if (!saved) return yield* Effect.die("Expected saved artifact");
    yield* TestClock.adjust(`${7 * 24 * 60 * 60 * 1000 + 1_000} millis`);
    const expired = yield* call("computer_screenshot_artifact", {
      action: "get",
      artifact_id: saved.artifactId,
    });
    expect(expired.isError).toBe(true);
    expect(
      (yield* call("computer_screenshot_artifact", { action: "list" })).structuredContent,
    ).toMatchObject({ artifacts: [], quota: { usedArtifacts: 0 } });
  }).pipe(Effect.provide(layerTest)),
);

it.effect("keeps at most the per-thread artifact quota", () =>
  Effect.gen(function* () {
    enableNative();
    for (let index = 0; index < 51; index += 1)
      expect(
        (yield* call("computer_screenshot", { window_id: "42", save: true })).isError,
      ).not.toBe(true);
    const listed = yield* call("computer_screenshot_artifact", { action: "list" });
    expect(listed.structuredContent).toMatchObject({
      quota: { maxArtifacts: 50, usedArtifacts: 50 },
    });
    const metadata = listed.structuredContent;
    if (typeof metadata !== "object" || metadata === null || !("artifacts" in metadata))
      return yield* Effect.die("Expected listed artifacts");
    expect(Array.isArray(metadata.artifacts) ? metadata.artifacts.length : 0).toBe(50);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("routes native image payloads and private artifacts for every provider instance", () =>
  Effect.gen(function* () {
    const shells = new Map<ThreadId, OrchestrationV2ThreadShell>(
      providerIds.map((provider) => [providerThreadId(provider), providerShell(provider)] as const),
    );
    yield* Effect.gen(function* () {
      enableNative();
      const savedArtifacts: Array<{
        readonly provider: ProviderId;
        readonly artifactId: string;
        readonly screenshotPath: string;
      }> = [];
      for (const [index, provider] of providerIds.entries()) {
        const scope = providerScope(provider);
        const thread = scope.thread;
        if (thread === undefined) return yield* Effect.die("Expected provider thread scope");
        const before = sent.length;
        const apps = yield* call(
          "computer_native",
          { command: { op: "apps", query: "codex" } },
          scope,
        );
        expect(apps.isError).not.toBe(true);
        const requests = sent.slice(before).filter(isRequest);
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          threadId: thread.threadId,
          threadTitle: thread.threadId,
          environmentId: invocation.environmentId,
          agent: provider,
          action: { kind: "native", command: { op: "apps", query: "codex" } },
        });

        const captures: Array<{ readonly artifactId: string; readonly screenshotPath: string }> =
          [];
        for (let capture = 0; capture < 2; capture += 1) {
          const saved = yield* call(
            "computer_screenshot",
            { window_id: "42", save: true, include_image: false },
            scope,
          );
          expect(saved.isError).not.toBe(true);
          const metadata = savedArtifact(saved);
          if (!metadata) return yield* Effect.die("Expected saved screenshot artifact");
          captures.push(metadata);
        }
        expect(captures[0]!.artifactId).not.toBe(captures[1]!.artifactId);
        expect(captures[0]!.screenshotPath).not.toBe(captures[1]!.screenshotPath);

        const preview = yield* call(
          "computer_screenshot_artifact",
          { action: "get", artifact_id: captures[0]!.artifactId, include_image: true },
          scope,
        );
        expect(preview.isError).not.toBe(true);
        expect(preview.content.map((part) => part.type)).toEqual(["text", "image"]);
        const previewImage = preview.content.find((part) => part.type === "image");
        if (previewImage?.type !== "image")
          return yield* Effect.die("Expected private artifact image");
        expect(previewImage.mimeType).toBe("image/png");
        expect(Buffer.from(previewImage.data)).toEqual(png);

        const clipboardBefore = sent.length;
        const written = yield* call(
          "computer_native",
          {
            command: {
              op: "clipboard_write",
              artifactId: captures[0]!.artifactId,
              text: "caption",
            },
          },
          scope,
        );
        expect(written.isError).not.toBe(true);
        const clipboardRequests = sent.slice(clipboardBefore).filter(isRequest);
        expect(clipboardRequests).toHaveLength(1);
        expect(clipboardRequests[0]).toMatchObject({
          threadId: thread.threadId,
          agent: provider,
          action: {
            kind: "native",
            pngBase64: png.toString("base64"),
            command: {
              op: "clipboard_write",
              artifactId: captures[0]!.artifactId,
              text: "caption",
            },
          },
        });

        const display = yield* call(
          "computer_native",
          { command: { op: "display_capture", displayId: "display-1" } },
          scope,
        );
        expect(display.isError).not.toBe(true);
        const displayArtifact = savedArtifact(display);
        if (!displayArtifact) return yield* Effect.die("Expected display capture artifact");
        expect(JSON.stringify(display.structuredContent)).not.toContain(png.toString("base64"));
        const fs = yield* FileSystem.FileSystem;
        expect(Buffer.from(yield* fs.readFile(displayArtifact.screenshotPath))).toEqual(png);

        savedArtifacts.push(
          ...[...captures, displayArtifact].map((artifact) => ({ provider, ...artifact })),
        );

        const otherProvider = providerIds[(index + 1) % providerIds.length]!;
        const otherScope = providerScope(otherProvider);
        const otherGet = yield* call(
          "computer_screenshot_artifact",
          { action: "get", artifact_id: captures[0]!.artifactId },
          otherScope,
        );
        expect(otherGet.isError).toBe(true);
        expect(otherGet.structuredContent).not.toHaveProperty("artifact");
        const otherEnvironment = {
          ...scope,
          environmentId: EnvironmentId.make(`native-${provider}-other-environment`),
        };
        const environmentGet = yield* call(
          "computer_screenshot_artifact",
          { action: "get", artifact_id: captures[0]!.artifactId },
          otherEnvironment,
        );
        expect(environmentGet.isError).toBe(true);
        expect(environmentGet.structuredContent).not.toHaveProperty("artifact");

        const external = {
          ...scope,
          client: { sessionId: "external", label: "MCP", access: "full-access" as const },
        };
        expect(
          yield* call("computer_native", { command: { op: "apps" } }, external).pipe(Effect.flip),
        ).toMatchObject({ _tag: "InvalidParams" });
        expect(
          yield* call(
            "computer_screenshot_artifact",
            { action: "get", artifact_id: captures[0]!.artifactId },
            external,
          ).pipe(Effect.flip),
        ).toMatchObject({ _tag: "InvalidParams" });
      }
      expect(savedArtifacts).toHaveLength(providerIds.length * 3);
      expect(new Set(savedArtifacts.map((entry) => entry.provider))).toEqual(new Set(providerIds));
      expect(new Set(savedArtifacts.map((entry) => entry.artifactId)).size).toBe(
        savedArtifacts.length,
      );
      expect(new Set(savedArtifacts.map((entry) => entry.screenshotPath)).size).toBe(
        savedArtifacts.length,
      );
    }).pipe(Effect.provide(layerWithThreads(shells).pipe(Layer.provideMerge(layerState))));
  }),
);

it.effect("refuses stopped native threads and disconnected native commands without fallback", () =>
  Effect.gen(function* () {
    const shells = new Map<ThreadId, OrchestrationV2ThreadShell>();
    for (const provider of providerIds)
      shells.set(providerThreadId(provider), {
        ...providerShell(provider),
        activeRunId: null,
      });
    yield* Effect.gen(function* () {
      enableNative();
      for (const provider of providerIds) {
        const scope = providerScope(provider);
        const before = sent.length;
        const stopped = yield* call(
          "computer_native",
          { command: { op: "apps", query: "codex" } },
          scope,
        );
        expect(stopped.isError).toBe(true);
        expect(JSON.stringify(stopped.content)).toContain("parent_not_active");
        expect(sent).toHaveLength(before);
      }

      for (const provider of providerIds)
        shells.set(providerThreadId(provider), providerShell(provider));

      for (const provider of providerIds) {
        const scope = providerScope(provider);
        const offlineBefore = sent.length;
        const offline = yield* call(
          "computer_native",
          { command: { op: "apps", query: "offline" } },
          scope,
        );
        expect(offline.isError).toBe(true);
        expect(JSON.stringify(offline.content)).toContain("unavailable");
        const offlineRequests = sent.slice(offlineBefore).filter(isRequest);
        expect(offlineRequests).toHaveLength(1);
        expect(offlineRequests[0]).toMatchObject({
          threadId: providerThreadId(provider),
          agent: provider,
          action: { kind: "native", command: { op: "apps", query: "offline" } },
        });
        expect(
          sent
            .slice(offlineBefore)
            .filter(
              (message) =>
                typeof message === "object" &&
                message !== null &&
                "type" in message &&
                message.type === "cox:computer-cancel" &&
                "id" in message &&
                message.id === offlineRequests[0]!.id,
            ),
        ).toEqual([]);

        const captureBefore = sent.length;
        const displayOffline = yield* call(
          "computer_native",
          { command: { op: "display_capture", displayId: "offline" } },
          scope,
        );
        expect(displayOffline.isError).toBe(true);
        expect(JSON.stringify(displayOffline.content)).toContain("unavailable");
        const captureRequests = sent.slice(captureBefore).filter(isRequest);
        expect(captureRequests).toHaveLength(1);
        expect(captureRequests[0]).toMatchObject({
          threadId: providerThreadId(provider),
          agent: provider,
          action: {
            kind: "native",
            command: { op: "display_capture", displayId: "offline" },
          },
        });
        const listed = yield* call("computer_screenshot_artifact", { action: "list" }, scope);
        expect(listed.isError).not.toBe(true);
        expect(listed.structuredContent).toMatchObject({
          artifacts: [],
          quota: { usedArtifacts: 0 },
        });

        const directBefore = sent.length;
        const direct = yield* call(
          "computer_native",
          { command: { op: "apps", query: "codex" } },
          scope,
        );
        expect(direct.isError).not.toBe(true);
        const directRequests = sent.slice(directBefore).filter(isRequest);
        expect(directRequests).toHaveLength(1);
        expect(directRequests[0]).toMatchObject({
          threadId: providerThreadId(provider),
          agent: provider,
        });
      }
    }).pipe(Effect.provide(layerWithThreads(shells).pipe(Layer.provideMerge(layerState))));
  }),
);
