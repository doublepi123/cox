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
import { MAX_UI_TREE_LIMIT } from "./screenshotPolicy.ts";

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
  'Input defaults to background. Never raise an unfocused window as preparation. Prefer safe background accessibility operations or an already shared Chrome tab. If no safe background path exists, stop unless the user explicitly chose delivery:"foreground" for this action. No automatic escalation or prior computer_foreground call. Stop on takeover or stopped.';
const Delivery = Schema.optional(
  Schema.Literals(["background", "foreground"]).annotate({
    description:
      "Omission always means background. Use foreground only for a necessary focus-changing step explicitly chosen by the user. An unfocused window or a failed attempt alone never authorizes a switch.",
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
    "List windows on the user's computer (id, app, bundleId, bundleName, title, bounds, focused). focused=false is normal. Keep working in background without calling computer_foreground. Filter by case-insensitive substring: app matches the localized app name, the bundle id or the bundle's English name.",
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
const ScreenshotSha256 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)).annotate({
  description: "SHA-256 of a previous PNG capture; when it matches, the repeated image is omitted.",
});
const ScreenshotSuppression = {
  if_sha256: Schema.optional(ScreenshotSha256),
  suppress_unchanged: Schema.optional(
    Schema.Boolean.annotate({
      description:
        "When true, omit the image if this window's last opt-in capture had the same pixels. The first opt-in capture returns the image and its sha256.",
    }),
  ),
};
const ScreenshotScaling = {
  max_width: Schema.optional(
    Schema.Int.check(Schema.isGreaterThan(0)).annotate({
      description:
        "Optional maximum width in pixels for the embedded image; larger captures are downscaled proportionally. A scaled image has no clickable frameId, while width and height still report the captured dimensions.",
    }),
  ),
};
const SavedScreenshot = {
  artifactId: Schema.optional(
    Schema.String.annotate({ description: "Private ID for computer_screenshot_artifact." }),
  ),
  sha256: Schema.optional(
    Schema.String.annotate({
      description:
        "SHA-256 of the captured PNG. Pass it back as if_sha256 to skip an unchanged image.",
    }),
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
    "Capture one window by id and return the image with its frameId and pixel size. The returned width and height are the exact coordinate space for later clicks and scrolls, even if the host clamps or scales the image. Pass max_width to downscale the embedded image; a scaled image has no clickable frameId and width and height still report the captured size. Set if_sha256 from a previous result, or suppress_unchanged true, to omit an unchanged repeat. Pass region for a read-only inspection crop via computer_zoom; a crop has no clickable frameId. If the user wants the screenshot in a document, request save, use computer_screenshot_artifact to begin its checkpoint, then insert from screenshotPath and verify before continuing. The capture tool does not upload or write to the document.",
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
    region: Schema.optional(
      DesktopComputerRegion.annotate({
        description:
          "Optional inspection crop in pixels of a recent full-window screenshot. Uses computer_zoom and returns no clickable frameId.",
      }),
    ),
    ...ScreenshotSuppression,
    ...ScreenshotScaling,
  }),
  success: Schema.Struct({
    frameId: Schema.NullOr(Schema.String),
    width: Schema.Number.annotate({
      description:
        "Pixel width of the captured window; pointer coordinates use this space even when max_width scales the image.",
    }),
    height: Schema.Number.annotate({
      description:
        "Pixel height of the captured window; pointer coordinates use this space even when max_width scales the image.",
    }),
    screenshot: Schema.optional(ScreenshotImage),
    unchanged: Schema.optional(Schema.Literal(true)),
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
    "Fill one to ten text fields in a single window by exact accessibility title (description if untitled) and optional role. Use computer_ui_tree to verify unique field titles. Stops at the first field it cannot verify. If mayHaveChanged is true, check the affected field before retrying. Does not click, press keys, or submit. Set screenshot to true for an inline preview or save to true for a private artifact. Pass max_width to downscale the preview; a scaled preview has no clickable frameId and width and height still report the captured size. Pass if_sha256 from a previous result, or suppress_unchanged true, to omit an unchanged preview. If the user requested a screenshot in a document, use computer_screenshot_artifact to begin its checkpoint, then insert from screenshotPath and verify before continuing.",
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
    ...ScreenshotSuppression,
    ...ScreenshotScaling,
  }),
  success: Schema.Struct({
    result: Schema.Unknown,
    frameId: Schema.optional(Schema.NullOr(Schema.String)),
    width: Schema.optional(Schema.Number),
    height: Schema.optional(Schema.Number),
    screenshot: Schema.optional(ScreenshotImage),
    unchanged: Schema.optional(Schema.Literal(true)),
    ...SavedScreenshot,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, () => computerInternalFeatureVisible("formFill"));

export const ZoomTool = Tool.make("computer_zoom", {
  ...shared,
  description:
    "Read only: return an unscaled crop from a fresh screenshot of one authorized window. Use coordinates within a recent full-window screenshot. The returned width and height are the crop's own pixels and are not click coordinates; no frameId is returned. For any later pointer action use a fresh full-window screenshot and its frameId.",
  parameters: Schema.Struct({ window_id: WindowId, region: DesktopComputerRegion }),
  success: Schema.Struct({
    width: Schema.Number.annotate({ description: "Pixel width of the returned crop." }),
    height: Schema.Number.annotate({ description: "Pixel height of the returned crop." }),
    screenshot: ScreenshotImage,
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, () => computerInternalFeatureVisible("zoom"));

const WorkflowTool = Tool.make("computer_workflow", {
  ...shared,
  description:
    "Run one to eight bounded accessibility operations in one selected window. Use exact app, title, pid and processStart from computer_windows. Use observed exact role, nativeId or title, optionally scoped by ancestors; do not guess IDs or reuse transient refs as IDs. Assert, wait or wait_actionable up to five seconds. Keep background-capable steps in the background. Only use foreground for required steps explicitly chosen by the user. Never promote a failed workflow. No coordinates, scripts, submission, navigation, save or capture. After interruption, read computer_workflow_status if available. To resume, pass the receipt's resume_token with the same window, identity, delivery and complete original steps; Cox never repeats verified steps and never redispatches an uncertain operation. A `stopped` failure or user takeover means stop and tell the user; never retry around it.",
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
    "Read a window's accessibility tree. Use one scoped read for related controls and their current values. Nodes carry refs for computer_element. When available, use computer_program with exact selectors and local postconditions for predictable sequences, or computer_fill_form for distinct known text fields. Stop on a mismatch or takeover. Set number_refs true for 1-based numbers beside refs.",
  parameters: Schema.Struct({
    window_id: WindowId,
    role: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    value: Schema.optional(Schema.String),
    limit: Schema.optional(
      Schema.Int.check(
        Schema.isGreaterThanOrEqualTo(1),
        Schema.isLessThanOrEqualTo(MAX_UI_TREE_LIMIT),
      ).annotate({
        description: `Maximum nodes to return (1-${MAX_UI_TREE_LIMIT}). Keep it small unless a wider query is needed.`,
      }),
    ),
    include_native_id: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Add a stable native identifier when available and up to four labeled ancestors, for at most 12 matching nodes. Prefer a narrow role or title query.",
      }),
    ),
    number_refs: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Add a 1-based number to each target node while keeping the ref needed by computer_element.",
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
  description: `Press a key chord in a window, for example ["cmd", "s"] or ["escape"]. For a Mac file picker, prefer visible folder rows via computer_element over the Go to Folder shortcut. ${BACKGROUND}`,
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
  description: `Scroll at a point in a window; dx and dy are pixels and positive dy scrolls toward the end. On Mac use dx=0 and a current capture for a unique native text or list region with a verifiable vertical range. If blocked, stop or use an already shared tab. ${BACKGROUND}`,
  parameters: Schema.Struct({ ...Point, dx: Schema.Number, dy: Schema.Number, delivery: Delivery }),
  success: Result,
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, computerToolsVisible);

const ElementTool = Tool.make("computer_element", {
  ...shared,
  description: `Act on a fresh accessibility ref from computer_ui_tree. Prefer background macOS text setValue. In an existing Mac column-view picker, verify the parent path and press one unique visible folder or file row. A row-selected result confirms only that row. Read the same sheet again for the next component or a fresh Open, Save or Cancel button. Verify the selection before confirming. Stop on ambiguity. Never setValue on rows. Never confirm security or overwrite prompts. Other presses, focus, Windows and non-text writes, Mac click and typeText require explicit foreground delivery. ${BACKGROUND}`,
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
    "Only for a user request to bring this exact window forward. Never use as a prerequisite for input, to fix focused=false or as a fallback. Explain the explicit window selection in reason. Stop on user takeover.",
  parameters: Schema.Struct({
    window_id: WindowId,
    reason: Schema.String,
    intent: Schema.Literal("user_requested_window_selection"),
  }),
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
