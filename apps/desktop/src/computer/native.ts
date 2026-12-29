import { lacksNativeForegroundChoice } from "@t3tools/contracts/nativeForegroundChoice";
import type {
  DesktopComputerError,
  DesktopComputerUseState,
  DesktopNativeCommand,
} from "@t3tools/contracts";
import { executeAppCommand } from "./applications.ts";
import { executeClipboard } from "./clipboard.ts";
import { asComputerRecord } from "./workflow.ts";

export interface NativeContext {
  threadId: string;
  pngBase64?: string | undefined;
  platform: NodeJS.Platform;
  guard(): void;
  verify(): Promise<void>;
  requireForeground(): Promise<void>;
  rpc(method: string, params: Record<string, unknown>): Promise<unknown>;
  state(): DesktopComputerUseState;
  windows(): Promise<unknown[]>;
}

type Failure = {
  code: DesktopComputerError["code"];
  message: string;
  recovery?: string;
};

type Delivery = "background" | "foreground";
type Button = "left" | "right" | "middle";
type GestureCommand = Extract<DesktopNativeCommand, { op: "move" | "drag" | "hold_mouse" }>;

const CONTROL = /[\u0000-\u001f\u007f]/u;
const MAX_COORDINATE = 32_768;
const MAX_DURATION_MS = 100_000;
const MAX_WAIT_MS = 30_000;
const POLL_MS = 100;
const MAX_QUERY_NODES = 60;
const BUTTONS: Record<Button, true> = { left: true, right: true, middle: true };

function fail(code: Failure["code"], message: string, recovery?: string): never {
  throw recovery === undefined ? { code, message } : { code, message, recovery };
}

function validateWindowId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || CONTROL.test(value))
    fail(
      "invalid",
      "A valid windowId is required.",
      "Use native apps or the window list to select an exact window.",
    );
  const lower = value.toLowerCase();
  if (lower === "desktop" || lower.startsWith("display:"))
    fail(
      "invalid",
      "Native commands target a window, never the desktop or a display.",
      "Select an exact window id from the window list.",
    );
  return value;
}

function validateFrameId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || CONTROL.test(value))
    fail(
      "invalid",
      "A fresh frameId from a window screenshot is required.",
      "Capture the target window again and use its frame id.",
    );
  return value;
}

function readCoordinate(value: unknown, field: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_COORDINATE
  )
    fail(
      "invalid",
      `The gesture ${field} is outside the supported window-pixel range.`,
      "Use integer pixel coordinates from the target window's latest frame.",
    );
  return value;
}

function readDurationMs(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_DURATION_MS
  )
    fail(
      "invalid",
      "The hold duration must be between 1 and 100000 milliseconds.",
      "Choose a short bounded hold duration.",
    );
  return value;
}

function readTimeoutMs(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_WAIT_MS
  )
    fail(
      "invalid",
      "The wait timeout must be between 1 and 30000 milliseconds.",
      "Use a bounded wait timeout.",
    );
  return value;
}

function readDelivery(value: unknown): Delivery {
  if (value === undefined) return "background";
  if (value === "background" || value === "foreground") return value;
  fail("invalid", "The input delivery must be background or foreground.");
}

function readButton(value: unknown): Button | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string" && BUTTONS[value as Button] === true) return value as Button;
  fail("invalid", "The mouse button must be left, right, or middle.");
}

function readKeys(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8)
    fail("invalid", "Provide one to eight key names to hold.");
  const keys: string[] = [];
  for (const key of value) {
    if (typeof key !== "string" || key.length === 0 || key.length > 64 || CONTROL.test(key))
      fail("invalid", "A held key name is invalid.");
    keys.push(key);
  }
  return keys;
}

function readMenuPath(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32)
    fail("invalid", "A menu path must contain one to 32 labels.");
  const path: string[] = [];
  for (const label of value) {
    if (
      typeof label !== "string" ||
      label.trim().length === 0 ||
      label.length > 160 ||
      label.includes("\0") ||
      CONTROL.test(label)
    )
      fail("invalid", "A menu label is empty or invalid.");
    path.push(label);
  }
  return path;
}

