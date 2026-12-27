import type { DesktopComputerUseState } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  desktopComputerAgentSupport,
  desktopComputerChromeStateFromStatus,
  desktopComputerControlIndicatorState,
  desktopComputerDiagnostics,
  desktopComputerNativeReady,
  desktopComputerPermissionLabel,
  desktopComputerUnavailableReason,
  hasMacOs15InputMonitoringPane,
  missingDesktopComputerPermissions,
} from "./desktopComputerUse";

function computerState(overrides: Partial<DesktopComputerUseState> = {}): DesktopComputerUseState {
  return {
    supported: true,
    enabled: true,
    engine: "ready",
    engineMessage: null,
    permissions: {
      screenRecording: "granted",
      accessibility: "granted",
      input: "granted",
    },
    appName: "Cox",
    appPath: "/Applications/Cox.app",
    macosVersion: "15.3",
    restartRequired: false,
    stopped: false,
    ready: true,
    ...overrides,
  };
}

describe("desktop computer permissions", () => {
  it("separates stop listener loss from missing grants and preserves manual stop priority", () => {
    const down = computerState({ stopShortcutLive: false, ready: false });
    expect(desktopComputerControlIndicatorState(down, true)).toBe("stop-shortcut");
    expect(missingDesktopComputerPermissions(down)).toEqual([]);
    expect(desktopComputerControlIndicatorState({ ...down, stopped: true }, true)).toBe("stopped");
    expect(
      desktopComputerUnavailableReason(
        { ...down, permissions: { ...down.permissions, input: "denied" } },
        true,
      ),
    ).toBe("permissions");
    expect(desktopComputerNativeReady({ ...down, ready: true })).toBe(false);
  });
  it("treats denied and unknown permissions as missing in guide order", () => {
    expect(
      missingDesktopComputerPermissions(
        computerState({
          permissions: {
            screenRecording: "unknown",
            accessibility: "granted",
            input: "denied",
          },
        }),
      ),
    ).toEqual(["screenRecording", "input"]);
  });

  it("maps capabilities to platform names without changing the macOS labels", () => {
    expect({
      screenRecording: desktopComputerPermissionLabel("screenRecording", "win32"),
      accessibility: desktopComputerPermissionLabel("accessibility", "win32"),
      input: desktopComputerPermissionLabel("input", "win32"),
    }).toEqual({
      screenRecording: "Screen capture",
      accessibility: "UI Automation",
      input: "Input and stop shortcut",
    });
    expect(desktopComputerPermissionLabel("input", "darwin")).toBe("Input Monitoring");
  });

  it.each([
    [null, false],
    ["14.6", false],
    ["15", true],
    ["15.3.1", true],
    ["26.0", true],
    ["unknown", false],
  ] as const)("uses the macOS 15 input pane copy for %s: %s", (version, expected) => {
    expect(hasMacOs15InputMonitoringPane(version)).toBe(expected);
  });
});

