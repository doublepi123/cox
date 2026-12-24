import type { DesktopNativeCommand } from "@t3tools/contracts";
import type { NativeContext } from "./native.ts";
import { asComputerRecord } from "./workflow.ts";
import {
  discoverMacApplications,
  launchMacApplication,
  pickMacFile,
  runMacWindowAction,
} from "./macApplications.ts";
import {
  discoverWindowsApplications,
  launchWindowsApplication,
  pickWindowsFile,
  runWindowsWindowAction,
} from "./windowsApplications.ts";

export type AppCommandErrorCode =
  | "invalid"
  | "not-found"
  | "unsupported"
  | "unavailable"
  | "permission"
  | "declined"
  | "cancelled"
  | "control-required"
  | "timeout"
  | "failed";

export class AppCommandError extends Error {
  readonly code: AppCommandErrorCode;
  readonly recovery?: string;

  constructor(code: AppCommandErrorCode, message: string, recovery?: string) {
    super(message);
    this.name = "AppCommandError";
    this.code = code;
    if (recovery !== undefined) this.recovery = recovery;
  }
}

export type DiscoveredApplication = {
  id: string;
  name: string;
  path: string;
};

export type WindowActionName =
  | "activate"
  | "minimize"
  | "maximize"
  | "restore"
  | "move"
  | "resize"
  | "close";

export type WindowActionRequest = {
  action: Exclude<WindowActionName, "activate">;
  windowId: string;
  pid: number;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  targetX: number;
  targetY: number;
  targetWidth: number;
  targetHeight: number;
};

export type FileDialogMode = "open" | "save" | "folder";

export type FilePickerRequest = {
  mode: FileDialogMode;
  name: string | undefined;
  windowId: string;
  pid: number;
};

export type ProcessRunOptions = {
  timeout: number;
  env: NodeJS.ProcessEnv;
  windowsHide?: boolean;
};

export type ProcessFailure = {
  code?: string;
  message: string;
};

export type ProcessResult = {
  stdout: string;
  stderr: string;
  error: ProcessFailure | null;
};

export type ProcessRunner = (
  file: string,
  args: readonly string[],
  options: ProcessRunOptions,
) => Promise<ProcessResult>;

export type AppCommandOptions = {
  runner?: ProcessRunner;
  now?: () => number;
  delay?: (ms: number) => Promise<void>;
};

type Timing = {
  now: () => number;
  delay: (ms: number) => Promise<void>;
};

type WindowIdentity = {
  windowNumber: string | null;
  pid: number | null;
  processStart: number | null;
};

type TargetWindow = {
  id: string;
  app: string;
  title: string;
  pid: number;
  x: number;
  y: number;
  width: number;
  height: number;
  focused: boolean;
  identity: WindowIdentity | null;
};

const CONTROL = /[\u0000-\u001f\u007f]/u;
const WINDOW_ACTIONS: readonly string[] = [
  "activate",
  "minimize",
  "maximize",
  "restore",
  "move",
  "resize",
  "close",
];
const DIALOG_MODES: readonly string[] = ["open", "save", "folder"];
const LAUNCH_WAIT_MS = 10_000;
const FOCUS_WAIT_MS = 1_000;
const POLL_MS = 100;

function fail(code: AppCommandErrorCode, message: string, recovery?: string): never {
  throw new AppCommandError(code, message, recovery);
}

function validPid(value: unknown): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
  );
}

function readIdentity(value: unknown): WindowIdentity | null {
  const record = asComputerRecord(value);
  if (!record) return null;
  const windowNumber =
    typeof record.windowNumber === "string" && record.windowNumber ? record.windowNumber : null;
  const pid = validPid(record.pid) ? record.pid : null;
  const processStart =
    typeof record.processStart === "number" &&
    Number.isFinite(record.processStart) &&
    record.processStart > 0
      ? record.processStart
      : null;
  if (windowNumber === null && pid === null && processStart === null) return null;
  return { windowNumber, pid, processStart };
}

