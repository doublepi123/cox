import type {
  ComputerPanelAction,
  ComputerPanelSnapshot,
  DesktopComputerError,
} from "@t3tools/contracts";
import type { WindowBounds } from "../window-display.ts";

export const COMPUTER_ACTIVITY_LIMIT = 40;
export const COMPUTER_OVERLAY_WIDTH = 320;
export const COMPUTER_OVERLAY_HEIGHT = 206;
export const COMPUTER_OVERLAY_IMAGE_HEIGHT = 350;
export const COMPUTER_OVERLAY_COLLAPSED_HEIGHT = 56;
const OVERLAY_MARGIN = 18;

export type ComputerPanelActivity = ComputerPanelSnapshot["activities"][number];
export type ComputerPanelGrant = ComputerPanelSnapshot["grants"][number];
export type ComputerPanelMode = ComputerPanelSnapshot["mode"];
export type ComputerControlGateMode = "active" | "paused" | "user" | "stopped";

export type ComputerOverlayDisplay = {
  readonly bounds: WindowBounds;
  readonly workArea?: WindowBounds;
};

const THREAD_ID = /^[A-Za-z0-9._:-]{1,128}$/u;
const PANEL_ACTIONS: Record<string, true> = {
  pause: true,
  takeover: true,
  resume: true,
  stop: true,
  abandon: true,
  revoke: true,
  observe: true,
  ask: true,
};
const PROCESS_ACTIONS: Record<string, true> = { revoke: true, observe: true, ask: true };
export const COMPUTER_OVERLAY_ACTIONS = [
  "pause",
  "takeover",
  "continue",
  "resume",
  "stop",
  "revoke",
  "settings",
  "dismiss",
] as const;
export type ComputerOverlayAction = (typeof COMPUTER_OVERLAY_ACTIONS)[number];

const isProcessId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff;

const isProcessStart = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

const wallClock = () => Math.round(performance.timeOrigin + performance.now());

export function isComputerPanelThreadId(value: unknown): value is string {
  return typeof value === "string" && THREAD_ID.test(value);
}

export function parseComputerPanelAction(value: unknown): ComputerPanelAction | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !("kind" in value))
    return undefined;
  const kind = value.kind;
  if (typeof kind !== "string" || PANEL_ACTIONS[kind] !== true) return undefined;
  if (PROCESS_ACTIONS[kind] !== true)
    return { kind: kind as "pause" | "takeover" | "resume" | "stop" | "abandon" };
  const pid = "pid" in value ? value.pid : undefined;
  const processStart = "processStart" in value ? value.processStart : undefined;
  if (!isProcessId(pid) || !isProcessStart(processStart)) return undefined;
  return { kind: kind as "revoke" | "observe" | "ask", pid, processStart };
}

export function parseComputerOverlayAction(value: unknown): ComputerOverlayAction | undefined {
  return typeof value === "string" &&
    (COMPUTER_OVERLAY_ACTIONS as readonly string[]).includes(value)
    ? (value as ComputerOverlayAction)
    : undefined;
}

export type ComputerControlBlock = Pick<DesktopComputerError, "code" | "message" | "recovery">;

/** A connection-wide user gate. Main owns it so browser-link commands obey it too. */
export class ComputerControlGate {
  private state: ComputerControlGateMode = "active";

  get mode(): ComputerControlGateMode {
    return this.state;
  }

  pause() {
    if (this.state !== "stopped") this.state = "paused";
  }

  takeover() {
    if (this.state !== "stopped") this.state = "user";
  }

  resume() {
    this.state = "active";
  }

  stop() {
    this.state = "stopped";
  }

  block(): ComputerControlBlock | undefined {
    if (this.state === "stopped")
      return {
        code: "stopped",
        message: "Computer control is stopped.",
        recovery: "Resume computer control in Cox Settings.",
      };
    if (this.state === "paused")
      return {
        code: "user-intervened",
        message: "The user paused computer control.",
        recovery: "Wait until the user resumes computer control.",
      };
    if (this.state === "user")
      return {
        code: "user-intervened",
        message: "The user took over computer control.",
        recovery: "Wait until the user hands computer control back.",
      };
    return undefined;
  }
}

export class ComputerPanelHistory {
  private readonly entries = new Map<string, ComputerPanelActivity[]>();
  private readonly limit: number;

  constructor(limit = COMPUTER_ACTIVITY_LIMIT) {
    this.limit = limit;
  }

  record(threadId: string, step: string, state: string, at = wallClock()) {
    if (!isComputerPanelThreadId(threadId)) return;
    const entry: ComputerPanelActivity = {
      step: step.slice(0, 160),
      state: state.slice(0, 64),
      at: Number.isFinite(at) ? Math.round(at) : wallClock(),
    };
    const list = this.entries.get(threadId) ?? [];
    const last = list[list.length - 1];
    if (last && last.step === entry.step && last.state === entry.state) {
      list[list.length - 1] = entry;
    } else list.push(entry);
    if (list.length > this.limit) list.splice(0, list.length - this.limit);
    this.entries.set(threadId, list);
  }

  list(threadId: string): readonly ComputerPanelActivity[] {
    return [...(this.entries.get(threadId) ?? [])];
  }

  clear(threadId?: string) {
    if (threadId === undefined) this.entries.clear();
    else this.entries.delete(threadId);
  }
}

