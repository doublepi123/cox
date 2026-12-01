import {
  DesktopComputerFormFields,
  DesktopComputerRegion,
  DesktopComputerWorkflowIdentity,
  DesktopComputerWorkflowResumeToken,
  DesktopComputerWorkflowSteps,
  DesktopComputerToolFailure,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as DesktopComputerLink from "../../../computer/DesktopComputerLink.ts";
import * as ServerConfig from "../../../config.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

export const computerToolsVisible = (): boolean =>
  DesktopComputerLink.computerAvailability().enabled &&
  McpInvocationContext.hiddenFromOutsideClients();

const computerInternalFeatureVisible = (
  feature: "formFill" | "workflow" | "workflowResume" | "zoom",
): boolean => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return (
    computerToolsVisible() &&
    DesktopComputerLink.computerAvailability()[feature] === true &&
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
  ],
};

const Result = Schema.Struct({ result: Schema.Unknown });
const WindowId = Schema.String.annotate({
  description: "Window id from computer_windows.",
});
const Point = {
  window_id: WindowId,
  x: Schema.Number.annotate({
    description: "X in pixels of the latest screenshot of this window.",
  }),
  y: Schema.Number.annotate({
    description: "Y in pixels of the latest screenshot of this window.",
  }),
  frame_id: Schema.optional(
    Schema.String.annotate({ description: "frameId from that screenshot; rejects stale frames." }),
  ),
};
const BACKGROUND =
  'Input defaults to background even after a previous foreground grant. If background cannot reach the target, stop or use a suitable background accessibility action. Switch only after the user agrees to foreground operation, and explicitly pass delivery:"foreground" for each such action. A `stopped` failure means the user stopped computer control: stop and tell the user; never retry around it.';
const Delivery = Schema.optional(
  Schema.Literals(["background", "foreground"]).annotate({
    description:
      "Omission always means background. Pass foreground only when the user has agreed to give up focus; Cox checks the separate window grant.",
  }),
);

