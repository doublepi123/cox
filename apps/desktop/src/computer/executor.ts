import { randomUUID } from "node:crypto";
import type {
  ComputerPanelAction,
  ComputerPanelSnapshot,
  DesktopComputerAction,
  DesktopComputerDelivery,
  DesktopComputerError,
  DesktopComputerPermission,
  DesktopComputerRegion,
  DesktopComputerUseState,
  DesktopComputerWorkflowIdentity,
  DesktopNativeCommand,
} from "@t3tools/contracts";
import { EngineRpcError, type EngineClient } from "./engine.ts";
import { executeNative, type NativeContext } from "./native.ts";
import {
  readWindowsProcessStarts,
  validProcessId,
  type ProcessStartReader,
} from "./app-identity.ts";
import { fillComputerForm } from "./form.ts";
import {
  asComputerRecord,
  executeComputerWorkflow,
  isProtectedComputerNode,
  readComputerTarget,
  readStableComputerNativeId,
  sameComputerTarget,
} from "./workflow.ts";
import {
  COMPUTER_EXECUTION_BUDGET_MS,
  ComputerExecutionBudget,
  makeWorkflowTiming,
  type ComputerWorkflowTiming,
} from "./workflowTiming.ts";
import { makeWorkflowCheckpoints } from "./workflowCheckpoint.ts";
import {
  ComputerScheduler,
  type ComputerScheduleTicket,
  type ComputerSchedulerRequest,
} from "./scheduler.ts";

export function permissionState(capabilities: Record<string, unknown>, globalLive: boolean) {
  const permission = (value: unknown): "granted" | "denied" | "unknown" =>
    value === "granted"
      ? "granted"
      : value === "denied" || value === "unavailable"
        ? "denied"
        : "unknown";
  return {
    screenRecording: permission(capabilities.capturePermission),
    accessibility: permission(capabilities.axPermission),
    input:
      permission(capabilities.inputPermission) === "granted" && globalLive
        ? ("granted" as const)
        : permission(capabilities.inputPermission) === "denied" ||
            (permission(capabilities.inputPermission) === "granted" && !globalLive)
          ? ("denied" as const)
          : ("unknown" as const),
  };
}

export type ComputerAppIdentity = { bundleId: string | null; name: string | null };
type ComputerCaller = { threadId: string; threadTitle: string; agent: string };
type AuthorizedWindow = {
  windowId: string;
  threadId: string;
  identity: DesktopComputerWorkflowIdentity;
};
type ForegroundHandback = {
  targetWindowId: string;
  target: DesktopComputerWorkflowIdentity;
  previousWindowId: string;
  previous: DesktopComputerWorkflowIdentity;
};
type ForegroundWindow = {
  windowId: string;
  identity?: DesktopComputerWorkflowIdentity;
};
type ForegroundConsent = {
  threadId: string;
  windowId: string;
  identity: DesktopComputerWorkflowIdentity;
  reason: string;
  execution: ActiveExecution;
  approved: boolean;
  revoked: boolean;
};

export type ComputerExecutorOptions = {
  state(): DesktopComputerUseState;
  confirmForeground(input: {
    agent: string;
    threadTitle: string;
    windowId: string;
    reason: string;
    app?: string;
    title?: string;
    signal?: AbortSignal;
  }): Promise<boolean>;
  confirmNative?(detail: string, signal?: AbortSignal): Promise<boolean>;
  showOperation(input: {
    threadId: string;
    threadTitle: string;
    agent: string;
    state: string;
    step: string;
  }): void;
  refreshState(): Promise<DesktopComputerUseState>;
  platform?: NodeJS.Platform;
  trace?(entry: ComputerTraceEntry): void;
  userIdleMs?(): number;
  wait?(ms: number): Promise<void>;
  appIdentity?(pid: number): Promise<ComputerAppIdentity | null>;
  readProcessStarts?: ProcessStartReader;
  cropWindowImage?(
    image: NonNullable<ReturnType<typeof captureImage>>,
    region: DesktopComputerRegion,
  ): string | undefined;
  authorizeTarget?(
    input: ComputerCaller &
      DesktopComputerWorkflowIdentity & {
        windowId: string;
        resumeWorkflow?: true;
        write?: boolean;
        signal?: AbortSignal;
        foreground?: { reason: string; approved: () => void };
      },
  ): Promise<boolean>;
  now?(): number;
};

export const USER_PAUSE_MS = 1_000;
export const USER_PAUSE_LIMIT_MS = 30_000;
export const WINDOW_SETTLE_MS = 200;
const USER_PAUSE_POLL_MS = 250;
const FORM_RPC_LIMIT_MS = 8_000;
const backgroundInput = new Set(["click", "type", "press", "scroll", "element"]);
const nativeReadOps = new Set([
  "apps",
  "displays",
  "display_capture",
  "clipboard_read",
  "inspect_delivery",
  "wait_window",
  "wait_change",
]);
const ORDINARY_TEXT_ROLE = /^(?:ax)?(?:text ?field|text ?area|text ?box|edit)$/i;

function nativeWindowId(command: DesktopNativeCommand): string | undefined {
  return "windowId" in command ? command.windowId : undefined;
}

export type ComputerKeyWindow = { app: string; pid: number | null; windowId: string } | null;

export type ComputerTraceEntry = {
  atEpochMs: number;
  threadId: string;
  agent: string;
  kind: DesktopComputerAction["kind"];
  elementAction?: string | undefined;
  role?: string | null | undefined;
  delivery?: "background" | "foreground" | undefined;
  keyWindowBefore: ComputerKeyWindow;
  keyWindowAfter: ComputerKeyWindow;
  durationMs: number;
  outcome: string;
};

const tracedKinds = new Set(["click", "type", "press", "scroll", "element", "foreground"]);

function keyWindow(windows: unknown): ComputerKeyWindow {
  if (!Array.isArray(windows)) return null;
  const focused = windows.find(
    (window): window is { id: unknown; app: unknown; pid: unknown } =>
      typeof window === "object" &&
      window !== null &&
      "focused" in window &&
      window.focused === true,
  );
  if (!focused || typeof focused.id !== "string") return null;
  return {
    app: typeof focused.app === "string" ? focused.app : "",
    pid: typeof focused.pid === "number" ? focused.pid : null,
    windowId: focused.id,
  };
}

const ELEVATED_TARGET_RECOVERY =
  "Run that app without administrator rights, or start Cox as administrator.";

const readOnly = new Set(["status", "windows", "screenshot", "zoom", "uiTree"]);
const PERMISSION_RECOVERY = "Open Cox Settings → Tools → Computer control";
const FOREGROUND_RECOVERY =
  'Use a suitable background accessibility action, or stop. Only switch to delivery:"foreground" after the user agrees.';
const AX_WINDOW_MISSING = /accessibility window for native window .* was not found/;

type ComputerFailure = Pick<DesktopComputerError, "code" | "message" | "missing" | "recovery">;

type ActiveExecution = {
  readonly budget: ComputerExecutionBudget;
  readonly timing: ComputerWorkflowTiming;
  readonly controller: AbortController;
  readonly signal: AbortSignal | undefined;
  readonly kind: DesktopComputerAction["kind"];
  panelEpoch: number;
  foreground?: ForegroundConsent | undefined;
  revalidate?: () => Promise<void>;
  reason(): unknown;
};

type PanelRect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};
type PanelFocus = {
  readonly windowId: string;
  readonly point?: { readonly x: number; readonly y: number; readonly kind: string };
  readonly bounds?: PanelRect;
};
type PanelWindow = {
  readonly windowId: string;
  readonly bounds?: PanelRect;
  readonly icon?: string;
};

const CANCELLED_THREAD = { code: "cancelled", message: "Thread action was cancelled." } as const;

function panelRect(value: unknown): PanelRect | undefined {
  const source = asComputerRecord(value);
  if (!source) return undefined;
  const { x, y, width, height } = source;
  return typeof x === "number" &&
    Number.isFinite(x) &&
    typeof y === "number" &&
    Number.isFinite(y) &&
    typeof width === "number" &&
    Number.isFinite(width) &&
    width > 0 &&
    typeof height === "number" &&
    Number.isFinite(height) &&
    height > 0
    ? { x, y, width, height }
    : undefined;
}

function abortReason(signal: AbortSignal): { code: "timeout" | "cancelled"; message: string } {
  const reason: unknown = signal.reason;
  if (
    typeof reason === "object" &&
    reason !== null &&
    "name" in reason &&
    reason.name === "TimeoutError"
  )
    return { code: "timeout", message: "The computer action timed out." };
  if (typeof reason === "object" && reason !== null && "code" in reason && "message" in reason) {
    const code = reason.code;
    const message = reason.message;
    if ((code === "timeout" || code === "cancelled") && typeof message === "string")
      return { code, message };
  }
  return { code: "cancelled", message: "The computer action was cancelled." };
}

const ENGINE_FAILURES: Partial<Record<number, Pick<ComputerFailure, "code" | "recovery">>> = {
  [-32001]: {
    code: "capture-failed",
    recovery:
      "Call computer_windows again; the window may be minimized, on another Space or closed.",
  },
  [-32002]: {
    code: "input-failed",
    recovery:
      "Part of the input may have landed. Take a screenshot or read the UI tree before retrying.",
  },
  [-32003]: { code: "background-unavailable", recovery: FOREGROUND_RECOVERY },
  [-32004]: {
    code: "not-found",
    recovery: "The window is closed or minimized. Call computer_windows for current window ids.",
  },
  [-32005]: { code: "invalid", recovery: "Use a window id from computer_windows." },
  [-32006]: {
    code: "invalid",
    recovery:
      "Use key names such as cmd, ctrl, alt, shift, enter, escape, tab or a single character.",
  },
  [-32007]: {
    code: "stale-frame",
    recovery:
      "Take a new computer_screenshot of this window and use its frame_id and pixel coordinates.",
  },
  [-32008]: {
    code: "stale-ref",
    recovery: "Read computer_ui_tree again and use a fresh ref.",
  },
  [-32009]: {
    code: "ax-unsupported",
    recovery:
      "The element does not support that action. Try another element action, computer_click on a screenshot, or computer_press.",
  },
  [-32010]: {
    code: "ax-action-failed",
    recovery:
      "Read computer_ui_tree again, then retry with a fresh ref or use computer_click on a screenshot.",
  },
  [-32011]: {
    code: "timeout",
    recovery: "The app did not respond in time. Read the window again before retrying.",
  },
  [-32016]: { code: "screen-locked", recovery: "Ask the user to unlock the computer." },
  [-32021]: {
    code: "busy",
    recovery: "Another thread holds foreground control. Retry after it finishes.",
  },
  [-32022]: {
    code: "control-required",
    recovery:
      'Retry with delivery:"foreground" so Cox can ask the user for foreground control again.',
  },
  [-32023]: {
    code: "capture-failed",
    recovery:
      "The window cannot be captured right now (for example minimized or on another Space).",
  },
  [-32024]: {
    code: "user-intervened",
    recovery:
      "The user was using that app. Read the window again once they pause; never repeat the action blindly.",
  },
  [-32025]: {
    code: "ax-action-failed",
    recovery: "The app did not confirm the action. Read the element back before any retry.",
  },
  [-32028]: { code: "invalid", recovery: "Name one specific window or element." },
  [-32030]: {
    code: "protected",
    recovery: "Cox never sends input to this protected app. Ask the user to do this step.",
  },
};

export function engineFailure(error: EngineRpcError): ComputerFailure | undefined {
  if (error.code === -32010 && AX_WINDOW_MISSING.test(error.message))
    return {
      code: "ax-not-found",
      message: error.message,
      recovery:
        'This window exposes no accessibility tree (common for untitled tips, popovers and panels). Use computer_screenshot with computer_click, or computer_press with delivery:"foreground" (for example ["escape"]) to dismiss it.',
    };
  const known = ENGINE_FAILURES[error.code];
  return known ? { ...known, message: error.message } : undefined;
}