export function buildComputerPanelSnapshot(input: {
  readonly threadId: string;
  readonly activities?: readonly ComputerPanelActivity[];
  readonly grants?: readonly ComputerPanelGrant[];
  readonly partial?: Partial<ComputerPanelSnapshot>;
  readonly gate?: ComputerControlGateMode;
  readonly stopped?: boolean;
  readonly preview?: boolean;
  readonly icon?: string;
}): ComputerPanelSnapshot {
  const partial = input.partial ?? {};
  const stopped = input.stopped === true || input.gate === "stopped";
  const mode: ComputerPanelMode = stopped
    ? "stopped"
    : input.gate === "user"
      ? "user"
      : input.gate === "paused"
        ? "paused"
        : (partial.mode ?? "active");
  const owner = stopped || input.gate === "user" ? null : (partial.owner ?? null);
  const activities = [...(input.activities ?? partial.activities ?? [])].slice(
    -COMPUTER_ACTIVITY_LIMIT,
  );
  const grants = [...(input.grants ?? partial.grants ?? [])];
  const icon = input.icon ?? partial.icon;
  return {
    threadId: input.threadId,
    mode,
    owner,
    activities,
    grants,
    foreground: stopped ? false : (partial.foreground ?? false),
    ...(partial.windowId !== undefined ? { windowId: partial.windowId } : {}),
    ...(partial.app !== undefined ? { app: partial.app } : {}),
    ...(partial.title !== undefined ? { title: partial.title } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(input.preview !== false && partial.image !== undefined ? { image: partial.image } : {}),
    ...(partial.point !== undefined ? { point: partial.point } : {}),
    ...(partial.bounds !== undefined ? { bounds: partial.bounds } : {}),
    ...(partial.receipt !== undefined ? { receipt: partial.receipt } : {}),
  };
}

export function computerOverlaySize(hasImage: boolean, collapsed: boolean) {
  return {
    width: COMPUTER_OVERLAY_WIDTH,
    height: collapsed
      ? COMPUTER_OVERLAY_COLLAPSED_HEIGHT
      : hasImage
        ? COMPUTER_OVERLAY_IMAGE_HEIGHT
        : COMPUTER_OVERLAY_HEIGHT,
  };
}

function overlapArea(left: WindowBounds, right: WindowBounds) {
  const width = Math.min(left.x + left.width, right.x + right.width) - Math.max(left.x, right.x);
  const height = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y);
  return width > 0 && height > 0 ? width * height : 0;
}

function distanceSquared(left: WindowBounds, right: WindowBounds) {
  const dx = left.x + left.width / 2 - (right.x + right.width / 2);
  const dy = left.y + left.height / 2 - (right.y + right.height / 2);
  return dx * dx + dy * dy;
}

export function selectComputerOverlayDisplay(
  target: WindowBounds | undefined,
  displays: readonly ComputerOverlayDisplay[],
): ComputerOverlayDisplay | undefined {
  const first = displays[0];
  if (!first) return undefined;
  if (!target) return first;
  const centerX = target.x + target.width / 2;
  const centerY = target.y + target.height / 2;
  const containing = displays.find(
    ({ bounds }) =>
      centerX >= bounds.x &&
      centerX < bounds.x + bounds.width &&
      centerY >= bounds.y &&
      centerY < bounds.y + bounds.height,
  );
  if (containing) return containing;
  let best = first;
  let bestArea = overlapArea(target, first.bounds);
  for (const display of displays.slice(1)) {
    const area = overlapArea(target, display.bounds);
    if (area > bestArea) {
      best = display;
      bestArea = area;
    }
  }
  if (bestArea > 0) return best;
  let nearest = first;
  let nearestDistance = distanceSquared(target, first.bounds);
  for (const display of displays.slice(1)) {
    const distance = distanceSquared(target, display.bounds);
    if (distance < nearestDistance) {
      nearest = display;
      nearestDistance = distance;
    }
  }
  return nearest;
}

function overlayArea(display: ComputerOverlayDisplay | undefined, width: number, height: number) {
  return (
    display?.workArea ??
    display?.bounds ?? {
      x: 0,
      y: 0,
      width: Math.max(width, 1280),
      height: Math.max(height, 720),
    }
  );
}

export function computerOverlayBounds(input: {
  readonly target?: WindowBounds;
  readonly displays: readonly ComputerOverlayDisplay[];
  readonly width: number;
  readonly height: number;
}): WindowBounds {
  const display = selectComputerOverlayDisplay(input.target, input.displays);
  const area = overlayArea(display, input.width, input.height);
  const width = Math.round(Math.min(Math.max(1, input.width), area.width));
  const height = Math.round(Math.min(Math.max(1, input.height), area.height));
  const maxX = area.x + area.width - width;
  const maxY = area.y + area.height - height;
  return {
    x: Math.round(Math.min(Math.max(maxX - OVERLAY_MARGIN, area.x), maxX)),
    y: Math.round(Math.min(Math.max(area.y + OVERLAY_MARGIN, area.y), maxY)),
    width,
    height,
  };
}

export function clampComputerOverlayBounds(input: {
  readonly bounds: WindowBounds;
  readonly displays: readonly ComputerOverlayDisplay[];
}): WindowBounds {
  const display = selectComputerOverlayDisplay(input.bounds, input.displays);
  const area = overlayArea(display, input.bounds.width, input.bounds.height);
  const width = Math.round(Math.min(Math.max(1, input.bounds.width), area.width));
  const height = Math.round(Math.min(Math.max(1, input.bounds.height), area.height));
  const maxX = area.x + area.width - width;
  const maxY = area.y + area.height - height;
  return {
    x: Math.round(Math.min(Math.max(input.bounds.x, area.x), maxX)),
    y: Math.round(Math.min(Math.max(input.bounds.y, area.y), maxY)),
    width,
    height,
  };
}
