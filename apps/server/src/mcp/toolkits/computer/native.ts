import {
  DesktopComputerToolFailure,
  DesktopNativeCommand,
  lacksNativeForegroundChoice,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as DesktopComputerLink from "../../../computer/DesktopComputerLink.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { run } from "./handlers.ts";
import { handleArtifact, saveScreenshot } from "./ScreenshotArtifacts.ts";
import { computerToolsVisible } from "./tools.ts";

const runNativeAction = (command: DesktopNativeCommand, pngBase64: string | undefined) =>
  run({
    kind: "native",
    command,
    ...(pngBase64 === undefined ? {} : { pngBase64 }),
  });

export const runNative = Effect.fn("runNative")(function* (command: DesktopNativeCommand) {
  if (lacksNativeForegroundChoice(command))
    return yield* new DesktopComputerToolFailure({
      code: "background-unavailable",
      message:
        command.op === "file_dialog"
          ? "Opening a file picker requires foreground control. No dialog opened. Let the user choose the file or folder, or ask once for foreground on this window."
          : "This command can take focus. No command was sent.",
      recovery:
        "Use a safe background alternative or stop unless the user explicitly chose foreground for this operation.",
    });
  const artifactId =
    command.op === "clipboard_write" || command.op === "paste" ? command.artifactId : undefined;
  if (artifactId === undefined) return yield* runNativeAction(command, undefined);
  const resolved = yield* handleArtifact({
    action: "get",
    artifact_id: artifactId,
    include_image: true,
  });
  const screenshot = resolved.screenshot;
  if (
    screenshot === undefined ||
    screenshot.mimeType !== "image/png" ||
    screenshot.data.length === 0
  )
    return yield* new DesktopComputerToolFailure({
      code: "invalid",
      message: "The screenshot artifact did not contain a PNG image.",
      recovery: "Save a new screenshot and pass its artifactId.",
    });
  return yield* runNativeAction(command, screenshot.data);
});

export const nativeToolsVisible = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return (
    computerToolsVisible() &&
    DesktopComputerLink.computerAvailability().native === true &&
    scope?.client === undefined
  );
};

const SavedCapture = {
  artifactId: Schema.optional(Schema.String),
  sha256: Schema.optional(Schema.String),
  screenshotPath: Schema.optional(Schema.String),
  saveError: Schema.optional(Schema.String),
};

const NativeTool = Tool.make("computer_native", {
  description:
    "Use the local desktop native commands for one Cox thread: window-scoped pointer gestures and held input, menus, application discovery and launch, window actions, displays and display capture, clipboard read/write and paste from a saved screenshot artifactId, file dialogs, delivery inspection and bounded waits. Input defaults to background. Unfocused windows are valid. Never raise as preparation. Menu, launch, window, paste and file_dialog commands require explicit foreground delivery. Only use foreground when required and explicitly chosen by the user. Otherwise stop. No arbitrary shell commands, scripts, direct file access, or credentials. Display captures are saved privately and returned as artifact metadata. A `stopped` failure or user takeover means stop and tell the user; never retry around it.",
  parameters: Schema.Struct({ command: DesktopNativeCommand }),
  success: Schema.Struct({ result: Schema.Unknown, ...SavedCapture }),
  failure: Schema.Union([DesktopComputerToolFailure, OrchestratorMcpFailure]),
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    DesktopComputerLink.DesktopComputerLink,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
  ],
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, nativeToolsVisible);

export const NativeToolkit = Toolkit.make(NativeTool);
export const layerNative = McpToolAccess.toLayer(NativeToolkit, {
  computer_native: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      if (invocation.client !== undefined)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Native computer commands are only available to internal Cox threads.",
        });
      const availability = DesktopComputerLink.computerAvailability();
      if (availability.enabled !== true || availability.native !== true)
        return yield* new DesktopComputerToolFailure({
          code: "unavailable",
          message:
            "Native computer commands are not available on this Cox Desktop, so the request was not sent.",
          recovery: "Update Cox Desktop and enable computer control.",
        });
      const command = input.command;
      const reply = yield* runNative(command);
      if (command.op !== "display_capture") return { result: reply.result };
      return { result: reply.result, ...(yield* saveScreenshot(reply.image)) };
    }),
  ),
});
