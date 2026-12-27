import type { DesktopComputerPermission, DesktopComputerUseState } from "@t3tools/contracts";

export const DESKTOP_COMPUTER_PERMISSION_LABELS: Record<DesktopComputerPermission, string> = {
  screenRecording: "Screen Recording",
  accessibility: "Accessibility",
  input: "Input Monitoring",
};

const WINDOWS_COMPUTER_PERMISSION_LABELS: Record<DesktopComputerPermission, string> = {
  screenRecording: "Screen capture",
  accessibility: "UI Automation",
  input: "Input and stop shortcut",
};

export function desktopComputerPermissionLabel(
  permission: DesktopComputerPermission,
  platform: string | undefined,
): string {
  return platform === "win32"
    ? WINDOWS_COMPUTER_PERMISSION_LABELS[permission]
    : DESKTOP_COMPUTER_PERMISSION_LABELS[permission];
}

export const DESKTOP_COMPUTER_PERMISSIONS = [
  "screenRecording",
  "accessibility",
  "input",
] as const satisfies readonly DesktopComputerPermission[];

export function missingDesktopComputerPermissions(
  state: Pick<DesktopComputerUseState, "permissions">,
): DesktopComputerPermission[] {
  return DESKTOP_COMPUTER_PERMISSIONS.filter(
    (permission) => state.permissions[permission] !== "granted",
  );
}

export function hasMacOs15InputMonitoringPane(macosVersion: string | null): boolean {
  if (macosVersion === null) return false;
  const major = Number.parseInt(macosVersion.split(".", 1)[0] ?? "", 10);
  return Number.isFinite(major) && major >= 15;
}

export type DesktopComputerCapabilitySupport = "supported" | "unsupported" | "unknown";

export interface DesktopComputerAgentSupport {
  readonly mcpTools: DesktopComputerCapabilitySupport;
  readonly imageInput: DesktopComputerCapabilitySupport;
}

export const DESKTOP_COMPUTER_AGENT_SUPPORT_UNKNOWN: DesktopComputerAgentSupport = {
  mcpTools: "unknown",
  imageInput: "unknown",
};

export function desktopComputerCapabilitySupport(
  value: boolean | null | undefined,
): DesktopComputerCapabilitySupport {
  return value === true ? "supported" : value === false ? "unsupported" : "unknown";
}

export function desktopComputerAgentSupport(input: {
  readonly mcpTools: boolean | null | undefined;
  readonly imageInput: boolean | null | undefined;
}): DesktopComputerAgentSupport {
  return {
    mcpTools: desktopComputerCapabilitySupport(input.mcpTools),
    imageInput: desktopComputerCapabilitySupport(input.imageInput),
  };
}

export function normalizeDesktopComputerAgentSupport(
  support: boolean | DesktopComputerAgentSupport,
): DesktopComputerAgentSupport {
  if (typeof support !== "boolean") return support;
  return support
    ? { mcpTools: "supported", imageInput: "supported" }
    : { mcpTools: "unsupported", imageInput: "unsupported" };
}

export function desktopComputerAgentSupportState(
  support: boolean | DesktopComputerAgentSupport,
): DesktopComputerCapabilitySupport {
  const normalized = normalizeDesktopComputerAgentSupport(support);
  if (normalized.mcpTools === "unsupported" || normalized.imageInput === "unsupported") {
    return "unsupported";
  }
  if (normalized.mcpTools === "supported" && normalized.imageInput === "supported") {
    return "supported";
  }
  return "unknown";
}

export type DesktopComputerDesktopBlockReason =
  | "disconnected"
  | "unsupported"
  | "disabled"
  | "stopped"
  | "restart-required"
  | "engine-missing"
  | "engine-downloading"
  | "engine-error"
  | "permissions"
  | "stop-shortcut"
  | "not-ready";

export type DesktopComputerAgentBlockReason =
  | "mcp-unsupported"
  | "image-unsupported"
  | "mcp-unknown"
  | "image-unknown";

export type DesktopComputerUnavailableReason =
  | DesktopComputerDesktopBlockReason
  | DesktopComputerAgentBlockReason;

export function desktopComputerDesktopBlockReason(
  state: DesktopComputerUseState | null,
): DesktopComputerDesktopBlockReason | null {
  if (state === null) return "disconnected";
  if (!state.supported) return "unsupported";
  if (!state.enabled) return "disabled";
  if (state.stopped) return "stopped";
  if (state.restartRequired) return "restart-required";
  if (state.engine === "missing") return "engine-missing";
  if (state.engine === "downloading") return "engine-downloading";
  if (state.engine === "error") return "engine-error";
  if (missingDesktopComputerPermissions(state).length > 0) return "permissions";
  if (state.stopShortcutLive === false) return "stop-shortcut";
  if (!state.ready) return "not-ready";
  return null;
}

