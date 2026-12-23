import * as Schema from "effect/Schema";
import { DesktopBrowserLinkAction } from "./desktopBrowserLink.ts";
import { DesktopNativeCommand } from "./desktopNative.ts";

export const DesktopComputerPermission = Schema.Literals([
  "screenRecording",
  "accessibility",
  "input",
]);
export type DesktopComputerPermission = typeof DesktopComputerPermission.Type;

export const DesktopComputerPermissionStatus = Schema.Literals(["granted", "denied", "unknown"]);
export type DesktopComputerPermissionStatus = typeof DesktopComputerPermissionStatus.Type;

export const DesktopComputerEngineStatus = Schema.Literals([
  "missing",
  "downloading",
  "ready",
  "error",
]);
export type DesktopComputerEngineStatus = typeof DesktopComputerEngineStatus.Type;

export const DesktopComputerUseState = Schema.Struct({
  supported: Schema.Boolean,
  enabled: Schema.Boolean,
  engine: DesktopComputerEngineStatus,
  engineMessage: Schema.NullOr(Schema.String),
  permissions: Schema.Struct({
    screenRecording: DesktopComputerPermissionStatus,
    accessibility: DesktopComputerPermissionStatus,
    input: DesktopComputerPermissionStatus,
  }),
  appName: Schema.String,
  appPath: Schema.NullOr(Schema.String),
  macosVersion: Schema.NullOr(Schema.String),
  restartRequired: Schema.Boolean,
  stopped: Schema.Boolean,
  ready: Schema.Boolean,
});
export type DesktopComputerUseState = typeof DesktopComputerUseState.Type;

export const DesktopComputerOperationState = Schema.Literals([
  "operating",
  "waiting-model",
  "waiting-user",
  "waiting-confirmation",
  "completed",
  "failed",
  "stopped",
]);
export type DesktopComputerOperationState = typeof DesktopComputerOperationState.Type;

const WindowId = Schema.String;

export const DesktopComputerRegion = Schema.Struct({
  x: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(32768)),
  y: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(32768)),
  width: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(2048)),
  height: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(2048)),
});
export type DesktopComputerRegion = typeof DesktopComputerRegion.Type;

export const DesktopComputerDelivery = Schema.Literals(["background", "foreground"]);
export type DesktopComputerDelivery = typeof DesktopComputerDelivery.Type;

export const DesktopComputerFormFields = Schema.Array(
  Schema.Struct({
    title: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
    role: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
    value: Schema.String.check(Schema.isMaxLength(2048)),
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(10));

const WorkflowLabel = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160));
const WorkflowValue = Schema.String.check(Schema.isMaxLength(2048));
export const DesktopComputerWorkflowIdentity = Schema.Struct({
  app: WorkflowLabel,
  title: Schema.String.check(Schema.isMaxLength(512)),
  pid: Schema.Int.check(Schema.isGreaterThan(0)),
  processStart: Schema.Number.check(Schema.isGreaterThan(0)),
});
export type DesktopComputerWorkflowIdentity = typeof DesktopComputerWorkflowIdentity.Type;

