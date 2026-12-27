import type {
  DatabaseMigrationProgress,
  DesktopShellBridge,
  DesktopWindowState,
  DesktopBackendUpdateState,
  DesktopClientUpdateState,
  DesktopComputerPermission,
  DesktopComputerUseState,
  ComputerPanelAction,
} from "@t3tools/contracts";
import type { RemoteConnectionProfile } from "./connections.ts";
import type { ComputerOverlayState } from "./computer/overlay-page.ts";

const { contextBridge, ipcRenderer, webUtils } = require("electron") as typeof import("electron");
const shellBridge: DesktopShellBridge = {
  platform: process.platform,
  windowKind: process.argv.includes("--cox-window-kind=settings")
    ? "settings"
    : process.argv.includes("--cox-window-kind=usage")
      ? "usage"
      : "main",
  openSettings: (path) => ipcRenderer.invoke("cox:settings-open", path),
  openUsage: (path) => ipcRenderer.invoke("cox:usage-open", path),
  openMain: (path) => ipcRenderer.invoke("cox:main-open", path),
  onNavigate: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, path: string) => listener(path);
    ipcRenderer.on("cox:navigate", handler);
    return () => ipcRenderer.removeListener("cox:navigate", handler);
  },
  closeSettings: () => ipcRenderer.send("cox:settings-close"),
  closeUsage: () => ipcRenderer.send("cox:usage-close"),
  onSettingsCloseRequested: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("cox:settings-close-requested", handler);
    return () => ipcRenderer.removeListener("cox:settings-close-requested", handler);
  },
  ready: (capabilities) => ipcRenderer.send("cox:desktop-ready", capabilities),
  onQuitRequested: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, reason?: "quit" | "update") =>
      listener(reason);
    ipcRenderer.on("cox:quit-requested", handler);
    return () => ipcRenderer.removeListener("cox:quit-requested", handler);
  },
  answerQuit: (confirmed) => ipcRenderer.send("cox:quit-answer", confirmed),
  setWindowColors: (background, foreground) =>
    ipcRenderer.send("cox:window-colors", background, foreground),
  onSystemResume: (listener) => {
    const handler = () => listener();
    ipcRenderer.on("cox:system-resume", handler);
    return () => ipcRenderer.removeListener("cox:system-resume", handler);
  },
  onWindowState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DesktopWindowState) =>
      listener(state);
    ipcRenderer.on("cox:window-state", handler);
    return () => ipcRenderer.removeListener("cox:window-state", handler);
  },
  syncWindowControls: () => ipcRenderer.send("cox:sync-window-controls"),
  openConnections: () => ipcRenderer.invoke("cox:connections-show"),
};
const bridge: DesktopShellBridge = process.argv.includes("--cox-remote=true")
  ? shellBridge
  : {
      ...shellBridge,
      getPathForFile: (file) => webUtils.getPathForFile(file),
      flushLocalStorage: () => ipcRenderer.invoke("cox:flush-local-storage"),
      getSystemLanguage: () => {
        const prefix = "--cox-system-language=";
        return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
      },
      ...(process.platform === "darwin" || process.platform === "win32"
        ? {
            copyFile: (assetUrl: string) => ipcRenderer.invoke("cox:copy-file", assetUrl),
            startBrowserLink: (threadId: string, mode?: "manual") =>
              ipcRenderer.invoke(
                "cox:browser-link:start",
                threadId,
                mode === "manual" ? false : undefined,
              ),
            ...(process.platform === "darwin"
              ? {
                  startLocalBrowserLink: (threadId: string) =>
                    ipcRenderer.invoke("cox:browser-link:start", threadId, true),
                }
              : {}),
            browserLinkStatus: (threadId: string) =>
              ipcRenderer.invoke("cox:browser-link:status", threadId),
            revokeBrowserLink: (threadId: string) =>
              ipcRenderer.invoke("cox:browser-link:revoke", threadId),
            openBrowserLinkExtensionFolder: (threadId: string) =>
              ipcRenderer.invoke("cox:browser-link:extension-folder", threadId),
          }
        : {}),
      ...(process.platform === "darwin" || process.platform === "win32"
        ? {
            getComputerPanel: (threadId: string, preview: boolean) =>
              ipcRenderer.invoke("cox:computer-panel-get", threadId, preview),
            controlComputerPanel: (threadId: string, action: ComputerPanelAction) =>
              ipcRenderer.invoke("cox:computer-panel-control", threadId, action),
            onComputerUse: (listener: (state: DesktopComputerUseState) => void) => {
              const handler = (_event: Electron.IpcRendererEvent, state: DesktopComputerUseState) =>
                listener(state);
              ipcRenderer.on("cox:computer-use", handler);
              return () => ipcRenderer.removeListener("cox:computer-use", handler);
            },
            getComputerUse: () => ipcRenderer.invoke("cox:computer-use-state"),
            setComputerUseEnabled: (enabled: boolean) =>
              ipcRenderer.invoke("cox:computer-use-enabled", enabled),
            recheckComputerUse: () => ipcRenderer.invoke("cox:computer-use-recheck"),
            resumeComputerUse: () => ipcRenderer.invoke("cox:computer-use-resume"),
            listComputerHandoffWindows: () => ipcRenderer.invoke("cox:computer-handoff-windows"),
            previewComputerHandoffWindow: (id: string) =>
              ipcRenderer.invoke("cox:computer-handoff-preview", id),
          }
        : {}),
      ...(process.platform === "darwin"
        ? {
            openComputerUseSettings: (permission: DesktopComputerPermission) =>
              ipcRenderer.invoke("cox:computer-use-settings", permission),
            restartForComputerUse: () => ipcRenderer.invoke("cox:computer-use-restart"),
          }
        : {}),
      checkUpdates: () => ipcRenderer.invoke("cox:updates-check"),
      downloadUpdates: () => ipcRenderer.invoke("cox:updates-download"),
      applyUpdates: () => ipcRenderer.invoke("cox:updates-apply"),
      setUpdatePolicy: (policy) => ipcRenderer.invoke("cox:updates-policy", policy),
      getBackendUpdate: () => ipcRenderer.invoke("cox:backend-update-state"),
      checkBackendUpdate: () => ipcRenderer.invoke("cox:backend-update-check"),
      installBackendUpdate: () => ipcRenderer.invoke("cox:backend-update-install"),
      applyBackendUpdate: () => ipcRenderer.invoke("cox:backend-update-apply"),
      setBackendUpdatePolicy: (policy, version) =>
        ipcRenderer.invoke("cox:backend-update-policy", policy, version),
      onBackendUpdate: (listener) => {
        const handler = (_event: Electron.IpcRendererEvent, state: DesktopBackendUpdateState) =>
          listener(state);
        ipcRenderer.on("cox:backend-update", handler);
        ipcRenderer.send("cox:backend-update-listening");
        return () => ipcRenderer.removeListener("cox:backend-update", handler);
      },
      getClientUpdate: () => ipcRenderer.invoke("cox:client-update-state"),
      checkClientUpdate: () => ipcRenderer.invoke("cox:client-update-check"),
      downloadClientUpdate: () => ipcRenderer.invoke("cox:client-update-download"),
      applyClientUpdate: () => ipcRenderer.invoke("cox:client-update-apply"),
      setClientUpdatePolicy: (policy, version) =>
        ipcRenderer.invoke("cox:client-update-policy", policy, version),
      onClientUpdate: (listener) => {
        const handler = (_event: Electron.IpcRendererEvent, state: DesktopClientUpdateState) =>
          listener(state);
        ipcRenderer.on("cox:client-update", handler);
        return () => ipcRenderer.removeListener("cox:client-update", handler);
      },
    };