function readTargetWindow(value: unknown): TargetWindow | null {
  const record = asComputerRecord(value);
  if (!record) return null;
  if (typeof record.id !== "string" || record.id.length === 0 || record.id.length > 512)
    return null;
  const pid = record.pid;
  if (!validPid(pid)) return null;
  const x = typeof record.x === "number" && Number.isFinite(record.x) ? record.x : NaN;
  const y = typeof record.y === "number" && Number.isFinite(record.y) ? record.y : NaN;
  const width =
    typeof record.width === "number" && Number.isFinite(record.width) ? record.width : NaN;
  const height =
    typeof record.height === "number" && Number.isFinite(record.height) ? record.height : NaN;
  if (![x, y, width, height].every(Number.isFinite)) return null;
  const identity = readIdentity(record.identity);
  if (identity?.pid !== null && identity?.pid !== undefined && identity.pid !== pid) return null;
  return {
    id: record.id,
    app: typeof record.app === "string" ? record.app : "",
    title: typeof record.title === "string" ? record.title : "",
    pid,
    x,
    y,
    width,
    height,
    focused: record.focused === true,
    identity,
  };
}

function sameIdentity(a: WindowIdentity | null, b: WindowIdentity | null): boolean {
  if (a === null || b === null) return a === b;
  return a.windowNumber === b.windowNumber && a.pid === b.pid && a.processStart === b.processStart;
}

function sameWindow(a: TargetWindow, b: TargetWindow): boolean {
  return (
    a.id === b.id && a.pid === b.pid && a.app === b.app && sameIdentity(a.identity, b.identity)
  );
}

function verifiedWindowIdentity(window: TargetWindow): boolean {
  const identity = window.identity;
  return (
    identity !== null &&
    (identity.windowNumber === null || identity.windowNumber === window.id) &&
    identity.pid === window.pid &&
    identity.processStart !== null
  );
}

async function resolveAlreadyFocusedWindow(
  ctx: NativeContext,
  target: TargetWindow,
): Promise<TargetWindow | null> {
  ctx.guard();
  const raw = await ctx.windows();
  ctx.guard();
  if (!Array.isArray(raw))
    fail(
      "unavailable",
      "The desktop window list is unavailable.",
      "Re-read computer status before retrying.",
    );
  let targetMatches = 0;
  let candidate: TargetWindow | null = null;
  let focusedRecords = 0;
  let focused: TargetWindow | null = null;
  for (const entry of raw) {
    const record = asComputerRecord(entry);
    if (!record) continue;
    if (record.id === target.id) {
      targetMatches += 1;
      candidate = readTargetWindow(record);
    }
    if (record.focused !== true) continue;
    focusedRecords += 1;
    focused = readTargetWindow(record);
  }
  if (targetMatches !== 1)
    fail(
      targetMatches > 1 ? "invalid" : "not-found",
      targetMatches > 1
        ? `The window list reported more than one "${target.id}" entry.`
        : "The target window changed after foreground approval.",
      "Refresh the window list and approve the exact current window again.",
    );
  if (!candidate || !sameWindow(candidate, target))
    fail(
      "not-found",
      "The target window changed after foreground approval.",
      "Refresh the window list and approve the exact current window again.",
    );
  if (!verifiedWindowIdentity(candidate)) return null;
  if (focusedRecords !== 1 || !focused) return null;
  if (!sameWindow(focused, target) || !verifiedWindowIdentity(focused)) return null;
  return focused;
}

function validateWindowId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || CONTROL.test(value))
    fail(
      "invalid",
      "A valid windowId is required.",
      "Use native apps or the window list to pick an exact window.",
    );
  return value;
}

function validateAppQuery(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > 160 || CONTROL.test(value))
    fail(
      "invalid",
      "The application query is invalid.",
      "Use a short plain-text application name or identifier.",
    );
  return value.trim() || undefined;
}