type CaptureFrame = {
  readonly frameId: string | null;
  readonly width: number;
  readonly height: number;
};

export function captureImage(result: unknown) {
  if (typeof result !== "object" || result === null) return undefined;
  const capture = result as {
    data?: unknown;
    mimeType?: unknown;
    width?: unknown;
    height?: unknown;
    frameId?: unknown;
  };
  if (typeof capture.data !== "string" || typeof capture.width !== "number") return undefined;
  return {
    mimeType: typeof capture.mimeType === "string" ? capture.mimeType : "image/png",
    data: capture.data,
    width: capture.width,
    height: typeof capture.height === "number" ? capture.height : 0,
    frameId: typeof capture.frameId === "string" ? capture.frameId : null,
  };
}

export function missingPermissions(state: DesktopComputerUseState) {
  return (Object.entries(state.permissions) as Array<[DesktopComputerPermission, string]>)
    .filter(([, value]) => value !== "granted")
    .map(([permission]) => permission);
}

const matches = (values: ReadonlyArray<unknown>, filter: string | undefined) =>
  filter === undefined ||
  values.some(
    (value) => typeof value === "string" && value.toLowerCase().includes(filter.toLowerCase()),
  );
export class ComputerExecutor {
  private readonly workflowCheckpoints = makeWorkflowCheckpoints();
  private readonly scheduler = new ComputerScheduler();
  private stopped = false;
  private frames = new Map<string, CaptureFrame>();
  private foregroundWindows = new Map<string, Map<string, ForegroundWindow>>();
  private foregroundHandbacks = new Map<string, ForegroundHandback>();
  private foregroundOwner: { threadId: string } | undefined;
  private foregroundAttempt:
    | { threadId: string; reserved: boolean; owner: { threadId: string } }
    | undefined;
  private roles = new Map<string, string>();
  private elementWindows = new Map<string, AuthorizedWindow>();
  private approvedWindows = new Map<string, AuthorizedWindow>();
  private activeCancels = new Map<string, (error: unknown) => void>();
  private executions = new Map<string, ActiveExecution>();
  private panelMode: "active" | "paused" | "user" | "stopped" = "active";
  private panelEpoch = 0;
  private panelRevisions = new Map<string, number>();
  private panelWaiters = new Set<() => void>();
  private panelOwners = new Map<string, string>();
  private panelTargets = new Map<string, AuthorizedWindow>();
  private panelWindows = new Map<string, PanelWindow>();
  private panelFocus = new Map<string, PanelFocus>();
  private promptControllers = new Map<string, Set<AbortController>>();
  private resumeToken: string;
  private client: EngineClient;
  private options: ComputerExecutorOptions;
  constructor(client: EngineClient, resumeToken: string, options: ComputerExecutorOptions) {
    this.client = client;
    this.resumeToken = resumeToken;
    this.options = options;
  }
  get isStopped() {
    return this.stopped;
  }
  latchFromEngine() {
    this.stopped = true;
    this.panelMode = "stopped";
    this.panelEpoch += 1;
    this.panelOwners.clear();
    this.panelTargets.clear();
    this.panelFocus.clear();
    const threads = new Set([...this.scheduler.threadIds(), ...this.activeCancels.keys()]);
    this.foregroundWindows.clear();
    this.foregroundHandbacks.clear();
    this.foregroundOwner = undefined;
    this.foregroundAttempt = undefined;
    this.approvedWindows.clear();
    this.elementWindows.clear();
    void this.client.request("control.revoke", {}).catch(() => undefined);
    for (const threadId of threads) {
      this.cancelPrompts(threadId, { code: "cancelled", message: "Computer control is stopped." });
      this.cancelThread(threadId, {
        code: "stopped",
        message: "Computer control is stopped.",
      });
    }
    this.wakePanelWaiters();
  }
  async stop() {
    this.latchFromEngine();
    await this.client.request("stopPath.stop", { source: "host-relay" });
    this.options.showOperation({
      threadId: "",
      threadTitle: "",
      agent: "",
      state: "stopped",
      step: "",
    });
  }
  async resume() {
    await this.client.request("stopPath.resume", { token: this.resumeToken });
    this.stopped = false;
    this.panelMode = "active";
    this.panelEpoch += 1;
    this.wakePanelWaiters();
    return this.options.refreshState();
  }
  cancelThread(threadId: string, error: unknown = CANCELLED_THREAD) {
    this.scheduler.cancelThread(threadId, error);
    this.client.cancel(threadId);
    this.activeCancels.get(threadId)?.(error);
    this.cancelPrompts(threadId, { code: "cancelled", message: "Thread action was cancelled." });
    this.forgetWindowTargets(threadId);
    void this.releaseForeground(threadId);
    this.wakePanelWaiters();
  }
  async threadEvent(threadId: string, state: string) {
    if (state === "cancelled" || state === "stopped") this.cancelThread(threadId);
    if (state === "waiting-model" || state === "waiting-user") return;
    this.forgetWindowTargets(threadId);
    await this.releaseForeground(threadId);
    this.cancelPrompts(threadId, { code: "cancelled", message: "Thread action finished." });
    this.wakePanelWaiters();
  }
  private cancelForegroundAttempt(threadId: string) {
    const attempt = this.foregroundAttempt;
    if (!attempt || attempt.threadId !== threadId) return;
    this.foregroundAttempt = undefined;
    if (
      attempt.reserved &&
      this.foregroundOwner === attempt.owner &&
      (this.foregroundWindows.get(threadId)?.size ?? 0) === 0
    )
      this.foregroundOwner = undefined;
  }
  private async releaseForeground(threadId: string) {
    this.revokeForegroundConsents(threadId);
    this.cancelForegroundAttempt(threadId);
    if (this.foregroundOwner?.threadId !== threadId) return;
    this.foregroundOwner = undefined;
    if (!this.foregroundWindows.delete(threadId)) return;
    const handback = this.foregroundHandbacks.get(threadId);
    this.foregroundHandbacks.delete(threadId);
    try {
      if (handback) await this.handBackForeground(threadId, handback);
    } finally {
      await this.client.request("control.revoke", {}).catch(() => undefined);
    }
  }
  private async captureForegroundHandback(
    threadId: string,
    windowId: string,
    identity?: DesktopComputerWorkflowIdentity,
  ): Promise<ForegroundHandback | undefined> {
    try {
      const windows = await this.rpc(threadId, "windows", {});
      if (!Array.isArray(windows)) return undefined;
      const target = readComputerTarget(windows, windowId) ?? identity;
      if (!target) return undefined;
      const focused = windows.map(asComputerRecord).filter((window) => window?.focused === true);
      if (focused.length !== 1) return undefined;
      const previousWindowId = focused[0]?.id;
      if (
        typeof previousWindowId !== "string" ||
        previousWindowId === windowId ||
        !previousWindowId
      )
        return undefined;
      const previous = readComputerTarget(windows, previousWindowId);
      if (!previous) return undefined;
      return { targetWindowId: windowId, target, previousWindowId, previous };
    } catch {
      const context = this.executions.get(threadId);
      if (context?.controller.signal.aborted) throw context.reason();
      return undefined;
    }
  }
  private async handBackForeground(threadId: string, handback: ForegroundHandback): Promise<void> {
    try {
      const windows = await this.client.request<unknown>("windows", {}, 5_000, threadId, false);
      if (!Array.isArray(windows)) return;
      const focused = windows.map(asComputerRecord).filter((window) => window?.focused === true);
      if (focused.length !== 1 || focused[0]?.id !== handback.targetWindowId) return;
      if (
        !sameComputerTarget(readComputerTarget(windows, handback.targetWindowId), handback.target)
      )
        return;
      if (
        !sameComputerTarget(
          readComputerTarget(windows, handback.previousWindowId),
          handback.previous,
        )
      )
        return;
      await this.client.request(
        "raiseWindow",
        { windowId: handback.previousWindowId },
        5_000,
        threadId,
        false,
      );
    } catch {
      return;
    }
  }
  private bumpPanelRevision(threadId: string) {
    const next = (this.panelRevisions.get(threadId) ?? 0) + 1;
    this.panelRevisions.set(threadId, next);
    return next;
  }
  private wakePanelWaiters() {
    for (const wake of this.panelWaiters) wake();
  }
  private cancelPrompts(threadId: string, reason: unknown) {
    this.revokeForegroundConsents(threadId);
    const controllers = this.promptControllers.get(threadId);
    if (!controllers) return;
    this.promptControllers.delete(threadId);
    for (const controller of controllers) if (!controller.signal.aborted) controller.abort(reason);
  }
  private panelBlocked() {
    return this.stopped || this.panelMode === "stopped" || this.panelMode === "user";
  }
  private async withPrompt<A>(
    threadId: string,
    outer: AbortSignal | undefined,
    run: (signal: AbortSignal) => Promise<A>,
  ): Promise<A> {
    const controller = new AbortController();
    const onAbort = () => controller.abort(outer?.reason);
    if (outer?.aborted) controller.abort(outer.reason);
    else outer?.addEventListener("abort", onAbort, { once: true });
    const set = this.promptControllers.get(threadId) ?? new Set<AbortController>();
    set.add(controller);
    this.promptControllers.set(threadId, set);
    const cancelled = new Promise<never>((_, reject) => {
      const abort = () => reject(abortReason(controller.signal));
      if (controller.signal.aborted) abort();
      else controller.signal.addEventListener("abort", abort, { once: true });
    });
    const invocation = Promise.resolve().then(() => {
      if (controller.signal.aborted) throw abortReason(controller.signal);
      return run(controller.signal);
    });
    try {
      return await Promise.race([invocation, cancelled]);
    } finally {
      set.delete(controller);
      if (set.size === 0 && this.promptControllers.get(threadId) === set)
        this.promptControllers.delete(threadId);
      outer?.removeEventListener("abort", onAbort);
      if (!controller.signal.aborted) controller.abort();
    }
  }
  private async waitPanelActive(threadId: string, context?: ActiveExecution): Promise<void> {
    for (;;) {
      if (this.stopped)
        throw {
          code: "stopped",
          message: "Computer control is stopped.",
          recovery: "Resume computer control in Cox Settings.",
        };
      if (context?.controller.signal.aborted) throw context.reason();
      if (this.panelMode === "active") return;
      if (this.panelMode === "stopped")
        throw {
          code: "stopped",
          message: "Computer control is stopped for this thread.",
          recovery: "Resume computer control before continuing.",
        };
      if (this.panelMode === "user")
        throw {
          code: "user-intervened",
          message: "The user has taken control of the computer.",
          recovery: "Wait for the user to hand control back before continuing.",
        };
      await new Promise<void>((resolve, reject) => {
        const signal = context?.controller.signal;
        const wake = () => {
          this.panelWaiters.delete(wake);
          signal?.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          this.panelWaiters.delete(wake);
          reject(context!.reason());
        };
        this.panelWaiters.add(wake);
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", abort, { once: true });
      });
    }
  }
  private rememberPanelWindow(threadId: string, windowId: string, windows: unknown) {
    if (!Array.isArray(windows)) return;
    const record = windows
      .map(asComputerRecord)
      .find((candidate): candidate is Record<string, unknown> => candidate?.id === windowId);
    if (!record) return;
    const bounds = panelRect(record.bounds) ?? panelRect(record);
    const icon =
      typeof record.icon === "string" &&
      record.icon.startsWith("data:image/") &&
      record.icon.length <= 200_000
        ? record.icon
        : undefined;
    this.panelWindows.set(threadId, {
      windowId,
      ...(bounds ? { bounds } : {}),
      ...(icon ? { icon } : {}),
    });
  }
  private recordApproved(
    threadId: string,
    windowId: string,
    identity: DesktopComputerWorkflowIdentity,
  ) {
    const target: AuthorizedWindow = { windowId, threadId, identity };
    if (this.panelTargets.get(threadId)?.windowId !== windowId) this.panelFocus.delete(threadId);
    this.panelTargets.set(threadId, target);
    this.approvedWindows.set(windowId, target);
    this.bumpPanelRevision(threadId);
    return target;
  }
  private recordFramePoint(
    threadId: string,
    windowId: string,
    x: number,
    y: number,
    frameId: string | undefined,
    kind: string,
  ) {
    const frame = this.frames.get(windowId);
    if (!frame || frame.width <= 0 || frame.height <= 0) return;
    if (frame.frameId !== null && frameId !== undefined && frame.frameId !== frameId) return;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return;
    if (x > frame.width || y > frame.height) return;
    const previous = this.panelFocus.get(threadId);
    const point = {
      x: Math.min(1, Math.max(0, x / frame.width)),
      y: Math.min(1, Math.max(0, y / frame.height)),
      kind,
    };
    this.panelFocus.set(threadId, {
      windowId,
      point,
      ...(previous?.windowId === windowId && previous.bounds ? { bounds: previous.bounds } : {}),
    });
  }
  private recordNodeFocus(
    threadId: string,
    windowId: string,
    node: Record<string, unknown>,
    kind: string,
  ) {
    if (asComputerRecord(node.evidence)?.bounds === "unknown") return;
    const nodeBounds = panelRect(node.bounds) ?? panelRect(node.frame) ?? panelRect(node);
    if (!nodeBounds) return;
    const window = this.panelWindows.get(threadId);
    if (!window || window.windowId !== windowId || !window.bounds) return;
    const x = (nodeBounds.x - window.bounds.x) / window.bounds.width;
    const y = (nodeBounds.y - window.bounds.y) / window.bounds.height;
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < -0.1 || y < -0.1 || x > 1.1 || y > 1.1)
      return;
    const left = Math.min(1, Math.max(0, x));
    const top = Math.min(1, Math.max(0, y));
    const width = Math.min(1 - left, Math.max(0, nodeBounds.width / window.bounds.width));
    const height = Math.min(1 - top, Math.max(0, nodeBounds.height / window.bounds.height));
    this.panelFocus.set(threadId, {
      windowId,
      bounds: { x: left, y: top, width, height },
      point: {
        x: Math.min(1, Math.max(0, left + width / 2)),
        y: Math.min(1, Math.max(0, top + height / 2)),
        kind,
      },
    });
  }
  private panelSummary(threadId: string): Partial<ComputerPanelSnapshot> {
    const target = this.panelTargets.get(threadId);
    const receipt = this.workflowCheckpoints.receipt(threadId);
    return {
      threadId,
      mode: this.panelMode,
      owner:
        this.panelMode === "stopped" || this.panelMode === "user"
          ? null
          : (this.panelOwners.get(threadId) ?? null),
      foreground: target
        ? this.foregroundGrantMatches(threadId, target.windowId, target.identity)
        : false,
      ...(receipt ? { receipt } : {}),
    };
  }
  private async releasePanelForeground(threadId: string) {
    this.revokeForegroundConsents(threadId);
    this.cancelForegroundAttempt(threadId);
    if (this.foregroundOwner?.threadId === threadId) this.foregroundOwner = undefined;
    this.foregroundWindows.delete(threadId);
    const handback = this.foregroundHandbacks.get(threadId);
    this.foregroundHandbacks.delete(threadId);
    try {
      if (handback) await this.handBackForeground(threadId, handback);
    } finally {
      await this.client.request("control.revoke", {}).catch(() => undefined);
    }
  }
  private foregroundGrant(threadId: string, windowId: string) {
    return this.foregroundWindows.get(threadId)?.get(windowId);
  }
  private foregroundGrantMatches(
    threadId: string,
    windowId: string,
    identity?: DesktopComputerWorkflowIdentity,
  ) {
    const grant = this.foregroundGrant(threadId, windowId);
    if (!grant) return false;
    if (identity === undefined) return true;
    return grant.identity !== undefined && sameComputerTarget(grant.identity, identity);
  }
  private async releaseForegroundWindow(threadId: string, windowId: string) {
    const windows = this.foregroundWindows.get(threadId);
    if (!windows?.delete(windowId)) return;
    const handback = this.foregroundHandbacks.get(threadId);
    if (handback?.targetWindowId === windowId) this.foregroundHandbacks.delete(threadId);
    if (windows.size > 0) return;
    this.foregroundWindows.delete(threadId);
    this.foregroundHandbacks.delete(threadId);
    if (this.foregroundOwner?.threadId === threadId) this.foregroundOwner = undefined;
    await this.client.request("control.revoke", {}).catch(() => undefined);
  }
  private async dropStaleForeground(
    threadId: string,
    windowId: string,
    identity: DesktopComputerWorkflowIdentity,
  ) {
    const grant = this.foregroundGrant(threadId, windowId);
    if (!grant) return;
    if (grant.identity !== undefined && sameComputerTarget(grant.identity, identity)) return;
    await this.releaseForegroundWindow(threadId, windowId);
  }
  private async foregroundFocused(
    threadId: string,
    windowId: string,
    identity: DesktopComputerWorkflowIdentity,
  ) {
    const windows = await this.identifyWindows(await this.rpc(threadId, "windows", {}), windowId);
    if (!Array.isArray(windows)) return false;
    const focused = windows.map(asComputerRecord).filter((window) => window?.focused === true);
    const target = focused.length === 1 ? asComputerRecord(focused[0]) : undefined;
    if (!target || target.id !== windowId || target.pid !== identity.pid) return false;
    const current = readComputerTarget(windows, windowId);
    return current !== undefined && sameComputerTarget(current, identity);
  }
  private async foregroundReusable(
    threadId: string,
    windowId: string,
    identity?: DesktopComputerWorkflowIdentity,
  ) {
    const grant = this.foregroundGrant(threadId, windowId);
    if (!grant) return false;
    if (identity === undefined) return true;
    if (grant.identity === undefined || !sameComputerTarget(grant.identity, identity)) {
      await this.releaseForegroundWindow(threadId, windowId);
      return false;
    }
    if (!(await this.foregroundFocused(threadId, windowId, identity))) {
      await this.releaseForegroundWindow(threadId, windowId);
      return false;
    }
    return true;
  }
  private discardForegroundConsent(consent: ForegroundConsent | undefined) {
    if (!consent) return;
    consent.revoked = true;
    const active = this.executions.get(consent.threadId);
    if (active === consent.execution && active.foreground === consent)
      active.foreground = undefined;
  }
  private revokeForegroundConsents(threadId: string) {
    const active = this.executions.get(threadId);
    if (active?.foreground) this.discardForegroundConsent(active.foreground);
  }
  private recordForegroundApproval(consent: ForegroundConsent) {
    if (consent.revoked) return;
    const active = this.executions.get(consent.threadId);
    if (!active || active !== consent.execution || active.foreground !== consent) return;
    if (this.stopped || this.panelBlocked()) return;
    if (active.controller.signal.aborted || active.signal?.aborted) return;
    consent.approved = true;
  }
  private consumeForegroundConsent(
    threadId: string,
    windowId: string,
    reason: string,
    identity: DesktopComputerWorkflowIdentity | undefined,
  ) {
    const active = this.executions.get(threadId);
    const consent = active?.foreground;
    if (!active || !consent) return undefined;
    const matches =
      !consent.revoked &&
      consent.approved &&
      !this.stopped &&
      !this.panelBlocked() &&
      !active.controller.signal.aborted &&
      !active.signal?.aborted &&
      identity !== undefined &&
      consent.windowId === windowId &&
      consent.reason === reason &&
      sameComputerTarget(consent.identity, identity);
    active.foreground = undefined;
    if (!matches) {
      consent.revoked = true;
      return undefined;
    }
    return consent;
  }
  private explicitForeground(action: DesktopComputerAction) {
    if (action.kind === "foreground") return { windowId: action.windowId, reason: action.reason };
    if (
      (action.kind === "click" ||
        action.kind === "type" ||
        action.kind === "press" ||
        action.kind === "scroll") &&
      action.delivery === "foreground"
    )
      return {
        windowId: action.windowId,
        reason: `The agent asked to ${action.kind === "press" ? "press keys" : action.kind} in the foreground because background input cannot reach this window.`,
      };
    return undefined;
  }
  async panel(threadId: string, preview: boolean): Promise<Partial<ComputerPanelSnapshot>> {
    const token = this.bumpPanelRevision(threadId);
    const summary = this.panelSummary(threadId);
    const target = this.panelTargets.get(threadId);
    if (!target) return summary;
    const meta = this.panelWindows.get(threadId);
    const focus = this.panelFocus.get(threadId);
    const base: Partial<ComputerPanelSnapshot> = {
      ...summary,
      windowId: target.windowId,
      app: target.identity.app,
      title: target.identity.title,
      ...(meta?.windowId === target.windowId && meta.icon ? { icon: meta.icon } : {}),
      ...(focus?.windowId === target.windowId
        ? {
            ...(focus.point ? { point: focus.point } : {}),
            ...(focus.bounds ? { bounds: focus.bounds } : {}),
          }
        : {}),
    };
    if (!preview || this.panelBlocked()) return base;
    const approved = this.approvedWindows.get(target.windowId);
    if (approved !== target || approved.threadId !== threadId) return base;
    try {
      const before = await this.currentTarget(threadId, target.windowId);
      if (
        this.panelRevisions.get(threadId) !== token ||
        this.approvedWindows.get(target.windowId) !== target ||
        this.panelBlocked()
      )
        return this.panelSummary(threadId);
      if (!sameComputerTarget(before, target.identity)) return this.panelSummary(threadId);
      const frame = this.frames.get(target.windowId);
      if (!frame || frame.width <= 0 || frame.height <= 0) return base;
      const result = await this.client.request(
        "captureRegion",
        {
          target: target.windowId,
          region: { x: 0, y: 0, width: frame.width, height: frame.height },
          ...(frame.frameId === null ? {} : { frameId: frame.frameId }),
          caps: { maxWidth: 640, maxHeight: 480 },
        },
        20_000,
        threadId,
        false,
      );
      if (
        this.panelRevisions.get(threadId) !== token ||
        this.approvedWindows.get(target.windowId) !== target ||
        this.panelBlocked()
      )
        return this.panelSummary(threadId);
      const after = await this.currentTarget(threadId, target.windowId);
      if (
        this.panelRevisions.get(threadId) !== token ||
        this.approvedWindows.get(target.windowId) !== target ||
        this.panelBlocked() ||
        !sameComputerTarget(after, target.identity)
      )
        return this.panelSummary(threadId);
      const image = captureImage(result);
      if (!image || image.data.length === 0) return base;
      return {
        ...base,
        image: `data:${image.mimeType};base64,${image.data}`,
      };
    } catch {
      return base;
    }
  }
  async controlPanel(threadId: string, action: ComputerPanelAction): Promise<void> {
    this.bumpPanelRevision(threadId);
    const target = this.panelTargets.get(threadId);
    const matches =
      target !== undefined &&
      "pid" in action &&
      target.identity.pid === action.pid &&
      target.identity.processStart === action.processStart;
    switch (action.kind) {
      case "pause": {
        if (this.panelMode === "stopped") return;
        this.panelMode = "paused";
        this.panelEpoch += 1;
        this.cancelPrompts(threadId, {
          code: "cancelled",
          message: "The user paused computer control.",
        });
        await this.releasePanelForeground(threadId);
        return;
      }
      case "takeover": {
        this.panelMode = "user";
        this.panelEpoch += 1;
        this.panelOwners.delete(threadId);
        this.cancelPrompts(threadId, {
          code: "cancelled",
          message: "The user took control of the computer.",
        });
        this.activeCancels.get(threadId)?.({
          code: "user-intervened",
          message: "The user took control of the computer.",
        });
        await this.releasePanelForeground(threadId);
        this.wakePanelWaiters();
        return;
      }
      case "resume": {
        if (this.stopped || this.panelMode === "stopped") return;
        if (this.panelMode === "active") return;
        this.panelMode = "active";
        this.wakePanelWaiters();
        return;
      }
      case "stop": {
        this.panelMode = "stopped";
        this.panelEpoch += 1;
        this.cancelPrompts(threadId, {
          code: "cancelled",
          message: "Computer control was stopped.",
        });
        this.activeCancels.get(threadId)?.({
          code: "stopped",
          message: "Computer control was stopped.",
        });
        this.forgetWindowTargets(threadId);
        this.panelOwners.delete(threadId);
        this.panelTargets.delete(threadId);
        this.panelFocus.delete(threadId);
        this.panelWindows.delete(threadId);
        await this.releasePanelForeground(threadId);
        this.wakePanelWaiters();
        return;
      }
      case "abandon": {
        this.workflowCheckpoints.abandon(threadId);
        const active = this.executions.get(threadId);
        if (active?.kind === "workflow")
          this.activeCancels.get(threadId)?.({
            code: "cancelled",
            message: "The workflow was abandoned.",
          });
        this.wakePanelWaiters();
        return;
      }
      case "revoke": {
        this.panelEpoch += 1;
        this.cancelPrompts(threadId, {
          code: "cancelled",
          message: "Computer access was revoked.",
        });
        if (matches) {
          this.approvedWindows.delete(target!.windowId);
          this.panelTargets.delete(threadId);
          this.panelFocus.delete(threadId);
          this.panelOwners.delete(threadId);
        }
        this.activeCancels.get(threadId)?.({
          code: "cancelled",
          message: "Computer access was revoked.",
        });
        await this.releasePanelForeground(threadId);
        this.wakePanelWaiters();
        return;
      }
      case "observe":
      case "ask": {
        this.panelEpoch += 1;
        if (action.kind === "ask" && matches) {
          this.approvedWindows.delete(target!.windowId);
          this.cancelPrompts(threadId, {
            code: "cancelled",
            message: "Computer access changed.",
          });
        }
        if (matches) await this.releasePanelForeground(threadId);
        this.wakePanelWaiters();
        return;
      }
    }
  }
  private now() {
    return this.options.now?.() ?? performance.now();
  }
  private async approvalWait<A>(threadId: string, run: () => Promise<A>): Promise<A> {
    const context = this.executions.get(threadId);
    if (!context) return run();
    context.budget.pause();
    try {
      return await context.timing.approval(run);
    } finally {
      context.budget.resume();
    }
  }
  private async idleWait<A>(threadId: string, run: () => Promise<A>): Promise<A> {
    const context = this.executions.get(threadId);
    if (!context) return run();
    context.budget.pause();
    try {
      return await context.timing.idle(run);
    } finally {
      context.budget.resume();
    }
  }
  private timeoutFailure() {
    return {
      code: "timeout" as const,
      message: "The computer action reached its execution time limit.",
      recovery: "Inspect the current state before retrying.",
    };
  }
  private waitMs(threadId: string, ms: number): Promise<void> {
    const base = this.options.wait?.(ms) ?? new Promise<void>((resolve) => setTimeout(resolve, ms));
    const context = this.executions.get(threadId);
    if (!context) return base;
    const signal = context.controller.signal;
    if (signal.aborted) return Promise.reject(context.reason());
    return new Promise<void>((resolve, reject) => {
      let cleanup = () => {};
      const abort = () => {
        cleanup();
        reject(context.reason());
      };
      cleanup = () => signal.removeEventListener("abort", abort);
      signal.addEventListener("abort", abort, { once: true });
      base.then(
        () => {
          cleanup();
          resolve();
        },
        (error: unknown) => {
          cleanup();
          reject(signal.aborted ? context.reason() : error);
        },
      );
    });
  }
  private async request<T>(
    threadId: string,
    method: string,
    params: unknown,
    timeoutMs: number,
    cancelOnTimeout: boolean,
  ): Promise<T> {
    const context = this.executions.get(threadId);
    if (!context)
      return this.client.request<T>(method, params, timeoutMs, threadId, cancelOnTimeout);
    for (;;) {
      await this.waitPanelActive(threadId, context);
      if (context.controller.signal.aborted) throw context.reason();
      if (context.budget.remainingMs() <= 0) throw this.timeoutFailure();
      const epoch = this.panelEpoch;
      if (context.panelEpoch === epoch || !context.revalidate) break;
      context.panelEpoch = epoch;
      await context.revalidate();
      if (context.controller.signal.aborted) throw context.reason();
      if (this.panelMode === "active" && this.panelEpoch === epoch) break;
    }
    const remaining = context.budget.remainingMs();
    if (remaining <= 0) throw this.timeoutFailure();
    const limit = Math.max(1, Math.min(timeoutMs, remaining));
    const rpc = this.client.request<T>(method, params, limit, threadId, cancelOnTimeout);
    const signal = context.controller.signal;
    return new Promise<T>((resolve, reject) => {
      let cleanup = () => {};
      const abort = () => {
        cleanup();
        reject(context.reason());
      };
      cleanup = () => signal.removeEventListener("abort", abort);
      signal.addEventListener("abort", abort, { once: true });
      rpc.then(
        (value) => {
          cleanup();
          if (signal.aborted) reject(context.reason());
          else resolve(value);
        },
        (error: unknown) => {
          cleanup();
          if (signal.aborted) reject(context.reason());
          else reject(error);
        },
      );
    });
  }
  private scheduleRequest(
    threadId: string,
    action: DesktopComputerAction,
  ): ComputerSchedulerRequest {
    if (action.kind === "native") {
      const target = nativeWindowId(action.command);
      if (nativeReadOps.has(action.command.op)) return { threadId, mode: "read", target };
      return { threadId, mode: "write", target: target ?? "*" };
    }
    if (readOnly.has(action.kind)) {
      if (action.kind === "screenshot" || action.kind === "zoom" || action.kind === "uiTree")
        return { threadId, mode: "read", target: action.windowId };
      return { threadId, mode: "read", target: undefined };
    }
    if (action.kind === "element")
      return {
        threadId,
        mode: "write",
        target: this.elementWindows.get(action.ref)?.windowId ?? "*",
      };
    if ("windowId" in action) return { threadId, mode: "write", target: action.windowId };
    return { threadId, mode: "write", target: "*" };
  }
  private delivery(requested?: DesktopComputerDelivery): DesktopComputerDelivery {
    return requested ?? "background";
  }
  private forgetWindowTargets(threadId: string) {
    for (const [id, target] of this.approvedWindows)
      if (target.threadId === threadId) this.approvedWindows.delete(id);
    for (const [ref, target] of this.elementWindows)
      if (target.threadId === threadId) this.elementWindows.delete(ref);
  }
  private async currentTarget(threadId: string, windowId: string) {
    const windows = await this.identifyWindows(await this.rpc(threadId, "windows", {}), windowId);
    this.rememberPanelWindow(threadId, windowId, windows);
    return readComputerTarget(windows, windowId);
  }
  private async identifyWindows(windows: unknown, onlyWindowId?: string): Promise<unknown[]> {
    if (!Array.isArray(windows)) return [];
    if ((this.options.platform ?? process.platform) !== "win32") return windows;
    const targets = windows.map(asComputerRecord).filter((window) => {
      const id = window?.id;
      return (
        typeof id === "string" &&
        validProcessId(window?.pid) &&
        (onlyWindowId === undefined || id === onlyWindowId) &&
        !readComputerTarget([window], id)
      );
    });
    if (targets.length === 0) return windows;
    const pids = targets.flatMap((window) => (validProcessId(window?.pid) ? [window.pid] : []));
    const starts = await (this.options.readProcessStarts ?? readWindowsProcessStarts)(pids);
    return windows.map((window: unknown) => {
      const item = asComputerRecord(window);
      const id = item?.id;
      if (
        typeof id !== "string" ||
        (onlyWindowId !== undefined && id !== onlyWindowId) ||
        !validProcessId(item?.pid) ||
        readComputerTarget([item], id)
      )
        return window;
      const processStart = starts.get(item.pid);
      return processStart === undefined
        ? window
        : { ...item, identity: { windowNumber: id, pid: item.pid, processStart } };
    });
  }
  private async verifyAuthorizedWindow(target: AuthorizedWindow, guard: () => void) {
    guard();
    const current = await this.currentTarget(target.threadId, target.windowId);
    guard();
    if (!sameComputerTarget(current, target.identity)) {
      await this.releaseForegroundWindow(target.threadId, target.windowId);
      throw {
        code: "stale-ref",
        message: "The authorized window or process changed.",
        recovery: "Refresh computer_windows and inspect the selected window again.",
      };
    }
  }
  private assertForegroundAvailable(threadId: string) {
    if (this.foregroundOwner !== undefined && this.foregroundOwner.threadId !== threadId)
      throw {
        code: "busy",
        message: "Another thread holds foreground control.",
        recovery: "Retry after it finishes.",
      };
  }
  private async approveTarget(
    caller: ComputerCaller,
    windowId: string,
    identity: DesktopComputerWorkflowIdentity,
    options: { resumeWorkflow?: true; write?: boolean; foregroundReason?: string } = {},
  ) {
    if (!this.options.authorizeTarget) return;
    if (options.foregroundReason !== undefined) this.assertForegroundAvailable(caller.threadId);
    await this.dropStaleForeground(caller.threadId, windowId, identity);
    let consent: ForegroundConsent | undefined;
    if (options.foregroundReason !== undefined) {
      const active = this.executions.get(caller.threadId);
      const reusable = await this.foregroundReusable(caller.threadId, windowId, identity);
      if (
        !reusable &&
        active &&
        !this.stopped &&
        !this.panelBlocked() &&
        !active.controller.signal.aborted &&
        !active.signal?.aborted
      ) {
        consent = {
          threadId: caller.threadId,
          windowId,
          identity,
          reason: options.foregroundReason,
          execution: active,
          approved: false,
          revoked: false,
        };
        this.discardForegroundConsent(active.foreground);
        active.foreground = consent;
      }
    }
    const signal = this.executions.get(caller.threadId)?.signal;
    let allowed: boolean;
    try {
      allowed = await this.approvalWait(caller.threadId, () =>
        this.withPrompt(caller.threadId, signal, (promptSignal) =>
          this.options.authorizeTarget!({
            ...caller,
            ...identity,
            windowId,
            ...(options.resumeWorkflow ? { resumeWorkflow: options.resumeWorkflow } : {}),
            ...(options.write === undefined ? {} : { write: options.write }),
            ...(consent
              ? {
                  foreground: {
                    reason: consent.reason,
                    approved: () => this.recordForegroundApproval(consent!),
                  },
                }
              : {}),
            signal: promptSignal,
          }),
        ),
      );
    } catch (error) {
      this.discardForegroundConsent(consent);
      throw error;
    }
    const context = this.executions.get(caller.threadId);
    if (this.stopped) {
      this.discardForegroundConsent(consent);
      throw { code: "stopped", message: "Computer control is stopped." };
    }
    if (context?.controller.signal.aborted) {
      this.discardForegroundConsent(consent);
      throw context.reason();
    }
    if (this.panelMode === "stopped") {
      this.discardForegroundConsent(consent);
      throw { code: "stopped", message: "Computer control is stopped for this thread." };
    }
    if (!allowed) {
      this.discardForegroundConsent(consent);
      throw {
        code: "declined",
        message: "The user did not authorize computer access to this target. Nothing was sent.",
      };
    }
    if (this.panelTargets.get(caller.threadId)?.windowId !== windowId)
      this.panelFocus.delete(caller.threadId);
    this.panelTargets.set(caller.threadId, { windowId, threadId: caller.threadId, identity });
    this.bumpPanelRevision(caller.threadId);
  }
  private async authorizeAction(
    caller: ComputerCaller,
    action: DesktopComputerAction,
    guard: () => void,
  ): Promise<AuthorizedWindow | undefined> {
    if (!this.options.authorizeTarget) return undefined;
    if (
      action.kind === "status" ||
      action.kind === "workflowStatus" ||
      action.kind === "windows" ||
      action.kind === "browserLink"
    )
      return undefined;
    guard();
    const known = action.kind === "element" ? this.elementWindows.get(action.ref) : undefined;
    if (action.kind === "element" && known?.threadId !== caller.threadId)
      throw {
        code: "stale-ref",
        message: "This accessibility reference has no verified target for this thread.",
        recovery: "Read computer_ui_tree again and use a fresh reference.",
      };
    if (action.kind === "native") {
      const windowId = nativeWindowId(action.command);
      if (windowId === undefined) {
        guard();
        return undefined;
      }
      const identity = await this.currentTarget(caller.threadId, windowId);
      if (!identity)
        throw { code: "not-found", message: "Cox could not identify the selected window." };
      const target = { windowId, identity, threadId: caller.threadId };
      await this.approveTarget(caller, windowId, identity, { write: true });
      await this.verifyAuthorizedWindow(target, guard);
      return this.recordApproved(caller.threadId, windowId, identity);
    }
    const windowId = action.kind === "element" ? known!.windowId : action.windowId;
    const identity = known?.identity ?? (await this.currentTarget(caller.threadId, windowId));
    if (!identity)
      throw { code: "stale-ref", message: "Cox could not identify the selected window." };
    const target = { windowId, identity, threadId: caller.threadId };
    if (known) await this.verifyAuthorizedWindow(target, guard);
    const explicit = this.explicitForeground(action);
    await this.approveTarget(caller, windowId, identity, {
      write: !readOnly.has(action.kind),
      ...(explicit && explicit.windowId === windowId ? { foregroundReason: explicit.reason } : {}),
    });
    await this.verifyAuthorizedWindow(target, guard);
    return this.recordApproved(caller.threadId, windowId, identity);
  }
  execute(
    request: {
      threadId: string;
      threadTitle: string;
      agent: string;
      action: DesktopComputerAction;
    },
    signal?: AbortSignal,
  ) {
    if (request.action.kind === "workflowStatus")
      return Promise.resolve(this.workflowCheckpoints.status(request.threadId));
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    const outcome = Promise.withResolvers<unknown>();
    const timing = makeWorkflowTiming(() => this.now());
    let settled = false;
    let cancelled = false;
    let activeForm = false;
    let started = false;
    let release: (() => void) | undefined;
    let cancelError: unknown;
    let onAbort: (() => void) | undefined;
    const controller = new AbortController();
    const readOnlyAction = readOnly.has(request.action.kind);
    const clearSignal = () => {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    };
    const resolveOnce = (value: unknown) => {
      if (settled) return;
      settled = true;
      clearSignal();
      outcome.resolve(value);
    };
    const rejectOnce = (error: unknown) => {
      if (settled) return;
      settled = true;
      clearSignal();
      outcome.reject(error);
    };
    const currentError = () =>
      cancelError ?? { code: "cancelled", message: "Thread action was cancelled." };
    let ticket: ComputerScheduleTicket | undefined;
    const cancel = (error: unknown) => {
      if (cancelled) return;
      cancelled = true;
      cancelError = error;
      this.cancelForegroundAttempt(request.threadId);
      controller.abort(error);
      this.cancelPrompts(request.threadId, error);
      ticket?.cancel(error);
      if (started) {
        this.client.cancel(request.threadId);
        if (!activeForm) release?.();
      }
      if (!activeForm) rejectOnce(error);
    };
    onAbort = () => cancel(abortReason(signal!));
    signal?.addEventListener("abort", onAbort, { once: true });
    const scheduled = this.scheduleRequest(request.threadId, request.action);
    ticket = this.scheduler.acquire(scheduled);
    const run = async (granted: () => void) => {
      release = granted;
      if (cancelled) {
        granted();
        return;
      }
      started = true;
      timing.startExecution();
      const budget = new ComputerExecutionBudget(() => this.now(), COMPUTER_EXECUTION_BUDGET_MS);
      const active: ActiveExecution = {
        budget,
        timing,
        controller,
        signal,
        kind: request.action.kind,
        panelEpoch: this.panelEpoch,
        reason: currentError,
      };
      this.executions.set(request.threadId, active);
      this.activeCancels.set(request.threadId, cancel);
      this.panelOwners.set(request.threadId, request.agent);
      const cleanupRun = () => {
        if (active.foreground) this.discardForegroundConsent(active.foreground);
        if (this.activeCancels.get(request.threadId) === cancel)
          this.activeCancels.delete(request.threadId);
        if (this.executions.get(request.threadId) === active)
          this.executions.delete(request.threadId);
        clearSignal();
        release?.();
        release = undefined;
      };
      if (this.stopped && !readOnlyAction) {
        rejectOnce({
          code: "stopped",
          message: "Computer control is stopped.",
          recovery: "Resume computer control in Cox Settings.",
        });
        cleanupRun();
        return;
      }
      if (!readOnlyAction && !this.options.state().ready) {
        const missing = missingPermissions(this.options.state());
        rejectOnce(
          missing.length > 0
            ? {
                code: "permission",
                message: "Computer control is waiting for system permission.",
                missing,
                recovery: PERMISSION_RECOVERY,
              }
            : {
                code: "unavailable",
                message: `Computer control is not ready (engine: ${this.options.state().engine}).`,
                recovery:
                  "Ask the user to choose Re-check in Cox Settings → Tools → Computer control, or to restart Cox.",
              },
        );
        cleanupRun();
        return;
      }
      this.options.showOperation({
        threadId: request.threadId,
        threadTitle: request.threadTitle,
        agent: request.agent,
        state: "operating",
        step: request.action.kind,
      });
      const checkLive = () => {
        if (
          this.stopped &&
          (!readOnlyAction ||
            (this.options.authorizeTarget &&
              request.action.kind !== "status" &&
              request.action.kind !== "windows"))
        )
          throw { code: "stopped", message: "Computer control is stopped." };
        if (cancelled) throw currentError();
        if (budget.remainingMs() <= 0) throw this.timeoutFailure();
      };
      const revalidateTarget = async (
        windowId: string,
        identity: DesktopComputerWorkflowIdentity,
        write: boolean,
      ) => {
        const target = { windowId, identity, threadId: request.threadId };
        await this.verifyAuthorizedWindow(target, checkLive);
        await this.approveTarget(request, windowId, identity, {
          resumeWorkflow: true,
          write,
        });
        await this.verifyAuthorizedWindow(target, checkLive);
        this.recordApproved(request.threadId, windowId, identity);
      };
      try {
        await this.waitPanelActive(request.threadId, active);
        checkLive();
        const safeMacWrite =
          backgroundInput.has(request.action.kind) &&
          (await this.safeMacActiveElementWrite(request, checkLive));
        if (request.action.kind === "workflow") {
          activeForm = true;
          const action = request.action;
          const session = this.workflowCheckpoints.begin(
            request.threadId,
            action,
            action.resumeToken,
          );
          let approved = false;
          const guard = () => {
            checkLive();
            if (!this.options.state().ready)
              throw { code: "permission", message: "Computer control is no longer ready." };
            if (approved && (this.options.userIdleMs?.() ?? Infinity) < USER_PAUSE_MS)
              throw {
                code: "user-intervened",
                message:
                  "The user is active. No further workflow steps were attempted. Nothing further was sent.",
              };
          };
          active.revalidate = () => revalidateTarget(action.windowId, action.identity, true);
          const result = await executeComputerWorkflow(action, {
            guard,
            requireForeground: async () => {
              await this.verifyForegroundTarget(request.threadId, action.windowId, action.identity);
              guard();
            },
            checkpoint: session.checkpoint,
            textWriteMayFocus: (this.options.platform ?? process.platform) === "win32",
            authorize: async (identity) => {
              if (!this.options.authorizeTarget)
                throw {
                  code: "unavailable",
                  message: "The workflow requires window-scoped approval.",
                };
              await this.approveTarget(
                request,
                action.windowId,
                identity,
                action.resumeToken === undefined
                  ? { write: true }
                  : { resumeWorkflow: true, write: true },
              );
              this.recordApproved(request.threadId, action.windowId, identity);
              await this.holdForUserPause(request, () => cancelled, {
                code:
                  action.delivery === "foreground" ? "user-intervened" : "background-unavailable",
                subject:
                  action.delivery === "foreground" ? "foreground workflow input" : "workflow input",
              });
              checkLive();
              approved = true;
            },
            wait: (ms) => this.waitMs(request.threadId, ms),
            rpc: (method, params, timeoutMs) =>
              timing.tool(async () => {
                const result = await this.request(
                  request.threadId,
                  method,
                  params,
                  Math.min(FORM_RPC_LIMIT_MS, timeoutMs ?? Infinity),
                  true,
                );
                if (method === "ax.node") {
                  const node = asComputerRecord(result);
                  if (node) this.recordNodeFocus(request.threadId, action.windowId, node, "select");
                }
                if (method === "windows") {
                  const identified = await this.identifyWindows(result, action.windowId);
                  this.rememberPanelWindow(request.threadId, action.windowId, identified);
                  return identified;
                }
                return result;
              }),
            failure: (error) => this.formFailure(error),
            now: () => this.now(),
            progress: (completed, total) =>
              this.options.showOperation({
                threadId: request.threadId,
                threadTitle: request.threadTitle,
                agent: request.agent,
                state: "operating",
                step: `workflow:${completed}/${total}`,
              }),
          });
          resolveOnce({
            ...result,
            checkpoint: session.finish(result),
            timing: timing.finish(),
          });
        } else if (request.action.kind === "fillForm") {
          if ((this.options.platform ?? process.platform) === "win32")
            throw {
              code: "background-unavailable",
              message:
                "Windows native value writes may take keyboard focus. Cox did not send them.",
              recovery:
                "Use a deliberately linked browser, or ask for foreground control and use a foreground workflow.",
            };
          const target = await this.authorizeAction(request, request.action, checkLive);
          if (target) {
            active.revalidate = () => revalidateTarget(target.windowId, target.identity, true);
          }
          await this.holdForUserPause(request, () => cancelled, {
            code: "background-unavailable",
            subject: "form input",
          });
          checkLive();
          if (target) await this.verifyAuthorizedWindow(target, checkLive);
          activeForm = true;
          const action = request.action;
          const result = await fillComputerForm(action, {
            guard: () => {
              checkLive();
              if (!this.options.state().ready)
                throw { code: "permission", message: "Computer control is no longer ready." };
              if ((this.options.userIdleMs?.() ?? Infinity) < USER_PAUSE_MS)
                throw {
                  code: "user-intervened",
                  message:
                    "The user is active. No further fields were touched. Nothing further was sent.",
                  recovery: "Inspect the current state before resuming.",
                };
            },
            rpc: (method, params) =>
              timing.tool(() =>
                this.request(request.threadId, method, params, FORM_RPC_LIMIT_MS, true),
              ),
            failure: (error) => this.formFailure(error),
            progress: (completed, total) =>
              this.options.showOperation({
                threadId: request.threadId,
                threadTitle: request.threadTitle,
                agent: request.agent,
                state: "operating",
                step: `fillForm:${completed}/${total}`,
              }),
          });
          const image = "capture" in result ? captureImage(result.capture) : undefined;
          if (image) this.frames.set(action.windowId, image);
          resolveOnce({ ...result, timing: timing.finish() });
        } else {
          const target = await this.authorizeAction(request, request.action, checkLive);
          if (target) {
            active.revalidate = () => revalidateTarget(target.windowId, target.identity, true);
          }
          const action = request.action;
          if (backgroundInput.has(action.kind) && !safeMacWrite) {
            const foregroundDelivery =
              (action.kind === "click" ||
                action.kind === "type" ||
                action.kind === "press" ||
                action.kind === "scroll") &&
              this.delivery(action.delivery) === "foreground";
            if (!foregroundDelivery) {
              const foregroundElement =
                action.kind === "element" && action.delivery === "foreground";
              await this.holdForUserPause(request, () => cancelled, {
                code: foregroundElement ? "user-intervened" : "background-unavailable",
                subject: foregroundElement ? "foreground element input" : "background input",
              });
            }
          }
          const verify = async () => {
            if (target) await this.verifyAuthorizedWindow(target, checkLive);
            checkLive();
          };
          resolveOnce(await this.traced(request, target, verify, checkLive));
        }
      } catch (error) {
        if (cancelled && !activeForm) {
          rejectOnce(currentError());
          return;
        }
        const known =
          typeof error === "object" &&
          error !== null &&
          "code" in error &&
          typeof error.code === "string"
            ? (error as {
                code: string;
                message?: string;
                missing?: DesktopComputerPermission[];
                recovery?: string;
              })
            : undefined;
        if (known && known.code !== "engine") {
          rejectOnce({ ...known, message: known.message ?? known.code });
          return;
        }
        if (
          budget.remainingMs() <= 0 ||
          (!(error instanceof EngineRpcError) &&
            error instanceof Error &&
            error.message.includes("timed out"))
        ) {
          rejectOnce(this.timeoutFailure());
          return;
        }
        const mapped = error instanceof EngineRpcError ? engineFailure(error) : undefined;
        if (error instanceof EngineRpcError && error.code === -32017) {
          rejectOnce(
            cancelled
              ? currentError()
              : { code: "cancelled", message: "The computer engine cancelled the operation." },
          );
        } else if (
          error instanceof EngineRpcError &&
          error.code === -32000 &&
          (this.options.platform ?? process.platform) === "win32"
        ) {
          rejectOnce({
            code: "permission",
            message:
              "The target window belongs to an app running as administrator, and Windows blocks input to it from Cox.",
            recovery: ELEVATED_TARGET_RECOVERY,
          });
        } else if (
          error instanceof EngineRpcError &&
          (error.code === -32000 || error.code === -32029)
        ) {
          const state = await this.options.refreshState();
          const missing = missingPermissions(state);
          rejectOnce({
            code: "permission",
            message: error.message,
            missing:
              missing.length > 0
                ? missing
                : error.code === -32029
                  ? ["screenRecording"]
                  : ["accessibility"],
            recovery: PERMISSION_RECOVERY,
          });
        } else if (error instanceof EngineRpcError && error.code === -32015) {
          this.latchFromEngine();
          rejectOnce({
            code: "stopped",
            message: "The user stopped computer control.",
            recovery: "Resume computer control in Cox Settings → Tools.",
          });
        } else if (mapped) {
          if (mapped.code === "control-required" || mapped.code === "stale-ref")
            void this.releaseForeground(request.threadId);
          rejectOnce(mapped);
        } else
          rejectOnce({
            code: "engine",
            message: error instanceof Error ? error.message : String(error),
          });
      } finally {
        cleanupRun();
      }
    };
    ticket.promise.then(
      (granted) => {
        void run(granted);
      },
      (error: unknown) => {
        rejectOnce(cancelled ? currentError() : error);
      },
    );
    return outcome.promise;
  }
  private formFailure(error: unknown): ComputerFailure {
    if (error instanceof EngineRpcError) {
      if (error.code === -32017)
        return { code: "cancelled", message: "The computer operation was cancelled." };
      if (error.code === -32015) {
        this.latchFromEngine();
        return { code: "stopped", message: "The user stopped computer control." };
      }
      if (error.code === -32000 || error.code === -32029)
        return {
          code: "permission",
          message: "Computer control or the target window is missing permission.",
          recovery: PERMISSION_RECOVERY,
        };
      const mapped = engineFailure(error);
      if (mapped)
        return {
          code: mapped.code,
          message: "The computer engine stopped the form operation.",
          ...(mapped.recovery ? { recovery: mapped.recovery } : {}),
        };
    }
    if (typeof error === "object" && error !== null && "code" in error && "message" in error)
      return error as ComputerFailure;
    const timeout = error instanceof Error && error.message.includes("timed out");
    return {
      code: timeout ? "timeout" : "engine",
      message: timeout
        ? "The app did not answer within the form operation time limit."
        : "The computer engine could not finish the form operation.",
      recovery: "Inspect the current window before resuming.",
    };
  }
  async preview(windowId: string) {
    const frame = this.frames.get(windowId);
    if (!frame || frame.width === 0 || frame.height === 0) return undefined;
    if (this.options.authorizeTarget) {
      const target = this.approvedWindows.get(windowId);
      if (
        this.stopped ||
        !target ||
        !sameComputerTarget(await this.currentTarget(target.threadId, windowId), target.identity) ||
        this.approvedWindows.get(windowId) !== target ||
        this.stopped
      )
        return undefined;
    }
    const result = await this.client.request("captureRegion", {
      target: windowId,
      region: { x: 0, y: 0, width: frame.width, height: frame.height },
      ...(frame.frameId === null ? {} : { frameId: frame.frameId }),
      caps: { maxWidth: 640, maxHeight: 480 },
    });
    return captureImage(result);
  }
  private rpc<T>(threadId: string, method: string, params: unknown = {}) {
    return this.request<T>(threadId, method, params, 20_000, false);
  }
  private async waitForUserPause(
    request: { threadId: string; threadTitle: string; agent: string },
    cancelled: () => boolean,
  ): Promise<"ok" | "busy" | "stopped" | "cancelled" | "paused"> {
    const stopReason = (): "cancelled" | "stopped" | "paused" | undefined => {
      if (cancelled()) return "cancelled";
      if (this.stopped) return "stopped";
      if (this.panelMode === "stopped") return "stopped";
      if (this.panelMode === "paused") return "paused";
      return undefined;
    };
    const initial = stopReason();
    if (initial) return initial;
    const idle = this.options.userIdleMs;
    if (!idle || idle() >= USER_PAUSE_MS) return "ok";
    this.options.showOperation({
      threadId: request.threadId,
      threadTitle: request.threadTitle,
      agent: request.agent,
      state: "operating",
      step: "waiting-user",
    });
    for (let waited = 0; waited < USER_PAUSE_LIMIT_MS; waited += USER_PAUSE_POLL_MS) {
      try {
        await this.waitMs(request.threadId, USER_PAUSE_POLL_MS);
      } catch (error) {
        if (cancelled()) return "cancelled";
        throw error;
      }
      const reason = stopReason();
      if (reason) return reason;
      if (idle() >= USER_PAUSE_MS) return "ok";
    }
    return "busy";
  }
  private async holdForUserPause(
    request: { threadId: string; threadTitle: string; agent: string },
    cancelled: () => boolean,
    options: { code: "background-unavailable" | "user-intervened"; subject: string },
  ) {
    const paused = await this.idleWait(request.threadId, () =>
      this.waitForUserPause(request, cancelled),
    );
    if (paused === "stopped")
      throw {
        code: "stopped",
        message: "Computer control is stopped.",
        recovery: "Resume computer control in Cox Settings.",
      };
    if (paused === "cancelled") {
      const context = this.executions.get(request.threadId);
      throw context?.reason() ?? { code: "cancelled", message: "Thread action was cancelled." };
    }
    if (paused === "busy")
      throw {
        code: options.code,
        message: `The user is actively using the computer, so Cox held back the ${options.subject}. Nothing was sent.`,
        recovery: "Inspect the current state before retrying.",
      };
    if (paused === "paused")
      throw {
        code: "user-intervened",
        message: `The user paused computer control, so Cox held back the ${options.subject}. Nothing was sent.`,
        recovery: "Inspect the current state before retrying.",
      };
    const context = this.executions.get(request.threadId);
    if (context?.controller.signal.aborted) throw context.reason();
    if (this.stopped)
      throw {
        code: "stopped",
        message: "Computer control is stopped.",
        recovery: "Resume computer control in Cox Settings.",
      };
    if (this.panelMode === "stopped")
      throw {
        code: "stopped",
        message: "Computer control is stopped for this thread.",
        recovery: "Resume computer control before continuing.",
      };
    if (this.panelMode === "user")
      throw {
        code: "user-intervened",
        message: "The user has taken control of the computer.",
      };
    if (this.panelMode === "paused")
      throw {
        code: "user-intervened",
        message: `The user paused computer control, so Cox held back the ${options.subject}. Nothing was sent.`,
        recovery: "Inspect the current state before retrying.",
      };
  }
  private async keyWindow(threadId: string) {
    return keyWindow(
      await this.request<unknown>(threadId, "windows", {}, 5_000, false).catch(() => null),
    );
  }
  private async verifyForegroundTarget(
    threadId: string,
    windowId: string,
    identity: DesktopComputerWorkflowIdentity,
  ) {
    const denied = {
      code: "control-required",
      message: "A current user-approved foreground grant for the active window is required.",
      recovery:
        "Do not raise the window again automatically. Ask the user to select or approve the intended window.",
    };
    const grant = this.foregroundGrant(threadId, windowId);
    if (!grant || !this.foregroundGrantMatches(threadId, windowId, identity)) {
      if (grant) await this.releaseForegroundWindow(threadId, windowId);
      throw denied;
    }
    const windows = await this.identifyWindows(await this.rpc(threadId, "windows", {}), windowId);
    const focused = Array.isArray(windows)
      ? windows.filter((window) => asComputerRecord(window)?.focused === true)
      : [];
    const target = focused.length === 1 ? asComputerRecord(focused[0]) : undefined;
    const current = Array.isArray(windows) ? readComputerTarget(windows, windowId) : undefined;
    if (
      target?.id !== windowId ||
      target?.pid !== identity.pid ||
      !current ||
      !sameComputerTarget(current, identity)
    ) {
      await this.releaseForegroundWindow(threadId, windowId);
      throw denied;
    }
  }
  private async safeMacActiveElementWrite(
    request: {
      threadId: string;
      threadTitle: string;
      agent: string;
      action: DesktopComputerAction;
    },
    guard: () => void,
  ): Promise<boolean> {
    const action = request.action;
    if (
      (this.options.platform ?? process.platform) !== "darwin" ||
      action.kind !== "element" ||
      action.action !== "setValue" ||
      action.delivery === "foreground"
    )
      return false;
    const target = this.elementWindows.get(action.ref);
    if (!target || target.threadId !== request.threadId) return false;
    return this.safeMacBackgroundWrite(request, target, guard);
  }
  private async safeMacBackgroundWrite(
    request: {
      threadId: string;
      threadTitle: string;
      agent: string;
      action: DesktopComputerAction;
    },
    target: AuthorizedWindow,
    guard: () => void,
  ): Promise<boolean> {
    const action = request.action;
    if (
      (this.options.platform ?? process.platform) !== "darwin" ||
      action.kind !== "element" ||
      action.action !== "setValue" ||
      action.delivery === "foreground" ||
      (this.options.userIdleMs?.() ?? Infinity) >= USER_PAUSE_MS
    )
      return false;
    guard();
    const node = asComputerRecord(await this.rpc(request.threadId, "ax.node", { ref: action.ref }));
    guard();
    if (
      !node ||
      node.ref !== action.ref ||
      isProtectedComputerNode(node) ||
      ![node.role, node.nativeRole].some(
        (role) => typeof role === "string" && ORDINARY_TEXT_ROLE.test(role),
      )
    )
      return false;
    return this.macWriteTargetIsUnfocused(request.threadId, target, guard);
  }
  private async macWriteTargetIsUnfocused(
    threadId: string,
    target: AuthorizedWindow,
    guard: () => void,
  ): Promise<boolean> {
    guard();
    const windows = await this.rpc(threadId, "windows", {});
    guard();
    if (!Array.isArray(windows)) return false;
    const focused = windows.map(asComputerRecord).filter((window) => window?.focused === true);
    return !focused.some(
      (window) => window?.id === target.windowId || window?.pid === target.identity.pid,
    );
  }
  private async requireNativeForeground(
    threadId: string,
    windowId: string,
    identity: DesktopComputerWorkflowIdentity | undefined,
    guard: () => void,
  ): Promise<void> {
    guard();
    const grant = this.foregroundGrant(threadId, windowId);
    const matches =
      grant !== undefined &&
      (identity === undefined ||
        (grant.identity !== undefined && sameComputerTarget(grant.identity, identity)));
    if (!matches) {
      if (grant) await this.releaseForegroundWindow(threadId, windowId);
      throw {
        code: "control-required",
        message: "A current user-approved foreground grant for the target window is required.",
        recovery:
          "Ask the user to approve foreground control for this exact window before retrying.",
      };
    }
    guard();
  }
  private async confirmNativeAction(
    threadId: string,
    detail: string,
    guard: () => void,
  ): Promise<boolean> {
    guard();
    const confirm = this.options.confirmNative;
    if (!confirm) return false;
    const context = this.executions.get(threadId);
    const answer = await this.approvalWait(threadId, () =>
      this.withPrompt(threadId, context?.signal, (promptSignal) => {
        const { promise, resolve, reject } = Promise.withResolvers<boolean>();
        const abort = () => reject(abortReason(promptSignal));
        if (promptSignal.aborted) abort();
        else promptSignal.addEventListener("abort", abort, { once: true });
        Promise.resolve()
          .then(() => confirm(detail, promptSignal))
          .then(
            (value) => {
              promptSignal.removeEventListener("abort", abort);
              if (promptSignal.aborted) reject(abortReason(promptSignal));
              else resolve(value);
            },
            (error: unknown) => {
              promptSignal.removeEventListener("abort", abort);
              reject(promptSignal.aborted ? abortReason(promptSignal) : error);
            },
          );
        return promise;
      }),
    );
    guard();
    return answer === true;
  }
  private async runNative(
    request: { threadId: string; threadTitle: string; agent: string },
    action: Extract<DesktopComputerAction, { kind: "native" }>,
    verify: () => Promise<void>,
    guard: () => void,
    authorized?: AuthorizedWindow,
  ): Promise<unknown> {
    const command = action.command;
    const windowId = nativeWindowId(command);
    const pngBase64 = action.pngBase64;
    const nativeGuard = () => {
      guard();
      if (!this.options.state().ready)
        throw {
          code: "permission",
          message: "Computer control is no longer ready.",
          recovery: PERMISSION_RECOVERY,
        };
    };
    const context: NativeContext = {
      threadId: request.threadId,
      ...(pngBase64 === undefined ? {} : { pngBase64 }),
      platform: this.options.platform ?? process.platform,
      guard: nativeGuard,
      verify: async () => {
        await verify();
        nativeGuard();
      },
      requireForeground: async () => {
        if (windowId === undefined)
          throw {
            code: "control-required",
            message: "Foreground control requires a window-scoped native command.",
            recovery: "Use a window-scoped native command or ask the user.",
          };
        await this.requireNativeForeground(
          request.threadId,
          windowId,
          authorized?.identity,
          nativeGuard,
        );
      },
      rpc: (method, params) => this.rpc(request.threadId, method, params),
      confirm: (detail) => this.confirmNativeAction(request.threadId, detail, nativeGuard),
      state: () => this.options.state(),
      windows: async () => {
        nativeGuard();
        const windows = await this.identifyWindows(
          await this.rpc(request.threadId, "windows", {}),
          windowId,
        );
        nativeGuard();
        return windows;
      },
    };
    nativeGuard();
    await verify();
    nativeGuard();
    return executeNative(command, context);
  }
  private async elementRole(threadId: string, ref: string) {
    const known = this.roles.get(ref);
    if (known !== undefined) return known;
    if (this.options.authorizeTarget) return null;
    const node = await this.request<unknown>(threadId, "ax.node", { ref }, 20_000, false).catch(
      () => null,
    );
    return typeof node === "object" &&
      node !== null &&
      "role" in node &&
      typeof node.role === "string"
      ? node.role
      : null;
  }
  private rememberRoles(nodes: unknown) {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes)
      if (
        typeof node === "object" &&
        node !== null &&
        "ref" in node &&
        "role" in node &&
        typeof node.ref === "string" &&
        typeof node.role === "string"
      )
        this.roles.set(node.ref, node.role);
  }
  private rememberTargetReferences(value: unknown, target: AuthorizedWindow | undefined) {
    if (!target) return;
    const pending = [value];
    let visited = 0;
    while (pending.length > 0 && visited++ < 1024) {
      const next = pending.pop();
      if (Array.isArray(next)) {
        for (let index = 0; index < Math.min(next.length, 1024); index++) pending.push(next[index]);
        continue;
      }
      const node = asComputerRecord(next);
      if (!node) continue;
      if (typeof node.ref === "string" && node.ref.length > 0) {
        this.elementWindows.set(node.ref, target);
        if (this.elementWindows.size > 4096) {
          const oldest = this.elementWindows.keys().next().value;
          if (oldest !== undefined) this.elementWindows.delete(oldest);
        }
      }
      pending.push(node.children, node.nodes, node.root, node.tree);
    }
  }
  private async traced(
    request: {
      threadId: string;
      threadTitle: string;
      agent: string;
      action: DesktopComputerAction;
    },
    target: AuthorizedWindow | undefined,
    verify: () => Promise<void>,
    guard: () => void,
  ) {
    const trace = this.options.trace;
    const action = request.action;
    if (!trace || !tracedKinds.has(action.kind))
      return this.perform(request, target, verify, guard);
    const started = performance.now();
    const keyWindowBefore = await this.keyWindow(request.threadId);
    const role =
      action.kind === "element" ? await this.elementRole(request.threadId, action.ref) : undefined;
    const delivery =
      action.kind === "click" ||
      action.kind === "type" ||
      action.kind === "press" ||
      action.kind === "scroll"
        ? this.delivery(action.delivery)
        : undefined;
    const finish = async (outcome: string) =>
      trace({
        atEpochMs: Math.round(performance.timeOrigin + started),
        threadId: request.threadId,
        agent: request.agent,
        kind: action.kind,
        ...(action.kind === "element" ? { elementAction: action.action, role } : {}),
        ...(delivery ? { delivery } : {}),
        keyWindowBefore,
        keyWindowAfter: await this.keyWindow(request.threadId),
        durationMs: Math.round(performance.now() - started),
        outcome,
      });
    try {
      const result = await this.perform(request, target, verify, guard);
      await finish("ok");
      return result;
    } catch (error) {
      await finish(
        error instanceof EngineRpcError
          ? `engine:${error.code}`
          : typeof error === "object" && error !== null && "code" in error
            ? String(error.code)
            : "error",
      );
      throw error;
    }
  }
  private async grantForeground(
    request: { threadId: string; threadTitle: string; agent: string },
    windowId: string,
    reason: string,
    verify: () => Promise<void>,
    identity?: DesktopComputerWorkflowIdentity,
  ) {
    this.assertForegroundAvailable(request.threadId);
    if (await this.foregroundReusable(request.threadId, windowId, identity)) {
      await verify();
      return { windowId, foreground: true, raised: false };
    }
    const reserved = this.foregroundOwner === undefined;
    const owner = this.foregroundOwner ?? { threadId: request.threadId };
    if (reserved) this.foregroundOwner = owner;
    const attempt = { threadId: request.threadId, reserved, owner };
    this.foregroundAttempt = attempt;
    let attempted = false;
    try {
      const consent = this.consumeForegroundConsent(request.threadId, windowId, reason, identity);
      let allowed = consent !== undefined;
      if (!consent) {
        this.options.showOperation({
          threadId: request.threadId,
          threadTitle: request.threadTitle,
          agent: request.agent,
          state: "waiting-confirmation",
          step: reason,
        });
        const signal = this.executions.get(request.threadId)?.signal;
        allowed = await this.approvalWait(request.threadId, () =>
          this.withPrompt(request.threadId, signal, (promptSignal) =>
            this.options.confirmForeground({
              agent: request.agent,
              threadTitle: request.threadTitle,
              windowId,
              reason,
              ...(identity ? { app: identity.app, title: identity.title } : {}),
              signal: promptSignal,
            }),
          ),
        );
      }
      const context = this.executions.get(request.threadId);
      const liveGuard = () => {
        if (this.stopped) throw { code: "stopped", message: "Computer control is stopped." };
        if (context?.controller.signal.aborted) throw context.reason();
        if (this.panelMode === "stopped")
          throw { code: "stopped", message: "Computer control is stopped for this thread." };
        if (this.panelMode === "user")
          throw {
            code: "user-intervened",
            message: "The user has taken control of the computer.",
          };
      };
      liveGuard();
      if (!allowed)
        throw {
          code: "declined",
          message: "Foreground control was declined. No foreground input was sent.",
          recovery:
            "Do not continue in the foreground; use a background accessibility action instead.",
        };
      await verify();
      const epoch = this.panelEpoch;
      await this.holdForUserPause(request, () => context?.controller.signal.aborted ?? false, {
        code: "user-intervened",
        subject: "foreground input",
      });
      liveGuard();
      if (consent?.revoked || this.panelEpoch !== epoch)
        throw {
          code: "user-intervened",
          message:
            "Computer control changed while Cox waited, so the foreground approval was not used. Nothing was sent.",
          recovery: "Inspect the current state before retrying.",
        };
      await verify();
      this.options.showOperation({
        threadId: request.threadId,
        threadTitle: request.threadTitle,
        agent: request.agent,
        state: "operating",
        step: "foreground",
      });
      await this.rpc(request.threadId, "control.grant", {
        reason,
        confirmationId: randomUUID(),
      });
      attempted = true;
      await verify();
      const handback = await this.captureForegroundHandback(request.threadId, windowId, identity);
      const result = await this.rpc(request.threadId, "raiseWindow", { windowId });
      await verify();
      let granted = this.foregroundWindows.get(request.threadId);
      if (!granted) {
        granted = new Map<string, ForegroundWindow>();
        this.foregroundWindows.set(request.threadId, granted);
      }
      granted.set(windowId, {
        windowId,
        ...(identity ? { identity } : {}),
      });
      if (handback) {
        const previous = this.foregroundHandbacks.get(request.threadId);
        this.foregroundHandbacks.set(
          request.threadId,
          previous
            ? {
                ...previous,
                targetWindowId: handback.targetWindowId,
                target: handback.target,
              }
            : handback,
        );
      }
      return result;
    } catch (error) {
      if (attempted) this.foregroundHandbacks.delete(request.threadId);
      const revoked = attempted && this.foregroundWindows.delete(request.threadId);
      if (revoked) await this.client.request("control.revoke", {}).catch(() => undefined);
      if (this.foregroundOwner === owner && (reserved || revoked)) this.foregroundOwner = undefined;
      throw error;
    } finally {
      if (this.foregroundAttempt === attempt) this.foregroundAttempt = undefined;
    }
  }
  private async inputDelivery(
    request: { threadId: string; threadTitle: string; agent: string },
    action: Extract<DesktopComputerAction, { kind: "click" | "type" | "press" | "scroll" }>,
    verify: () => Promise<void>,
    authorized?: AuthorizedWindow,
  ) {
    const delivery = this.delivery(action.delivery);
    if (
      delivery === "background" &&
      this.options.authorizeTarget &&
      (this.options.platform ?? process.platform) === "darwin"
    )
      throw {
        code: "background-unavailable",
        message: "This macOS input path can borrow keyboard focus, so Cox did not send it.",
        recovery:
          "Use a background accessibility value write or a linked browser, or ask for foreground control.",
      };
    const explicit = this.explicitForeground(action);
    if (delivery === "foreground" && explicit) {
      if (await this.foregroundReusable(request.threadId, action.windowId, authorized?.identity)) {
        await this.holdForUserPause(
          request,
          () => this.executions.get(request.threadId)?.controller.signal.aborted ?? false,
          { code: "user-intervened", subject: "foreground input" },
        );
        await verify();
        if (
          !(await this.foregroundReusable(request.threadId, action.windowId, authorized?.identity))
        )
          throw {
            code: "user-intervened",
            message:
              "The target window or foreground grant changed while Cox waited, so the foreground input was held back. Nothing was sent.",
            recovery: "Inspect the current state before retrying.",
          };
      } else {
        await this.grantForeground(
          request,
          action.windowId,
          explicit.reason,
          verify,
          authorized?.identity,
        );
      }
    }
    return delivery;
  }
  private async windows(threadId: string) {
    if ((this.options.platform ?? process.platform) === "darwin")
      await this.waitMs(threadId, WINDOW_SETTLE_MS);
    const windows = await this.identifyWindows(await this.rpc(threadId, "windows", {}));
    const identify = this.options.appIdentity;
    if (!identify) return windows;
    return Promise.all(
      windows.map(async (window) => {
        if (
          typeof window !== "object" ||
          window === null ||
          !("pid" in window) ||
          typeof window.pid !== "number"
        )
          return window;
        const identity = await identify(window.pid).catch(() => null);
        return identity
          ? { ...window, bundleId: identity.bundleId, bundleName: identity.name }
          : window;
      }),
    );
  }
  private async perform(
    request: {
      threadId: string;
      threadTitle: string;
      agent: string;
      action: DesktopComputerAction;
    },
    authorized: AuthorizedWindow | undefined,
    verify: () => Promise<void>,
    guard: () => void,
  ) {
    const action = request.action;
    if (action.kind === "status") return { state: this.options.state() };
    if (action.kind === "windows") {
      const windows = await this.windows(request.threadId);
      return windows.filter((window) => {
        if (typeof window !== "object" || window === null) return false;
        const fields = window as {
          app?: unknown;
          title?: unknown;
          bundleId?: unknown;
          bundleName?: unknown;
        };
        return (
          matches([fields.app, fields.bundleId, fields.bundleName], action.app) &&
          matches([fields.title], action.title)
        );
      });
    }
    if (
      action.kind === "browserLink" ||
      action.kind === "workflow" ||
      action.kind === "workflowStatus"
    )
      throw { code: "invalid", message: "This request does not use the direct action dispatcher." };
    await verify();
    if (action.kind === "native") {
      const result = await this.runNative(
        { threadId: request.threadId, threadTitle: request.threadTitle, agent: request.agent },
        action,
        verify,
        guard,
        authorized,
      );
      const command = action.command;
      if (command.op === "move" || command.op === "drag" || command.op === "hold_mouse")
        this.recordFramePoint(
          request.threadId,
          command.windowId,
          command.x,
          command.y,
          command.frameId,
          command.op,
        );
      return result;
    }
    if (action.kind === "screenshot") {
      const result = await this.rpc(request.threadId, "capture", { target: action.windowId });
      const image = captureImage(result);
      if (image) this.frames.set(action.windowId, image);
      return result;
    }
    if (action.kind === "zoom") {
      if (!authorized || !this.options.cropWindowImage)
        throw { code: "unavailable", message: "Window-scoped inspection is not available." };
      const image = captureImage(
        await this.rpc(request.threadId, "capture", { target: action.windowId }),
      );
      await verify();
      if (!image || image.mimeType !== "image/png")
        throw { code: "capture-failed", message: "Could not capture the selected window." };
      const { x, y, width, height } = action.region;
      if (
        ![x, y, width, height].every(Number.isSafeInteger) ||
        x < 0 ||
        y < 0 ||
        width < 1 ||
        height < 1 ||
        width > 2048 ||
        height > 2048 ||
        x + width > image.width ||
        y + height > image.height
      )
        throw {
          code: "invalid",
          message: "The inspection region is outside the current window screenshot.",
          recovery: "Take a fresh computer_screenshot and use coordinates inside that image.",
        };
      const data = this.options.cropWindowImage(image, action.region);
      if (!data)
        throw { code: "capture-failed", message: "Could not crop the current window screenshot." };
      return { mimeType: "image/png", data, width, height, frameId: null };
    }
    if (action.kind === "uiTree") {
      const query = {
        ...(action.role === undefined ? {} : { role: action.role }),
        ...(action.title === undefined ? {} : { title: action.title }),
        ...(action.value === undefined ? {} : { value: action.value }),
        ...(action.includeNativeId
          ? { limit: Math.min(12, Math.max(1, action.limit ?? 12)) }
          : action.limit === undefined
            ? {}
            : { limit: action.limit }),
      };
      const nodes =
        Object.keys(query).length === 0 && !authorized
          ? await this.rpc(request.threadId, "ax.snapshot", { target: action.windowId })
          : await this.rpc(request.threadId, "ax.query", {
              target: action.windowId,
              query: Object.keys(query).length === 0 ? { limit: 120 } : query,
            });
      this.rememberTargetReferences(nodes, authorized);
      this.rememberRoles(nodes);
      if (action.includeNativeId && authorized && Array.isArray(nodes)) {
        const withIds: unknown[] = [];
        for (const value of nodes.slice(0, 12)) {
          const node = asComputerRecord(value);
          if (!node || typeof node.ref !== "string" || isProtectedComputerNode(node)) {
            withIds.push(value);
            continue;
          }
          const id = await readStableComputerNativeId(node, async (ref) => {
            await verify();
            return this.rpc(request.threadId, "ax.attributes", { ref }).catch(() => undefined);
          });
          const selectorAncestors: { role: string; title: string }[] = [];
          let ref: string | undefined = node.ref;
          const seen = new Set<string>();
          for (let depth = 0; ref && depth < 4 && !seen.has(ref); depth += 1) {
            seen.add(ref);
            const parent = asComputerRecord(
              await this.rpc(request.threadId, "ax.parent", { ref }).catch(() => undefined),
            );
            if (!parent) break;
            const role = typeof parent.nativeRole === "string" ? parent.nativeRole : parent.role;
            if (typeof role !== "string" || /^(?:ax)?(?:application|window|desktop)$/i.test(role))
              break;
            const title = parent.title || parent.description;
            if (typeof title === "string" && title.length <= 160 && title.trim() === title && title)
              selectorAncestors.push({ role, title });
            ref = typeof parent.ref === "string" ? parent.ref : undefined;
          }
          withIds.push({ ...node, ...(id ? { nativeId: id } : {}), selectorAncestors });
        }
        await verify();
        return withIds;
      }
      return nodes;
    }
    if (action.kind === "foreground")
      return this.grantForeground(
        request,
        action.windowId,
        action.reason,
        verify,
        authorized?.identity,
      );
    const target = action.kind === "element" ? undefined : action.windowId;
    const deliver = async (
      input: Extract<DesktopComputerAction, { kind: "click" | "type" | "press" | "scroll" }>,
    ) => {
      const delivery = await this.inputDelivery(request, input, verify, authorized);
      await verify();
      return delivery;
    };
    switch (action.kind) {
      case "click": {
        const result = await this.rpc(request.threadId, "click", {
          target,
          x: action.x,
          y: action.y,
          frameId: action.frameId,
          opts: {
            deliveryMode: await deliver(action),
            ...(action.button ? { button: action.button } : {}),
            ...(action.count ? { count: action.count } : {}),
          },
        });
        this.recordFramePoint(
          request.threadId,
          action.windowId,
          action.x,
          action.y,
          action.frameId,
          "click",
        );
        return result;
      }
      case "type":
        return this.rpc(request.threadId, "typeText", {
          target,
          text: action.text,
          opts: { deliveryMode: await deliver(action) },
        });
      case "press":
        return this.rpc(request.threadId, "keyChord", {
          target,
          keys: action.keys,
          opts: { deliveryMode: await deliver(action) },
        });
      case "scroll": {
        const result = await this.rpc(request.threadId, "scroll", {
          target,
          x: action.x,
          y: action.y,
          dx: action.dx,
          dy: action.dy,
          frameId: action.frameId,
          opts: { deliveryMode: await deliver(action) },
        });
        this.recordFramePoint(
          request.threadId,
          action.windowId,
          action.x,
          action.y,
          action.frameId,
          "scroll",
        );
        return result;
      }
      case "element": {
        const platform = this.options.platform ?? process.platform;
        const mac = platform === "darwin";
        const node = asComputerRecord(
          await this.rpc(request.threadId, "ax.node", { ref: action.ref }),
        );
        if (!node || node.ref !== action.ref)
          throw {
            code: "stale-ref",
            message: "The accessibility reference is stale.",
            recovery: "Read computer_ui_tree again and use a fresh reference.",
          };
        if (isProtectedComputerNode(node))
          throw {
            code: "protected",
            message: "Cox does not read or write protected fields.",
            recovery: "Ask the user to complete the protected field themselves.",
          };
        if (authorized)
          this.recordNodeFocus(
            request.threadId,
            authorized.windowId,
            node,
            action.action === "click" ? "click" : "select",
          );
        if (authorized) {
          const ordinaryText = [node.role, node.nativeRole].some(
            (role) => typeof role === "string" && ORDINARY_TEXT_ROLE.test(role),
          );
          const requiresForeground =
            action.action === "focus" ||
            action.action === "press" ||
            (action.action === "setValue" && (!ordinaryText || platform === "win32")) ||
            (mac && (action.action === "click" || action.action === "typeText"));
          const prior =
            authorized &&
            this.foregroundGrantMatches(request.threadId, authorized.windowId, authorized.identity);
          if (requiresForeground && (action.delivery !== "foreground" || !prior))
            throw {
              code: "background-unavailable",
              message:
                "This element input can move focus or activate the app, so Cox did not send it.",
              recovery:
                "Use an ordinary background text value write, or obtain foreground control and explicitly request it.",
            };
          if (action.delivery === "foreground" && !prior)
            throw {
              code: "control-required",
              message: "A current user-approved foreground grant is required.",
            };
          if (action.delivery === "foreground")
            await this.verifyForegroundTarget(
              request.threadId,
              authorized.windowId,
              authorized.identity,
            );
          await verify();
          if (
            platform === "darwin" &&
            action.action === "setValue" &&
            action.delivery !== "foreground" &&
            ordinaryText &&
            (this.options.userIdleMs?.() ?? Infinity) < USER_PAUSE_MS
          ) {
            if (!(await this.macWriteTargetIsUnfocused(request.threadId, authorized, guard)))
              throw {
                code: "user-intervened",
                message:
                  "The user is active in the target app, so Cox held back the write. Nothing was sent.",
                recovery: "Inspect the current state before retrying.",
              };
            await verify();
          }
        }
        if (action.action === "focus") {
          if (!authorized)
            throw {
              code: "control-required",
              message: "Exact window approval is required to focus an element.",
            };
          return this.rpc(request.threadId, "ax.focus", { ref: action.ref });
        }
        const method =
          action.action === "typeText"
            ? "ax.typeText"
            : action.action === "setValue"
              ? "ax.setValue"
              : action.action === "click"
                ? "ax.click"
                : "ax.perform";
        const params =
          action.action === "typeText"
            ? {
                ref: action.ref,
                text: action.value ?? "",
                opts: { deliveryMode: this.delivery(action.delivery) },
              }
            : action.action === "setValue"
              ? { ref: action.ref, value: action.value ?? "" }
              : method === "ax.perform"
                ? { ref: action.ref, action: "press" }
                : { ref: action.ref, opts: { deliveryMode: this.delivery(action.delivery) } };
        return this.rpc(request.threadId, method, params);
      }
    }
  }
}

export function initialComputerState(
  supported: boolean,
  enabled: boolean,
  engine: DesktopComputerUseState["engine"],
  permissions: DesktopComputerUseState["permissions"],
  appPath: string | null,
  macosVersion: string | null,
  stopped = false,
): DesktopComputerUseState {
  const restartRequired = false;
  const ready =
    supported &&
    enabled &&
    engine === "ready" &&
    Object.values(permissions).every((value) => value === "granted") &&
    !stopped;
  return {
    supported,
    enabled,
    engine,
    engineMessage: null,
    permissions,
    appName: "Cox",
    appPath,
    macosVersion,
    restartRequired,
    stopped,
    ready,
  };
}
