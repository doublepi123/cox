import {
  DesktopComputerToolFailure,
  OrchestratorMcpFailure,
  type DesktopComputerAction,
  type DesktopComputerImage,
  type DesktopComputerPermission,
  type DesktopComputerRegion,
  type DesktopComputerReply,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as DesktopComputerLink from "../../../computer/DesktopComputerLink.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { saveScreenshot } from "./ScreenshotArtifacts.ts";
import {
  applyScreenshotMaxWidth,
  applyScreenshotPolicy,
  numberUiTargets,
} from "./screenshotPolicy.ts";
import { ComputerScreenshotToolkit, ComputerToolkit } from "./tools.ts";

const PERMISSION_NAMES: Record<DesktopComputerPermission, string> = {
  screenRecording: "Screen Recording",
  accessibility: "Accessibility",
  input: "Input Monitoring",
};

const WINDOWS_CAPABILITY_NAMES: Record<DesktopComputerPermission, string> = {
  screenRecording: "Screen capture",
  accessibility: "UI Automation",
  input: "Input and stop shortcut",
};

export const COMPUTER_RECOVERY = "Cox Settings → Tools → Computer control";

const SETTINGS_CODES: ReadonlySet<string> = new Set(["disabled", "permission", "unavailable"]);

export const describeMissing = (
  missing: ReadonlyArray<DesktopComputerPermission>,
  platform: NodeJS.Platform = process.platform,
): string =>
  missing
    .map((permission) =>
      platform === "win32" ? WINDOWS_CAPABILITY_NAMES[permission] : PERMISSION_NAMES[permission],
    )
    .join(", ");

export const replyFailure = (
  reply: Extract<DesktopComputerReply, { readonly ok: false }>,
  platform: NodeJS.Platform = process.platform,
): DesktopComputerToolFailure => {
  const missing = reply.error.missing ?? [];
  const recovery =
    reply.error.recovery ?? (SETTINGS_CODES.has(reply.error.code) ? COMPUTER_RECOVERY : undefined);
  return new DesktopComputerToolFailure({
    code: reply.error.code,
    message: [
      reply.error.message,
      missing.length > 0
        ? platform === "win32"
          ? `Not ready on this PC: ${describeMissing(missing, platform)}. Ask the user to check ${COMPUTER_RECOVERY}.`
          : `Missing macOS permission: ${describeMissing(missing, platform)}. Ask the user to grant it in ${COMPUTER_RECOVERY}.`
        : undefined,
    ]
      .filter((part) => part !== undefined)
      .join(" "),
    ...(missing.length > 0 ? { missing } : {}),
    ...(recovery === undefined ? {} : { recovery }),
    ...(reply.error.engine === undefined ? {} : { engine: reply.error.engine }),
    ...(reply.error.engineMessage === undefined
      ? {}
      : { engineMessage: reply.error.engineMessage }),
  });
};

const READ_ONLY_ACTIONS: Readonly<Partial<Record<DesktopComputerAction["kind"], true>>> = {
  status: true,
  workflowStatus: true,
  windows: true,
  screenshot: true,
  zoom: true,
  uiTree: true,
};

const linkFailure = (
  action: DesktopComputerAction,
  error: DesktopComputerLink.DesktopComputerLinkError,
): DesktopComputerToolFailure => {
  if (error.reason === "timeout") {
    const write = READ_ONLY_ACTIONS[action.kind] !== true;
    return new DesktopComputerToolFailure({
      code: "timeout",
      message: write
        ? "Cox Desktop did not answer the computer control request in time. The action may have taken effect; check the current state."
        : "Cox Desktop did not answer the computer control request in time. The read did not complete.",
      recovery: write
        ? "Inspect the current window state before acting again; do not repeat the action blindly."
        : "Check that Cox Desktop is connected, then retry the read.",
    });
  }
  if (error.reason === "disconnected")
    return new DesktopComputerToolFailure({
      code: "unavailable",
      message: "Cox Desktop is not connected, so the computer control request was not sent.",
      recovery: COMPUTER_RECOVERY,
    });
  return new DesktopComputerToolFailure({
    code: "unavailable",
    message: `Computer control is off or unavailable on this Cox Desktop, so the request was not sent. Ask the user to turn it on in ${COMPUTER_RECOVERY}.`,
    recovery: COMPUTER_RECOVERY,
  });
};
export const run = Effect.fn("ComputerToolkit.run")(function* (action: DesktopComputerAction) {
  const invocation = yield* McpInvocationContext.McpInvocationContext;
  const { thread } = yield* McpInvocationContext.requireThreadScope(invocation, "Computer control");
  if (action.kind === "fillForm" && invocation.client !== undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Computer form filling is only available to internal Cox threads.",
    });
  }
  const link = yield* DesktopComputerLink.DesktopComputerLink;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const shell = yield* threads
    .getThreadShell(thread.threadId as ThreadId)
    .pipe(Effect.orElseSucceed(() => null));
  const reply = yield* link
    .request({
      threadId: thread.threadId,
      threadTitle: shell?.title ?? "Cox thread",
      environmentId: invocation.environmentId,
      agent: thread.providerInstanceId,
      action,
    })
    .pipe(Effect.mapError((error) => linkFailure(action, error)));
  if (!reply.ok) return yield* replyFailure(reply);
  return reply;
});