if (process.argv.includes("--cox-computer-overlay=true")) {
  contextBridge.exposeInMainWorld("coxComputerOverlay", {
    action: (
      action: "stop" | "resume" | "settings" | "dismiss" | "pause" | "takeover" | "continue",
    ) => ipcRenderer.invoke("cox:computer-overlay-action", action),
    navigate: (path: string) => ipcRenderer.invoke("cox:computer-overlay-navigate", path),
    collapse: (collapsed: boolean) =>
      ipcRenderer.invoke("cox:computer-overlay-collapse", collapsed),
    onUpdate: (listener: (state: ComputerOverlayState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: ComputerOverlayState) =>
        listener(state);
      ipcRenderer.on("cox:computer-overlay-update", handler);
      return () => ipcRenderer.removeListener("cox:computer-overlay-update", handler);
    },
  });
} else contextBridge.exposeInMainWorld("coxDesktop", bridge);

if (window.location.protocol === "data:") {
  const connections = {
    show: () => ipcRenderer.invoke("cox:connections-show"),
    useLocal: () => ipcRenderer.invoke("cox:connections-local"),
    connect: (input: { id?: string; name?: string; origin?: string; openInNewWindow?: boolean }) =>
      ipcRenderer.invoke("cox:connections-connect", input),
    setOpenInNewWindow: (choice: boolean) =>
      ipcRenderer.invoke("cox:connections-new-window", choice),
    disconnect: (id: string) => ipcRenderer.invoke("cox:connections-disconnect", id),
    forget: (id: string) => ipcRenderer.invoke("cox:connections-forget", id),
  };
  contextBridge.exposeInMainWorld("coxConnections", connections);
  let busy = false;
  const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));
  const showError = (error: unknown) => {
    const target = document.getElementById("cox-connection-error");
    if (!target) return;
    target.textContent = errorMessage(error);
    target.hidden = false;
  };
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    busy = true;
    const buttons = Array.from(document.querySelectorAll("button"));
    for (const button of buttons) button.disabled = true;
    try {
      await action();
    } catch (error) {
      showError(error);
    } finally {
      busy = false;
      for (const button of document.querySelectorAll("button")) button.disabled = false;
    }
  };
  const openInNewWindow = () => {
    const choice = document.getElementById("cox-connection-new-window");
    return choice instanceof HTMLInputElement && choice.checked;
  };
  ipcRenderer.on("cox:connection-saved", (_event, profile: RemoteConnectionProfile) => {
    const profiles = document.getElementById("cox-connection-profiles");
    const template = document.getElementById("cox-connection-profile");
    if (!profiles || !(template instanceof HTMLTemplateElement)) return;
    const existing = Array.from(profiles.children).find(
      (child) => child instanceof HTMLElement && child.dataset.profileId === profile.id,
    );
    const card = existing ?? template.content.firstElementChild?.cloneNode(true);
    if (!(card instanceof HTMLElement)) return;
    const name = card.querySelector("strong");
    const origin = card.querySelector("span");
    const version = card.querySelector("small");
    if (!name || !origin || !version) return;
    card.dataset.profileId = profile.id;
    name.textContent = profile.name;
    origin.textContent = profile.origin;
    version.textContent = `Cox ${profile.serverVersion}${profiles.dataset.activeProfileId === profile.id ? ` · ${profiles.dataset.currentLabel}` : ""}`;
    for (const button of card.querySelectorAll("button")) {
      button.dataset.id = profile.id;
      button.disabled = busy;
    }
    if (!existing) profiles.append(card);
    const error = document.getElementById("cox-connection-error");
    if (error) error.hidden = true;
  });
  document.addEventListener("DOMContentLoaded", () => {
    const newWindowChoice = document.getElementById("cox-connection-new-window");
    let savedOpenInNewWindow =
      newWindowChoice instanceof HTMLInputElement ? newWindowChoice.checked : true;
    let latestSave = 0;
    let savedSave = 0;
    let latestSaveFailed = false;
    const restoreOpenInNewWindow = () => {
      if (newWindowChoice instanceof HTMLInputElement)
        newWindowChoice.checked = savedOpenInNewWindow;
    };
    newWindowChoice?.addEventListener("change", () => {
      const save = ++latestSave;
      latestSaveFailed = false;
      const choice = openInNewWindow();
      void connections.setOpenInNewWindow(choice).then(
        () => {
          if (save > savedSave) {
            savedSave = save;
            savedOpenInNewWindow = choice;
          }
          if (save !== latestSave && latestSaveFailed) restoreOpenInNewWindow();
        },
        (error: unknown) => {
          showError(error);
          if (save !== latestSave) return;
          latestSaveFailed = true;
          restoreOpenInNewWindow();
        },
      );
    });
    document.getElementById("cox-open-connections")?.addEventListener("click", () => {
      void run(connections.show);
    });
    document.getElementById("cox-connection-form")?.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = document.getElementById("cox-connection-name");
      const origin = document.getElementById("cox-connection-origin");
      if (!(name instanceof HTMLInputElement) || !(origin instanceof HTMLInputElement)) return;
      void run(() =>
        connections.connect({
          name: name.value,
          origin: origin.value,
          openInNewWindow: openInNewWindow(),
        }),
      );
    });
    document.getElementById("cox-connections")?.addEventListener("click", (event) => {
      const button =
        event.target instanceof Element ? event.target.closest("button[data-action]") : null;
      if (!(button instanceof HTMLButtonElement)) return;
      const id = button.dataset.id;
      if (button.dataset.action === "local") void run(connections.useLocal);
      if (button.dataset.action === "connect" && id)
        void run(() => connections.connect({ id, openInNewWindow: openInNewWindow() }));
      if (button.dataset.action === "disconnect" && id) void run(() => connections.disconnect(id));
      if (button.dataset.action === "forget" && id) void run(() => connections.forget(id));
    });
  });
}

