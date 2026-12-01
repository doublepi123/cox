import * as Schema from "effect/Schema";

const ref = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(80));

export const DesktopBrowserLinkOperation = Schema.Union([
  Schema.Struct({ operation: Schema.Literal("status") }),
  Schema.Struct({ operation: Schema.Literal("inspect") }),
  Schema.Struct({ operation: Schema.Literal("click"), ref }),
  Schema.Struct({
    operation: Schema.Literal("fill"),
    ref,
    value: Schema.String.check(Schema.isMaxLength(2048)),
  }),
  Schema.Struct({ operation: Schema.Literal("upload"), ref }),
  Schema.Struct({
    operation: Schema.Literal("verify"),
    text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
    role: Schema.optional(Schema.Literals(["status", "alert", "heading", "listitem", "img"])),
    ref: Schema.optional(ref),
  }),
]);
export type DesktopBrowserLinkOperation = typeof DesktopBrowserLinkOperation.Type;

export const DesktopBrowserLinkAction = Schema.Struct({
  kind: Schema.Literal("browserLink"),
  operation: DesktopBrowserLinkOperation,
});

export type DesktopBrowserLinkSetup = {
  readonly endpoint: string;
  readonly pairingCode: string;
};

export type DesktopBrowserLinkStatus = {
  readonly paired: boolean;
  readonly origin: string | null;
};