function readAppName(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 256 ||
    CONTROL.test(value)
  )
    fail("invalid", "A valid application name is required.");
  return value;
}

function readOptionalText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max || CONTROL.test(value))
    fail("invalid", `The ${field} filter is invalid.`);
  return value;
}

function validateDisplayId(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > 256 ||
    CONTROL.test(value)
  )
    fail(
      "invalid",
      "A valid displayId is required.",
      "Run native displays and use one of the returned display ids.",
    );
  return value;
}

function hasExplicitBackgroundDenial(capabilities: Record<string, unknown>): string | undefined {
  if (capabilities.input === false) return "Input control is unavailable on this backend.";
  if (capabilities.screenLocked === true) return "The screen is locked.";
  if (capabilities.inputPermission === "denied" || capabilities.inputPermission === "unavailable")
    return "Input permission is not granted.";
  if (Array.isArray(capabilities.deliveryModes)) {
    const modes = capabilities.deliveryModes.filter(
      (mode): mode is string => typeof mode === "string",
    );
    if (!modes.includes("background")) return "This backend does not support background delivery.";
  }
  const windowInput = asComputerRecord(capabilities.windowInput);
  if (windowInput) {
    if (windowInput.available !== true) {
      const reason = typeof windowInput.reason === "string" ? windowInput.reason : undefined;
      return reason
        ? `Window-addressed background input is unavailable (${reason}).`
        : "Window-addressed background input is unavailable.";
    }
    return undefined;
  }
  if (capabilities.backgroundWindowInput === false)
    return "This backend does not support background window input.";
  return undefined;
}

async function requireProvenBackground(
  ctx: NativeContext,
  capabilities?: Record<string, unknown>,
): Promise<void> {
  const raw = capabilities ?? (await ctx.rpc("capabilities", {}));
  const current = asComputerRecord(raw);
  if (!current) return;
  const denial = hasExplicitBackgroundDenial(current);
  if (denial)
    fail(
      "background-unavailable",
      denial,
      "Use a safe background accessibility action or stop. Do not switch to foreground automatically.",
    );
}

async function requireForegroundGrant(ctx: NativeContext): Promise<void> {
  ctx.guard();
  await ctx.requireForeground();
  ctx.guard();
  await ctx.verify();
  ctx.guard();
}

async function prepareWindowWrite(ctx: NativeContext, delivery: Delivery): Promise<void> {
  ctx.guard();
  if (delivery === "foreground") {
    await requireForegroundGrant(ctx);
    return;
  }
  await requireProvenBackground(ctx);
  ctx.guard();
  await ctx.verify();
  ctx.guard();
}

async function finishSideEffect(ctx: NativeContext): Promise<void> {
  ctx.guard();
  await ctx.verify();
  ctx.guard();
}

async function windowInput(
  ctx: NativeContext,
  delivery: Delivery,
  method: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  await prepareWindowWrite(ctx, delivery);
  const result = await ctx.rpc(method, params);
  await finishSideEffect(ctx);
  return result;
}

function gestureParams(
  command: GestureCommand,
  windowId: string,
  frameId: string,
  delivery: Delivery,
): { method: string; params: Record<string, unknown> } {
  const x = readCoordinate(command.x, "x");
  const y = readCoordinate(command.y, "y");
  const button = readButton(command.button);
  if (command.durationMs !== undefined) readDurationMs(command.durationMs);
  if (command.op === "move") {
    if (command.toX !== undefined || command.toY !== undefined)
      fail("invalid", "A move gesture must not include drag end coordinates.");
    return {
      method: "moveMouse",
      params: {
        target: windowId,
        x,
        y,
        frameId,
        opts: { deliveryMode: delivery },
      },
    };
  }
  if (command.op === "drag") {
    if (command.toX === undefined || command.toY === undefined)
      fail(
        "invalid",
        "A drag gesture requires both toX and toY end coordinates.",
        "Provide the drag end point in the same window frame.",
      );
    const toX = readCoordinate(command.toX, "toX");
    const toY = readCoordinate(command.toY, "toY");
    return {
      method: "drag",
      params: {
        target: windowId,
        path: [
          { x, y },
          { x: toX, y: toY },
        ],
        frameId,
        opts: {
          deliveryMode: delivery,
          ...(button === undefined ? {} : { button }),
        },
      },
    };
  }
  if (command.toX !== undefined || command.toY !== undefined)
    fail("invalid", "A mouse hold must not include drag end coordinates.");
  const durationMs = readDurationMs(command.durationMs);
  return {
    method: "holdMouse",
    params: {
      target: windowId,
      x,
      y,
      duration: durationMs / 1_000,
      frameId,
      ...(button === undefined ? {} : { button }),
      opts: { deliveryMode: delivery },
    },
  };
}