let migrationTimer: number | undefined;
ipcRenderer.on(
  "cox:database-migration-progress",
  (_event, progress: DatabaseMigrationProgress | null) => {
    if (window.location.protocol !== "data:" || bridge.windowKind !== "main") return;
    const root = document.getElementById("cox-startup");
    const status = document.getElementById("cox-startup-status");
    const meter = document.getElementById("cox-startup-progress");
    const bar = document.getElementById("cox-startup-bar");
    const hint = document.getElementById("cox-startup-size");
    const elapsed = document.getElementById("cox-startup-speed");
    if (!root || !status || !meter || !bar || !hint || !elapsed) return;
    window.clearInterval(migrationTimer);
    hint.textContent = elapsed.textContent = "";
    bar.classList.toggle("indeterminate", !progress);
    if (progress) {
      const percent = ((progress.current - 1) / progress.total) * 100;
      meter.setAttribute("aria-valuenow", String(Math.floor(percent)));
      bar.style.width = String(percent) + "%";
      const started = performance.now();
      const tick = () => {
        const seconds = Math.floor((performance.now() - started) / 1000);
        if (seconds >= 3)
          elapsed.textContent =
            Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
        if (progress.long || seconds >= 15) hint.textContent = root.dataset.delay ?? "";
      };
      tick();
      migrationTimer = window.setInterval(tick, 1000);
    } else {
      meter.removeAttribute("aria-valuenow");
      bar.style.width = "33%";
    }
    status.textContent =
      (progress === null
        ? root.dataset.starting
        : root.dataset.migration
            ?.replace("{current}", String(progress.current))
            .replace("{total}", String(progress.total))) ?? "";
  },
);