const WorkflowAnchor = Schema.Union([
  Schema.Struct({
    title: WorkflowLabel,
    role: WorkflowLabel,
    nativeId: Schema.optional(WorkflowLabel),
  }),
  Schema.Struct({
    nativeId: WorkflowLabel,
    role: WorkflowLabel,
    title: Schema.optional(WorkflowLabel),
  }),
]);
export const DesktopComputerWorkflowSelector = Schema.Union([
  Schema.Struct({
    title: WorkflowLabel,
    role: WorkflowLabel,
    nativeId: Schema.optional(WorkflowLabel),
    ancestors: Schema.optional(Schema.Array(WorkflowAnchor).check(Schema.isMaxLength(4))),
  }),
  Schema.Struct({
    nativeId: WorkflowLabel,
    role: WorkflowLabel,
    title: Schema.optional(WorkflowLabel),
    ancestors: Schema.optional(Schema.Array(WorkflowAnchor).check(Schema.isMaxLength(4))),
  }),
]);
export type DesktopComputerWorkflowSelector = typeof DesktopComputerWorkflowSelector.Type;
const WorkflowTarget = {
  title: Schema.optional(WorkflowLabel),
  selector: Schema.optional(DesktopComputerWorkflowSelector),
};
const oneWorkflowTarget = (value: {
  readonly title?: string | undefined;
  readonly selector?: DesktopComputerWorkflowSelector | undefined;
}) => (value.title === undefined) !== (value.selector === undefined);
const WorkflowCondition = Schema.Struct({
  ...WorkflowTarget,
  role: Schema.optional(WorkflowLabel),
  value: Schema.optional(WorkflowValue),
}).check(
  Schema.makeFilter(
    (value) =>
      oneWorkflowTarget(value) && (value.selector === undefined) !== (value.role === undefined),
  ),
);
const WorkflowTimeout = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(5000));
export const DesktopComputerWorkflowSteps = Schema.Array(
  Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("set_text"),
      ...WorkflowTarget,
      from: WorkflowValue,
      value: WorkflowValue,
    }),
    Schema.Struct({
      kind: Schema.Literal("set_checkbox"),
      ...WorkflowTarget,
      checked: Schema.Boolean,
    }),
    Schema.Struct({
      kind: Schema.Literal("select_option"),
      ...WorkflowTarget,
      from: WorkflowValue,
      value: WorkflowLabel,
    }),
    Schema.Struct({
      kind: Schema.Literal("open_menu"),
      ...WorkflowTarget,
      expected: WorkflowCondition,
    }),
    Schema.Struct({ kind: Schema.Literal("assert"), expected: WorkflowCondition }),
    Schema.Struct({
      kind: Schema.Literal("wait"),
      expected: WorkflowCondition,
      timeout_ms: WorkflowTimeout,
    }),
    Schema.Struct({
      kind: Schema.Literal("wait_actionable"),
      selector: DesktopComputerWorkflowSelector,
      timeout_ms: WorkflowTimeout,
    }),
  ]),
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(8),
  Schema.makeFilter((steps) =>
    steps.every(
      (step) =>
        step.kind === "assert" ||
        step.kind === "wait" ||
        step.kind === "wait_actionable" ||
        oneWorkflowTarget(step),
    ),
  ),
);

export const DesktopComputerWorkflowResumeToken = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u),
);

