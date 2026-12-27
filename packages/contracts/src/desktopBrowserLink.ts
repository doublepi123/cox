import * as Schema from "effect/Schema";

const ref = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80));
const text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160));
const documentRef = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1024));
const artifactId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
);

export const DesktopBrowserLinkOperation = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("status") }),
  Schema.Struct({
    operation: Schema.Literal("inspect"),
    role: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80))),
    query: Schema.optional(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160))),
    offset: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(10000)),
    ),
    limit: Schema.optional(
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1), Schema.isLessThanOrEqualTo(500)),
    ),
  }),
  Schema.Struct({ operation: Schema.Literal("tabs") }),
  Schema.Struct({
    operation: Schema.Literal("switch"),
    tab: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80)),
  }),
  Schema.Struct({ operation: Schema.Literal("screenshot") }),
  Schema.Struct({
    operation: Schema.Literal("click"),
    ref,
  }),
  Schema.Struct({
    operation: Schema.Literal("fill"),
    ref,
    value: Schema.String.check(Schema.isMaxLength(2048)),
  }),
  Schema.Struct({
    operation: Schema.Literal("select"),
    ref,
    value: Schema.String.check(Schema.isMaxLength(2048)),
  }),
  Schema.Struct({
    operation: Schema.Literal("key"),
    ref,
    key: Schema.Literals(["Enter", "Escape", "ArrowUp", "ArrowDown", "Tab"]),
  }),
  Schema.Struct({ operation: Schema.Literal("hover"), ref }),
  Schema.Struct({
    operation: Schema.Literal("drag"),
    ref,
    to: ref,
  }),
  Schema.Struct({
    operation: Schema.Literal("scroll"),
    x: Schema.Number,
    y: Schema.Number,
    ref: Schema.optional(ref),
  }),
  Schema.Struct({
    operation: Schema.Literal("wait"),
    text,
    timeoutMs: Schema.Int.check(Schema.isGreaterThan(0), Schema.isLessThanOrEqualTo(30000)),
  }),
  Schema.Struct({ operation: Schema.Literal("download"), ref }),
  Schema.Struct({ operation: Schema.Literal("upload"), ref }),
  Schema.Struct({
    operation: Schema.Literal("upload_artifact"),
    ref,
    artifactId,
    document: documentRef,
    target: documentRef,
  }),
  Schema.Struct({
    operation: Schema.Literal("verify_artifact"),
    artifactId,
    document: documentRef,
    target: documentRef,
    text,
    ref: Schema.optional(ref),
  }),
  Schema.Struct({
    operation: Schema.Literal("verify"),
    text,
    role: Schema.optional(Schema.Literals(["status", "alert", "heading", "listitem", "img"])),
    ref: Schema.optional(ref),
  }),
]);
export type DesktopBrowserLinkOperation = typeof DesktopBrowserLinkOperation.Type;

export const DesktopBrowserLinkAction = Schema.Struct({
  kind: Schema.Literal("browserLink"),
  operation: DesktopBrowserLinkOperation,
  pngBase64: Schema.optional(
    Schema.String.check(Schema.isMaxLength(Math.ceil((8 * 1024 * 1024) / 3) * 4)),
  ),
});

export type DesktopBrowserLinkSetup = {
  readonly localPair?: boolean;
  readonly endpoint: string;
  readonly pairingCode: string;
};

export type DesktopBrowserLinkStatus = {
  readonly localPairPending?: boolean;
  readonly paired: boolean;
  readonly origin: string | null;
  readonly connected?: boolean;
};