async function executeGesture(command: GestureCommand, ctx: NativeContext): Promise<unknown> {
  const windowId = validateWindowId(command.windowId);
  const frameId = validateFrameId(command.frameId);
  const delivery = readDelivery(command.delivery);
  const { method, params } = gestureParams(command, windowId, frameId, delivery);
  return windowInput(ctx, delivery, method, params);
}

async function executeHoldKeys(
  command: Extract<DesktopNativeCommand, { op: "hold_keys" }>,
  ctx: NativeContext,
): Promise<unknown> {
  const windowId = validateWindowId(command.windowId);
  const keys = readKeys(command.keys);
  const durationMs = readDurationMs(command.durationMs);
  const delivery = readDelivery(command.delivery);
  return windowInput(ctx, delivery, "holdKeys", {
    target: windowId,
    keys,
    duration: durationMs / 1_000,
    opts: { deliveryMode: delivery },
  });
}

async function executeMenu(
  command: Extract<DesktopNativeCommand, { op: "menu" }>,
  ctx: NativeContext,
): Promise<unknown> {
  const windowId = validateWindowId(command.windowId);
  const path = readMenuPath(command.path);
  await prepareWindowWrite(ctx, "foreground");
  const result = await ctx.rpc("menus.select", {
    windowId,
    path,
    deliveryMode: "foreground",
  });
  await finishSideEffect(ctx);
  return result;
}

async function executeDisplays(ctx: NativeContext): Promise<unknown> {
  ctx.guard();
  const result = await ctx.rpc("displays", {});
  ctx.guard();
  return result;
}

async function executeDisplayCapture(
  command: Extract<DesktopNativeCommand, { op: "display_capture" }>,
  ctx: NativeContext,
): Promise<unknown> {
  const displayId = validateDisplayId(command.displayId);
  ctx.guard();
  await ctx.verify();
  ctx.guard();
  const result = await ctx.rpc("capture", { target: `display:${displayId}` });
  await finishSideEffect(ctx);
  return result;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function matchesWindow(
  value: Record<string, unknown>,
  app: string,
  title: string | undefined,
): boolean {
  if (typeof value.id !== "string" || value.id.length === 0) return false;
  const appLower = app.toLowerCase();
  const candidates = [value.app, value.bundleId, value.bundleName].filter(
    (entry): entry is string => typeof entry === "string",
  );
  if (!candidates.some((entry) => entry.toLowerCase() === appLower)) return false;
  if (title === undefined) return true;
  if (typeof value.title !== "string") return false;
  return value.title.toLowerCase().includes(title.toLowerCase());
}

async function executeWaitWindow(
  command: Extract<DesktopNativeCommand, { op: "wait_window" }>,
  ctx: NativeContext,
): Promise<unknown> {
  const app = readAppName(command.app);
  const title = readOptionalText(command.title, "title", 512);
  const timeoutMs = readTimeoutMs(command.timeoutMs);
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    ctx.guard();
    const windows = await ctx.windows();
    ctx.guard();
    if (!Array.isArray(windows))
      fail(
        "unavailable",
        "The desktop window list is unavailable.",
        "Re-read computer status before retrying.",
      );
    const found = windows
      .map(asComputerRecord)
      .find(
        (entry): entry is Record<string, unknown> =>
          entry !== undefined && matchesWindow(entry, app, title),
      );
    if (found) {
      await ctx.verify();
      ctx.guard();
      return { window: found };
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0)
      fail(
        "timeout",
        `No matching ${app} window appeared within ${timeoutMs} milliseconds.`,
        "Inspect the current windows before retrying.",
      );
    await delay(Math.min(POLL_MS, remaining));
  }
}