const result = (action: DesktopComputerAction) =>
  run(action).pipe(Effect.map((reply) => ({ result: reply.result })));

export const layer = McpToolAccess.toLayer(ComputerToolkit, {
  computer_workflow: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      if (invocation.client !== undefined)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Computer workflows are only available to internal Cox threads.",
        });
      return yield* result({
        kind: "workflow",
        windowId: input.window_id,
        identity: input.identity,
        steps: input.steps,
        ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
        ...(input.resume_token === undefined ? {} : { resumeToken: input.resume_token }),
      });
    }),
  ),
  computer_workflow_status: McpToolAccess.readsAsCaller(() =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      if (invocation.client !== undefined)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Computer workflow checkpoints are only available to internal Cox threads.",
        });
      return yield* result({ kind: "workflowStatus" });
    }),
  ),
  computer_status: McpToolAccess.readsAsCaller(() => result({ kind: "status" })),
  computer_windows: McpToolAccess.readsAsCaller((input) =>
    result({
      kind: "windows",
      ...(input.app === undefined ? {} : { app: input.app }),
      ...(input.title === undefined ? {} : { title: input.title }),
    }),
  ),
  computer_ui_tree: McpToolAccess.readsAsCaller((input) =>
    result({
      kind: "uiTree",
      windowId: input.window_id,
      ...(input.role === undefined ? {} : { role: input.role }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.value === undefined ? {} : { value: input.value }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.include_native_id === true ? { includeNativeId: true } : {}),
    }).pipe(
      Effect.map((reply) =>
        input.number_refs === true ? { result: numberUiTargets(reply.result) } : reply,
      ),
    ),
  ),
  computer_click: McpToolAccess.actsAsCaller((input) =>
    result({
      kind: "click",
      windowId: input.window_id,
      x: input.x,
      y: input.y,
      ...(input.frame_id === undefined ? {} : { frameId: input.frame_id }),
      ...(input.button === undefined ? {} : { button: input.button }),
      ...(input.count === undefined ? {} : { count: input.count }),
      ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    }),
  ),
  computer_type: McpToolAccess.actsAsCaller((input) =>
    result({
      kind: "type",
      windowId: input.window_id,
      text: input.text,
      ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    }),
  ),
  computer_press: McpToolAccess.actsAsCaller((input) =>
    result({
      kind: "press",
      windowId: input.window_id,
      keys: input.keys,
      ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    }),
  ),
  computer_scroll: McpToolAccess.actsAsCaller((input) =>
    result({
      kind: "scroll",
      windowId: input.window_id,
      x: input.x,
      y: input.y,
      dx: input.dx,
      dy: input.dy,
      ...(input.frame_id === undefined ? {} : { frameId: input.frame_id }),
      ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    }),
  ),
  computer_element: McpToolAccess.actsAsCaller((input) =>
    result({
      kind: "element",
      ref: input.ref,
      action: input.action,
      ...(input.value === undefined ? {} : { value: input.value }),
      ...(input.delivery === undefined ? {} : { delivery: input.delivery }),
    }),
  ),
  computer_foreground: McpToolAccess.actsAsCaller((input) =>
    result({ kind: "foreground", windowId: input.window_id, reason: input.reason }),
  ),
});

const pngScreenshot = (image: DesktopComputerImage) =>
  image.mimeType === "image/png"
    ? { mimeType: "image/png" as const, data: image.data, width: image.width, height: image.height }
    : undefined;

const screenshotKey = (
  invocation: McpInvocationContext.McpInvocationScope,
  windowId: string,
  region: DesktopComputerRegion | undefined,
): string =>
  `${McpInvocationContext.pendingUploadOwner(invocation)}:${windowId}:${
    region === undefined ? "full" : `${region.x},${region.y},${region.width},${region.height}`
  }`;

