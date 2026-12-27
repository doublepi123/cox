import type { DesktopComputerPermission, DesktopComputerUseState } from "@t3tools/contracts";
import { page } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { act, render, stubGlobal } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { ComputerControlSettingsSection } from "./ComputerControlSettingsSection";

function englishLanguage() {
  setLanguagePreference("en");
  return { [Symbol.dispose]: () => setLanguagePreference("system") };
}

function computerState(overrides: Partial<DesktopComputerUseState> = {}): DesktopComputerUseState {
  return {
    supported: true,
    enabled: false,
    engine: "ready",
    engineMessage: null,
    permissions: {
      screenRecording: "denied",
      accessibility: "denied",
      input: "denied",
    },
    appName: "Cox",
    appPath: "/Applications/Cox.app",
    macosVersion: "15.3",
    restartRequired: false,
    stopped: false,
    ready: false,
    ...overrides,
  };
}

function computerBridge(initial: DesktopComputerUseState, platform: "darwin" | "win32" = "darwin") {
  let current = initial;
  const listeners = new Set<(state: DesktopComputerUseState) => void>();
  const publish = (next: DesktopComputerUseState) => {
    current = next;
    for (const listener of listeners) listener(current);
  };
  const bridge = {
    platform,
    getComputerUse: vi.fn(async () => current),
    setComputerUseEnabled: vi.fn(async (enabled: boolean) => {
      current = { ...current, enabled };
      return current;
    }),
    recheckComputerUse: vi.fn(async () => current),
    openComputerUseSettings: vi.fn(async (_permission: DesktopComputerPermission) => undefined),
    restartForComputerUse: vi.fn(async () => undefined),
    resumeComputerUse: vi.fn(async () => {
      current = { ...current, stopped: false, ready: true };
      return current;
    }),
    onComputerUse: vi.fn((listener: (state: DesktopComputerUseState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  };
  return { bridge, publish };
}

describe("computer control settings", () => {
  it("shows a temporary stop shortcut outage and recovers without permission setup", async () => {
    using _language = englishLanguage();
    const down = computerState({
      enabled: true,
      stopShortcutLive: false,
      permissions: { screenRecording: "granted", accessibility: "granted", input: "granted" },
    });
    const { bridge, publish } = computerBridge(down);
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(<ComputerControlSettingsSection />);
    await expect
      .element(screen.getByText("Input is paused until the global stop shortcut works again."))
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Set up permissions");
    await screen.getByRole("button", { name: "Re-check", exact: true }).click();
    expect(bridge.recheckComputerUse).toHaveBeenCalled();
    await act(() => publish({ ...down, stopShortcutLive: true, ready: true }));
    await expect.element(screen.getByText("Ready to use computer control")).toBeVisible();
    expect(bridge.openComputerUseSettings).not.toHaveBeenCalled();
  });
  it("enables computer control without opening setup and opens each permission pane from Set up", async () => {
    using _language = englishLanguage();
    const { bridge } = computerBridge(computerState());
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(<ComputerControlSettingsSection />);
    await expect
      .element(
        screen.getByText(
          "Agents can view the screen, control apps, and use the clipboard without further Cox confirmation.",
          { exact: true },
        ),
      )
      .toBeVisible();
    await screen.getByRole("switch", { name: "Computer control" }).click();
    expect(bridge.setComputerUseEnabled).toHaveBeenCalledWith(true);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Set up permissions", exact: true }).click();
    await expect
      .element(page.getByRole("dialog", { name: "Set up computer control" }))
      .toBeVisible();
    for (const permission of ["Screen Recording", "Accessibility", "Input Monitoring"] as const) {
      await expect.element(page.getByText(permission, { exact: true })).toBeVisible();
      await page
        .getByRole("button", { name: `Open System Settings for ${permission}`, exact: true })
        .click();
    }
    expect(bridge.openComputerUseSettings.mock.calls.map(([permission]) => permission)).toEqual([
      "screenRecording",
      "accessibility",
      "input",
    ]);
    await expect
      .element(
        page.getByText(
          "On macOS 15+, open Privacy & Security → Input Monitoring. Input control uses the Accessibility grant; Input Monitoring lets Control+Option+Command+Escape stop input from any app.",
          { exact: true },
        ),
      )
      .toBeVisible();
  });

  it("shows Windows capabilities and keeps their names after setting up later", async () => {
    using _language = englishLanguage();
    const appPath = "C:\\Program Files\\Cox\\Cox.exe";
    const { bridge } = computerBridge(
      computerState({
        appPath,
        macosVersion: null,
        permissions: { screenRecording: "denied", accessibility: "granted", input: "denied" },
      }),
      "win32",
    );
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(<ComputerControlSettingsSection />);
    await screen.getByRole("switch", { name: "Computer control" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Set up computer control", exact: true }).click();
    await expect
      .element(page.getByRole("dialog", { name: "Set up computer control" }))
      .toBeVisible();
    for (const capability of ["Screen capture", "UI Automation", "Input and stop shortcut"]) {
      await expect.element(page.getByText(capability, { exact: true })).toBeVisible();
    }
    await expect
      .element(
        page.getByText(
          "Windows needs no extra permissions. Apps running as administrator can't be controlled unless Cox also runs as administrator.",
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByText(
          "The stop shortcut could not start. Close other apps that capture Ctrl+Alt+Shift+Esc, then Re-check.",
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect
      .element(page.getByText("No display was found. Re-check after connecting a display."))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /Open System Settings/ }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Restart Cox", exact: true }))
      .not.toBeInTheDocument();
    const guide = page.getByRole("dialog", { name: "Set up computer control" });
    await expect
      .element(guide.getByText(`Application path: ${appPath}`, { exact: true }))
      .toBeVisible();
    await expect.element(guide.getByText(appPath, { exact: true })).not.toBeInTheDocument();
    await page.getByRole("button", { name: "Set up later", exact: true }).click();
    await expect
      .element(screen.getByText("Enabled, waiting for setup", { exact: true }))
      .toBeVisible();
    await expect
      .element(
        screen.getByText("Missing: Screen capture, Input and stop shortcut", { exact: true }),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Set up computer control", exact: true }))
      .toBeVisible();
  });

  it("keeps missing permission names visible after setting up later", async () => {
    using _language = englishLanguage();
    const { bridge } = computerBridge(
      computerState({
        permissions: { screenRecording: "denied", accessibility: "unknown", input: "denied" },
      }),
    );
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(<ComputerControlSettingsSection />);
    await screen.getByRole("switch", { name: "Computer control" }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Set up permissions", exact: true }).click();
    await page.getByRole("button", { name: "Set up later", exact: true }).click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Enabled, waiting for permission", { exact: true }))
      .toBeVisible();
    await expect
      .element(
        screen.getByText("Missing: Screen Recording, Accessibility, Input Monitoring", {
          exact: true,
        }),
      )
      .toBeVisible();
    await expect
      .element(
        screen.getByText(
          "System grants: Screen Recording: Missing, Accessibility: Unknown, Input Monitoring: Missing",
          { exact: true },
        ),
      )
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Set up permissions", exact: true }))
      .toBeVisible();
  });

  it("shares one refresh across subscribers when focus and visibility return together", async () => {
    using _language = englishLanguage();
    const { bridge } = computerBridge(computerState({ enabled: true }));
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(<ComputerControlSettingsSection />);
    await expect
      .element(screen.getByRole("button", { name: "Set up permissions", exact: true }))
      .toBeVisible();
    await using second = await render(<ComputerControlSettingsSection />);
    await expect
      .element(second.getByRole("button", { name: "Set up permissions", exact: true }))
      .toBeVisible();
    bridge.recheckComputerUse.mockClear();
    await act(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(bridge.recheckComputerUse).toHaveBeenCalledOnce();
  });

  it("shows the ready state when every permission is granted", async () => {
    using _language = englishLanguage();
    const { bridge, publish } = computerBridge(
      computerState({
        enabled: true,
        permissions: { screenRecording: "granted", accessibility: "granted", input: "granted" },
        ready: true,
      }),
    );
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(<ComputerControlSettingsSection />);
    await expect
      .element(screen.getByText("Ready to use computer control", { exact: true }))
      .toBeVisible();
    expect(bridge.onComputerUse).toHaveBeenCalledOnce();
    await act(() =>
      publish(
        computerState({
          enabled: true,
          permissions: { screenRecording: "granted", accessibility: "granted", input: "granted" },
          ready: true,
          stopped: true,
        }),
      ),
    );
    await expect
      .element(screen.getByText("Computer control was stopped", { exact: true }))
      .toBeVisible();
  });

  it("warns instead of claiming readiness when model image support is unknown", async () => {
    using _language = englishLanguage();
    const { bridge } = computerBridge(
      computerState({
        enabled: true,
        permissions: { screenRecording: "granted", accessibility: "granted", input: "granted" },
        ready: true,
      }),
    );
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(
      <ComputerControlSettingsSection
        agentSupport={{ mcpTools: "supported", imageInput: "unknown" }}
      />,
    );
    await expect
      .element(
        screen.getByText(
          "Image input support for this model is unknown. Choose a model with image input.",
          { exact: true },
        ),
      )
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Ready to use computer control");
    await expect
      .element(screen.getByText("Model image input: Unknown", { exact: true }))
      .toBeVisible();
  });

  it("offers restart when macOS requires it", async () => {
    using _language = englishLanguage();
    const { bridge } = computerBridge(computerState({ enabled: true, restartRequired: true }));
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(<ComputerControlSettingsSection />);
    await expect
      .element(
        screen.getByText("Restart Cox to finish setting up computer control.", { exact: true }),
      )
      .toBeVisible();
    await screen.getByRole("button", { name: "Set up permissions", exact: true }).click();
    await expect
      .element(
        page.getByText("macOS requires quitting and reopening Cox for the grant to take effect.", {
          exact: true,
        }),
      )
      .toBeVisible();
    await page.getByRole("button", { name: "Restart Cox", exact: true }).click();
    expect(bridge.restartForComputerUse).toHaveBeenCalledOnce();
  });

  it("shows restart and diagnostic status for the desktop and capabilities", async () => {
    using _language = englishLanguage();
    const { bridge } = computerBridge(
      computerState({
        enabled: true,
        restartRequired: true,
        permissions: { screenRecording: "granted", accessibility: "granted", input: "granted" },
      }),
    );
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(
      <ComputerControlSettingsSection
        agentSupport={{ mcpTools: "supported", imageInput: "unsupported" }}
      />,
    );
    await expect
      .element(
        screen.getByText("Restart Cox to finish setting up computer control.", { exact: true }),
      )
      .toBeVisible();
    expect(screen.container.textContent).not.toContain("Enabled, waiting for permission");
    await expect
      .element(screen.getByText("Computer control diagnostics", { exact: true }))
      .toBeVisible();
    for (const line of [
      "Desktop connection: Connected",
      "Engine: Ready",
      "System grants: Screen Recording: Granted, Accessibility: Granted, Input Monitoring: Granted",
      "Agent MCP tools: Supported",
      "Model image input: Not supported",
      "Application path: /Applications/Cox.app",
      "Linked Chrome: Unavailable",
    ] as const) {
      await expect.element(screen.getByText(line, { exact: true })).toBeVisible();
    }
    await screen.getByRole("button", { name: "Restart Cox", exact: true }).click();
    expect(bridge.restartForComputerUse).toHaveBeenCalledOnce();
  });

  it("asks to reopen Cox when macOS refuses to start the engine", async () => {
    using _language = englishLanguage();
    const { bridge } = computerBridge(
      computerState({
        enabled: true,
        engine: "error",
        engineMessage:
          "Error: Computer engine refused to start (self-responsible): senpi-desktop-engine: refusing to run as its own responsible process (pid 7)",
        restartRequired: true,
      }),
    );
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(<ComputerControlSettingsSection />);
    await expect
      .element(
        screen.getByText("Quit and reopen Cox to start the computer control engine.", {
          exact: true,
        }),
      )
      .toBeVisible();
    await expect.element(screen.getByText(/refused to start \(self-responsible\)/)).toBeVisible();
    await screen.getByRole("button", { name: "Restart Cox", exact: true }).click();
    expect(bridge.restartForComputerUse).toHaveBeenCalledOnce();
  });

  it("resumes a stopped computer only after an explicit click", async () => {
    using _language = englishLanguage();
    const { bridge } = computerBridge(
      computerState({
        enabled: true,
        stopped: true,
        permissions: { screenRecording: "granted", accessibility: "granted", input: "granted" },
      }),
    );
    using _bridge = stubGlobal("coxDesktop", bridge);
    await using screen = await render(<ComputerControlSettingsSection />);
    await expect
      .element(screen.getByText("Computer control was stopped", { exact: true }))
      .toBeVisible();
    expect(bridge.resumeComputerUse).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Resume", exact: true }).click();
    expect(bridge.resumeComputerUse).toHaveBeenCalledOnce();
    await expect
      .element(screen.getByText("Ready to use computer control", { exact: true }))
      .toBeVisible();
  });

  it.each([
    ["missing", "Computer control engine is missing.", "Missing"],
    ["downloading", "Downloading the computer control engine…", "Downloading…"],
    ["error", "Computer control engine error", "Error"],
  ] as const)(
    "shows the %s engine state and its message",
    async (engine, label, engineDiagnostic) => {
      using _language = englishLanguage();
      const { bridge } = computerBridge(
        computerState({ enabled: true, engine, engineMessage: "Engine detail" }),
      );
      using _bridge = stubGlobal("coxDesktop", bridge);
      await using screen = await render(<ComputerControlSettingsSection />);
      await expect.element(screen.getByText(label, { exact: true })).toBeVisible();
      await expect
        .element(screen.getByText(`Engine: ${engineDiagnostic}`, { exact: true }))
        .toBeVisible();
      await expect.element(screen.getByText("Engine detail", { exact: true })).toBeVisible();
      expect(screen.container.textContent).not.toContain("Enabled, waiting for permission");
      await screen.getByRole("button", { name: "Set up permissions", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect.element(dialog.getByText(label, { exact: true })).toBeVisible();
      await expect.element(dialog.getByText("Engine detail", { exact: true })).toBeVisible();
    },
  );

  it("renders nothing without the computer-use bridge", async () => {
    using _language = englishLanguage();
    using _bridge = stubGlobal("coxDesktop", { platform: "darwin" });
    await using screen = await render(<ComputerControlSettingsSection />);
    expect(screen.container.textContent).toBe("");
  });
});