function normalizedRole(value: unknown): string {
  return typeof value === "string"
    ? value.toLowerCase().replace(/^ax/, "").replace(/[ _-]/g, "")
    : "";
}

function matchesUiNode(
  node: Record<string, unknown>,
  role: string | undefined,
  title: string | undefined,
  value: string | undefined,
): boolean {
  if (node.secure === true || node.password === true) return false;
  const roles = [node.role, node.nativeRole].map(normalizedRole).filter(Boolean);
  if (role !== undefined && !roles.some((entry) => entry.includes(normalizedRole(role))))
    return false;
  if (title !== undefined) {
    const labels = [node.title, node.description].filter(
      (entry): entry is string => typeof entry === "string",
    );
    if (!labels.some((entry) => entry.toLowerCase().includes(title.toLowerCase()))) return false;
  }
  if (value !== undefined) {
    if (typeof node.value !== "string" || !node.value.toLowerCase().includes(value.toLowerCase()))
      return false;
  }
  return true;
}

function semanticNodeSignature(nodes: readonly Record<string, unknown>[]): string {
  return JSON.stringify(
    nodes.map((node) => ({
      role: node.role,
      nativeRole: node.nativeRole,
      title: node.title,
      description: node.description,
      value: node.secure === true ? null : node.value,
      enabled: node.enabled,
      focused: node.focused,
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
      secure: node.secure,
    })),
  );
}

async function queryWindowNodes(
  ctx: NativeContext,
  windowId: string,
  query: Record<string, unknown>,
): Promise<Record<string, unknown>[]> {
  ctx.guard();
  const result = await ctx.rpc("ax.query", { target: windowId, query });
  ctx.guard();
  if (!Array.isArray(result))
    fail(
      "ax-action-failed",
      "The window accessibility query did not return nodes.",
      "Inspect the window again before retrying.",
    );
  return result
    .map(asComputerRecord)
    .filter((entry): entry is Record<string, unknown> => entry !== undefined);
}

async function executeWaitChange(
  command: Extract<DesktopNativeCommand, { op: "wait_change" }>,
  ctx: NativeContext,
): Promise<unknown> {
  const windowId = validateWindowId(command.windowId);
  const timeoutMs = readTimeoutMs(command.timeoutMs);
  const role = readOptionalText(command.role, "role", 80);
  const title = readOptionalText(command.title, "title", 512);
  const value = readOptionalText(command.value, "value", 16_384);
  const query: Record<string, unknown> = { limit: MAX_QUERY_NODES };
  if (role !== undefined) query.role = role;
  if (title !== undefined) query.title = title;
  if (value !== undefined) query.value = value;
  const filtered = role !== undefined || title !== undefined || value !== undefined;
  const deadline = performance.now() + timeoutMs;
  let baseline: string | undefined;
  for (;;) {
    const nodes = await queryWindowNodes(ctx, windowId, query);
    const matching = filtered
      ? nodes.filter((node) => matchesUiNode(node, role, title, value))
      : nodes;
    if (filtered && value !== undefined) {
      if (matching.length > 0) {
        await ctx.verify();
        ctx.guard();
        return { windowId, nodes: matching };
      }
    } else {
      const signature = semanticNodeSignature(matching);
      if (baseline === undefined) baseline = signature;
      else if (signature !== baseline) {
        await ctx.verify();
        ctx.guard();
        return { windowId, nodes: matching };
      }
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0)
      fail(
        "timeout",
        `The window UI did not change within ${timeoutMs} milliseconds.`,
        "Inspect the current window before retrying.",
      );
    await delay(Math.min(POLL_MS, remaining));
  }
}