export const layerScreenshot = McpToolAccess.toLayer(ComputerScreenshotToolkit, {
  computer_zoom: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const reply = yield* run({ kind: "zoom", windowId: input.window_id, region: input.region });
      const screenshot = reply.image === undefined ? undefined : pngScreenshot(reply.image);
      if (screenshot === undefined || reply.image?.frameId !== null)
        return yield* new DesktopComputerToolFailure({
          code: "capture-failed",
          message: "No verified window crop was returned.",
        });
      return { width: screenshot.width, height: screenshot.height, screenshot };
    }),
  ),
  computer_screenshot: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      if (input.save === true && invocation.client !== undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Saving computer screenshots is only available to internal Cox threads.",
        });
      }
      if (input.region !== undefined) {
        if (invocation.client !== undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Regional computer crops are only available to internal Cox threads.",
          });
        }
        if (DesktopComputerLink.computerAvailability().zoom !== true) {
          return yield* new DesktopComputerToolFailure({
            code: "unavailable",
            message: "Regional crops are not available on this Cox Desktop.",
            recovery: "Capture the full window instead, or update Cox Desktop.",
          });
        }
      }
      const reply = yield* run(
        input.region === undefined
          ? { kind: "screenshot", windowId: input.window_id }
          : { kind: "zoom", windowId: input.window_id, region: input.region },
      );
      const image = reply.image;
      const screenshot = image === undefined ? undefined : pngScreenshot(image);
      if (image === undefined || screenshot === undefined)
        return yield* new DesktopComputerToolFailure({
          code: "capture-failed",
          message:
            input.region === undefined
              ? "The window could not be captured."
              : "No verified window crop was returned.",
          recovery:
            input.region === undefined
              ? "Call computer_windows again; the window may be minimized, on another Space or closed."
              : "Take a fresh computer_screenshot and use coordinates inside that image.",
        });
      if (input.region !== undefined && image.frameId !== null)
        return yield* new DesktopComputerToolFailure({
          code: "capture-failed",
          message: "No verified window crop was returned.",
        });
      const delivered =
        input.max_width === undefined ? image : applyScreenshotMaxWidth(image, input.max_width);
      if (delivered === undefined)
        return yield* new DesktopComputerToolFailure({
          code: "capture-failed",
          message: "The screenshot could not be resized.",
          recovery: "Retry without max_width or capture the window again.",
        });
      const deliveredScreenshot = pngScreenshot(delivered);
      if (deliveredScreenshot === undefined)
        return yield* new DesktopComputerToolFailure({
          code: "capture-failed",
          message: "The window could not be captured.",
        });
      const { sha256, unchanged } = applyScreenshotPolicy(
        screenshotKey(invocation, input.window_id, input.region),
        delivered,
        input,
      );
      return {
        frameId: input.region === undefined ? delivered.frameId : null,
        width: image.width,
        height: image.height,
        ...(input.save === true ? yield* saveScreenshot(image) : {}),
        sha256,
        ...(unchanged ? { unchanged: true as const } : { screenshot: deliveredScreenshot }),
      };
    }),
  ),
  computer_fill_form: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      const preview = input.screenshot === true && input.include_image !== false;
      const capture = preview || input.save === true;
      const reply = yield* run({
        kind: "fillForm",
        windowId: input.window_id,
        fields: input.fields,
        ...(capture ? { screenshot: true } : {}),
      });
      const image = capture ? reply.image : undefined;
      const screenshot = image === undefined ? undefined : pngScreenshot(image);
      const delivered =
        image === undefined || screenshot === undefined
          ? undefined
          : input.max_width === undefined
            ? image
            : applyScreenshotMaxWidth(image, input.max_width);
      const deliveredScreenshot = delivered === undefined ? undefined : pngScreenshot(delivered);
      const policy =
        delivered === undefined || deliveredScreenshot === undefined
          ? undefined
          : applyScreenshotPolicy(
              screenshotKey(invocation, input.window_id, undefined),
              delivered,
              input,
            );
      const saved = input.save === true ? yield* saveScreenshot(image) : {};
      return {
        result: reply.result,
        ...saved,
        ...(image === undefined || delivered === undefined || policy === undefined
          ? {}
          : {
              frameId: delivered.frameId,
              width: image.width,
              height: image.height,
              sha256: policy.sha256,
            }),
        ...(deliveredScreenshot === undefined || policy === undefined || policy.unchanged
          ? {}
          : { screenshot: deliveredScreenshot }),
        ...(policy?.unchanged === true ? { unchanged: true as const } : {}),
        ...(capture && screenshot === undefined
          ? { captureError: "No PNG screenshot was captured." }
          : {}),
        ...(image !== undefined && screenshot !== undefined && delivered === undefined
          ? { captureError: "The screenshot could not be resized." }
          : {}),
      };
    }),
  ),
});