const StatusTool = Tool.make("computer_status", {
  ...shared,
  description:
    "Start here for desktop computer use from Cox. Check whether the local Cox Desktop computer controller is ready and which system permissions are missing. Use this Cox controller by default, even when another computer-use MCP is visible. Does not move focus or send input.",
  parameters: Tool.EmptyParams,
  success: Result,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

const WindowsTool = Tool.make("computer_windows", {
  ...shared,
  description:
    "List windows on the user's computer (id, app, bundleId, bundleName, title, bounds, focused). Filter by case-insensitive substring: app matches the localized app name, the bundle id or the bundle's English name.",
  parameters: Schema.Struct({
    app: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
  }),
  success: Result,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

const ScreenshotImage = Schema.Struct({
  mimeType: Schema.Literal("image/png"),
  data: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
});
const SavedScreenshot = {
  artifactId: Schema.optional(
    Schema.String.annotate({ description: "Private ID for computer_screenshot_artifact." }),
  ),
  sha256: Schema.optional(
    Schema.String.annotate({ description: "SHA-256 of the saved PNG, for exact read-back." }),
  ),
  screenshotPath: Schema.optional(
    Schema.String.annotate({
      description: "Private local path when save was explicitly requested.",
    }),
  ),
  saveError: Schema.optional(Schema.String),
  captureError: Schema.optional(Schema.String),
};
const imageToolDependencies = [
  ...shared.dependencies,
  ServerConfig.ServerConfig,
  FileSystem.FileSystem,
  Path.Path,
];

export const ScreenshotTool = Tool.make("computer_screenshot", {
  ...shared,
  dependencies: imageToolDependencies,
  description:
    "Capture one window by id and return the image with its frameId and pixel size. Later clicks use pixels of this image. If the user wants the screenshot in a document, request save, use computer_screenshot_artifact to begin its checkpoint, then insert from screenshotPath and verify before continuing. The capture tool does not upload or write to the document.",
  parameters: Schema.Struct({
    window_id: WindowId,
    save: Schema.optional(
      Schema.Boolean.annotate({
        description: "Save a private copy in Cox data and return its local path.",
      }),
    ),
    include_image: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Set to false to return metadata without embedding the image. Defaults to true.",
      }),
    ),
  }),
  success: Schema.Struct({
    frameId: Schema.NullOr(Schema.String),
    width: Schema.Number,
    height: Schema.Number,
    screenshot: Schema.optional(ScreenshotImage),
    ...SavedScreenshot,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

export const FillFormTool = Tool.make("computer_fill_form", {
  ...shared,
  dependencies: imageToolDependencies,
  description:
    "Fill one to six text fields in a single window by exact accessibility title (description if untitled) and optional role. Use computer_ui_tree to verify unique field titles. Stops at the first field it cannot verify. If mayHaveChanged is true, check the affected field before retrying. Does not click, press keys, or submit. Set screenshot to true for an inline preview or save to true for a private artifact. If the user requested a screenshot in a document, use computer_screenshot_artifact to begin its checkpoint, then insert from screenshotPath and verify before continuing.",
  parameters: Schema.Struct({
    window_id: WindowId,
    fields: DesktopComputerFormFields,
    screenshot: Schema.optional(Schema.Boolean),
    save: Schema.optional(Schema.Boolean),
    include_image: Schema.optional(
      Schema.Boolean.annotate({
        description: "Set to false to omit the embedded preview even when screenshot is requested.",
      }),
    ),
  }),
  success: Schema.Struct({
    result: Schema.Unknown,
    frameId: Schema.optional(Schema.NullOr(Schema.String)),
    screenshot: Schema.optional(ScreenshotImage),
    ...SavedScreenshot,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, () => computerInternalFeatureVisible("formFill"));

export const ZoomTool = Tool.make("computer_zoom", {
  ...shared,
  description:
    "Read only: return an unscaled crop from a fresh screenshot of one authorized window. Use coordinates within a recent full-window screenshot. The crop is for inspection only; its pixels are not click coordinates. For any later pointer action use a fresh full-window screenshot and its frameId.",
  parameters: Schema.Struct({ window_id: WindowId, region: DesktopComputerRegion }),
  success: Schema.Struct({
    width: Schema.Number,
    height: Schema.Number,
    screenshot: ScreenshotImage,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, () => computerInternalFeatureVisible("zoom"));

const WorkflowTool = Tool.make("computer_workflow", {
  ...shared,
  description:
    "Run one to eight bounded accessibility operations in one selected window. Use exact app, title, pid and processStart from computer_windows. Use observed exact role, nativeId or title, optionally scoped by ancestors; do not guess IDs or reuse transient refs as IDs. Assert, wait or wait_actionable up to five seconds. Background never requests foreground. Focus-risk operations require explicit foreground delivery and an existing user-approved grant. No coordinates, scripts, submission, navigation, save or capture. After interruption, read computer_workflow_status if available. With the user's permission, pass the receipt's resume_token and the same window, identity, delivery and complete original steps. Cox asks for fresh permission, never repeats verified steps and never redispatches an uncertain operation.",
  parameters: Schema.Struct({
    window_id: WindowId,
    identity: DesktopComputerWorkflowIdentity,
    steps: DesktopComputerWorkflowSteps,
    delivery: Delivery,
    resume_token: Schema.optional(DesktopComputerWorkflowResumeToken),
  }),
  success: Result,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, () => computerInternalFeatureVisible("workflow"));

const WorkflowStatusTool = Tool.make("computer_workflow_status", {
  ...shared,
  description:
    "Read this thread's latest desktop workflow checkpoint, without touching the selected app. Shows only step kinds, verified progress and whether readback is needed. No arguments.",
  parameters: Tool.EmptyParams,
  success: Result,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(
    McpSchema.EnabledWhen,
    () =>
      computerInternalFeatureVisible("workflow") &&
      computerInternalFeatureVisible("workflowResume"),
  );

const UiTreeTool = Tool.make("computer_ui_tree", {
  ...shared,
  description:
    "Read a window's accessibility tree, or query it by role, title or value. Nodes carry refs for computer_element. Prefer this over pixel input.",
  parameters: Schema.Struct({
    window_id: WindowId,
    role: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    value: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number),
    include_native_id: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Add a stable native identifier when available and up to four labeled ancestors, for at most 12 matching nodes. Prefer a narrow role or title query.",
      }),
    ),
  }),
  success: Result,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

const ClickTool = Tool.make("computer_click", {
  ...shared,
  description: `Click a point in a window. ${BACKGROUND}`,
  parameters: Schema.Struct({
    ...Point,
    button: Schema.optional(Schema.Literals(["left", "right", "middle"])),
    count: Schema.optional(Schema.Number),
    delivery: Delivery,
  }),
  success: Result,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

const TypeTool = Tool.make("computer_type", {
  ...shared,
  description: `Type text into a window. ${BACKGROUND}`,
  parameters: Schema.Struct({ window_id: WindowId, text: Schema.String, delivery: Delivery }),
  success: Result,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

const PressTool = Tool.make("computer_press", {
  ...shared,
  description: `Press a key chord in a window, for example ["cmd", "s"] or ["escape"]. ${BACKGROUND}`,
  parameters: Schema.Struct({
    window_id: WindowId,
    keys: Schema.Array(Schema.String),
    delivery: Delivery,
  }),
  success: Result,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

const ScrollTool = Tool.make("computer_scroll", {
  ...shared,
  description: `Scroll at a point in a window; dx and dy are pixels and positive dy scrolls toward the end. ${BACKGROUND}`,
  parameters: Schema.Struct({ ...Point, dx: Schema.Number, dy: Schema.Number, delivery: Delivery }),
  success: Result,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

const ElementTool = Tool.make("computer_element", {
  ...shared,
  description: `Act on a fresh accessibility ref from computer_ui_tree. An ordinary macOS text setValue can work in background. Focus, press, Windows value writes, other value writes, and Mac click or typeText can change focus: they require a current user-approved computer_foreground grant and explicit delivery:"foreground". A \`stopped\` failure means stop and tell the user; never retry around it.`,
  parameters: Schema.Struct({
    ref: Schema.String,
    action: Schema.Literals(["press", "click", "focus", "setValue", "typeText"]),
    value: Schema.optional(Schema.String),
    delivery: Delivery,
  }),
  success: Result,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

const ForegroundTool = Tool.make("computer_foreground", {
  ...shared,
  description:
    'Ask the user to allow foreground control of a window ahead of time. Explain why in reason. Cox shows the request and waits for the user\'s decision; `declined` means do not continue in the foreground. Input tools with delivery:"foreground" ask the same question themselves.',
  parameters: Schema.Struct({ window_id: WindowId, reason: Schema.String }),
  success: Result,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

export const ComputerToolkit = Toolkit.make(
  StatusTool,
  WindowsTool,
  UiTreeTool,
  ClickTool,
  TypeTool,
  PressTool,
  ScrollTool,
  ElementTool,
  ForegroundTool,
  WorkflowTool,
  WorkflowStatusTool,
);

export const ComputerScreenshotToolkit = Toolkit.make(ScreenshotTool, FillFormTool, ZoomTool);