function validateApp(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256 || CONTROL.test(value))
    fail("invalid", "A valid installed application name, identifier, or path is required.");
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value)
    fail("invalid", "The application reference must not have leading or trailing whitespace.");
  return value;
}

function validateDialogName(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0 || value.length > 255 || CONTROL.test(value))
    fail("invalid", "The file dialog name is invalid.");
  if (/[\\/:]/u.test(value) || value === "." || value === "..")
    fail("invalid", "The file dialog name must be a single file name, not a path.");
  return value;
}

function readCoordinate(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    fail("invalid", `The window ${field} is outside the supported range.`);
  return Math.round(value);
}

function validateWindowCommand(command: {
  windowId: string;
  action: WindowActionName;
  x?: number | undefined;
  y?: number | undefined;
  width?: number | undefined;
  height?: number | undefined;
}): {
  windowId: string;
  action: WindowActionName;
  x: number | undefined;
  y: number | undefined;
  width: number | undefined;
  height: number | undefined;
} {
  const windowId = validateWindowId(command.windowId);
  if (typeof command.action !== "string" || !WINDOW_ACTIONS.includes(command.action))
    fail("invalid", "The window action is not supported.");
  const x = readCoordinate(command.x, "x", 0, 32_768);
  const y = readCoordinate(command.y, "y", 0, 32_768);
  const width = readCoordinate(command.width, "width", 1, 16_384);
  const height = readCoordinate(command.height, "height", 1, 16_384);
  if (command.action === "move" && (x === undefined || y === undefined))
    fail("invalid", "Moving a window requires both x and y.");
  if (command.action === "resize" && (width === undefined || height === undefined))
    fail("invalid", "Resizing a window requires both width and height.");
  return { windowId, action: command.action, x, y, width, height };
}

function requireDesktopPlatform(ctx: NativeContext): "darwin" | "win32" {
  if (ctx.platform !== "darwin" && ctx.platform !== "win32")
    fail(
      "unsupported",
      "Native application commands are only supported on macOS and Windows.",
      "Use the standard desktop computer tools on this platform.",
    );
  return ctx.platform;
}

function platformFailure(error: unknown, fallback: string): AppCommandError {
  if (error instanceof AppCommandError) return error;
  const record = asComputerRecord(error);
  const code = record && typeof record.code === "string" ? record.code : undefined;
  const rawMessage = error instanceof Error ? error.message : record?.message;
  const message =
    typeof rawMessage === "string" && rawMessage.trim()
      ? rawMessage.trim().slice(0, 400)
      : fallback;
  if (code === "timeout" || code === "ETIMEDOUT")
    return new AppCommandError(
      "timeout",
      message,
      "Inspect the desktop before retrying; never repeat the action blindly.",
    );
  if (code === "not-found")
    return new AppCommandError(
      "not-found",
      message,
      "Refresh the application or window list before retrying.",
    );
  if (code === "cancelled") return new AppCommandError("cancelled", message);
  if (code === "unsupported") return new AppCommandError("unsupported", message);
  return new AppCommandError("failed", message, "Inspect the desktop before retrying.");
}

async function discoverApplications(
  platform: "darwin" | "win32",
  runner: ProcessRunner | undefined,
): Promise<DiscoveredApplication[]> {
  try {
    return platform === "darwin"
      ? await discoverMacApplications(runner)
      : await discoverWindowsApplications(runner);
  } catch (error) {
    throw platformFailure(error, "The installed applications could not be read.");
  }
}