function deliveryAvailability(
  capabilities: Record<string, unknown>,
  state: DesktopComputerUseState,
): {
  background: boolean;
  foreground: boolean;
  backgroundReason?: string;
  foregroundReason?: string;
} {
  const ready = state.supported && state.enabled && state.ready && !state.stopped;
  const modes = Array.isArray(capabilities.deliveryModes)
    ? capabilities.deliveryModes.filter((mode): mode is string => typeof mode === "string")
    : [];
  const inputReady =
    ready &&
    capabilities.input === true &&
    capabilities.screenLocked !== true &&
    capabilities.inputPermission !== "denied" &&
    capabilities.inputPermission !== "unavailable";
  const denial = hasExplicitBackgroundDenial(capabilities);
  const background = inputReady && modes.includes("background") && denial === undefined;
  const foreground = inputReady && modes.includes("foreground");
  const backgroundReason = background
    ? undefined
    : (denial ?? "Background window delivery is not available for this target.");
  const foregroundReason = foreground
    ? undefined
    : "Foreground delivery is not available for this target.";
  return {
    background,
    foreground,
    ...(backgroundReason === undefined ? {} : { backgroundReason }),
    ...(foregroundReason === undefined ? {} : { foregroundReason }),
  };
}

async function executeInspectDelivery(
  command: Extract<DesktopNativeCommand, { op: "inspect_delivery" }>,
  ctx: NativeContext,
): Promise<unknown> {
  const windowId = validateWindowId(command.windowId);
  ctx.guard();
  const rawCapabilities = await ctx.rpc("capabilities", {});
  ctx.guard();
  const capabilities = asComputerRecord(rawCapabilities);
  if (!capabilities)
    fail(
      "unavailable",
      "The engine did not report delivery capabilities.",
      "Re-check computer control before retrying.",
    );
  const windows = await ctx.windows();
  ctx.guard();
  if (!Array.isArray(windows))
    fail(
      "unavailable",
      "The desktop window list is unavailable.",
      "Re-read computer status before retrying.",
    );
  const matches = windows
    .map(asComputerRecord)
    .filter((entry): entry is Record<string, unknown> => entry?.id === windowId);
  const window = matches.length === 1 ? matches[0] : undefined;
  if (!window)
    fail(
      "not-found",
      `Window "${windowId}" was not found.`,
      "Use native apps or the window list to select a current window.",
    );
  const state = ctx.state();
  const availability = deliveryAvailability(capabilities, state);
  ctx.guard();
  return {
    platform: ctx.platform,
    windowId,
    window,
    focused: window.focused === true,
    capabilities,
    delivery: availability,
  };
}

export async function executeNative(
  command: DesktopNativeCommand,
  ctx: NativeContext,
): Promise<unknown> {
  ctx.guard();
  if (lacksNativeForegroundChoice(command))
    fail(
      "background-unavailable",
      command.op === "file_dialog"
        ? "Opening a file picker requires foreground control. No dialog opened. Let the user choose the file or folder, or ask once for foreground on this window."
        : "This command can take focus. Nothing was sent.",
      "Use a safe background alternative or stop unless the user explicitly chose foreground for this operation.",
    );
  switch (command.op) {
    case "move":
    case "drag":
    case "hold_mouse":
      return executeGesture(command, ctx);
    case "hold_keys":
      return executeHoldKeys(command, ctx);
    case "menu":
      return executeMenu(command, ctx);
    case "displays":
      return executeDisplays(ctx);
    case "display_capture":
      return executeDisplayCapture(command, ctx);
    case "wait_window":
      return executeWaitWindow(command, ctx);
    case "wait_change":
      return executeWaitChange(command, ctx);
    case "inspect_delivery":
      return executeInspectDelivery(command, ctx);
    case "apps":
    case "launch":
    case "window":
    case "file_dialog":
      return executeAppCommand(command, ctx);
    case "clipboard_read":
    case "clipboard_write":
    case "paste":
      return executeClipboard(command, ctx);
    default: {
      const unknown: never = command;
      fail("invalid", `Unsupported native command: ${String(unknown)}.`);
    }
  }
}
