import {
  DesktopComputerToolFailure,
  OrchestratorMcpFailure,
  type DesktopComputerAction,
  type DesktopComputerImage,
  type DesktopNativeCommand,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as DesktopComputerLink from "../../../computer/DesktopComputerLink.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { run } from "./handlers.ts";
import { runNative } from "./native.ts";
import {
  ComputerProgramInput,
  ProgramOutcome,
  executeProgram,
  type ProgramFailure,
  type ProgramStepReply,
} from "./programRuntime.ts";
import { saveScreenshot } from "./ScreenshotArtifacts.ts";
import { computerToolsVisible } from "./tools.ts";

const computerProgramVisible = (): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  const availability = DesktopComputerLink.computerAvailability();
  const native = "native" in availability && availability.native === true;
  return (
    computerToolsVisible() &&
    native &&
    availability.workflowResume === true &&
    scope?.client === undefined
  );
};

const shared = {
  failure: Schema.Union([DesktopComputerToolFailure, OrchestratorMcpFailure]),
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    DesktopComputerLink.DesktopComputerLink,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
  ],
};

const ProgramTool = Tool.make("computer_program", {
  ...shared,
  description:
    "Prefer one bounded program for a known sequence in an observed window. Resolve a unique window_var. Verify every write locally with expect or wait before the next write. Stop for an unexpected page, takeover or uncertain result. Scroll uses a preceding full screenshot step (save=false), known pixel coordinates, dx/dy and a new control_exists condition on the same window_var. Omitted delivery stays background. An unfocused window is valid. Keep reads and ordinary Mac text writes in background. Use delivery=foreground only for necessary steps explicitly chosen by the user. Menu, launch, window_action, paste and file_dialog require that choice. Otherwise stop before that step. Cox acquires or reuses control for the verified target there. Skip separate computer_foreground and focus polling before the program. Re-observe after a mismatch or change. Never replay uncertain writes. Resume with the same program and continuation token. No scripts, shell, direct filesystem or credentials. Internal Cox threads only.",
  parameters: ComputerProgramInput,
  success: ProgramOutcome,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, computerProgramVisible);

export const ComputerProgramToolkit = Toolkit.make(ProgramTool);

const toFailure = (error: unknown): ProgramFailure => {
  const source =
    typeof error === "object" && error !== null ? (error as Record<string, unknown>) : undefined;
  const code = typeof source?.code === "string" ? source.code : "engine";
  const message =
    typeof source?.message === "string" ? source.message : "The computer action failed.";
  const recovery = typeof source?.recovery === "string" ? source.recovery : undefined;
  return { code, message, ...(recovery === undefined ? {} : { recovery }) };
};

const actionExecutor = (action: DesktopComputerAction) =>
  run(action).pipe(
    Effect.map((reply): ProgramStepReply => ({
      result: reply.result,
      ...(reply.image === undefined ? {} : { image: reply.image }),
    })),
    Effect.mapError(toFailure),
  );

const nativeExecutor = (command: DesktopNativeCommand) =>
  runNative(command).pipe(
    Effect.map((reply): ProgramStepReply => ({
      result: reply.result,
      ...(reply.image === undefined ? {} : { image: reply.image }),
    })),
    Effect.mapError(toFailure),
  );

export const layerComputerProgram = McpToolAccess.toLayer(ComputerProgramToolkit, {
  computer_program: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const invocation = yield* McpInvocationContext.McpInvocationContext;
      if (invocation.client !== undefined)
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Computer programs are only available to internal Cox threads.",
        });
      const { thread } = yield* McpInvocationContext.requireThreadScope(
        invocation,
        "Computer programs",
      );
      return yield* executeProgram(input, {
        threadId: thread.threadId,
        action: actionExecutor,
        native: nativeExecutor,
        saveScreenshot: (image: DesktopComputerImage) =>
          saveScreenshot(image).pipe(Effect.mapError(toFailure)),
      });
    }),
  ),
});