function matchApplication(
  apps: readonly DiscoveredApplication[],
  reference: string,
): DiscoveredApplication {
  const exact = apps.filter((app) => app.id === reference || app.path === reference);
  if (exact.length === 1) return exact[0]!;
  const lower = reference.toLowerCase();
  const byName = apps.filter((app) => app.name.toLowerCase() === lower);
  if (byName.length === 1) return byName[0]!;
  const byId = apps.filter((app) => app.id.toLowerCase() === lower);
  if (byId.length === 1) return byId[0]!;
  if (exact.length > 1 || byName.length > 1 || byId.length > 1)
    fail(
      "invalid",
      `"${reference}" matches more than one installed application.`,
      "Pass the exact application identifier or path reported by native apps.",
    );
  fail(
    "not-found",
    `Installed application "${reference}" was not found.`,
    "Run native apps first and use an exact discovered application identifier, name, or path.",
  );
}

async function resolveWindow(ctx: NativeContext, windowId: string): Promise<TargetWindow> {
  const raw = await ctx.windows();
  if (!Array.isArray(raw))
    fail(
      "unavailable",
      "The desktop window list is unavailable.",
      "Re-read computer status before retrying.",
    );
  let found = false;
  for (const entry of raw) {
    const record = asComputerRecord(entry);
    if (!record || record.id !== windowId) continue;
    const window = readTargetWindow(record);
    found = true;
    if (window) return window;
  }
  if (found)
    fail(
      "invalid",
      `Window "${windowId}" has no verified process identity.`,
      "Refresh the window list and choose an exact live window.",
    );
  fail(
    "not-found",
    `Window "${windowId}" was not found.`,
    "Use native apps or the window list to pick a current window id.",
  );
}

async function requireFocusedOwner(
  ctx: NativeContext,
  target: TargetWindow,
): Promise<TargetWindow> {
  const raw = await ctx.windows();
  if (!Array.isArray(raw))
    fail(
      "unavailable",
      "The desktop window list is unavailable.",
      "Re-read computer status before retrying.",
    );
  const focused: TargetWindow[] = [];
  for (const entry of raw) {
    const record = asComputerRecord(entry);
    if (!record || record.focused !== true) continue;
    const window = readTargetWindow(record);
    if (window) focused.push(window);
  }
  const owner = focused[0];
  if (
    focused.length !== 1 ||
    !owner ||
    owner.id !== target.id ||
    owner.pid !== target.pid ||
    !sameWindow(owner, target)
  )
    fail(
      "control-required",
      "The approved window is not the current foreground window.",
      "Ask the user to keep that exact window in front and re-approve foreground control.",
    );
  return owner;
}

function delay(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, ms);
  return promise;
}

function resolveTiming(options: AppCommandOptions): Timing {
  return {
    now: options.now ?? (() => performance.now()),
    delay: options.delay ?? delay,
  };
}

async function waitForFocusedWindow(
  ctx: NativeContext,
  target: TargetWindow,
  timing: Timing,
): Promise<TargetWindow> {
  const deadline = timing.now() + FOCUS_WAIT_MS;
  for (;;) {
    ctx.guard();
    const raw = await ctx.windows();
    if (!Array.isArray(raw))
      fail(
        "unavailable",
        "The desktop window list is unavailable.",
        "Re-read computer status before retrying.",
      );
    let targetFound = false;
    const focused: TargetWindow[] = [];
    for (const entry of raw) {
      const record = asComputerRecord(entry);
      if (!record) continue;
      const window = readTargetWindow(record);
      if (!window) continue;
      if (window.id === target.id) targetFound = true;
      if (window.focused) focused.push(window);
    }
    const owner = focused[0];
    if (
      targetFound &&
      focused.length === 1 &&
      owner &&
      owner.id === target.id &&
      owner.pid === target.pid &&
      sameWindow(owner, target)
    )
      return owner;
    if (!targetFound)
      fail(
        "not-found",
        "The target window closed while it was being activated.",
        "Refresh the window list.",
      );
    if (timing.now() >= deadline)
      fail(
        "failed",
        focused.length > 1
          ? "Foreground ownership is ambiguous after activation."
          : "The target window did not take focus after activation.",
        "Do not continue against whichever window is frontmost; ask the user to focus it.",
      );
    await timing.delay(POLL_MS);
  }
}

