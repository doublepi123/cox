import * as Schema from "effect/Schema";

const WindowId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const FrameId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const DisplayId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const AppName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256));
const Query = Schema.String.check(Schema.isMaxLength(160));
const Title = Schema.String.check(Schema.isMaxLength(512));
const Role = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80));
const Label = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160));
const KeyName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));
const FileName = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255));
const TextContent = Schema.String.check(Schema.isMaxLength(16_384));
const ArtifactId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128));

const Coordinate = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(32768),
);
const Dimension = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(16_384));
const DurationMs = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(100_000));
const TimeoutMs = Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(30_000));
const Delivery = Schema.Literals(["foreground", "background"]);
const Button = Schema.Literals(["left", "right", "middle"]);

const WindowAction = Schema.Literals([
  "activate",
  "minimize",
  "maximize",
  "restore",
  "move",
  "resize",
  "close",
]);

const ClipboardSource = {
  text: Schema.optional(TextContent),
  html: Schema.optional(TextContent),
  artifactId: Schema.optional(ArtifactId),
};
const ClipboardSourceFilter = Schema.makeFilter(
  (value: {
    readonly text?: string | undefined;
    readonly html?: string | undefined;
    readonly artifactId?: string | undefined;
  }) => value.text !== undefined || value.html !== undefined || value.artifactId !== undefined,
);

export const DesktopNativeCommand = Schema.Union([
  Schema.Struct({
    op: Schema.Literals(["move", "drag", "hold_mouse"]),
    windowId: WindowId,
    x: Coordinate,
    y: Coordinate,
    frameId: FrameId,
    toX: Schema.optional(Coordinate),
    toY: Schema.optional(Coordinate),
    button: Schema.optional(Button),
    durationMs: Schema.optional(DurationMs),
    delivery: Schema.optional(Delivery),
  }).check(
    Schema.makeFilter((value) =>
      value.op === "drag"
        ? value.toX !== undefined && value.toY !== undefined
        : value.toX === undefined && value.toY === undefined,
    ),
  ),
  Schema.Struct({
    op: Schema.Literal("hold_keys"),
    windowId: WindowId,
    keys: Schema.Array(KeyName).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
    durationMs: DurationMs,
    delivery: Schema.optional(Delivery),
  }),
  Schema.Struct({
    op: Schema.Literal("menu"),
    delivery: Schema.optional(Delivery),
    windowId: WindowId,
    path: Schema.Array(Label).check(Schema.isMinLength(1), Schema.isMaxLength(32)),
  }),
  Schema.Struct({
    op: Schema.Literal("apps"),
    query: Schema.optional(Query),
  }),
  Schema.Struct({
    op: Schema.Literal("launch"),
    delivery: Schema.optional(Delivery),
    app: AppName,
  }),
  Schema.Struct({
    op: Schema.Literal("window"),
    delivery: Schema.optional(Delivery),
    windowId: WindowId,
    action: WindowAction,
    x: Schema.optional(Coordinate),
    y: Schema.optional(Coordinate),
    width: Schema.optional(Dimension),
    height: Schema.optional(Dimension),
  }).check(
    Schema.makeFilter((value) => {
      const hasPosition = value.x !== undefined || value.y !== undefined;
      const hasSize = value.width !== undefined || value.height !== undefined;
      if (value.action === "move")
        return value.x !== undefined && value.y !== undefined && !hasSize;
      if (value.action === "resize")
        return value.width !== undefined && value.height !== undefined && !hasPosition;
      return !hasPosition && !hasSize;
    }),
  ),
  Schema.Struct({ op: Schema.Literal("displays") }),
  Schema.Struct({ op: Schema.Literal("display_capture"), displayId: DisplayId }),
  Schema.Struct({ op: Schema.Literal("clipboard_read") }),
  Schema.Struct({
    op: Schema.Literal("clipboard_write"),
    ...ClipboardSource,
  }).check(ClipboardSourceFilter),
  Schema.Struct({
    op: Schema.Literal("paste"),
    delivery: Schema.optional(Delivery),
    windowId: WindowId,
    ...ClipboardSource,
  }).check(ClipboardSourceFilter),
  Schema.Struct({
    op: Schema.Literal("file_dialog"),
    delivery: Schema.optional(Delivery),
    windowId: WindowId,
    mode: Schema.Literals(["open", "save", "folder"]),
    name: Schema.optional(FileName),
  }),
  Schema.Struct({ op: Schema.Literal("inspect_delivery"), windowId: WindowId }),
  Schema.Struct({
    op: Schema.Literal("wait_window"),
    app: AppName,
    title: Schema.optional(Title),
    timeoutMs: TimeoutMs,
  }),
  Schema.Struct({
    op: Schema.Literal("wait_change"),
    windowId: WindowId,
    timeoutMs: TimeoutMs,
    role: Schema.optional(Role),
    title: Schema.optional(Title),
    value: Schema.optional(TextContent),
  }),
]);
export type DesktopNativeCommand = typeof DesktopNativeCommand.Type;

// Host actions that otherwise acquire foreground implicitly or launch a visible app.
// Check both ends so older peers cannot turn an omitted choice into activation.
export function lacksNativeForegroundChoice(command: DesktopNativeCommand): boolean {
  switch (command.op) {
    case "window":
    case "launch":
    case "paste":
    case "file_dialog":
    case "menu":
      return command.delivery !== "foreground";
    default:
      return false;
  }
}