export const DesktopComputerAction = Schema.Union([
  DesktopBrowserLinkAction,
  Schema.Struct({ kind: Schema.Literal("status") }),
  Schema.Struct({ kind: Schema.Literal("workflowStatus") }),
  Schema.Struct({
    kind: Schema.Literal("windows"),
    app: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
  }),
  Schema.Struct({ kind: Schema.Literal("screenshot"), windowId: WindowId }),
  Schema.Struct({
    kind: Schema.Literal("zoom"),
    windowId: WindowId,
    region: DesktopComputerRegion,
  }),
  Schema.Struct({
    kind: Schema.Literal("fillForm"),
    windowId: WindowId,
    fields: DesktopComputerFormFields,
    screenshot: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("workflow"),
    windowId: WindowId,
    identity: DesktopComputerWorkflowIdentity,
    steps: DesktopComputerWorkflowSteps,
    delivery: Schema.optional(DesktopComputerDelivery),
    resumeToken: Schema.optional(DesktopComputerWorkflowResumeToken),
  }),
  Schema.Struct({
    kind: Schema.Literal("uiTree"),
    windowId: WindowId,
    role: Schema.optional(Schema.String),
    title: Schema.optional(Schema.String),
    value: Schema.optional(Schema.String),
    limit: Schema.optional(Schema.Number),
    includeNativeId: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("click"),
    windowId: WindowId,
    x: Schema.Number,
    y: Schema.Number,
    frameId: Schema.optional(Schema.String),
    button: Schema.optional(Schema.Literals(["left", "right", "middle"])),
    count: Schema.optional(Schema.Number),
    delivery: Schema.optional(DesktopComputerDelivery),
  }),
  Schema.Struct({
    kind: Schema.Literal("type"),
    windowId: WindowId,
    text: Schema.String,
    delivery: Schema.optional(DesktopComputerDelivery),
  }),
  Schema.Struct({
    kind: Schema.Literal("press"),
    windowId: WindowId,
    keys: Schema.Array(Schema.String),
    delivery: Schema.optional(DesktopComputerDelivery),
  }),
  Schema.Struct({
    kind: Schema.Literal("scroll"),
    windowId: WindowId,
    x: Schema.Number,
    y: Schema.Number,
    dx: Schema.Number,
    dy: Schema.Number,
    frameId: Schema.optional(Schema.String),
    delivery: Schema.optional(DesktopComputerDelivery),
  }),
  Schema.Struct({
    kind: Schema.Literal("element"),
    ref: Schema.String,
    action: Schema.Literals(["press", "click", "focus", "setValue", "typeText"]),
    value: Schema.optional(Schema.String),
    delivery: Schema.optional(DesktopComputerDelivery),
  }),
  Schema.Struct({
    kind: Schema.Literal("native"),
    command: DesktopNativeCommand,
    pngBase64: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("foreground"),
    windowId: WindowId,
    reason: Schema.String,
  }),
]);
export type DesktopComputerAction = typeof DesktopComputerAction.Type;

export const DesktopComputerErrorCode = Schema.Literals([
  "disabled",
  "unavailable",
  "permission",
  "stopped",
  "cancelled",
  "declined",
  "background-unavailable",
  "control-required",
  "busy",
  "user-intervened",
  "screen-locked",
  "protected",
  "not-found",
  "stale-frame",
  "stale-ref",
  "ax-not-found",
  "ax-unsupported",
  "ax-action-failed",
  "capture-failed",
  "input-failed",
  "timeout",
  "invalid",
  "engine",
]);
export type DesktopComputerErrorCode = typeof DesktopComputerErrorCode.Type;

export const DesktopComputerError = Schema.Struct({
  code: DesktopComputerErrorCode,
  message: Schema.String,
  missing: Schema.optional(Schema.Array(DesktopComputerPermission)),
  recovery: Schema.optional(Schema.String),
  engine: Schema.optional(DesktopComputerEngineStatus),
  engineMessage: Schema.optional(Schema.NullOr(Schema.String)),
});
export type DesktopComputerError = typeof DesktopComputerError.Type;

export class DesktopComputerToolFailure extends Schema.TaggedError<DesktopComputerToolFailure>()(
  "DesktopComputerToolFailure",
  {
    code: DesktopComputerErrorCode,
    message: Schema.String,
    missing: Schema.optional(Schema.Array(DesktopComputerPermission)),
    recovery: Schema.optional(Schema.String),
    engine: Schema.optional(DesktopComputerEngineStatus),
    engineMessage: Schema.optional(Schema.NullOr(Schema.String)),
  },
) {}

export const DesktopComputerImage = Schema.Struct({
  mimeType: Schema.String,
  data: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
  frameId: Schema.NullOr(Schema.String),
});
export type DesktopComputerImage = typeof DesktopComputerImage.Type;

export const DesktopComputerRequest = Schema.Struct({
  type: Schema.Literal("cox:computer-request"),
  id: Schema.String,
  threadId: Schema.String,
  threadTitle: Schema.String,
  environmentId: Schema.String,
  agent: Schema.String,
  action: DesktopComputerAction,
});
export type DesktopComputerRequest = typeof DesktopComputerRequest.Type;