describe("computer control header indicator", () => {
  it("stays hidden when unavailable, unsupported, or disabled", () => {
    expect(desktopComputerControlIndicatorState(null, true)).toBeNull();
    expect(
      desktopComputerControlIndicatorState(computerState({ supported: false }), true),
    ).toBeNull();
    expect(
      desktopComputerControlIndicatorState(computerState({ enabled: false }), true),
    ).toBeNull();
  });

  it("distinguishes ready, waiting, unsupported, and stopped states", () => {
    expect(desktopComputerControlIndicatorState(computerState(), true)).toBe("ready");
    expect(desktopComputerControlIndicatorState(computerState({ ready: false }), true)).toBe(
      "waiting",
    );
    expect(desktopComputerControlIndicatorState(computerState(), false)).toBe("unsupported");
    expect(
      desktopComputerControlIndicatorState(computerState({ stopped: true, ready: false }), true),
    ).toBe("stopped");
  });

  it("does not report ready while the engine is unavailable, restart is needed, or a grant is missing", () => {
    expect(desktopComputerNativeReady(computerState())).toBe(true);
    expect(desktopComputerNativeReady(computerState({ restartRequired: true }))).toBe(false);
    expect(desktopComputerNativeReady(computerState({ engine: "error", ready: false }))).toBe(
      false,
    );
    expect(
      desktopComputerNativeReady(
        computerState({
          permissions: { screenRecording: "granted", accessibility: "denied", input: "granted" },
          ready: true,
        }),
      ),
    ).toBe(false);
    expect(desktopComputerNativeReady(computerState({ ready: false }))).toBe(false);
    expect(
      desktopComputerControlIndicatorState(computerState({ restartRequired: true }), true),
    ).toBe("restart-required");
    expect(
      desktopComputerControlIndicatorState(
        computerState({ engine: "error", engineMessage: "failed", ready: false }),
        true,
      ),
    ).toBe("error");
    expect(
      desktopComputerControlIndicatorState(
        computerState({ engine: "missing", ready: false }),
        true,
      ),
    ).toBe("waiting");
  });

  it("keeps MCP and model image support separate, including unknown and false", () => {
    expect(
      desktopComputerControlIndicatorState(
        computerState(),
        desktopComputerAgentSupport({ mcpTools: true, imageInput: undefined }),
      ),
    ).toBe("unknown");
    expect(
      desktopComputerControlIndicatorState(
        computerState(),
        desktopComputerAgentSupport({ mcpTools: true, imageInput: false }),
      ),
    ).toBe("unsupported");
    expect(
      desktopComputerControlIndicatorState(
        computerState(),
        desktopComputerAgentSupport({ mcpTools: false, imageInput: true }),
      ),
    ).toBe("unsupported");
    expect(
      desktopComputerControlIndicatorState(
        computerState(),
        desktopComputerAgentSupport({ mcpTools: undefined, imageInput: undefined }),
      ),
    ).toBe("unknown");
    expect(
      desktopComputerControlIndicatorState(
        computerState(),
        desktopComputerAgentSupport({ mcpTools: true, imageInput: true }),
      ),
    ).toBe("ready");
  });

  it("returns the first blocking reason for gating", () => {
    const supported = desktopComputerAgentSupport({ mcpTools: true, imageInput: true });
    expect(desktopComputerUnavailableReason(computerState(), supported)).toBeNull();
    expect(desktopComputerUnavailableReason(null, supported)).toBe("disconnected");
    expect(
      desktopComputerUnavailableReason(computerState({ restartRequired: true }), supported),
    ).toBe("restart-required");
    expect(
      desktopComputerUnavailableReason(
        computerState(),
        desktopComputerAgentSupport({
          mcpTools: true,
          imageInput: undefined,
        }),
      ),
    ).toBe("image-unknown");
    expect(
      desktopComputerUnavailableReason(
        computerState(),
        desktopComputerAgentSupport({ mcpTools: false, imageInput: true }),
      ),
    ).toBe("mcp-unsupported");
  });

  it("reports engine, grants, agent, model, app path and Chrome diagnostics independently", () => {
    const checks = desktopComputerDiagnostics({
      state: computerState({
        engine: "error",
        restartRequired: true,
        permissions: {
          screenRecording: "denied",
          accessibility: "unknown",
          input: "denied",
        },
      }),
      agentSupport: desktopComputerAgentSupport({ mcpTools: true, imageInput: false }),
      chrome: "disconnected",
    });
    const statuses = Object.fromEntries(checks.map((check) => [check.id, check.status]));
    expect(statuses).toEqual({
      desktop: "ok",
      engine: "error",
      restart: "error",
      permissions: "warning",
      mcpTools: "ok",
      imageInput: "error",
      appPath: "ok",
      chrome: "warning",
    });
    expect(desktopComputerChromeStateFromStatus({ paired: true })).toBe("connected");
    expect(desktopComputerChromeStateFromStatus({ paired: false })).toBe("disconnected");
  });
});