export function desktopComputerNativeReady(state: DesktopComputerUseState | null): boolean {
  return desktopComputerDesktopBlockReason(state) === null;
}

export function desktopComputerAgentBlockReason(
  support: boolean | DesktopComputerAgentSupport,
): DesktopComputerAgentBlockReason | null {
  const normalized = normalizeDesktopComputerAgentSupport(support);
  if (normalized.mcpTools === "unsupported") return "mcp-unsupported";
  if (normalized.imageInput === "unsupported") return "image-unsupported";
  if (normalized.mcpTools === "unknown") return "mcp-unknown";
  if (normalized.imageInput === "unknown") return "image-unknown";
  return null;
}

export function desktopComputerUnavailableReason(
  state: DesktopComputerUseState | null,
  agentSupport: boolean | DesktopComputerAgentSupport,
): DesktopComputerUnavailableReason | null {
  return desktopComputerDesktopBlockReason(state) ?? desktopComputerAgentBlockReason(agentSupport);
}

export type DesktopComputerControlIndicatorState =
  | "ready"
  | "waiting"
  | "stop-shortcut"
  | "restart-required"
  | "error"
  | "unsupported"
  | "unknown"
  | "stopped";

export function desktopComputerControlIndicatorState(
  state: DesktopComputerUseState | null,
  agentSupport: boolean | DesktopComputerAgentSupport,
): DesktopComputerControlIndicatorState | null {
  if (state === null || !state.supported || !state.enabled) return null;
  const desktop = desktopComputerDesktopBlockReason(state);
  if (desktop === "stopped") return "stopped";
  if (desktop === "stop-shortcut") return "stop-shortcut";
  if (desktop === "restart-required") return "restart-required";
  if (desktop === "engine-error") return "error";
  const agent = desktopComputerAgentBlockReason(agentSupport);
  if (agent === "mcp-unsupported" || agent === "image-unsupported") return "unsupported";
  if (agent === "mcp-unknown" || agent === "image-unknown") return "unknown";
  if (desktop !== null) return "waiting";
  return "ready";
}

export type DesktopComputerChromeState = "connected" | "disconnected" | "unavailable" | "unknown";

export type DesktopComputerDiagnosticStatus = "ok" | "warning" | "error" | "unknown";

export type DesktopComputerDiagnosticId =
  | "desktop"
  | "engine"
  | "restart"
  | "permissions"
  | "mcpTools"
  | "imageInput"
  | "appPath"
  | "chrome";

export interface DesktopComputerDiagnostic {
  readonly id: DesktopComputerDiagnosticId;
  readonly status: DesktopComputerDiagnosticStatus;
}

export function desktopComputerChromeStateFromStatus(
  status: { readonly paired: boolean } | null | undefined,
): DesktopComputerChromeState {
  if (status === null || status === undefined) return "unknown";
  return status.paired ? "connected" : "disconnected";
}

export function desktopComputerDiagnostics(input: {
  readonly state: DesktopComputerUseState | null;
  readonly agentSupport?: DesktopComputerAgentSupport | undefined;
  readonly chrome?: DesktopComputerChromeState | undefined;
}): readonly DesktopComputerDiagnostic[] {
  const { state } = input;
  const agentSupport = input.agentSupport ?? DESKTOP_COMPUTER_AGENT_SUPPORT_UNKNOWN;
  const chrome = input.chrome ?? "unknown";
  return [
    {
      id: "desktop",
      status: state === null ? "unknown" : state.supported ? "ok" : "error",
    },
    {
      id: "engine",
      status:
        state === null
          ? "unknown"
          : state.engine === "ready"
            ? "ok"
            : state.engine === "error"
              ? "error"
              : "warning",
    },
    {
      id: "restart",
      status: state === null ? "unknown" : state.restartRequired ? "error" : "ok",
    },
    {
      id: "permissions",
      status:
        state === null
          ? "unknown"
          : missingDesktopComputerPermissions(state).length === 0
            ? "ok"
            : "warning",
    },
    {
      id: "mcpTools",
      status:
        agentSupport.mcpTools === "supported"
          ? "ok"
          : agentSupport.mcpTools === "unsupported"
            ? "error"
            : "unknown",
    },
    {
      id: "imageInput",
      status:
        agentSupport.imageInput === "supported"
          ? "ok"
          : agentSupport.imageInput === "unsupported"
            ? "error"
            : "unknown",
    },
    { id: "appPath", status: state?.appPath ? "ok" : "warning" },
    {
      id: "chrome",
      status: chrome === "connected" ? "ok" : chrome === "disconnected" ? "warning" : "unknown",
    },
  ];
}