ipcRenderer.on("cox:startup-progress", (_event, state: DesktopBackendUpdateState) => {
  if (window.location.protocol !== "data:" || bridge.windowKind !== "main") return;
  const root = document.getElementById("cox-startup");
  const status = document.getElementById("cox-startup-status");
  const progressbar = document.getElementById("cox-startup-progress");
  const bar = document.getElementById("cox-startup-bar");
  const size = document.getElementById("cox-startup-size");
  const speed = document.getElementById("cox-startup-speed");
  if (!root || !status || !progressbar || !bar || !size || !speed) return;
  const progress = state.progress;
  status.textContent =
    root.dataset[
      state.status === "error"
        ? "error"
        : (progress?.phase ?? (state.status === "checking" ? "checking" : "preparing"))
    ] ?? "";
  const downloading = progress?.phase === "downloading";
  const total =
    downloading && progress.totalBytes !== null && progress.totalBytes > 0
      ? progress.totalBytes
      : null;
  const percent =
    downloading && total !== null
      ? Math.min(100, Math.max(0, Math.floor((progress.transferredBytes / total) * 100)))
      : null;
  bar.classList.toggle("indeterminate", percent === null);
  bar.style.width = percent === null ? "33%" : `${percent}%`;
  if (percent === null) progressbar.removeAttribute("aria-valuenow");
  else progressbar.setAttribute("aria-valuenow", String(percent));
  const bytes = (value: number) =>
    value >= 1024 * 1024
      ? `${(value / (1024 * 1024)).toFixed(1)} MB`
      : value >= 1024
        ? `${Math.round(value / 1024)} KB`
        : `${Math.round(value)} B`;
  size.textContent = downloading
    ? bytes(progress.transferredBytes) + (total === null ? "" : ` / ${bytes(total)} · ${percent}%`)
    : "";
  speed.textContent = downloading
    ? [
        progress.bytesPerSecond === null ? "" : `${bytes(progress.bytesPerSecond)}/s`,
        progress.remainingSeconds === null
          ? ""
          : root.dataset.remaining?.replace("{seconds}", String(progress.remainingSeconds)),
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
});