export const DesktopComputerCancel = Schema.Struct({
  type: Schema.Literal("cox:computer-cancel"),
  id: Schema.String,
  threadId: Schema.String,
});
export type DesktopComputerCancel = typeof DesktopComputerCancel.Type;

export const DesktopComputerReply = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("cox:computer-reply"),
    id: Schema.String,
    ok: Schema.Literal(true),
    result: Schema.Unknown,
    image: Schema.optional(DesktopComputerImage),
  }),
  Schema.Struct({
    type: Schema.Literal("cox:computer-reply"),
    id: Schema.String,
    ok: Schema.Literal(false),
    error: DesktopComputerError,
  }),
]);
export type DesktopComputerReply = typeof DesktopComputerReply.Type;

export const DesktopComputerThreadEvent = Schema.Struct({
  type: Schema.Literal("cox:computer-thread"),
  threadId: Schema.String,
  state: Schema.Literals([
    "waiting-model",
    "waiting-user",
    "completed",
    "failed",
    "stopped",
    "cancelled",
  ]),
});
export type DesktopComputerThreadEvent = typeof DesktopComputerThreadEvent.Type;

export const DesktopComputerAvailability = Schema.Struct({
  type: Schema.Literal("cox:computer-availability"),
  enabled: Schema.Boolean,
  ready: Schema.Boolean,
  missing: Schema.Array(DesktopComputerPermission),
  formFill: Schema.optional(Schema.Boolean),
  zoom: Schema.optional(Schema.Boolean),
  workflow: Schema.optional(Schema.Boolean),
  workflowResume: Schema.optional(Schema.Boolean),
  browserLink: Schema.optional(Schema.Boolean),
  native: Schema.optional(Schema.Boolean),
});
export type DesktopComputerAvailability = typeof DesktopComputerAvailability.Type;

export type ComputerPanelAction =
  | { readonly kind: "pause" | "takeover" | "resume" | "stop" | "abandon" }
  | {
      readonly kind: "revoke" | "observe" | "ask";
      readonly pid: number;
      readonly processStart: number;
    };

export type ComputerPanelSnapshot = {
  readonly threadId: string;
  readonly mode: "active" | "paused" | "user" | "stopped";
  readonly owner: string | null;
  readonly activities: ReadonlyArray<{
    readonly step: string;
    readonly state: string;
    readonly at: number;
  }>;
  readonly grants: ReadonlyArray<{
    readonly pid: number;
    readonly processStart: number;
    readonly app: string;
    readonly access: "observe" | "session" | "once" | "task";
  }>;
  readonly windowId?: string;
  readonly app?: string;
  readonly title?: string;
  readonly icon?: string;
  readonly image?: string;
  readonly point?: { readonly x: number; readonly y: number; readonly kind: string };
  readonly bounds?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  readonly receipt?: {
    readonly status: string;
    readonly completed: number;
    readonly total: number;
    readonly uncertain: boolean;
    readonly resumeId?: string;
  };
  readonly foreground: boolean;
};

export interface DesktopComputerBridge {
  listComputerHandoffWindows?(): Promise<ReadonlyArray<{ id: string; title: string }>>;
  previewComputerHandoffWindow?(
    id: string,
  ): Promise<{ dataUrl: string; width: number; height: number }>;
  getComputerUse?(): Promise<DesktopComputerUseState>;
  setComputerUseEnabled?(enabled: boolean): Promise<DesktopComputerUseState>;
  recheckComputerUse?(): Promise<DesktopComputerUseState>;
  openComputerUseSettings?(permission: DesktopComputerPermission): Promise<void>;
  restartForComputerUse?(): Promise<void>;
  resumeComputerUse?(): Promise<DesktopComputerUseState>;
  onComputerUse?(listener: (state: DesktopComputerUseState) => void): () => void;
  getComputerPanel?(threadId: string, preview: boolean): Promise<ComputerPanelSnapshot>;
  controlComputerPanel?(threadId: string, action: ComputerPanelAction): Promise<void>;
}