async function waitForLaunchedWindow(
  ctx: NativeContext,
  app: DiscoveredApplication,
  launchedPid: number | undefined,
  timing: Timing,
): Promise<TargetWindow> {
  const deadline = timing.now() + LAUNCH_WAIT_MS;
  for (;;) {
    ctx.guard();
    const raw = await ctx.windows();
    if (!Array.isArray(raw))
      fail(
        "unavailable",
        "The desktop window list is unavailable.",
        "Re-read computer status before retrying.",
      );
    const name = app.name.toLowerCase();
    for (const entry of raw) {
      const window = readTargetWindow(entry);
      if (!window) continue;
      const matches =
        launchedPid === undefined ? window.app.toLowerCase() === name : window.pid === launchedPid;
      if (matches) return window;
    }
    if (timing.now() >= deadline)
      fail(
        "timeout",
        `Application "${app.name}" did not show a window within ${LAUNCH_WAIT_MS / 1000} seconds.`,
        "Check the desktop and running windows before retrying.",
      );
    await timing.delay(POLL_MS);
  }
}

async function executeApps(
  command: Extract<DesktopNativeCommand, { op: "apps" }>,
  ctx: NativeContext,
  options: AppCommandOptions,
): Promise<unknown> {
  const query = validateAppQuery(command.query)?.toLowerCase();
  const platform = requireDesktopPlatform(ctx);
  ctx.guard();
  const installed = await discoverApplications(platform, options.runner);
  ctx.guard();
  const rawWindows = await ctx.windows();
  ctx.guard();
  if (!Array.isArray(rawWindows))
    fail(
      "unavailable",
      "The desktop window list is unavailable.",
      "Re-read computer status before retrying.",
    );
  const windows = rawWindows
    .map((entry) => readTargetWindow(entry))
    .filter((entry): entry is TargetWindow => entry !== null);
  const filtered = installed
    .filter(
      (app) =>
        !query ||
        app.name.toLowerCase().includes(query) ||
        app.id.toLowerCase().includes(query) ||
        app.path.toLowerCase().includes(query),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
    .slice(0, 100);
  const apps = filtered.map((app) => {
    const pids = new Set<number>();
    for (const window of windows)
      if (window.app.toLowerCase() === app.name.toLowerCase()) pids.add(window.pid);
    return { ...app, running: pids.size > 0, pids: [...pids].sort((a, b) => a - b) };
  });
  return { apps, windows };
}

async function executeLaunch(
  command: Extract<DesktopNativeCommand, { op: "launch" }>,
  ctx: NativeContext,
  options: AppCommandOptions,
): Promise<unknown> {
  const reference = validateApp(command.app);
  const platform = requireDesktopPlatform(ctx);
  ctx.guard();
  const installed = await discoverApplications(platform, options.runner);
  ctx.guard();
  const target = matchApplication(installed, reference);
  const approved = await ctx.confirm(`Open ${target.name} (${target.path})?`);
  ctx.guard();
  if (!approved)
    fail(
      "declined",
      "Launching the application was declined.",
      "Ask the user before opening another application.",
    );
  await ctx.verify();
  ctx.guard();
  const rechecked = await discoverApplications(platform, options.runner);
  ctx.guard();
  if (!rechecked.some((app) => app.id === target.id && app.path === target.path))
    fail(
      "not-found",
      "The application changed after approval.",
      "Run native apps again and re-confirm the exact discovered application.",
    );
  let launchedPid: number | undefined;
  try {
    if (platform === "darwin") await launchMacApplication(target.path, options.runner);
    else launchedPid = await launchWindowsApplication(target.path, options.runner);
  } catch (error) {
    throw platformFailure(error, "The application could not be launched.");
  }
  ctx.guard();
  await ctx.verify();
  ctx.guard();
  const window = await waitForLaunchedWindow(ctx, target, launchedPid, resolveTiming(options));
  await ctx.verify();
  ctx.guard();
  return { app: target, window };
}

async function executeWindow(
  command: Extract<DesktopNativeCommand, { op: "window" }>,
  ctx: NativeContext,
  options: AppCommandOptions,
): Promise<unknown> {
  const { windowId, action, x, y, width, height } = validateWindowCommand(command);
  const platform = requireDesktopPlatform(ctx);
  ctx.guard();
  const before = await resolveWindow(ctx, windowId);
  await ctx.requireForeground();
  ctx.guard();
  await ctx.verify();
  ctx.guard();
  const rechecked = await resolveWindow(ctx, windowId);
  if (!sameWindow(before, rechecked))
    fail(
      "not-found",
      "The target window changed after foreground approval.",
      "Refresh the window list and approve the exact current window again.",
    );
  let approved = rechecked;
  if (action === "activate") {
    const alreadyFocused = await resolveAlreadyFocusedWindow(ctx, rechecked);
    if (alreadyFocused) {
      ctx.guard();
      await ctx.verify();
      ctx.guard();
      const verified = await resolveAlreadyFocusedWindow(ctx, rechecked);
      if (verified) return { windowId, action, window: verified };
    }
  } else {
    approved = await requireFocusedOwner(ctx, rechecked);
    ctx.guard();
  }
  const detail =
    `Allow ${action} of window ${approved.id} (${approved.app}: ${approved.title}, pid ${approved.pid})` +
    (action === "move" ? ` to ${x},${y}` : action === "resize" ? ` to ${width}x${height}` : "") +
    "?";
  const allowed = await ctx.confirm(detail);
  ctx.guard();
  if (!allowed)
    fail(
      "declined",
      "The window action was declined.",
      "Ask the user before changing that window again.",
    );
  await ctx.verify();
  ctx.guard();
  const confirmed = await resolveWindow(ctx, windowId);
  if (!sameWindow(approved, confirmed))
    fail(
      "not-found",
      "The target window changed after the action was approved.",
      "Refresh the window list and confirm the exact current window again.",
    );
  if (action !== "activate") {
    approved = await requireFocusedOwner(ctx, confirmed);
    ctx.guard();
  }
  if (action === "activate") {
    await ctx.rpc("raiseWindow", { windowId });
    ctx.guard();
    await ctx.verify();
    ctx.guard();
    const focused = await waitForFocusedWindow(ctx, approved, resolveTiming(options));
    await ctx.verify();
    ctx.guard();
    return { windowId, action, window: focused };
  }
  const request: WindowActionRequest = {
    action,
    windowId: approved.id,
    pid: approved.pid,
    title: approved.title,
    x: approved.x,
    y: approved.y,
    width: approved.width,
    height: approved.height,
    targetX: action === "move" ? (x ?? approved.x) : approved.x,
    targetY: action === "move" ? (y ?? approved.y) : approved.y,
    targetWidth: action === "resize" ? (width ?? approved.width) : approved.width,
    targetHeight: action === "resize" ? (height ?? approved.height) : approved.height,
  };
  try {
    if (platform === "darwin") await runMacWindowAction(request, options.runner);
    else await runWindowsWindowAction(request, options.runner);
  } catch (error) {
    throw platformFailure(error, "The native window action failed.");
  }
  ctx.guard();
  await ctx.verify();
  ctx.guard();
  if (action === "close") {
    const raw = await ctx.windows();
    if (!Array.isArray(raw))
      fail(
        "unavailable",
        "The desktop window list is unavailable.",
        "Re-read computer status before retrying.",
      );
    for (const entry of raw) {
      const record = asComputerRecord(entry);
      if (!record || record.id !== approved.id) continue;
      const current = readTargetWindow(record);
      if (current && sameWindow(current, approved))
        fail(
          "failed",
          "The window did not close.",
          "Check whether the application is asking to save or confirm before retrying.",
        );
    }
    await ctx.verify();
    ctx.guard();
    return { windowId, action, window: null };
  }
  const after = await resolveWindow(ctx, windowId);
  if (!sameWindow(approved, after))
    fail(
      "failed",
      "The window identity changed during the action.",
      "Inspect the desktop before retrying.",
    );
  if (
    action === "move" &&
    (Math.abs(after.x - request.targetX) > 2 || Math.abs(after.y - request.targetY) > 2)
  )
    fail(
      "failed",
      "The window did not move to the requested position.",
      "Inspect the desktop before retrying.",
    );
  if (
    action === "resize" &&
    (Math.abs(after.width - request.targetWidth) > 2 ||
      Math.abs(after.height - request.targetHeight) > 2)
  )
    fail(
      "failed",
      "The window did not resize to the requested bounds.",
      "Inspect the desktop before retrying.",
    );
  await ctx.verify();
  ctx.guard();
  return { windowId, action, window: after };
}

async function executeFileDialog(
  command: Extract<DesktopNativeCommand, { op: "file_dialog" }>,
  ctx: NativeContext,
  options: AppCommandOptions,
): Promise<unknown> {
  const windowId = validateWindowId(command.windowId);
  if (typeof command.mode !== "string" || !DIALOG_MODES.includes(command.mode))
    fail("invalid", "The file dialog mode must be open, save, or folder.");
  const name = validateDialogName(command.name);
  const platform = requireDesktopPlatform(ctx);
  ctx.guard();
  const before = await resolveWindow(ctx, windowId);
  await ctx.requireForeground();
  ctx.guard();
  await ctx.verify();
  ctx.guard();
  const rechecked = await resolveWindow(ctx, windowId);
  if (!sameWindow(before, rechecked))
    fail(
      "not-found",
      "The target window changed after foreground approval.",
      "Refresh the window list and approve the exact current window again.",
    );
  const focused = await requireFocusedOwner(ctx, rechecked);
  ctx.guard();
  const detail =
    `Open the native ${command.mode} picker for ${focused.app} (${focused.title})` +
    (name === undefined ? "." : ` with proposed name "${name}".`);
  const approved = await ctx.confirm(detail);
  ctx.guard();
  if (!approved)
    fail(
      "declined",
      "The file dialog was declined.",
      "Ask the user before opening a native file dialog.",
    );
  await ctx.verify();
  ctx.guard();
  const current = await resolveWindow(ctx, windowId);
  if (!sameWindow(focused, current))
    fail(
      "not-found",
      "The target window changed after file dialog approval.",
      "Refresh the window list and confirm the exact window again.",
    );
  const owner = await requireFocusedOwner(ctx, current);
  ctx.guard();
  let selected: string | null;
  try {
    const request: FilePickerRequest = {
      mode: command.mode,
      name,
      windowId: owner.id,
      pid: owner.pid,
    };
    selected =
      platform === "darwin"
        ? await pickMacFile(request, options.runner)
        : await pickWindowsFile(request, options.runner);
  } catch (error) {
    throw platformFailure(error, "The native file dialog could not be opened.");
  }
  ctx.guard();
  await ctx.verify();
  ctx.guard();
  const after = await resolveWindow(ctx, windowId);
  if (!sameWindow(owner, after))
    fail(
      "not-found",
      "The target window changed while the file dialog was open.",
      "Inspect the selected path and window list before retrying.",
    );
  await ctx.verify();
  ctx.guard();
  return { cancelled: selected === null, path: selected };
}

export async function executeAppCommand(
  command: DesktopNativeCommand,
  ctx: NativeContext,
  options: AppCommandOptions = {},
): Promise<unknown> {
  ctx.guard();
  switch (command.op) {
    case "apps":
      return executeApps(command, ctx, options);
    case "launch":
      return executeLaunch(command, ctx, options);
    case "window":
      return executeWindow(command, ctx, options);
    case "file_dialog":
      return executeFileDialog(command, ctx, options);
    default:
      fail("unsupported", `Native command "${command.op}" is not an application command.`);
  }
}
