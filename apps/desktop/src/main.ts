import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  dialog,
  ipcMain,
  Menu,
  net,
  powerMonitor,
  safeStorage,
  screen,
  session,
  shell,
} from "electron";
import type { Details, Event, IpcMainEvent, NativeImage } from "electron";
import { BackendProcess, validateBackendInstallation } from "./backend.ts";
import { BackendUpdates } from "./backend-updates.ts";
import { ClientUpdates } from "./client-updates.ts";
import { SoftwareUpdates, softwareUpdateReady } from "./software-updates.ts";
import { MacAppUpdate } from "./mac-update.ts";
import { closeDesktopUpdates } from "./update-cleanup.ts";
import { loadMacUpdateLaunch, macUpdateInProgress } from "./mac-update-transaction.ts";
import { setTimeout as delay } from "node:timers/promises";
import { createStartupPage } from "./startup-page.ts";
import { createConnectionPage } from "./connection-page.ts";
import { NetworkSettings, type NetworkConfig } from "./network-settings.ts";
import {
  classifyGatewayLoadFailure,
  gatewayCompletionCandidate,
  gatewayFailureLogLine,
  gatewayNavigationErrorCode,
  gatewayPageFailure,
  gatewayVerificationFailure,
  isGatewayLoadFailureMessage,
  isGatewayStorageAccess,
  isSecureGatewayUrl,
  isTrustedGatewayPopupNavigation,
  isTrustedGatewayPopupUrl,
} from "./gateway-sign-in.ts";
import { DesktopConnectionStore, type RemoteConnectionProfile } from "./connections.ts";
import {
  inspectRemoteServer,
  isCloudflareAccessUrl,
  newRemoteProfileId,
  RemoteGatewayRequiredError,
  remotePartition,
  type RemoteConnectionInput,
  type RemoteServerInspection,
} from "./remote.ts";
import { trustedWindowAccess, type WindowAccess } from "./window-access.ts";
import { createFileCopier } from "./copy-file.ts";
import { handleConsoleError } from "./stdio-errors.ts";
import type { DesktopBackendUpdateState, DesktopClientUpdateState } from "@t3tools/contracts";
import type {
  ComputerPanelAction,
  ComputerPanelSnapshot,
  DesktopComputerError,
  DesktopComputerUseState,
} from "@t3tools/contracts";
import {
  backendEnvironment,
  isBackendNavigation,
  isExternalNavigation,
  settingsWindowUrl,
  usageWindowUrl,
} from "./config.ts";
import { desktopConnectionError, desktopText } from "./native-text.ts";
import { resolveSpellCheckerLanguages } from "./window/SpellCheckerLanguages.ts";
import {
  ComputerEngineExitError,
  computerStopChord,
  openEngine,
  resolveComputerEngine,
} from "./computer/engine.ts";
import { startComputerStopHeartbeat } from "./computer/stop-heartbeat.ts";
import {
  ComputerExecutor,
  initialComputerState,
  inputPermissionDenied,
  permissionState,
} from "./computer/executor.ts";
import { macAppIdentityResolver } from "./computer/app-identity.ts";
import {
  computerFailureStep,
  createComputerOverlayPage,
  type ComputerOverlayState,
} from "./computer/overlay-page.ts";
import {
  buildComputerPanelSnapshot,
  ComputerControlGate,
  ComputerPanelHistory,
  clampComputerOverlayBounds,
  computerOverlayBounds,
  computerOverlaySize,
  isComputerPanelThreadId,
  parseComputerOverlayAction,
  parseComputerPanelAction,
} from "./computer/panel.ts";
import { BrowserLink } from "./browser-link/broker.ts";
import { installBrowserLink } from "./browser-link/ipc.ts";
import { prepareComputerActionReply } from "./computer/reply.ts";
import { createDesktopMenuTemplate } from "./native-menu.ts";
import {
  InstanceOwnership,
  LOCAL_BACKEND_PROCESS_ID,
  LOCAL_CONNECTION_KEY,
  LOCAL_INSTANCE_ID,
  remoteClientProcessId,
  remoteConnectionKey,
  snapshotHasInterruptibleWork,
  type OwnedInstance,
} from "./instance-lifecycle.ts";
import {
  accentBitmap,
  instanceAccent,
  instanceIdFromArgv,
  instanceLabel,
  instanceRoleTitle,
  instanceWindowTitle,
  windowsInstanceAppId,
  windowsRelaunchCommand,
} from "./instance-title.ts";
import { clearStaleGpuCaches } from "./gpu-cache.ts";
import { relaunchMacApplication } from "./mac-relaunch.ts";
import {
  makeWindowStateReader,
  returnToDisplayAfterRestore,
  type WindowBounds,
} from "./window-display.ts";

if (process.versions.electron) {
  for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", (error) => handleConsoleError(error, stream.fd));
  }
  process.stderr.write("cox: boot\n");
}

function systemLocale() {
  return app.getPreferredSystemLanguages()[0] ?? app.getLocale();
}

function text(key: Parameters<typeof desktopText>[1], values?: Readonly<Record<string, string>>) {
  return desktopText(systemLocale(), key, values);
}

const root = resolve(import.meta.dirname, "../../..");
const home = app.isPackaged
  ? join(homedir(), ".cox", "desktop")
  : join(root, ".cox", "desktop-dev");
mkdirSync(join(home, "browser"), { recursive: true, mode: 0o700 });
const computerUsePreference = join(home, "omo-computer-use.json");
let computerUseEnabled = false;
if (process.platform === "darwin") {
  try {
    computerUseEnabled = readFileSync(computerUsePreference, "utf8").trim() === "true";
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT")
      process.stderr.write(`Could not read OMO computer use preference: ${String(error)}\n`);
  }
}
app.setPath("userData", join(home, "browser"));
app.setAppLogsPath(join(home, "logs"));
app.setName("Cox");

function keepAliveAfterLastGpuFallback(_event: Event, details: Details): void {
  if (details.type !== "GPU") return;
  void app.getGPUInfo("basic").catch(() => {
    app.off("child-process-gone", keepAliveAfterLastGpuFallback);
    app.commandLine.appendSwitch("disable-gpu-process-crash-limit");
  });
}

app.on("child-process-gone", keepAliveAfterLastGpuFallback);

let window: BrowserWindow | undefined;
const pageWindows = new Map<
  BrowserWindow,
  {
    readonly kind: "settings" | "usage";
    readonly owner: BrowserWindow;
    access: WindowAccess;
    navigation?: string | undefined;
  }
>();
let connectionsWindow: BrowserWindow | undefined;
let connectionsPageUrl: string | undefined;
let connectionsOwner: BrowserWindow | undefined;
let openConnectionManager: (() => Promise<void>) | undefined;
let openRequestedInstance: ((id: string) => void) | undefined;
let presentExistingSurface: (() => void) | undefined;
let writeClipboardText: (value: string) => void = () => {};
let overlayImage: (bitmap: Buffer) => NativeImage = () => {
  throw new Error("Desktop images are unavailable.");
};
const remoteWindows = new Map<BrowserWindow, RemoteConnectionProfile>();
const readyWindows = new Set<number>();
let backend: BackendProcess | undefined;
let revokeBrowserLinks: () => void = () => {};
let approvedQuit = false;
let quitPending = false;
let desktopReady = false;
let stoppingBackend = false;
let origin: string | undefined;
let localOrigin: string | undefined;
let connectionMode: "local" | "remote" | "manager" = "manager";
let activeRemoteProfile: RemoteConnectionProfile | undefined;
let connectionStore: DesktopConnectionStore;
let localPageUrl: string | undefined;
let mainPartition = "persist:cox-desktop";
let connectionGeneration = 0;
let switchingConnections = false;
let updates: BackendUpdates | undefined;
let clientUpdates: ClientUpdates | undefined;
let softwareUpdates: SoftwareUpdates | undefined;
let updateAfterQuit = false;
let restartAfterQuit = false;
let recoverBackend: (() => Promise<void>) | undefined;
let macUpdateLaunch: Awaited<ReturnType<typeof loadMacUpdateLaunch>> | undefined;
let checkingMacLaunch = false;
let reportUpdateCleanup = (error: unknown) => {
  process.stderr.write(`Cox update cache cleanup deferred: ${String(error)}\n`);
};
const terminateMacLaunch = () => {
  void finishQuit();
};

async function acknowledgeMacLaunch() {
  if (!macUpdateLaunch || macUpdateLaunch.acknowledged || checkingMacLaunch) return;
  checkingMacLaunch = true;
  try {
    const deadline = performance.now() + 60_000;
    while (performance.now() < deadline) {
      if (approvedQuit || !window || window.isDestroyed()) break;
      if (
        !startingBackend &&
        (hasVisibleConnectionManager() ||
          (await window.webContents.executeJavaScript(
            "Boolean(document.querySelector('[data-slot=\"sidebar-wrapper\"]'))",
          )))
      ) {
        await macUpdateLaunch.ready();
        process.off("SIGTERM", terminateMacLaunch);
        return;
      }
      await delay(200);
    }
    await macUpdateLaunch.fail();
  } catch {
    await macUpdateLaunch.fail();
  }
}
let startingBackend = true;
let rendererUpdatesReady = false;
let autoCheckStarted = false;
let lastPromptedVersion: string | null = null;
let nativeUpdatePrompt = false;
let lastWindowColors = "";
const configuredSessions = new Set<string>();
const gatewaySignInOrigins = new WeakMap<Electron.WebContents, string>();

function gatewayStorageAccessAllowed(
  contents: Electron.WebContents,
  permission: string,
  details: Electron.PermissionCheckHandlerHandlerDetails | Electron.PermissionRequest,
  requestingOrigin?: string,
  useTopLevelEmbedding = false,
): boolean {
  const serverOrigin = gatewaySignInOrigins.get(contents);
  if (!serverOrigin) return false;
  if (!useTopLevelEmbedding)
    return isGatewayStorageAccess(permission, details, serverOrigin, requestingOrigin);
  if (!details.requestingUrl) return false;
  return isGatewayStorageAccess(
    permission,
    {
      isMainFrame: details.isMainFrame,
      requestingUrl: details.requestingUrl,
      embeddingOrigin: contents.getURL(),
    },
    serverOrigin,
  );
}

function hasReadyRemoteWindow() {
  return [...remoteWindows.keys()].some(
    (target) => !target.isDestroyed() && readyWindows.has(target.webContents.id),
  );
}

function hasVisibleConnectionManager() {
  return Boolean(
    connectionsWindow &&
    !connectionsWindow.isDestroyed() &&
    connectionsWindow.isVisible() &&
    connectionsPageUrl &&
    connectionsWindow.webContents.getURL() === connectionsPageUrl,
  );
}

function isRemoteContext() {
  return (
    connectionMode === "remote" ||
    (connectionMode === "manager" && (activeRemoteProfile !== undefined || hasReadyRemoteWindow()))
  );
}

async function offerSoftwareUpdate(manual = false) {
  if (isRemoteContext()) return offerRemoteClientUpdate(manual);
  if (!softwareUpdates) return;
  if (
    approvedQuit ||
    quitPending ||
    (!desktopReady && !(manual && hasVisibleConnectionManager())) ||
    nativeUpdatePrompt
  )
    return;
  let { backend: backendState, client } = softwareUpdates.getState();
  const key = `${backendState.status}:${backendState.latestVersion}:${client.status}:${client.latestVersion}`;
  const available = backendState.status === "available" || client.status === "available";
  if (!manual && (rendererUpdatesReady || !available || key === lastPromptedVersion)) return;
  nativeUpdatePrompt = true;
  try {
    if (available) {
      lastPromptedVersion = key;
      const answer = await dialog.showMessageBox({
        type: "question",
        title: text("Software updates"),
        message: text("Software updates are available."),
        detail: updateVersions(),
        buttons: [text("Later"), text("Download")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1 || quitPending) return;
      ({ backend: backendState, client } = await softwareUpdates.download());
    } else if (!manual) return;
    if (!quitPending) {
      const ready = softwareUpdateReady({ backend: backendState, client });
      if (ready) {
        await applySoftwareUpdates();
        return;
      }
      const failed = backendState.status === "error" || client.status === "error";
      await dialog.showMessageBox({
        type: failed ? "warning" : "info",
        title: text("Software updates"),
        message: text(
          failed
            ? "Could not finish updating. Check for updates again."
            : backendState.status === "incompatible"
              ? "This Cox version requires a newer desktop client."
              : backendState.latestVersion === backendState.currentVersion &&
                  client.latestVersion === client.currentVersion
                ? "The client and Cox are up to date."
                : "No update information is available yet.",
        ),
        detail: [updateVersions(), backendState.message, client.message].filter(Boolean).join("\n"),
        buttons: [text("Continue")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
    }
  } catch (error) {
    if (!quitPending)
      await dialog.showMessageBox({
        type: "warning",
        title: text("Software updates"),
        message: text("Could not finish updating. Check for updates again."),
        detail: String(error),
      });
  } finally {
    nativeUpdatePrompt = false;
  }
}

async function offerRemoteClientUpdate(manual = false) {
  if (
    !clientUpdates ||
    approvedQuit ||
    quitPending ||
    (!desktopReady && !hasReadyRemoteWindow() && !(manual && hasVisibleConnectionManager())) ||
    nativeUpdatePrompt
  )
    return;
  let state = clientUpdates.getState();
  const key = `remote:${state.status}:${state.latestVersion}`;
  if (
    !manual &&
    ((state.status !== "available" && state.status !== "ready") || key === lastPromptedVersion)
  )
    return;
  nativeUpdatePrompt = true;
  try {
    if (state.status === "available") {
      lastPromptedVersion = key;
      const answer = await dialog.showMessageBox({
        type: "question",
        title: text("Software updates"),
        message: text("Software updates are available."),
        detail: `Cox Desktop ${state.currentVersion} → ${state.latestVersion ?? ""}`,
        buttons: [text("Later"), text("Download")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1 || quitPending) return;
      state = await clientUpdates.download();
    }
    if (state.status === "ready") {
      await applySoftwareUpdates(true);
      return;
    }
    if (manual)
      await dialog.showMessageBox({
        type: state.status === "error" ? "warning" : "info",
        title: text("Software updates"),
        message: text(
          state.status === "error"
            ? "Could not finish updating. Check for updates again."
            : state.latestVersion === state.currentVersion
              ? "The client and Cox are up to date."
              : "No update information is available yet.",
        ),
        detail: state.message ?? "",
        buttons: [text("Continue")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
  } catch (error) {
    if (!quitPending)
      await dialog.showMessageBox({
        type: "warning",
        title: text("Software updates"),
        message: text("Could not finish updating. Check for updates again."),
        detail: String(error),
      });
  } finally {
    nativeUpdatePrompt = false;
  }
}

function updateVersions() {
  const state = softwareUpdates?.getState();
  if (!state) return "";
  return [
    state.client.latestVersion && state.client.status !== "idle"
      ? `Cox Desktop ${state.client.currentVersion} → ${state.client.latestVersion}`
      : null,
    state.backend.latestVersion && state.backend.status !== "idle"
      ? `Cox ${state.backend.currentVersion ?? "—"} → ${state.backend.latestVersion}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
}

function syncUpdatePolicy() {
  const automatic = Menu.getApplicationMenu()?.getMenuItemById("cox-automatic-updates");
  if (automatic)
    automatic.checked =
      updates?.getState().automaticChecks !== false &&
      clientUpdates?.getState().automaticChecks !== false;
}

function publishBackendUpdate(state: DesktopBackendUpdateState) {
  syncUpdatePolicy();
  if (connectionMode !== "local") return;
  for (const target of [window, ...pageWindows.keys()]) {
    if (target && accessForWindow(target)?.kind !== "local") continue;
    if (target && !target.isDestroyed() && readyWindows.has(target.webContents.id))
      target.webContents.send("cox:backend-update", state);
  }
  if (startingBackend && window && !window.isDestroyed())
    window.webContents.send("cox:startup-progress", state);
}

function publishClientUpdate(state: DesktopClientUpdateState) {
  syncUpdatePolicy();
  if (connectionMode !== "local") return;
  for (const target of [window, ...pageWindows.keys()]) {
    if (target && accessForWindow(target)?.kind !== "local") continue;
    if (target && !target.isDestroyed() && readyWindows.has(target.webContents.id))
      target.webContents.send("cox:client-update", state);
  }
}

function syncWindowControls(target = window) {
  if (!target || target.isDestroyed()) return;
  const fullscreen = target.isFullScreen();
  const zoomFactor = target.webContents.getZoomFactor();
  if (process.platform === "darwin" && !fullscreen)
    target.setWindowButtonPosition({ x: 16, y: Math.max(0, Math.round(26 * zoomFactor - 7)) });
  if (readyWindows.has(target.webContents.id))
    target.webContents.send("cox:window-state", {
      fullscreen,
      zoomFactor,
      hidden: target.isMinimized() || !target.isVisible(),
    });
}

function accessForWindow(target: BrowserWindow): WindowAccess | undefined {
  if (target.isDestroyed()) return;
  const page = pageWindows.get(target);
  if (page) {
    const ownerAccess = accessForWindow(page.owner);
    return ownerAccess?.origin === page.access.origin &&
      ownerAccess.kind === page.access.kind &&
      isBackendNavigation(page.owner.webContents.getURL(), page.access.origin)
      ? page.access
      : undefined;
  }
  const profile = remoteWindows.get(target);
  if (profile) return { origin: profile.origin, kind: "remote" };
  if (target === window && origin && connectionMode !== "manager")
    return { origin, kind: connectionMode };
}

function mainOwner(target: BrowserWindow | null | undefined): BrowserWindow | undefined {
  if (!target || target.isDestroyed()) return;
  const owner =
    pageWindows.get(target)?.owner ?? (target === connectionsWindow ? connectionsOwner : target);
  return owner && !owner.isDestroyed() ? owner : undefined;
}

function closeOwnerPages(owner: BrowserWindow) {
  for (const [target, page] of pageWindows) {
    if (page.owner === owner && !target.isDestroyed()) target.destroy();
  }
}

function accessForContents(contents: Electron.WebContents | null): WindowAccess | undefined {
  const target = contents && BrowserWindow.fromWebContents(contents);
  return target ? accessForWindow(target) : undefined;
}

function readDisplayBounds(): readonly WindowBounds[] {
  try {
    return screen.getAllDisplays().map((display) => display.bounds);
  } catch {
    return [];
  }
}

function createDesktopWindow(
  kind: "main" | "settings" | "usage",
  width: number,
  height: number,
  show = true,
  partition = activeRemoteProfile ? remotePartition(activeRemoteProfile.id) : "persist:cox-desktop",
  remote = partition.startsWith("persist:cox-remote-"),
  satellite = false,
) {
  const target = new BrowserWindow({
    width,
    height,
    show,
    minWidth: 400,
    minHeight: 360,
    title: kind === "main" ? "Cox" : text(kind === "usage" ? "Usage" : "Settings"),
    ...(process.platform === "win32"
      ? {
          autoHideMenuBar: true,
          titleBarStyle: "hidden" as const,
          titleBarOverlay: { color: "#151518", symbolColor: "#eeeeee", height: 52 },
        }
      : process.platform === "darwin"
        ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 19 } }
        : {}),
    backgroundColor: "#151518",
    icon: app.isPackaged
      ? join(process.resourcesPath, "icon.png")
      : join(root, "apps/web/public/icon-512.png"),
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      partition,
      additionalArguments: [
        "--cox-window-kind=" + kind,
        ...(!remote ? ["--cox-system-language=" + systemLocale()] : []),
        ...(remote ? ["--cox-remote=true"] : []),
        ...(satellite ? ["--cox-satellite=true"] : []),
      ],
    },
  });
  if (process.platform === "win32") {
    const readWindowState = makeWindowStateReader(target, null, readDisplayBounds);
    readWindowState();
    target.on("resize", readWindowState);
    target.on("move", readWindowState);
    target.on("maximize", readWindowState);
    target.on("unmaximize", readWindowState);
    returnToDisplayAfterRestore(target, readWindowState, readDisplayBounds);
  }
  if (process.platform !== "darwin") {
    const windowSession = target.webContents.session;
    const languages = resolveSpellCheckerLanguages(
      windowSession.getSpellCheckerLanguages(),
      app.getPreferredSystemLanguages(),
      windowSession.availableSpellCheckerLanguages,
    );
    if (languages) windowSession.setSpellCheckerLanguages(languages);
  }
  target.on("minimize", () => syncWindowControls(target));
  target.on("restore", () => syncWindowControls(target));
  target.on("hide", () => syncWindowControls(target));
  target.on("show", () => syncWindowControls(target));
  target.webContents.on("context-menu", (_event, { linkURL }) => {
    const link = URL.parse(linkURL);
    if (link?.protocol !== "mailto:" || link.pathname === "") return;
    let address: string;
    try {
      address = decodeURIComponent(link.pathname);
    } catch {
      return;
    }
    Menu.buildFromTemplate([
      { label: text("Copy Email Address"), click: () => writeClipboardText(address) },
    ]).popup({ window: target });
  });
  let rendererReload: ReturnType<typeof setTimeout> | undefined;
  let rendererAttempts: number[] = [];
  target.webContents.on("render-process-gone", (_event, { reason }) => {
    if (
      approvedQuit ||
      target.isDestroyed() ||
      rendererReload !== undefined ||
      reason === "clean-exit" ||
      reason === "killed"
    )
      return;
    const now = performance.now();
    rendererAttempts = rendererAttempts.filter((attempt) => now - attempt < 60_000);
    const retryDelay =
      rendererAttempts.length < 3 ? 1_000 : Math.max(1_000, rendererAttempts[0]! + 60_000 - now);
    rendererReload = setTimeout(() => {
      rendererReload = undefined;
      if (approvedQuit || target.isDestroyed()) return;
      rendererAttempts.push(performance.now());
      target.webContents.reload();
    }, retryDelay);
  });
  target.once("closed", () => clearTimeout(rendererReload));
  if (!configuredSessions.has(partition)) {
    configuredSessions.add(partition);
    const permissions = new Set<string>(
      partition === "persist:cox-desktop"
        ? ["clipboard-sanitized-write", "fullscreen"]
        : ["fullscreen"],
    );
    target.webContents.session.setPermissionCheckHandler(
      (contents, permission, requestingOrigin, details) => {
        if (
          contents &&
          gatewayStorageAccessAllowed(contents, permission, details, requestingOrigin)
        )
          return true;
        const access = accessForContents(contents);
        return Boolean(
          access &&
          details.isMainFrame &&
          isBackendNavigation(details.requestingUrl ?? requestingOrigin, access.origin) &&
          permissions.has(permission),
        );
      },
    );
    target.webContents.session.setPermissionRequestHandler(
      (contents, permission, callback, details) => {
        if (gatewayStorageAccessAllowed(contents, permission, details, undefined, true)) {
          callback(true);
          return;
        }
        const access = accessForContents(contents);
        if (
          !access ||
          !details.isMainFrame ||
          !isBackendNavigation(details.requestingUrl, access.origin)
        ) {
          callback(false);
          return;
        }
        if (permissions.has(permission)) {
          callback(true);
          return;
        }
        if (
          !["clipboard-read", "clipboard-sanitized-write", "notifications"].includes(permission)
        ) {
          callback(false);
          return;
        }
        void dialog
          .showMessageBox({
            type: "question",
            title: text("Cox permission"),
            message:
              permission === "clipboard-read"
                ? text("Allow Cox to read your clipboard?")
                : permission === "clipboard-sanitized-write"
                  ? text("Allow Cox to write to your clipboard?")
                  : text("Allow Cox notifications?"),
            buttons: [text("Deny"), text("Allow")],
            defaultId: 0,
            cancelId: 0,
          })
          .then(
            (result) => {
              if (result.response === 1) permissions.add(permission);
              callback(result.response === 1);
            },
            () => callback(false),
          );
      },
    );
  }
  return target;
}

function showWindow() {
  if (connectionMode === "manager" || !window || window.isDestroyed()) {
    void openConnectionManager?.();
    return;
  }
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

async function requestQuit() {
  if (quitPending) return;
  quitPending = true;
  if (!updateAfterQuit) {
    await finishQuit();
    return;
  }
  if (connectionMode === "local" && desktopReady && window && !window.webContents.isCrashed()) {
    showWindow();
    window.webContents.send("cox:quit-requested", "update");
    return;
  }
  const result = await dialog.showMessageBox({
    type: "warning",
    title: text("Install client update"),
    message: text(
      isRemoteContext()
        ? "Updating quits Cox. Remote agent tasks and terminals continue on the server."
        : "Updating the client quits Cox and interrupts running agent turns and terminals.",
    ),
    buttons: [text("Cancel"), text("Continue")],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (result.response !== 1) {
    quitPending = false;
    updateAfterQuit = false;
    return;
  }
  await finishQuit();
}

async function applyBackendUpdate() {
  if (updates?.getState().status !== "ready") throw new Error(text("The Cox update is not ready."));
  return applySoftwareUpdates();
}

async function applySoftwareUpdates(clientOnly = false) {
  if (!softwareUpdates || approvedQuit || quitPending) return;
  if (clientOnly || isRemoteContext()) {
    const client = clientUpdates?.getState();
    if (client?.status !== "ready") throw new Error("The client update is not ready.");
    const answer = await dialog.showMessageBox({
      type: "warning",
      title: text("Restart and install updates?"),
      message: text(
        localOrigin
          ? "Updating quits Cox and interrupts running agent tasks and terminals."
          : "Updating quits Cox. Remote agent tasks and terminals continue on the server.",
      ),
      detail: `Cox Desktop ${client.currentVersion} → ${client.latestVersion ?? ""}`,
      buttons: [text("Cancel"), text("Restart and update")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response !== 1 || approvedQuit || quitPending) return;
    updateAfterQuit = true;
    restartAfterQuit = false;
    quitPending = true;
    await finishQuit();
    return;
  }
  await softwareUpdates.apply(
    async (state) => {
      const manual = state.client.status === "ready" && state.client.installMode === "manual";
      const answer = await dialog.showMessageBox({
        type: "warning",
        title: text("Restart and install updates?"),
        message: text("Updating quits Cox and interrupts running agent tasks and terminals."),
        detail: [
          updateVersions(),
          state.backend.status === "incompatible"
            ? text("Update the client first; Cox will be checked again after relaunch.")
            : null,
        ]
          .filter(Boolean)
          .join("\n"),
        buttons: [text("Cancel"), text(manual ? "Open installer" : "Restart and update")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return answer.response === 1 && !approvedQuit && !quitPending;
    },
    async (state) => {
      updateAfterQuit = state.client.status === "ready";
      restartAfterQuit = !updateAfterQuit;
      quitPending = true;
      await finishQuit();
    },
  );
}

async function finishQuit() {
  if (stoppingBackend) return;
  stoppingBackend = true;
  revokeBrowserLinks();
  let backendStopped = false;
  try {
    if (!updateAfterQuit) {
      await closeDesktopUpdates([updates, clientUpdates], reportUpdateCleanup);
    }
    await backend?.stop();
    backendStopped = true;
    if (updateAfterQuit) {
      await clientUpdates?.apply();
      await closeDesktopUpdates([updates, clientUpdates], reportUpdateCleanup);
    }
    if (restartAfterQuit) {
      const args = process.argv
        .slice(1)
        .filter((argument) => !argument.startsWith("--cox-update-transaction="));
      if (process.platform === "darwin" && app.isPackaged)
        await relaunchMacApplication({
          application: resolve(process.resourcesPath, "../.."),
          logPath: join(home, "logs", "desktop.log"),
          args,
        });
      else app.relaunch({ args });
    }
    approvedQuit = true;
    app.quit();
  } catch (error) {
    const failedRelaunch = restartAfterQuit;
    restartAfterQuit = false;
    quitPending = false;
    stoppingBackend = false;
    if (updateAfterQuit || failedRelaunch) {
      updateAfterQuit = false;
      if (localOrigin && backendStopped)
        try {
          await recoverBackend?.();
        } catch (recoveryError) {
          dialog.showErrorBox("Cox", String(recoveryError));
        }
      dialog.showErrorBox(text("Install client update"), String(error));
      return;
    }
    dialog.showErrorBox(text("Cox could not stop its backend"), String(error));
  }
}

async function openExternal(target: string) {
  if (!isExternalNavigation(target)) return;
  try {
    await shell.openExternal(target);
  } catch {
    dialog.showErrorBox("Cox", text("Could not open this link in your default browser."));
  }
}

function remoteFetch(partition: string): typeof fetch {
  return (input, init) => {
    const request = new Request(input, init);
    return new Promise<Response>((resolve, reject) => {
      const client = net.request({
        method: request.method,
        url: request.url,
        session: session.fromPartition(partition),
        credentials: "include",
        redirect: "manual",
        cache: "no-store",
      });
      const abort = () => {
        client.abort();
        reject(request.signal.reason);
      };
      if (request.signal.aborted) {
        abort();
        return;
      }
      request.signal.addEventListener("abort", abort, { once: true });
      for (const [name, value] of request.headers) client.setHeader(name, value);
      client.on("redirect", (status, _method, location, headers) => {
        const values = new Headers();
        for (const [name, list] of Object.entries(headers))
          for (const value of list) values.append(name, value);
        values.set("location", location);
        resolve(new Response(null, { status, headers: values }));
        client.abort();
      });
      client.on("response", (response) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(response.headers))
          for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () =>
          resolve(
            new Response(chunks.length ? Buffer.concat(chunks) : null, {
              status: response.statusCode,
              headers,
            }),
          ),
        );
      });
      client.on("error", reject);
      client.end();
    });
  };
}

const gatewaySignIns = new Map<string, Promise<RemoteServerInspection>>();

function showGatewaySignInFailure(error: unknown) {
  void dialog.showMessageBox({
    type: "warning",
    title: text("Cloudflare Access sign-in"),
    message: desktopConnectionError(systemLocale(), error),
  });
}

function signInToGateway(
  partition: string,
  serverOrigin: string,
  writeLog: (line: string) => void,
): Promise<RemoteServerInspection> {
  const pending = gatewaySignIns.get(partition);
  if (pending) {
    for (const target of BrowserWindow.getAllWindows())
      if (
        gatewaySignInOrigins.has(target.webContents) &&
        target.webContents.session === session.fromPartition(partition) &&
        !target.isVisible()
      )
        target.show();
    return pending;
  }
  const signIn = new Promise<RemoteServerInspection>((resolve, reject) => {
    const target = new BrowserWindow({
      width: 520,
      height: 720,
      minWidth: 400,
      minHeight: 360,
      title: text("Cloudflare Access sign-in"),
      backgroundColor: "#151518",
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        partition,
      },
    });
    gatewaySignInOrigins.set(target.webContents, serverOrigin);
    const auxiliaryWindows = new Set<BrowserWindow>();
    if (!configuredSessions.has(partition)) {
      target.webContents.session.setPermissionCheckHandler(
        (contents, permission, requestingOrigin, details) =>
          Boolean(
            contents &&
            gatewayStorageAccessAllowed(contents, permission, details, requestingOrigin),
          ),
      );
      target.webContents.session.setPermissionRequestHandler(
        (contents, permission, callback, details) => {
          callback(gatewayStorageAccessAllowed(contents, permission, details, undefined, true));
        },
      );
    }
    let finished = false;
    let confirming = false;
    let navigationGeneration = 0;
    const cleanup = () => {
      gatewaySignInOrigins.delete(target.webContents);
      for (const popup of auxiliaryWindows) {
        gatewaySignInOrigins.delete(popup.webContents);
        if (!popup.isDestroyed()) popup.destroy();
      }
      auxiliaryWindows.clear();
      if (!target.isDestroyed()) target.destroy();
    };
    const fail = (error: Error) => {
      if (finished) return;
      finished = true;
      try {
        cleanup();
      } finally {
        reject(error);
      }
    };
    const succeed = (inspection: RemoteServerInspection) => {
      if (finished) return;
      finished = true;
      try {
        cleanup();
      } finally {
        resolve(inspection);
      }
    };
    const guard = (
      event: Event & { readonly url?: string; readonly isMainFrame?: boolean },
      url?: string,
      _isInPlace?: boolean,
      isMainFrame?: boolean,
    ) => {
      const destination = event.url ?? url ?? "";
      if (
        (event.isMainFrame ?? isMainFrame) === false &&
        (destination === "about:blank" || destination === "about:srcdoc")
      )
        return;
      if (!isSecureGatewayUrl(destination)) event.preventDefault();
    };
    const popupGuard = (
      event: Event & { readonly url?: string; readonly isMainFrame?: boolean },
      url?: string,
      _isInPlace?: boolean,
      isMainFrame?: boolean,
    ) => {
      const destination = event.url ?? url ?? "";
      if ((event.isMainFrame ?? isMainFrame) === false) {
        if (
          destination !== "about:blank" &&
          destination !== "about:srcdoc" &&
          !isSecureGatewayUrl(destination)
        )
          event.preventDefault();
        return;
      }
      if (!isTrustedGatewayPopupNavigation(destination, serverOrigin)) event.preventDefault();
    };
    const hardenAuxiliaryWindow = (popup: BrowserWindow) => {
      if (popup.isDestroyed()) return;
      auxiliaryWindows.add(popup);
      gatewaySignInOrigins.set(popup.webContents, serverOrigin);
      popup.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      popup.webContents.on("will-navigate", popupGuard);
      popup.webContents.on("will-redirect", popupGuard);
      popup.webContents.on("will-attach-webview", (event) => event.preventDefault());
      if (process.platform === "win32") popup.setMenuBarVisibility(false);
      popup.once("closed", () => {
        auxiliaryWindows.delete(popup);
        gatewaySignInOrigins.delete(popup.webContents);
      });
    };
    target.webContents.setWindowOpenHandler(({ url }) => {
      if (!isTrustedGatewayPopupUrl(url)) return { action: "deny" };
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          width: 520,
          height: 720,
          minWidth: 400,
          minHeight: 360,
          title: text("Cloudflare Access sign-in"),
          backgroundColor: "#151518",
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true,
            partition,
          },
        },
      };
    });
    target.webContents.on("did-create-window", (popup) => hardenAuxiliaryWindow(popup));
    target.webContents.on("will-navigate", guard);
    target.webContents.on("will-redirect", guard);
    target.webContents.on("will-attach-webview", (event) => event.preventDefault());
    target.webContents.on("did-start-navigation", (_event, _url, inPlace, isMainFrame) => {
      if (!isMainFrame || inPlace) return;
      navigationGeneration += 1;
      confirming = false;
    });
    target.webContents.on("did-navigate", (_event, url, httpResponseCode) => {
      if (finished || confirming) return;
      if (!gatewayCompletionCandidate(url, httpResponseCode, serverOrigin)) return;
      confirming = true;
      const generation = navigationGeneration;
      void inspectRemoteServer(serverOrigin, remoteFetch(partition))
        .then(
          (inspection) => {
            if (finished || generation !== navigationGeneration || target.isDestroyed()) return;
            succeed(inspection);
          },
          (error: unknown) => {
            if (finished || generation !== navigationGeneration) return;
            if (error instanceof RemoteGatewayRequiredError) return;
            writeLog("Cloudflare Access sign-in confirmation failed\n");
            fail(new Error(gatewayPageFailure));
          },
        )
        .finally(() => {
          if (generation === navigationGeneration) confirming = false;
        })
        .catch(() => {});
    });
    target.webContents.on(
      "did-fail-load",
      (_event, errorCode, _description, validatedURL, isMainFrame) => {
        if (finished) return;
        const frame = classifyGatewayLoadFailure(validatedURL, isMainFrame, errorCode);
        if (!frame) return;
        writeLog(gatewayFailureLogLine(frame, errorCode) + "\n");
        fail(new Error(frame === "main" ? gatewayPageFailure : gatewayVerificationFailure));
      },
    );
    target.once("closed", () => {
      gatewaySignInOrigins.delete(target.webContents);
      fail(new Error("Cloudflare Access sign-in was closed before it finished."));
    });
    if (process.platform === "win32") target.setMenuBarVisibility(false);
    target.loadURL(serverOrigin).catch((error: unknown) => {
      if (finished) return;
      if (error instanceof Error && "code" in error && error.code === "ERR_ABORTED") return;
      writeLog(
        `Cloudflare Access sign-in page failed to load (${gatewayNavigationErrorCode(error)})\n`,
      );
      fail(new Error(gatewayPageFailure));
    });
  }).finally(() => gatewaySignIns.delete(partition));
  gatewaySignIns.set(partition, signIn);
  return signIn;
}

async function start() {
  const electron = await import("electron");
  const systemPreferences =
    "systemPreferences" in electron ? electron.systemPreferences : undefined;
  writeClipboardText = (value) => electron.clipboard.writeText(value);
  overlayImage = (bitmap) =>
    electron.nativeImage.createFromBitmap(bitmap, { width: 16, height: 16 });
  if (process.versions.electron) {
    try {
      clearStaleGpuCaches(app.getPath("userData"), process.versions.electron);
    } catch (error) {
      process.stderr.write(`Could not clear stale GPU caches: ${String(error)}\n`);
    }
  }
  const transactionId = app.commandLine.getSwitchValue("cox-update-transaction");
  if (app.isPackaged && process.platform === "darwin" && transactionId) {
    macUpdateLaunch = await loadMacUpdateLaunch(
      home,
      transactionId,
      resolve(process.resourcesPath, "../.."),
      app.getVersion(),
    );
    process.once("SIGTERM", terminateMacLaunch);
  }
  const logPath = join(home, "logs", "desktop.log");
  mkdirSync(dirname(logPath), { recursive: true, mode: 0o700 });
  if (existsSync(logPath) && statSync(logPath).size > 5 * 1024 * 1024) {
    renameSync(logPath, `${logPath}.previous`);
  }
  const log = createWriteStream(logPath, { flags: "a", mode: 0o600 });
  log.on("error", () => {});
  reportUpdateCleanup = (error) => {
    log.write(`Cox update cache cleanup deferred: ${String(error)}\n`);
  };
  log.write(`\nCox desktop ${app.getVersion()} starting\n`);
  const boundsPath = join(home, "window.json");
  let saveBounds = true;
  let width = 1360;
  let height = 900;
  try {
    const bounds: unknown = JSON.parse(readFileSync(boundsPath, "utf8"));
    if (
      typeof bounds === "object" &&
      bounds &&
      "width" in bounds &&
      "height" in bounds &&
      typeof bounds.width === "number" &&
      typeof bounds.height === "number"
    ) {
      width = Math.max(400, Math.min(3840, bounds.width));
      height = Math.max(360, Math.min(2160, bounds.height));
    }
  } catch (error) {
    saveBounds = error instanceof Error && "code" in error && error.code === "ENOENT";
  }
  window = createDesktopWindow("main", width, height, false);
  const senderWindow = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) => {
    const target = [window, ...pageWindows.keys(), ...remoteWindows.keys()].find(
      (candidate) =>
        candidate && !candidate.isDestroyed() && candidate.webContents === event.sender,
    );
    return target &&
      event.senderFrame &&
      trustedWindowAccess(
        accessForWindow(target),
        target.webContents.mainFrame,
        event.senderFrame,
        event.senderFrame.url,
      )
      ? target
      : undefined;
  };
  const isTrustedSender = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    Boolean(senderWindow(event));
  const isTrustedLocalSender = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) => {
    const target = senderWindow(event);
    return target !== undefined && accessForWindow(target)?.kind === "local";
  };
  const handoffWindowIds = new Map<
    number,
    { readonly expiresAt: number; readonly titles: Map<string, string> }
  >();
  const listHandoffWindows = async (size: { width: number; height: number }) => {
    const coxWindows = new Set(
      BrowserWindow.getAllWindows().map((candidate) => candidate.getMediaSourceId()),
    );
    return (await desktopCapturer.getSources({ types: ["window"], thumbnailSize: size })).filter(
      (source) => !coxWindows.has(source.id),
    );
  };
  const isTrustedHandoffSender = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    computerSupported &&
    senderWindow(event) === window &&
    isTrustedLocalSender(event) &&
    window?.isFocused() === true;
  ipcMain.handle("cox:computer-handoff-windows", async (event) => {
    if (!isTrustedHandoffSender(event)) throw new Error("Untrusted screenshot request.");
    const sender = event.sender.id;
    const selection = { expiresAt: performance.now() + 120_000, titles: new Map<string, string>() };
    handoffWindowIds.set(sender, selection);
    const windows = await listHandoffWindows({ width: 0, height: 0 });
    if (!isTrustedHandoffSender(event) || handoffWindowIds.get(sender) !== selection)
      throw new Error("Screenshot request is no longer active.");
    for (const { id, name } of windows) selection.titles.set(id, name);
    return windows.map(({ id, name }) => ({ id, title: name }));
  });
  ipcMain.handle("cox:computer-handoff-preview", async (event, id: unknown) => {
    if (!isTrustedHandoffSender(event)) throw new Error("Untrusted screenshot request.");
    const selection = handoffWindowIds.get(event.sender.id);
    if (
      typeof id !== "string" ||
      !selection?.titles.has(id) ||
      selection.expiresAt < performance.now()
    )
      throw new Error("Choose the source window again.");
    if (
      process.platform === "darwin" &&
      systemPreferences?.getMediaAccessStatus("screen") === "denied"
    )
      throw new Error("Allow Screen Recording for Cox in System Settings to preview a window.");
    const selected = (await listHandoffWindows({ width: 1200, height: 900 })).find(
      (source) => source.id === id && source.name === selection.titles.get(id),
    );
    if (
      !isTrustedHandoffSender(event) ||
      handoffWindowIds.get(event.sender.id) !== selection ||
      selection.expiresAt < performance.now()
    )
      throw new Error("Screenshot request is no longer active.");
    if (!selected || selected.thumbnail.isEmpty())
      throw new Error(
        "This window is unavailable for capture. Check screen recording permissions.",
      );
    return { dataUrl: selected.thumbnail.toDataURL(), ...selected.thumbnail.getSize() };
  });
  let computerEngine: Awaited<ReturnType<typeof openEngine>> | undefined;
  let computerExecutor: ComputerExecutor | undefined;
  let computerStopHeartbeat: ReturnType<typeof startComputerStopHeartbeat> | undefined;
  const closeComputerStopHeartbeat = () => {
    computerStopHeartbeat?.dispose();
    computerStopHeartbeat = undefined;
  };
  app.on("will-quit", closeComputerStopHeartbeat);
  let computerLaunchRefused = false;
  const launchScreen =
    process.platform === "darwin"
      ? (systemPreferences?.getMediaAccessStatus("screen") ?? "unknown")
      : "unknown";
  const launchInput = "unknown";
  let launchInputDenied = false;
  const appExecutable = process.platform === "darwin" ? (app.getPath?.("exe") ?? "") : "";
  const appBundleIndex = appExecutable.indexOf(".app");
  const computerAppPath = appBundleIndex >= 0 ? appExecutable.slice(0, appBundleIndex + 4) : null;
  const computerSupported = process.platform === "darwin" || process.platform === "win32";
  let computerState: DesktopComputerUseState = initialComputerState(
    computerSupported,
    computerUseEnabled,
    "missing",
    {
      screenRecording:
        launchScreen === "granted" ? "granted" : launchScreen === "denied" ? "denied" : "unknown",
      accessibility:
        process.platform === "darwin" &&
        (systemPreferences?.isTrustedAccessibilityClient(false) ?? false)
          ? "granted"
          : "unknown",
      input: launchInput,
    },
    computerAppPath,
    process.platform === "darwin" ? (process.getSystemVersion?.() ?? null) : null,
  );
  type ComputerOverlayStateWithPanel = ComputerOverlayState & Partial<ComputerPanelSnapshot>;
  let computerOverlayWindow: BrowserWindow | undefined;
  let computerOverlayState: ComputerOverlayStateWithPanel | undefined;
  let computerOverlayReady = false;
  let computerOverlayPending: ComputerOverlayStateWithPanel | undefined;
  let computerOverlayCollapsed = true;
  let computerOverlayHideTimer: NodeJS.Timeout | undefined;
  let computerOverlayDismissedThread: string | undefined;
  let computerOverlayTaskThread: string | undefined;
  let computerOverlayTaskEnded = false;
  let computerOverlayBoundsApplied: WindowBounds | undefined;
  const computerGate = new ComputerControlGate();
  const computerPanelHistory = new ComputerPanelHistory();
  const computerPanelCache = new Map<string, Partial<ComputerPanelSnapshot>>();
  const computerIconCache = new Map<string, Promise<string | undefined>>();
  const browserLink = new BrowserLink();
  let computerGateAbort = new AbortController();
  const browserLinkAvailable = () =>
    computerSupported && computerUseEnabled && !computerState.stopped && connectionMode === "local";
  const nativeComputerAvailable = () =>
    computerSupported && computerUseEnabled && !computerState.stopped && connectionMode === "local";
  const abortComputerGate = () => {
    computerGateAbort.abort();
    computerGateAbort = new AbortController();
  };
  const recordComputerActivity = (threadId: string, step: string, state: string) => {
    computerPanelHistory.record(threadId, step, state);
  };
  const computerRequestInactive = (): DesktopComputerError | undefined => {
    if (!computerUseEnabled)
      return {
        code: "disabled",
        message: "Computer control is turned off on this Cox Desktop.",
        recovery: "Ask the user to turn it on in Cox Settings → Tools → Computer control.",
      };
    if (connectionMode !== "local")
      return {
        code: "unavailable",
        message: "Computer control is only available on the local connection.",
      };
    if (computerState.stopped)
      return {
        code: "stopped",
        message: "Computer control is stopped.",
        recovery: "Resume computer control in Cox Settings.",
      };
    return undefined;
  };
  const computerRequestBlocked = (): DesktopComputerError | undefined =>
    computerRequestInactive() ?? computerGate.block();
  installBrowserLink({
    ipcMain,
    isTrustedLocalSender,
    browserLink,
    canStart: () => browserLinkAvailable() && computerGate.block() === undefined,
  });
  revokeBrowserLinks = () => {
    browserLink.revoke();
  };
  app.on("will-quit", () => {
    revokeBrowserLinks();
  });
  const computerThreadMeta = new Map<
    string,
    Pick<ComputerOverlayState, "environmentId" | "threadTitle" | "agent">
  >();
  const computerOverlayDisplays = () => {
    try {
      const primary = screen.getPrimaryDisplay();
      const all = screen.getAllDisplays();
      return [primary, ...all.filter((display) => display.id !== primary.id)];
    } catch {
      return [];
    }
  };
  const clearComputerOverlayHideTimer = () => {
    if (computerOverlayHideTimer !== undefined) {
      clearTimeout(computerOverlayHideTimer);
      computerOverlayHideTimer = undefined;
    }
  };
  const resetComputerOverlay = () => {
    clearComputerOverlayHideTimer();
    computerPanelCache.clear();
    computerThreadMeta.clear();
    computerOverlayState = undefined;
    computerOverlayPending = undefined;
    computerOverlayTaskThread = undefined;
    computerOverlayDismissedThread = undefined;
    computerOverlayTaskEnded = false;
    if (computerOverlayWindow && !computerOverlayWindow.isDestroyed())
      computerOverlayWindow.destroy();
  };
  app.on("will-quit", resetComputerOverlay);
  const beginComputerOverlayTask = (threadId: string, state: string) => {
    const terminal = state === "completed" || state === "failed" || state === "stopped";
    if (computerOverlayTaskThread !== threadId) {
      computerOverlayTaskThread = threadId;
      computerOverlayTaskEnded = false;
      computerOverlayDismissedThread = undefined;
    } else if (computerOverlayTaskEnded && !terminal) {
      computerOverlayTaskEnded = false;
      computerOverlayDismissedThread = undefined;
    }
    if (terminal) computerOverlayTaskEnded = true;
  };
  const computerOverlayCurrentBounds = (): WindowBounds | undefined => {
    const overlay = computerOverlayWindow;
    if (overlay && !overlay.isDestroyed() && typeof overlay.getBounds === "function") {
      try {
        return overlay.getBounds();
      } catch {}
    }
    return computerOverlayBoundsApplied;
  };
  const resizeComputerOverlay = (
    overlay: BrowserWindow,
    size: { readonly width: number; readonly height: number },
  ) => {
    if (overlay.isMinimized()) return;
    const current = computerOverlayCurrentBounds();
    const desired = clampComputerOverlayBounds({
      bounds: {
        x: current?.x ?? 0,
        y: current?.y ?? 0,
        width: size.width,
        height: size.height,
      },
      displays: computerOverlayDisplays(),
    });
    if (
      current &&
      current.x === desired.x &&
      current.y === desired.y &&
      current.width === desired.width &&
      current.height === desired.height
    ) {
      computerOverlayBoundsApplied = desired;
      return;
    }
    if (
      (!current || current.width !== desired.width || current.height !== desired.height) &&
      typeof overlay.setSize === "function"
    )
      overlay.setSize(desired.width, desired.height);
    if (
      (!current || current.x !== desired.x || current.y !== desired.y) &&
      typeof overlay.setPosition === "function"
    )
      overlay.setPosition(desired.x, desired.y);
    computerOverlayBoundsApplied = desired;
  };
  const showComputerOverlay = () => {
    if (
      computerOverlayDismissedThread !== undefined &&
      computerOverlayDismissedThread === computerOverlayTaskThread
    )
      return;
    const overlay = computerOverlayWindow;
    if (!overlay || overlay.isDestroyed() || overlay.isMinimized()) return;
    clearComputerOverlayHideTimer();
    if (typeof overlay.showInactive === "function") overlay.showInactive();
  };
  const publishComputerOverlay = (state: ComputerOverlayStateWithPanel) => {
    clearComputerOverlayHideTimer();
    const cached = computerPanelCache.get(state.threadId);
    let next: ComputerOverlayStateWithPanel = {
      ...cached,
      ...state,
      activities: state.activities ?? computerPanelHistory.list(state.threadId),
      mode: state.mode ?? computerGate.mode,
      foreground: state.foreground ?? false,
    };
    const terminal =
      next.state === "completed" || next.state === "failed" || next.state === "stopped";
    if (terminal || next.mode === "user" || next.mode === "stopped") {
      computerPanelCache.delete(next.threadId);
      const { image: _image, point: _point, bounds: _bounds, ...rest } = next;
      next = { ...rest, owner: null, foreground: false };
    }
    const previousThread = computerOverlayState?.threadId;
    computerOverlayState = next;
    const wasEnded = computerOverlayTaskEnded;
    beginComputerOverlayTask(next.threadId, next.state);
    const newTask = (previousThread !== next.threadId || wasEnded) && !terminal;
    const displays = computerOverlayDisplays();
    const size = computerOverlaySize(next.image !== undefined, computerOverlayCollapsed);
    let created = false;
    let overlayWindow = computerOverlayWindow;
    if (!overlayWindow || overlayWindow.isDestroyed()) {
      created = true;
      computerOverlayReady = false;
      computerOverlayPending = undefined;
      const bounds = computerOverlayBounds({
        displays,
        width: size.width,
        height: size.height,
      });
      overlayWindow = new BrowserWindow({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        frame: false,
        transparent: true,
        resizable: false,
        movable: true,
        alwaysOnTop: true,
        show: false,
        webPreferences: {
          preload: join(import.meta.dirname, "preload.cjs"),
          nodeIntegration: false,
          contextIsolation: true,
          sandbox: true,
          additionalArguments: ["--cox-computer-overlay=true"],
        },
      });
      computerOverlayBoundsApplied = bounds;
      computerOverlayWindow = overlayWindow;
      const overlay = overlayWindow;
      overlay.webContents.once("did-finish-load", () => {
        if (computerOverlayWindow !== overlay || overlay.isDestroyed()) return;
        computerOverlayReady = true;
        const pending = computerOverlayPending;
        computerOverlayPending = undefined;
        if (pending) overlay.webContents.send("cox:computer-overlay-update", pending);
      });
      overlay.on("closed", () => {
        if (computerOverlayWindow === overlay) {
          computerOverlayWindow = undefined;
          computerOverlayReady = false;
          computerOverlayPending = undefined;
          computerOverlayBoundsApplied = undefined;
          computerOverlayCollapsed = true;
          clearComputerOverlayHideTimer();
        }
      });
    }
    if (!created) resizeComputerOverlay(overlayWindow, size);
    if (created) {
      const dismissed =
        computerOverlayDismissedThread !== undefined &&
        computerOverlayDismissedThread === computerOverlayTaskThread;
      if (
        !dismissed &&
        !overlayWindow.isMinimized() &&
        typeof overlayWindow.showInactive === "function"
      )
        overlayWindow.showInactive();
      void overlayWindow
        .loadURL(
          "data:text/html;charset=utf-8," +
            encodeURIComponent(
              createComputerOverlayPage(systemLocale(), next, computerOverlayCollapsed),
            ),
        )
        .catch(() => {});
    } else if (computerOverlayReady) {
      overlayWindow.webContents.send("cox:computer-overlay-update", next);
    } else {
      computerOverlayPending = next;
    }
    if (newTask) showComputerOverlay();
    if (next.state === "completed") {
      computerOverlayHideTimer = setTimeout(() => {
        computerOverlayHideTimer = undefined;
        if (
          computerOverlayState?.threadId === next.threadId &&
          computerOverlayState.state === "completed"
        ) {
          computerOverlayWindow?.hide();
        }
      }, 4_000);
      computerOverlayHideTimer.unref?.();
    }
  };
  const publishComputerState = () => {
    const missing = Object.entries(computerState.permissions)
      .filter(([, status]) => status !== "granted")
      .map(([permission]) => permission);
    backend?.publishComputerAvailability({
      enabled: computerState.enabled,
      ready: computerState.ready,
      formFill: process.platform === "darwin",
      zoom: true,
      workflow: true,
      workflowResume: true,
      browserLink: browserLinkAvailable() && computerGate.block() === undefined,
      native: nativeComputerAvailable(),
      missing,
    });
    if (window && !window.isDestroyed() && connectionMode === "local")
      window.webContents.send("cox:computer-use", computerState);
  };
  const readComputerExecutable = (pid: number): string | undefined => {
    try {
      const output =
        process.platform === "win32"
          ? execFileSync(
              "powershell.exe",
              [
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                `(Get-Process -Id ${pid} -ErrorAction Stop).Path`,
              ],
              { encoding: "utf8", timeout: 1_500, stdio: ["ignore", "pipe", "ignore"] },
            )
          : execFileSync("ps", ["-o", "comm=", "-p", String(pid)], {
              encoding: "utf8",
              timeout: 1_500,
              stdio: ["ignore", "pipe", "ignore"],
            });
      const executable = String(output).trim().split(/\r?\n/u)[0]?.trim();
      if (!executable) return undefined;
      const bundleEnd = executable.lastIndexOf(".app/");
      return bundleEnd >= 0 ? executable.slice(0, bundleEnd + 4) : executable;
    } catch {
      return undefined;
    }
  };
  const resolveComputerIcon = (pid: number, processStart: number): Promise<string | undefined> => {
    const key = `${pid}:${processStart}`;
    const cached = computerIconCache.get(key);
    if (cached) return cached;
    if (computerIconCache.size > 128) computerIconCache.clear();
    const pending = (async () => {
      if (typeof app.getFileIcon !== "function") return undefined;
      const executable = readComputerExecutable(pid);
      if (!executable) return undefined;
      try {
        const icon = await app.getFileIcon(executable, { size: "normal" });
        if (!icon || (typeof icon.isEmpty === "function" && icon.isEmpty())) return undefined;
        return typeof icon.toDataURL === "function" ? icon.toDataURL() : undefined;
      } catch {
        return undefined;
      }
    })();
    computerIconCache.set(key, pending);
    return pending;
  };
  const computerPanelOverlayFields = (
    partial: Partial<ComputerPanelSnapshot>,
  ): Partial<ComputerPanelSnapshot> => ({
    ...(partial.windowId !== undefined ? { windowId: partial.windowId } : {}),
    ...(partial.app !== undefined ? { app: partial.app } : {}),
    ...(partial.title !== undefined ? { title: partial.title } : {}),
    ...(partial.icon !== undefined ? { icon: partial.icon } : {}),
    // Pointer geometry belongs to the fresh preview, never to a later frame.
    ...(partial.receipt !== undefined ? { receipt: partial.receipt } : {}),
    ...(partial.owner !== undefined ? { owner: partial.owner } : {}),
    ...(partial.foreground !== undefined ? { foreground: partial.foreground } : {}),
  });
  const readComputerPanelPartial = async (
    threadId: string,
    preview: boolean,
  ): Promise<Partial<ComputerPanelSnapshot> | undefined> => {
    if (!computerExecutor || typeof computerExecutor.panel !== "function") return undefined;
    try {
      const partial = await computerExecutor.panel(threadId, preview);
      computerPanelCache.set(threadId, computerPanelOverlayFields(partial));
      return partial;
    } catch (error) {
      log.write(`Computer panel state could not be read: ${String(error)}\n`);
      return undefined;
    }
  };
  const buildPanelSnapshot = async (
    threadId: string,
    preview: boolean,
    partial: Partial<ComputerPanelSnapshot> | undefined,
  ): Promise<ComputerPanelSnapshot> => {
    let icon = partial?.icon;
    if (!icon && partial?.app) {
      const identity = computerExecutor?.panelIdentity?.(threadId);
      if (identity && identity.app === partial.app)
        icon = await resolveComputerIcon(identity.pid, identity.processStart);
    }
    if (partial && icon && icon !== partial.icon)
      computerPanelCache.set(threadId, { ...computerPanelOverlayFields(partial), icon });
    return buildComputerPanelSnapshot({
      threadId,
      activities: computerPanelHistory.list(threadId),
      ...(partial ? { partial } : {}),
      gate: computerGate.mode,
      stopped: computerState.stopped || !computerUseEnabled || !computerSupported,
      preview,
      ...(icon ? { icon } : {}),
    });
  };
  const getComputerPanelSnapshot = async (threadId: string, preview: boolean) => {
    const partial = await readComputerPanelPartial(threadId, preview);
    return buildPanelSnapshot(threadId, preview, partial);
  };
  const refreshComputerOverlay = async (threadId: string) => {
    const current = computerOverlayState;
    if (!current || current.threadId !== threadId) return;
    const snapshot = await getComputerPanelSnapshot(threadId, false);
    if (current !== computerOverlayState) return;
    publishComputerOverlay({
      ...current,
      ...snapshot,
      threadId: current.threadId,
      environmentId: current.environmentId,
      threadTitle: current.threadTitle,
      agent: current.agent,
      step: current.step,
      state: current.state,
      ...(current.image !== undefined ? { image: current.image } : {}),
    });
  };
  const stopComputerControlNow = () => {
    computerGate.stop();
    abortComputerGate();
    revokeBrowserLinks();
    computerThreadMeta.clear();
    computerPanelCache.clear();
    computerExecutor?.latchFromEngine();
    computerState = { ...computerState, stopped: true, ready: false };
    if (computerOverlayState) {
      recordComputerActivity(computerOverlayState.threadId, "stop", "stopped");
      publishComputerOverlay({
        ...computerOverlayState,
        state: "stopped",
        mode: "stopped",
        owner: null,
        foreground: false,
      });
    }
    publishComputerState();
  };
  const stopComputerControl = async () => {
    stopComputerControlNow();
    await computerExecutor?.stop().catch((error: unknown) => {
      log.write(`Computer control stop failed: ${String(error)}\n`);
    });
  };
  let computerStateRevision = 0;
  const refreshComputerState = async () => {
    if (computerEngine) {
      const activeEngine = computerEngine;
      const revision = ++computerStateRevision;
      const [capabilities, stopPath] = await Promise.all([
        computerEngine.client.request<Record<string, unknown>>("capabilities"),
        computerEngine.client.request<Record<string, unknown>>("stopPath.status"),
      ]);
      if (activeEngine !== computerEngine || revision !== computerStateRevision)
        return computerState;
      if (
        stopPath.suspended === true &&
        (!computerState.stopped || computerExecutor?.isStopped === false)
      )
        stopComputerControlNow();
      const stop = stopPath.globalLive === true;
      const refreshedPermissions = permissionState(capabilities);
      launchInputDenied ||= inputPermissionDenied(capabilities);
      computerState = initialComputerState(
        computerSupported,
        computerUseEnabled,
        "ready",
        refreshedPermissions,
        computerState.appPath,
        computerState.macosVersion,
        stopPath.suspended === true ||
          (computerExecutor ? computerExecutor.isStopped : computerState.stopped),
        stop,
      );
      computerState = {
        ...computerState,
        restartRequired:
          process.platform === "darwin" &&
          (computerLaunchRefused ||
            (launchScreen === "denied" && refreshedPermissions.screenRecording === "granted") ||
            (launchInputDenied && refreshedPermissions.input === "granted")),
      };
    } else if (process.platform !== "darwin") {
      computerState = {
        ...initialComputerState(
          computerSupported,
          computerUseEnabled,
          computerState.engine,
          { screenRecording: "unknown", accessibility: "unknown", input: "unknown" },
          computerState.appPath,
          computerState.macosVersion,
        ),
        engineMessage: computerState.engineMessage,
        stopped: computerState.stopped,
      };
    } else {
      const screenStatus = systemPreferences?.getMediaAccessStatus("screen") ?? "unknown";
      const accessibility = systemPreferences?.isTrustedAccessibilityClient(false) ?? false;
      const permissions = {
        screenRecording:
          screenStatus === "granted"
            ? ("granted" as const)
            : screenStatus === "denied"
              ? ("denied" as const)
              : ("unknown" as const),
        accessibility: accessibility ? ("granted" as const) : ("unknown" as const),
        input: "unknown" as const,
      };
      computerState = {
        ...initialComputerState(
          computerSupported,
          computerUseEnabled,
          computerState.engine,
          permissions,
          computerState.appPath,
          computerState.macosVersion,
        ),
        engineMessage: computerState.engineMessage,
        stopped: computerState.stopped,
        restartRequired:
          computerLaunchRefused ||
          (launchScreen === "denied" && permissions.screenRecording === "granted"),
      };
    }
    publishComputerState();
    return computerState;
  };
  const enableComputerUse = async (enabled: boolean) => {
    computerUseEnabled = enabled;
    const staged = computerUsePreference + "." + randomUUID();
    writeFileSync(staged, JSON.stringify(enabled) + "\n", { mode: 0o600, flag: "wx" });
    renameSync(staged, computerUsePreference);
    if (!enabled) {
      resetComputerOverlay();
      computerGate.resume();
      abortComputerGate();
      revokeBrowserLinks();
      await computerEngineStart;
      const engine = computerEngine;
      closeComputerStopHeartbeat();
      computerEngine = undefined;
      computerExecutor = undefined;
      await engine?.client.close();
      computerState = {
        ...computerState,
        enabled: false,
        ready: false,
        stopped: false,
        engine: "missing",
        engineMessage: null,
      };
      publishComputerState();
      return computerState;
    }
    return startComputerEngine();
  };
  let computerEngineStart: Promise<DesktopComputerUseState> | undefined;
  let computerEngineRestartedAt = Number.NEGATIVE_INFINITY;
  const computerAppIdentity = process.platform === "darwin" ? macAppIdentityResolver() : undefined;
  const startComputerEngine = () => {
    if (computerEngine || !computerUseEnabled || approvedQuit)
      return Promise.resolve(computerState);
    computerEngineStart ??= openComputerEngine()
      .catch((error: unknown) => {
        computerState = {
          ...computerState,
          engine: "error",
          engineMessage: String(error),
          ready: false,
        };
        publishComputerState();
        return computerState;
      })
      .finally(() => {
        computerEngineStart = undefined;
      });
    return computerEngineStart;
  };
  const openComputerEngine = async () => {
    computerState = {
      ...computerState,
      enabled: true,
      engine: "downloading",
      engineMessage: null,
      ready: false,
    };
    publishComputerState();
    try {
      const engineArch = process.arch === "arm64" ? "arm64" : "x64";
      const binary = await resolveComputerEngine(
        home,
        process.platform,
        engineArch,
        app.isPackaged ? process.resourcesPath : undefined,
      );
      const engine = await openEngine(binary, [], {
        onStderr: (line) => log.write(`computer engine: ${line}\n`),
      });
      computerLaunchRefused = false;
      if (!computerUseEnabled || approvedQuit) {
        await engine.client.close();
        return computerState;
      }
      computerEngine = engine;
      engine.client.onClose((error) => {
        if (computerEngine !== engine) return;
        closeComputerStopHeartbeat();
        computerEngine = undefined;
        computerExecutor = undefined;
        computerState = {
          ...computerState,
          engine: "error",
          engineMessage: error.message,
          ready: false,
        };
        publishComputerState();
        log.write(`Computer control engine stopped: ${error.message}\n`);
        if (performance.now() - computerEngineRestartedAt < 60_000) return;
        computerEngineRestartedAt = performance.now();
        void startComputerEngine();
      });
      await engine.client
        .request("stopPath.start", { chord: computerStopChord(process.platform) })
        .catch((error: unknown) => {
          process.stderr.write(`Computer control stop shortcut is unavailable: ${String(error)}\n`);
        });
      if (computerEngine !== engine || !computerUseEnabled || approvedQuit) return computerState;
      engine.client.onNotification((method, params) => {
        if (computerEngine !== engine) return;
        if (
          method === "stopPath.changed" &&
          typeof params === "object" &&
          params !== null &&
          "globalLive" in params &&
          typeof params.globalLive === "boolean" &&
          params.globalLive !== computerState.stopShortcutLive
        ) {
          if (!params.globalLive) {
            computerState = { ...computerState, ready: false, stopShortcutLive: false };
            publishComputerState();
          }
          void refreshComputerState().catch((error: unknown) => {
            log.write(`Computer stop shortcut check failed: ${String(error)}\n`);
          });
        }
        if (
          method === "stopPath.changed" &&
          typeof params === "object" &&
          params !== null &&
          "suspended" in params &&
          params.suspended === true
        ) {
          stopComputerControlNow();
        }
      });
      computerExecutor = new ComputerExecutor(engine.client, engine.resumeToken, {
        state: () => computerState,
        showOperation: (input) => {
          recordComputerActivity(input.threadId, input.step, input.state);
          const meta = input.threadId
            ? computerThreadMeta.get(input.threadId)
            : computerOverlayState;
          if (meta)
            publishComputerOverlay({
              ...meta,
              threadId: input.threadId || computerOverlayState?.threadId || "",
              step: input.step,
              state: input.state as ComputerOverlayState["state"],
            });
        },
        refreshState: refreshComputerState,
        userIdleMs: () => powerMonitor.getSystemIdleTime() * 1000,
        cropWindowImage: (source, region) => {
          const image = electron.nativeImage.createFromBuffer(Buffer.from(source.data, "base64"), {
            scaleFactor: 1,
          });
          const size = image.getSize();
          if (image.isEmpty() || size.width !== source.width || size.height !== source.height)
            return undefined;
          const cropped = image.crop(region);
          const croppedSize = cropped.getSize();
          return cropped.isEmpty() ||
            croppedSize.width !== region.width ||
            croppedSize.height !== region.height
            ? undefined
            : cropped.toPNG().toString("base64");
        },
        ...(computerAppIdentity ? { appIdentity: computerAppIdentity } : {}),
        trace: (entry) => {
          const tracePath = join(dirname(logPath), "computer-trace.jsonl");
          try {
            if (existsSync(tracePath) && statSync(tracePath).size > 5_000_000)
              renameSync(tracePath, tracePath + ".1");
            appendFileSync(tracePath, JSON.stringify(entry) + "\n", { mode: 0o600 });
          } catch (error) {
            process.stderr.write(`Computer control trace failed: ${String(error)}\n`);
          }
        },
      });
      if (computerEngine === engine) {
        closeComputerStopHeartbeat();
        computerStopHeartbeat = startComputerStopHeartbeat(engine.client, (error) => {
          if (computerEngine !== engine) return;
          // Lost heartbeat means the host can no longer observe stop-path changes.
          // Fail closed locally; a recovered heartbeat never resumes control.
          void stopComputerControl();
          log.write("Computer stop heartbeat failed: " + String(error) + "\n");
        });
      }
      if (computerState.stopped) {
        computerGate.stop();
        await engine.client.request("stopPath.stop", { source: "host-relay" });
        computerExecutor.latchFromEngine();
      }
      if (computerEngine !== engine) computerExecutor = undefined;
      else await refreshComputerState();
    } catch (error) {
      computerLaunchRefused =
        process.platform === "darwin" &&
        error instanceof ComputerEngineExitError &&
        error.launchRefusal !== undefined;
      log.write(`Computer control engine could not start: ${String(error)}\n`);
      computerState = {
        ...computerState,
        engine: "error",
        engineMessage: String(error),
        restartRequired: computerState.restartRequired || computerLaunchRefused,
        ready: false,
      };
    }
    publishComputerState();
    return computerState;
  };
  const resumeComputerUse = async () => {
    if (
      !window ||
      window.isDestroyed() ||
      !computerUseEnabled ||
      !computerState.stopped ||
      connectionMode !== "local" ||
      quitPending ||
      approvedQuit
    )
      return computerState;
    const prior = computerOverlayState;
    const executor = computerExecutor;
    if (!executor || !computerStopHeartbeat?.canResume()) return computerState;
    await executor.resume();
    if (
      computerExecutor !== executor ||
      executor.isStopped ||
      computerState.stopped ||
      !computerStopHeartbeat?.canResume()
    )
      return computerState;
    computerGate.resume();
    if (prior && prior === computerOverlayState && !computerState.stopped) {
      publishComputerOverlay({ ...prior, state: "waiting-model", mode: "active" });
      void refreshComputerOverlay(prior.threadId).catch(() => {});
    }
    return computerState;
  };
  const forwardComputerPanelControl = async (threadId: string, action: ComputerPanelAction) => {
    if (!computerExecutor || typeof computerExecutor.controlPanel !== "function") return;
    await computerExecutor.controlPanel(threadId, action).catch((error: unknown) => {
      log.write(`Computer panel control failed: ${String(error)}\n`);
    });
  };
  const controlComputerPanel = async (threadId: string, action: ComputerPanelAction) => {
    if (action.kind === "stop") {
      recordComputerActivity(threadId, "panel:stop", "stopping");
      await stopComputerControl();
      await forwardComputerPanelControl(threadId, action);
      recordComputerActivity(threadId, "panel:stop", "stopped");
      return;
    }
    if (action.kind === "pause" || action.kind === "takeover") {
      if (action.kind === "pause") computerGate.pause();
      else computerGate.takeover();
      abortComputerGate();
      recordComputerActivity(threadId, `panel:${action.kind}`, computerGate.mode);
      publishComputerState();
      await forwardComputerPanelControl(threadId, action);
      await refreshComputerOverlay(threadId).catch(() => {});
      return;
    }
    if (action.kind === "resume") {
      if (computerState.stopped) {
        recordComputerActivity(threadId, "panel:resume", "resuming");
        await resumeComputerUse();
        return;
      }
      computerGate.resume();
      recordComputerActivity(threadId, "panel:resume", "active");
      publishComputerState();
      await forwardComputerPanelControl(threadId, action);
      await refreshComputerOverlay(threadId).catch(() => {});
      return;
    }
    if (action.kind === "abandon") {
      browserLink.revoke(threadId);
      computerPanelCache.delete(threadId);
      recordComputerActivity(threadId, "panel:abandon", computerGate.mode);
      await forwardComputerPanelControl(threadId, action);
      await refreshComputerOverlay(threadId).catch(() => {});
    }
  };
  ipcMain.handle("cox:computer-panel-get", async (event, threadId: unknown, preview: unknown) => {
    if (
      !isTrustedLocalSender(event) ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame ||
      !isComputerPanelThreadId(threadId) ||
      typeof preview !== "boolean"
    )
      throw new Error("Untrusted computer panel request.");
    return getComputerPanelSnapshot(threadId, preview);
  });
  ipcMain.handle(
    "cox:computer-panel-control",
    async (event, threadId: unknown, action: unknown) => {
      const parsed = parseComputerPanelAction(action);
      if (
        !isTrustedLocalSender(event) ||
        !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame ||
        !isComputerPanelThreadId(threadId) ||
        !parsed
      )
        throw new Error("Invalid computer panel request.");
      await controlComputerPanel(threadId, parsed);
    },
  );
  for (const [channel, action] of [
    ["cox:computer-use-state", async () => computerState],
    [
      "cox:computer-use-recheck",
      async () => {
        await startComputerEngine();
        return refreshComputerState();
      },
    ],
    ["cox:computer-use-resume", resumeComputerUse],
  ] as const)
    ipcMain.handle(channel, (event) => {
      if (!isTrustedLocalSender(event) || !computerSupported)
        throw new Error("Untrusted computer control request.");
      return action();
    });
  ipcMain.handle("cox:computer-use-enabled", (event, enabled: unknown) => {
    if (!isTrustedLocalSender(event) || !computerSupported || typeof enabled !== "boolean")
      throw new Error("Invalid computer control request.");
    return enableComputerUse(enabled);
  });
  ipcMain.handle("cox:computer-use-settings", (event, permission: unknown) => {
    if (!isTrustedLocalSender(event) || process.platform !== "darwin")
      throw new Error("Untrusted computer permission request.");
    const urls: Record<string, string> = {
      screenRecording:
        "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
      accessibility:
        "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
      input: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
    };
    const url = typeof permission === "string" ? urls[permission] : undefined;
    if (!url) throw new Error("Invalid computer permission.");
    return shell.openExternal(url);
  });
  ipcMain.handle("cox:computer-use-restart", (event) => {
    if (!isTrustedLocalSender(event) || process.platform !== "darwin")
      throw new Error("Untrusted restart request.");
    restartAfterQuit = true;
    quitPending = true;
    return finishQuit();
  });
  ipcMain.handle("cox:computer-overlay-action", async (event, action: unknown) => {
    if (
      !computerOverlayWindow ||
      event.sender !== computerOverlayWindow.webContents ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error("Untrusted computer overlay request.");
    const parsed = parseComputerOverlayAction(action);
    if (!parsed) throw new Error("Invalid computer overlay action.");
    if (parsed === "stop") {
      await stopComputerControl();
      return computerState;
    }
    if (parsed === "resume" || parsed === "continue") {
      if (computerState.stopped) return resumeComputerUse();
      const threadId = computerOverlayState?.threadId;
      if (threadId && isComputerPanelThreadId(threadId))
        await controlComputerPanel(threadId, { kind: "resume" });
      return computerState;
    }
    if (parsed === "pause" || parsed === "takeover") {
      const threadId = computerOverlayState?.threadId;
      if (threadId && isComputerPanelThreadId(threadId))
        await controlComputerPanel(threadId, { kind: parsed });
      return computerState;
    }
    if (parsed === "settings") {
      if (computerOverlayState?.state === "failed")
        void openSettings("/settings/tools#computer-control", true, window).catch(() => {});
      return;
    }
    if (parsed !== "dismiss") throw new Error("Invalid computer overlay action.");
    computerOverlayDismissedThread =
      computerOverlayState?.threadId ?? computerOverlayTaskThread ?? "";
    clearComputerOverlayHideTimer();
    computerOverlayWindow.hide();
  });
  ipcMain.handle("cox:computer-overlay-navigate", (event, path: unknown) => {
    if (
      !computerOverlayWindow ||
      event.sender !== computerOverlayWindow.webContents ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof path !== "string" ||
      !computerOverlayState ||
      path !== `/${computerOverlayState.environmentId}/${computerOverlayState.threadId}`
    )
      throw new Error("Untrusted computer overlay navigation.");
    window?.webContents.send("cox:navigate", path);
    window?.show();
    window?.focus();
  });
  ipcMain.handle("cox:computer-overlay-collapse", (event, collapsed: unknown) => {
    if (
      !computerOverlayWindow ||
      event.sender !== computerOverlayWindow.webContents ||
      !event.senderFrame ||
      event.senderFrame !== event.sender.mainFrame ||
      typeof collapsed !== "boolean"
    )
      throw new Error("Untrusted computer overlay request.");
    computerOverlayCollapsed = collapsed;
    if (!computerOverlayWindow.isDestroyed())
      resizeComputerOverlay(
        computerOverlayWindow,
        computerOverlaySize(computerOverlayState?.image !== undefined, computerOverlayCollapsed),
      );
  });
  const checkActiveUpdates = async () => {
    if (isRemoteContext()) await clientUpdates?.check();
    else await softwareUpdates?.check();
    await offerSoftwareUpdate();
  };
  const settingsOwners = new WeakMap<
    BrowserWindow,
    { supported?: boolean; connected?: boolean; scheduled?: boolean }
  >();
  ipcMain.on("cox:desktop-ready", (event, capabilities: unknown) => {
    const target = senderWindow(event);
    if (!target) return;
    readyWindows.add(target.webContents.id);
    if (target === window) {
      desktopReady = true;
      void acknowledgeMacLaunch();
    }
    if (target === window || remoteWindows.has(target)) {
      const state = settingsOwners.get(target) ?? {};
      state.supported = Boolean(
        capabilities &&
        typeof capabilities === "object" &&
        "settingsWindow" in capabilities &&
        capabilities.settingsWindow === true,
      );
      settingsOwners.set(target, state);
      prewarmSettings(target);
    }
    syncWindowControls(target);
    const page = pageWindows.get(target);
    if (page?.navigation) {
      target.webContents.send("cox:navigate", page.navigation);
      page.navigation = undefined;
    }
    if (target === window && connectionMode === "local") publishComputerState();
    if (connectionMode === "local" && updates) publishBackendUpdate(updates.getState());
    if (connectionMode === "local" && clientUpdates) publishClientUpdate(clientUpdates.getState());
    if ((target === window || remoteWindows.has(target)) && updates) {
      void checkActiveUpdates().catch(() => {});
      if (!autoCheckStarted) {
        autoCheckStarted = true;
        setInterval(
          () => {
            if ((desktopReady || hasReadyRemoteWindow()) && !quitPending) {
              void checkActiveUpdates().catch(() => {});
            }
          },
          6 * 60 * 60 * 1000,
        ).unref();
      }
    }
    if (connectionMode === "local" && quitPending && !stoppingBackend)
      window?.webContents.send("cox:quit-requested", updateAfterQuit ? "update" : "quit");
  });
  ipcMain.on("cox:sync-window-controls", (event) => {
    const target = senderWindow(event);
    if (target) syncWindowControls(target);
  });
  ipcMain.handle("cox:flush-local-storage", (event) => {
    if (!isTrustedLocalSender(event)) throw new Error("Untrusted storage request.");
    event.sender.session.flushStorageData();
  });
  const copyFile = createFileCopier(join(home, "copied-files"), (uri) =>
    electron.clipboard.write([new electron.ClipboardItem({ "text/uri-list": uri })]),
  );
  ipcMain.handle("cox:copy-file", (event, assetUrl: unknown) => {
    if (!isTrustedLocalSender(event)) throw new Error("Untrusted file copy request.");
    const sender = event.sender;
    return copyFile(
      assetUrl,
      new URL(sender.getURL()).origin,
      (url, options) => sender.session.fetch(url, options),
      () => isTrustedLocalSender(event),
    );
  });
  ipcMain.on("cox:backend-update-listening", (event) => {
    if (isTrustedLocalSender(event)) rendererUpdatesReady = true;
  });
  for (const [channel, action] of [
    ["cox:updates-check", () => softwareUpdates?.check(true)],
    ["cox:updates-download", () => softwareUpdates?.download()],
    ["cox:updates-apply", () => applySoftwareUpdates()],
  ] as const) {
    ipcMain.handle(channel, (event) => {
      if (!isTrustedLocalSender(event)) throw new Error("Untrusted desktop update request.");
      return action();
    });
  }
  ipcMain.handle("cox:updates-policy", (event, policy: unknown) => {
    if (!isTrustedLocalSender(event) || (policy !== "automatic" && policy !== "never"))
      throw new Error("Invalid desktop update policy request.");
    return softwareUpdates?.setPolicy(policy);
  });
  for (const [channel, action] of [
    ["cox:backend-update-state", () => updates?.getState()],
    ["cox:backend-update-check", async () => (await softwareUpdates?.check(true))?.backend],
    ["cox:backend-update-install", async () => (await softwareUpdates?.download())?.backend],
  ] as const) {
    ipcMain.handle(channel, (event) => {
      if (!isTrustedLocalSender(event)) throw new Error("Untrusted desktop update request.");
      return action();
    });
  }
  ipcMain.handle("cox:backend-update-apply", (event) => {
    if (!isTrustedLocalSender(event)) throw new Error("Untrusted desktop update request.");
    return applyBackendUpdate();
  });
  ipcMain.handle("cox:backend-update-policy", (event, policy: unknown, version: unknown) => {
    if (!isTrustedLocalSender(event)) throw new Error("Untrusted desktop update request.");
    if (
      (policy !== "automatic" && policy !== "ignore-version" && policy !== "never") ||
      (version !== undefined && typeof version !== "string")
    )
      throw new Error("Invalid Cox update policy request.");
    return policy === "ignore-version"
      ? updates?.setPolicy(policy, version)
      : softwareUpdates?.setPolicy(policy).then((state) => state.backend);
  });
  for (const [channel, action] of [
    ["cox:client-update-state", () => clientUpdates?.getState()],
    ["cox:client-update-check", async () => (await softwareUpdates?.check(true))?.client],
    ["cox:client-update-download", async () => (await softwareUpdates?.download())?.client],
  ] as const) {
    ipcMain.handle(channel, (event) => {
      if (!isTrustedLocalSender(event)) throw new Error("Untrusted client update request.");
      return action();
    });
  }
  ipcMain.handle("cox:client-update-policy", (event, policy: unknown, version: unknown) => {
    if (
      !isTrustedLocalSender(event) ||
      !["automatic", "ignore-version", "never"].includes(String(policy)) ||
      (version !== undefined && typeof version !== "string")
    )
      throw new Error("Invalid client update policy request.");
    return policy === "ignore-version"
      ? clientUpdates?.setPolicy(policy, version)
      : softwareUpdates?.setPolicy(policy as "automatic" | "never").then((state) => state.client);
  });
  ipcMain.handle("cox:client-update-apply", async (event) => {
    if (!isTrustedLocalSender(event) || clientUpdates?.getState().status !== "ready")
      throw new Error("The client update is not ready.");
    await applySoftwareUpdates();
  });
  const ownership = new InstanceOwnership();
  const windowInstances = new Map<BrowserWindow, string>();
  const pendingInstanceCloses = new Map<string, Promise<void>>();

  function livingWindows() {
    return BrowserWindow.getAllWindows().filter((candidate) => !candidate.isDestroyed());
  }

  function otherDisplayedInstance(except?: BrowserWindow) {
    for (const [candidate, id] of windowInstances)
      if (candidate !== except && !candidate.isDestroyed() && ownership.isOpen(id)) return true;
    return false;
  }

  function adoptInstance(
    target: BrowserWindow,
    instance: OwnedInstance,
    processId: string,
    exclusive: boolean,
  ) {
    if (target.isDestroyed()) return;
    if (!ownership.isOpen(instance.id)) {
      ownership.open(instance);
      ownership.lease(instance.id, processId, exclusive);
    }
    for (const [candidate, id] of windowInstances)
      if (id === instance.id && candidate !== target) windowInstances.delete(candidate);
    windowInstances.set(target, instance.id);
    presentInstanceWindow(target, instance.id, "main");
  }

  function labelForInstance(instanceId: string): string {
    const localLabel = text("Local");
    if (instanceId === LOCAL_INSTANCE_ID) return localLabel;
    const profile =
      connectionStore.profile(instanceId) ??
      [...remoteWindows.values()].find((candidate) => candidate.id === instanceId);
    return instanceLabel({
      kind: "remote",
      localLabel,
      name: profile?.name,
      origin: profile?.origin,
    });
  }

  const presentedWindows = new WeakSet<BrowserWindow>();
  const instanceFocusOrder: BrowserWindow[] = [];
  function noteInstanceFocus(target: BrowserWindow) {
    const index = instanceFocusOrder.indexOf(target);
    if (index >= 0) instanceFocusOrder.splice(index, 1);
    instanceFocusOrder.push(target);
  }
  function restorableInstances() {
    return [...windowInstances.keys()].filter(
      (target) => !target.isDestroyed() && (target.isVisible() || target.isMinimized()),
    );
  }
  function presentOpenSurface() {
    const open = restorableInstances();
    if (open.length > 0) {
      let target = open[open.length - 1]!;
      for (let index = instanceFocusOrder.length - 1; index >= 0; index--) {
        const candidate = instanceFocusOrder[index];
        if (candidate && open.includes(candidate)) {
          target = candidate;
          break;
        }
      }
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
      return;
    }
    if (connectionsWindow && !connectionsWindow.isDestroyed()) {
      if (connectionsWindow.isMinimized()) connectionsWindow.restore();
      connectionsWindow.show();
      connectionsWindow.focus();
      return;
    }
    void openConnectionManager?.();
  }
  function presentInstanceWindow(
    target: BrowserWindow,
    instanceId: string,
    role: "main" | "settings" | "usage",
  ) {
    if (target.isDestroyed()) return;
    const name = labelForInstance(instanceId);
    const apply = (documentTitle?: string) => {
      if (target.isDestroyed()) return;
      target.setTitle(
        role === "main"
          ? instanceWindowTitle(name, documentTitle)
          : instanceRoleTitle(name, text(role === "usage" ? "Usage" : "Settings")),
      );
      target.excludedFromShownWindowsMenu = false;
    };
    apply();
    if (!presentedWindows.has(target)) {
      presentedWindows.add(target);
      target.webContents.on("page-title-updated", (event, title) => {
        event.preventDefault();
        apply(typeof title === "string" ? title : undefined);
      });
      if (windowInstances.has(target)) target.on("focus", () => noteInstanceFocus(target));
    }
    if (process.platform !== "win32") return;
    target.setAppDetails({
      appId: windowsInstanceAppId(instanceId),
      relaunchCommand: windowsRelaunchCommand({
        execPath: process.execPath,
        ...(app.isPackaged ? {} : { appPath: root }),
        instanceId,
      }),
      relaunchDisplayName: name,
    });
    target.setOverlayIcon(overlayImage(accentBitmap(instanceAccent(instanceId))), name);
  }

  function focusInstance(id: string) {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(id)) return;
    const open = [...windowInstances.entries()].find(
      ([candidate, instanceId]) => instanceId === id && !candidate.isDestroyed(),
    )?.[0];
    if (open) {
      if (open.isMinimized()) open.restore();
      open.show();
      open.focus();
      return;
    }
    if (switchingConnections) return;
    if (id === LOCAL_INSTANCE_ID) {
      void startLocal();
      return;
    }
    if (connectionStore.profile(id)) void connectRemote({ id, openInNewWindow: true });
  }

  function detachInstanceWindow(target: BrowserWindow) {
    windowInstances.delete(target);
  }

  async function stopLocalBackend() {
    const current = backend;
    backend = undefined;
    localOrigin = undefined;
    await current?.stop();
  }

  function endInstance(instanceId: string): Promise<void> {
    const result = ownership.close(instanceId);
    if (!result) return Promise.resolve();
    if (result.instance.kind === "local") {
      if (connectionMode === "local") {
        connectionMode = "manager";
        origin = undefined;
        desktopReady = false;
        startingBackend = false;
      }
    } else {
      const closesPrimaryRemote = activeRemoteProfile?.id === result.instance.id;
      if (closesPrimaryRemote) activeRemoteProfile = undefined;
      if (closesPrimaryRemote && connectionMode === "remote") {
        connectionMode = "manager";
        origin = undefined;
        desktopReady = false;
      }
    }
    if (result.released.some((item) => item.id === LOCAL_BACKEND_PROCESS_ID))
      return stopLocalBackend();
    return Promise.resolve();
  }

  function releaseInstanceWindow(target: BrowserWindow) {
    const instanceId = windowInstances.get(target);
    windowInstances.delete(target);
    if (!instanceId) return Promise.resolve();
    return endInstance(instanceId);
  }

  async function localWorkWouldBeInterrupted() {
    if (!localOrigin) return false;
    try {
      const partition = session.fromPartition("persist:cox-desktop") as Electron.Session & {
        fetch?: typeof fetch;
      };
      const fetchShell = partition.fetch ? partition.fetch.bind(partition) : net.fetch;
      const response = await fetchShell(
        localOrigin + "/api/orchestration/shell?omitIdleSubagents=1",
      );
      if (!response.ok) return false;
      return snapshotHasInterruptibleWork(await response.json());
    } catch {
      return false;
    }
  }

  function releaseHeadlessLocal(): Promise<void> {
    if (otherDisplayedInstance() || !ownership.isOpen(LOCAL_INSTANCE_ID)) return Promise.resolve();
    return endInstance(LOCAL_INSTANCE_ID);
  }

  function closeInstanceNow(target: BrowserWindow, instanceId: string): Promise<void> {
    if (target.isDestroyed() || windowInstances.get(target) !== instanceId)
      return Promise.resolve();
    windowInstances.delete(target);
    const stopping = endInstance(instanceId);
    if (!target.isDestroyed()) target.destroy();
    return stopping
      .catch((error: unknown) => {
        dialog.showErrorBox(text("Cox could not stop its backend"), String(error));
      })
      .then(() => releaseHeadlessLocal())
      .then(() => {
        if (otherDisplayedInstance() || process.platform === "darwin") return;
        if (connectionsWindow && !connectionsWindow.isDestroyed()) return;
        void openConnectionManager?.();
      });
  }

  async function confirmInstanceClose(target: BrowserWindow, instanceId: string) {
    if (await localWorkWouldBeInterrupted()) {
      if (target.isDestroyed() || approvedQuit || windowInstances.get(target) !== instanceId)
        return;
      const answer = await dialog.showMessageBox(target, {
        type: "warning",
        title: text("Close window"),
        message: text(
          "Closing this window stops its connection and interrupts running agent tasks and terminals.",
        ),
        buttons: [text("Cancel"), text("Close window")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1 || target.isDestroyed() || approvedQuit) return;
      if (windowInstances.get(target) !== instanceId) return;
    }
    await closeInstanceNow(target, instanceId);
  }

  function requestInstanceClose(target: BrowserWindow) {
    const instanceId = windowInstances.get(target);
    if (!instanceId || !ownership.isOpen(instanceId) || pendingInstanceCloses.has(instanceId))
      return;
    const stopsLocal =
      instanceId === LOCAL_INSTANCE_ID ||
      (!otherDisplayedInstance(target) && ownership.isOpen(LOCAL_INSTANCE_ID));
    const pending = stopsLocal
      ? confirmInstanceClose(target, instanceId)
      : closeInstanceNow(target, instanceId);
    if (!stopsLocal) return;
    pendingInstanceCloses.set(instanceId, pending);
    void pending.finally(() => {
      if (pendingInstanceCloses.get(instanceId) === pending)
        pendingInstanceCloses.delete(instanceId);
    });
  }

  function ensureMainWindow(partition: string) {
    if (window && !window.isDestroyed()) {
      if (mainPartition !== partition) replaceMainWindow(partition);
      return;
    }
    window = createDesktopWindow("main", width, height, false, partition);
    mainPartition = partition;
    configureMainWindow();
  }

  function configureMainWindow() {
    const target = window;
    if (!target) return;
    target.once("closed", () => {
      if (target === window && connectionMode === "local") resetComputerOverlay();
      void releaseInstanceWindow(target);
      closeOwnerPages(target);
    });
    target.on("enter-full-screen", () => syncWindowControls(target));
    target.on("leave-full-screen", () => syncWindowControls(target));
    target.webContents.on("did-finish-load", () => syncWindowControls(target));
    target.webContents.on("zoom-changed", () => setImmediate(() => syncWindowControls(target)));
    target.webContents.on("did-start-navigation", (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) {
        readyWindows.delete(target.webContents.id);
        settingsOwners.delete(target);
        desktopReady = false;
        rendererUpdatesReady = false;
      }
    });
    target.on("close", (event) => {
      if (approvedQuit) return;
      event.preventDefault();
      if (windowInstances.has(target)) {
        requestInstanceClose(target);
        return;
      }
      if (
        process.platform === "darwin" ||
        livingWindows().some((candidate) => candidate !== target)
      )
        target.hide();
      else app.quit();
    });
    target.on("resize", () => {
      if (!saveBounds || target.isMaximized() || target.isMinimized()) return;
      const [currentWidth, currentHeight] = target.getSize();
      try {
        writeFileSync(boundsPath, JSON.stringify({ width: currentWidth, height: currentHeight }), {
          mode: 0o600,
        });
      } catch {}
    });
    target.webContents.setWindowOpenHandler(({ url }) => {
      void openExternal(url);
      return { action: "deny" };
    });
    const guardNavigation = (event: Event, target: string) => {
      if (localPageUrl && target === localPageUrl) return;
      if (origin && isBackendNavigation(target, origin)) return;
      event.preventDefault();
      const remoteOrigin = connectionMode === "remote" ? origin : undefined;
      if (remoteOrigin && isCloudflareAccessUrl(target)) {
        const partition = mainPartition;
        void signInToGateway(partition, remoteOrigin, (line) => log.write(line))
          .then(async () => {
            if (window && mainPartition === partition && origin === remoteOrigin)
              await window.loadURL(remoteOrigin);
          })
          .catch((error: unknown) => {
            log.write("Cloudflare Access sign-in or workspace reload failed.\n");
            if (isGatewayLoadFailureMessage(error)) showGatewaySignInFailure(error);
          });
        return;
      }
      void openExternal(target);
    };
    target.webContents.on("will-navigate", guardNavigation);
    target.webContents.on("will-redirect", guardNavigation);
    target.webContents.on("will-attach-webview", (event) => event.preventDefault());
  }
  configureMainWindow();
  ipcMain.on("cox:quit-answer", (event, confirmed: unknown) => {
    if (senderWindow(event) !== window || !quitPending || stoppingBackend) return;
    if (confirmed === false) {
      quitPending = false;
      updateAfterQuit = false;
    } else if (confirmed === true) void finishQuit();
  });
  ipcMain.on("cox:window-colors", (event, background: unknown, foreground: unknown) => {
    if (
      !senderWindow(event) ||
      typeof background !== "string" ||
      typeof foreground !== "string" ||
      !/^#[a-f0-9]{6}$/i.test(background) ||
      !/^#[a-f0-9]{6}$/i.test(foreground)
    )
      return;
    const target = senderWindow(event);
    target?.setBackgroundColor(background);
    if (process.platform === "win32")
      target?.setTitleBarOverlay({ color: background, symbolColor: foreground, height: 52 });
    const serialized = JSON.stringify({ background, foreground });
    if (target === window && serialized !== lastWindowColors) {
      lastWindowColors = serialized;
      try {
        writeFileSync(join(home, "window-colors.json"), serialized, { mode: 0o600 });
      } catch {}
    }
  });
  const openPageWindow = async (
    kind: "settings" | "usage",
    path?: unknown,
    visible = true,
    requestedOwner = window,
  ) => {
    const owner = mainOwner(requestedOwner);
    const access = owner && accessForWindow(owner);
    if (!owner || !access || quitPending || approvedQuit) return;
    const pageUrl = kind === "settings" ? settingsWindowUrl : usageWindowUrl;
    const destination = pageUrl(
      path ?? (kind === "usage" ? "/usage" : "/settings/general"),
      access.origin,
    );
    if (
      kind === "settings" &&
      owner === window &&
      access.kind === "local" &&
      !settingsOwners.get(owner)?.supported
    ) {
      await owner.loadURL(destination);
      owner.show();
      owner.focus();
      return;
    }
    const existing = [...pageWindows.entries()].find(
      ([target, page]) => !target.isDestroyed() && page.owner === owner && page.kind === kind,
    );
    if (existing) {
      if (!visible) return;
      const [target, page] = existing;
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
      if (path === undefined || path === (kind === "usage" ? "/usage" : "/settings")) {
        return;
      }
      if (readyWindows.has(target.webContents.id))
        target.webContents.send("cox:navigate", destination.slice(access.origin.length));
      else page.navigation = destination.slice(access.origin.length);
      return;
    }
    const boundsFile = join(home, kind + "-window.json");
    let saveBounds = true;
    let bounds = {
      width: 1040,
      height: 780,
      x: undefined as number | undefined,
      y: undefined as number | undefined,
    };
    try {
      const saved: unknown = JSON.parse(readFileSync(boundsFile, "utf8"));
      if (
        saved &&
        typeof saved === "object" &&
        "width" in saved &&
        "height" in saved &&
        typeof saved.width === "number" &&
        typeof saved.height === "number"
      ) {
        bounds.width = Math.max(400, Math.min(2560, saved.width));
        bounds.height = Math.max(360, Math.min(2160, saved.height));
        if (
          "x" in saved &&
          "y" in saved &&
          typeof saved.x === "number" &&
          typeof saved.y === "number" &&
          Number.isFinite(saved.x) &&
          Number.isFinite(saved.y)
        ) {
          const area = screen.getDisplayMatching({
            x: saved.x,
            y: saved.y,
            width: bounds.width,
            height: bounds.height,
          }).workArea;
          bounds.x = Math.max(area.x, Math.min(area.x + area.width - bounds.width, saved.x));
          bounds.y = Math.max(area.y, Math.min(area.y + area.height - bounds.height, saved.y));
        }
      }
    } catch (error) {
      saveBounds = error instanceof Error && "code" in error && error.code === "ENOENT";
    }
    const profile = remoteWindows.get(owner);
    const partition = profile ? remotePartition(profile.id) : mainPartition;
    const target = createDesktopWindow(
      kind,
      bounds.width,
      bounds.height,
      visible,
      partition,
      access.kind === "remote",
    );
    const targetId = target.webContents.id;
    pageWindows.set(target, { kind, owner, access });
    const ownerInstance = windowInstances.get(owner);
    if (ownerInstance) presentInstanceWindow(target, ownerInstance, kind);
    if (bounds.x !== undefined && bounds.y !== undefined) target.setPosition(bounds.x, bounds.y);
    target.webContents.setWindowOpenHandler(({ url }) => {
      void openExternal(url);
      return { action: "deny" };
    });
    const guardSettingsNavigation = (event: Event, url: string) => {
      const currentOrigin = accessForWindow(target)?.origin;
      if (!currentOrigin) {
        event.preventDefault();
        return;
      }
      try {
        if (
          pageUrl(
            new URL(url).pathname + new URL(url).search + new URL(url).hash,
            currentOrigin,
          ) === url
        )
          return;
      } catch {}
      event.preventDefault();
      if (!isBackendNavigation(url, currentOrigin)) void openExternal(url);
    };
    target.webContents.on("will-navigate", guardSettingsNavigation);
    target.webContents.on("will-redirect", guardSettingsNavigation);
    target.webContents.on("will-attach-webview", (event) => event.preventDefault());
    target.webContents.on("did-start-navigation", (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) readyWindows.delete(target.webContents.id);
    });
    target.on("enter-full-screen", () => syncWindowControls(target));
    target.on("leave-full-screen", () => syncWindowControls(target));
    target.webContents.on("did-finish-load", () => syncWindowControls(target));
    target.webContents.on("zoom-changed", () => setImmediate(() => syncWindowControls(target)));
    const remember = () => {
      if (!saveBounds || target.isMaximized() || target.isMinimized() || target.isFullScreen())
        return;
      try {
        writeFileSync(boundsFile, JSON.stringify(target.getBounds()), { mode: 0o600 });
      } catch {}
    };
    target.on("resize", remember);
    target.on("move", remember);
    target.on("close", (event) => {
      if (kind === "usage" && !approvedQuit) {
        event.preventDefault();
        target.hide();
        return;
      }
      if (approvedQuit || !readyWindows.has(targetId) || target.webContents.isCrashed()) return;
      event.preventDefault();
      target.webContents.send("cox:settings-close-requested");
    });
    target.on("closed", () => {
      readyWindows.delete(targetId);
      pageWindows.delete(target);
    });
    if (process.platform === "win32") target.setMenuBarVisibility(false);
    try {
      await target.loadURL(destination);
      if (owner.isDestroyed() && !target.isDestroyed()) target.destroy();
    } catch (error) {
      if (!target.isDestroyed()) target.destroy();
      throw error;
    }
  };
  const openSettings = (path?: unknown, visible = true, owner = window) =>
    openPageWindow("settings", path, visible, owner);
  ipcMain.handle("cox:settings-open", (event, path: unknown) => {
    const target = senderWindow(event);
    if (!target) throw new Error("Untrusted settings window request.");
    return openSettings(path, true, target);
  });
  ipcMain.handle("cox:usage-open", (event, path: unknown) => {
    const target = senderWindow(event);
    if (!target) throw new Error("Untrusted usage window request.");
    return openPageWindow("usage", path, true, target);
  });
  ipcMain.on("cox:settings-close", (event) => {
    const target = senderWindow(event);
    if (target && pageWindows.get(target)?.kind === "settings") target.hide();
  });
  ipcMain.on("cox:usage-close", (event) => {
    const target = senderWindow(event);
    if (target && pageWindows.get(target)?.kind === "usage") target.hide();
  });
  ipcMain.handle("cox:main-open", (event, path: unknown) => {
    const owner = senderWindow(event);
    const access = owner && accessForWindow(owner);
    if (!owner || !access || typeof path !== "string")
      throw new Error("Invalid main window request.");
    const target = new URL(path, access.origin);
    if (
      !path.startsWith("/") ||
      path.startsWith("//") ||
      !isBackendNavigation(target.href, access.origin)
    )
      throw new Error("Invalid main window path.");
    const destination = mainOwner(owner);
    destination?.webContents.send("cox:navigate", target.href.slice(access.origin.length));
    if (destination?.isMinimized()) destination.restore();
    destination?.show();
    destination?.focus();
  });
  function prewarmSettings(owner: BrowserWindow) {
    const state = settingsOwners.get(owner);
    if (!state?.supported || state.scheduled) return;
    if (accessForWindow(owner)?.kind === "remote" && !state.connected) return;
    state.scheduled = true;
    setTimeout(() => {
      if (settingsOwners.get(owner) !== state || !state.supported || owner.isDestroyed()) return;
      void openSettings(undefined, false, owner).catch(() => {});
    }, 250).unref();
  }
  function onRemoteSocketConnected(details: Electron.OnCompletedListenerDetails) {
    const contents = details.webContents;
    if (!contents || details.statusCode !== 101 || !details.frame) return;
    const owner = BrowserWindow.fromWebContents(contents);
    if (!owner || (owner !== window && !remoteWindows.has(owner))) return;
    const access = accessForWindow(owner);
    if (access?.kind !== "remote" || details.frame !== contents.mainFrame) return;
    const url = new URL(details.url);
    if (url.pathname !== "/ws" || url.origin !== access.origin.replace(/^https:/, "wss:")) return;
    const state = settingsOwners.get(owner) ?? {};
    state.connected = true;
    settingsOwners.set(owner, state);
    prewarmSettings(owner);
  }
  const menu = createDesktopMenuTemplate(process.platform, systemLocale(), {
    openMain: () => {
      const target = mainOwner(BrowserWindow.getFocusedWindow());
      if (!target || target === window) return showWindow();
      if (target.isMinimized()) target.restore();
      target.show();
      target.focus();
    },
    openConnections: () => {
      void showConnections();
    },
    openSettings: () => {
      const target = mainOwner(BrowserWindow.getFocusedWindow() ?? window);
      void openSettings(undefined, true, target).catch(() => {});
    },
    checkUpdates: () => {
      const target = mainOwner(BrowserWindow.getFocusedWindow() ?? window);
      if ((target && accessForWindow(target)?.kind === "remote") || isRemoteContext()) {
        void clientUpdates
          ?.check(true)
          .then(() => offerRemoteClientUpdate(true))
          .catch(() => {});
        return;
      }
      const supportsSettingsWindow = target && settingsOwners.get(target)?.supported;
      void (
        supportsSettingsWindow ? openSettings("/settings/about", true, target) : Promise.resolve()
      )
        .then(() => softwareUpdates?.check(true))
        .then(() => (supportsSettingsWindow ? undefined : offerSoftwareUpdate(true)))
        .catch(() => {});
    },
    toggleAutomaticUpdates: (item) => {
      void softwareUpdates
        ?.setPolicy(item.checked ? "automatic" : "never")
        .then(async () => {
          if (item.checked) {
            if (isRemoteContext()) await clientUpdates?.check();
            else await softwareUpdates?.check();
            await offerSoftwareUpdate();
          }
        })
        .catch(async (error: unknown) => {
          syncUpdatePolicy();
          await dialog.showMessageBox({
            type: "warning",
            title: text("Software updates"),
            message: text("Could not finish updating. Check for updates again."),
            detail: String(error),
          });
        });
    },
    openComputerUse: () => {
      const owner = mainOwner(BrowserWindow.getFocusedWindow() ?? window);
      if (owner && accessForWindow(owner)?.kind === "local")
        void openSettings("/settings/tools#computer-control", true, owner).catch(() => {});
    },
    stopComputerControl: () => {
      if (!computerOverlayState)
        publishComputerOverlay({
          threadId: "",
          environmentId: "",
          threadTitle: "",
          agent: "",
          step: "",
          state: "stopped",
          mode: "stopped",
          owner: null,
          foreground: false,
        });
      void stopComputerControl();
    },
    openLogs: () => {
      void shell.openPath(dirname(logPath));
    },
    pasteAsText: () => {
      const contents = BrowserWindow.getFocusedWindow()?.webContents;
      if (contents && !contents.isDestroyed()) contents.pasteAndMatchStyle();
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
  if (process.platform === "win32") window.setMenuBarVisibility(false);
  let startupColors: { background: string; foreground: string } | undefined;
  try {
    const saved: unknown = JSON.parse(readFileSync(join(home, "window-colors.json"), "utf8"));
    if (
      saved &&
      typeof saved === "object" &&
      "background" in saved &&
      "foreground" in saved &&
      typeof saved.background === "string" &&
      typeof saved.foreground === "string"
    )
      startupColors = { background: saved.background, foreground: saved.foreground };
  } catch {}
  const startupIcon = app.isPackaged
    ? join(process.resourcesPath, "icon.png")
    : join(root, "apps/web/public/icon-512.png");
  const startupPage = createStartupPage(
    systemLocale(),
    startupColors,
    "data:image/png;base64," + readFileSync(startupIcon).toString("base64"),
  );
  const nodePath = app.isPackaged
    ? join(
        process.resourcesPath,
        "runtime",
        ...(process.platform === "win32" ? ["node.exe"] : ["bin", "node"]),
      )
    : process.env.COX_DESKTOP_NODE;
  if (!nodePath || !existsSync(nodePath))
    throw new Error(
      "A standalone Node 26 executable is required. For development, set COX_DESKTOP_NODE to its absolute path.",
    );
  let loginPath: string | undefined;
  if (process.platform === "darwin") {
    const readLoginPath = (timeout: number) =>
      execFileSync(process.env.SHELL || "/bin/zsh", ["-ilc", 'printf "\\0%s\\0" "$PATH"'], {
        encoding: "utf8",
        timeout,
        maxBuffer: 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      }).split("\0")[1];
    try {
      loginPath = readLoginPath(5_000);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ETIMEDOUT") {
        try {
          loginPath = readLoginPath(20_000);
        } catch {}
      }
    }
  }
  const preloadPath = app.isPackaged
    ? join(process.resourcesPath, "backend-parent.mjs")
    : join(import.meta.dirname, "backend-parent.js");
  const environment = backendEnvironment({
    inherited: process.env,
    runtimeDirectory: dirname(nodePath),
    homeDirectory: home,
    userHome: homedir(),
    platform: process.platform,
    ...(loginPath ? { loginPath } : {}),
  });
  const metadata = app.isPackaged
    ? (JSON.parse(readFileSync(join(process.resourcesPath, "backend.json"), "utf8")) as {
        coxVersion: string | null;
        clientAutomaticUpdates?: boolean;
        clientPublisherName?: string | null;
      })
    : {
        coxVersion: (
          JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }
        ).version,
        clientAutomaticUpdates: false,
        clientPublisherName: null,
      };
  clientUpdates = new ClientUpdates({
    home,
    desktopVersion: app.getVersion(),
    platform: process.platform,
    architecture: process.arch,
    flavor: metadata.coxVersion === null ? "client-only" : "bundled",
    offline: !app.isPackaged || app.commandLine.hasSwitch("offline"),
    automaticUpdates: metadata.clientAutomaticUpdates === true,
    ...(typeof metadata.clientPublisherName === "string"
      ? { publisherName: metadata.clientPublisherName }
      : {}),
    onState: publishClientUpdate,
    ...(app.isPackaged && process.platform === "darwin"
      ? {
          macUpdater: new MacAppUpdate({
            home,
            application: resolve(process.resourcesPath, "../.."),
            node: nodePath,
            helperDirectory: import.meta.dirname,
            currentVersion: app.getVersion(),
            offline: app.commandLine.hasSwitch("offline"),
            onCleanupError: reportUpdateCleanup,
          }),
        }
      : {}),
  });
  updates = new BackendUpdates({
    development: !app.isPackaged,
    home,
    desktopVersion: app.getVersion(),
    bundledVersion: metadata.coxVersion,
    bundledDirectory: app.isPackaged
      ? join(process.resourcesPath, "server")
      : join(root, "apps/server"),
    nodeVersion: execFileSync(nodePath, ["--version"], { encoding: "utf8", timeout: 5_000 })
      .trim()
      .replace(/^v/, ""),
    node: nodePath,
    npm: app.isPackaged
      ? join(
          process.resourcesPath,
          "runtime",
          ...(process.platform === "win32" ? ["node_modules"] : ["lib", "node_modules"]),
          "npm",
          "bin",
          "npm-cli.js",
        )
      : join(dirname(nodePath), "../lib/node_modules/npm/bin/npm-cli.js"),
    environment,
    offline: !app.isPackaged || app.commandLine.hasSwitch("offline"),
    onState: publishBackendUpdate,
    validate: (directory, signal) =>
      validateBackendInstallation({
        directory,
        node: nodePath,
        preload: preloadPath,
        environment,
        signal,
      }),
  });
  softwareUpdates = new SoftwareUpdates(updates, clientUpdates);
  syncUpdatePolicy();
  const networkSettings = new NetworkSettings(join(home, "network.json"), {
    isEncryptionAvailable: () =>
      safeStorage.isEncryptionAvailable() &&
      (process.platform !== "linux" || safeStorage.getSelectedStorageBackend() !== "basic_text"),
    encryptString: (value) => safeStorage.encryptString(value),
    decryptString: (value) => safeStorage.decryptString(value),
  });
  let sharing = false;
  function runningAddresses() {
    if (!localOrigin) return [];
    if (!sharing) return [localOrigin];
    const port = new URL(localOrigin).port || "80";
    const addresses = new Set([localOrigin]);
    for (const entries of Object.values(networkInterfaces()))
      for (const entry of entries ?? [])
        if (entry.family === "IPv4" && !entry.internal)
          addresses.add(`http://${entry.address}:${port}`);
    return [...addresses];
  }
  function networkSnapshot() {
    const addresses = runningAddresses();
    try {
      return { ...networkSettings.snapshot(), addresses };
    } catch (error) {
      return {
        host: "127.0.0.1" as const,
        port: null,
        hasPassword: false,
        addresses,
        error: desktopConnectionError(systemLocale(), error),
      };
    }
  }
  let runningBackendDirectory: string | undefined;
  const startBackend = async (directory: string, network: NetworkConfig) => {
    if (quitPending || approvedQuit) throw new Error("Cox startup was cancelled.");
    sharing = network.host === "0.0.0.0";
    backend = new BackendProcess({
      network,
      nodePath,
      entryPath: join(directory, "dist", "bin.mjs"),
      preloadPath,
      homeDirectory: home,
      cwd: homedir(),
      environment,
      computerAvailability: () => ({
        enabled: computerState.enabled,
        ready: computerState.ready,
        formFill: process.platform === "darwin",
        zoom: true,
        workflow: true,
        workflowResume: true,
        browserLink: browserLinkAvailable() && computerGate.block() === undefined,
        native: nativeComputerAvailable(),
        missing: Object.entries(computerState.permissions)
          .filter(([, status]) => status !== "granted")
          .map(([permission]) => permission),
      }),
      onComputerRequest: async (request, signal) => {
        const cancelled = () => ({
          type: "cox:computer-reply" as const,
          id: request.id,
          ok: false as const,
          error: { code: "cancelled" as const, message: "The computer request was cancelled." },
        });
        if (signal.aborted) return cancelled();
        if (request.action.kind === "browserLink") {
          try {
            const blocked = computerRequestBlocked();
            if (blocked) throw blocked;
            if (!browserLinkAvailable())
              throw {
                code: computerUseEnabled ? "unavailable" : "disabled",
                message: computerUseEnabled
                  ? "Computer control is stopped, disabled, or not local."
                  : "Computer control is turned off on this Cox Desktop.",
              };
            const gateSignal = computerGateAbort.signal;
            recordComputerActivity(
              request.threadId,
              `browserLink:${request.action.operation.operation}`,
              "operating",
            );
            const result = await browserLink.execute(
              request.threadId,
              request.action.operation,
              AbortSignal.any([signal, gateSignal]),
              request.action.pngBase64,
            );
            if (signal.aborted) return cancelled();
            const afterBlock = computerGate.block();
            if (afterBlock) {
              recordComputerActivity(
                request.threadId,
                `browserLink:${request.action.operation.operation}`,
                afterBlock.code,
              );
              return { type: "cox:computer-reply", id: request.id, ok: false, error: afterBlock };
            }
            recordComputerActivity(
              request.threadId,
              `browserLink:${request.action.operation.operation}`,
              "completed",
            );
            return { type: "cox:computer-reply", id: request.id, ok: true, result };
          } catch (error) {
            if (signal.aborted)
              return {
                type: "cox:computer-reply",
                id: request.id,
                ok: false,
                error: { code: "cancelled", message: "The computer request was cancelled." },
              };
            const blocked = computerGate.block();
            if (blocked)
              return { type: "cox:computer-reply", id: request.id, ok: false, error: blocked };
            recordComputerActivity(
              request.threadId,
              `browserLink:${request.action.operation.operation}`,
              "failed",
            );
            return {
              type: "cox:computer-reply",
              id: request.id,
              ok: false,
              error: {
                code: "unavailable",
                message: error instanceof Error ? error.message : String(error),
              },
            };
          }
        }
        const readOnlyStatus = request.action.kind === "workflowStatus";
        if (readOnlyStatus && !computerExecutor)
          return { type: "cox:computer-reply", id: request.id, ok: true, result: null };
        const presentation = {
          environmentId: request.environmentId,
          threadTitle: request.threadTitle,
          agent: request.agent,
        };
        if (!readOnlyStatus) {
          const blocked = computerRequestBlocked();
          if (blocked)
            return { type: "cox:computer-reply", id: request.id, ok: false, error: blocked };
        }
        if (!computerExecutor) {
          if (signal.aborted) return cancelled();
          await startComputerEngine();
        }
        if (signal.aborted) return cancelled();
        if (!readOnlyStatus) {
          const blocked = computerRequestBlocked();
          if (blocked)
            return { type: "cox:computer-reply", id: request.id, ok: false, error: blocked };
        }
        if (!computerExecutor)
          return {
            type: "cox:computer-reply",
            id: request.id,
            ok: false,
            error: computerUseEnabled
              ? {
                  code: "unavailable",
                  message: `Computer control is turned on, but its engine is not running (engine: ${computerState.engine})${computerState.engineMessage ? `: ${computerState.engineMessage}` : "."}`,
                  engine: computerState.engine,
                  engineMessage: computerState.engineMessage,
                  recovery: computerLaunchRefused
                    ? "Ask the user to quit Cox completely (Command-Q) and open it again from the Dock or Finder; macOS only lets the computer engine start in a Cox opened that way."
                    : "Ask the user to choose Re-check in Cox Settings → Tools → Computer control, or to restart Cox.",
                }
              : {
                  code: "disabled",
                  message: "Computer control is turned off on this Cox Desktop.",
                  recovery:
                    "Ask the user to turn it on in Cox Settings → Tools → Computer control.",
                },
          };
        const stillCurrent = () =>
          computerThreadMeta.get(request.threadId) === presentation &&
          computerOverlayTaskThread === request.threadId;
        try {
          if (!readOnlyStatus) {
            computerThreadMeta.set(request.threadId, presentation);
            beginComputerOverlayTask(request.threadId, "operating");
            if (computerOverlayState?.threadId === request.threadId && !computerOverlayTaskEnded)
              showComputerOverlay();
          }
          recordComputerActivity(request.threadId, request.action.kind, "operating");
          const executed = await computerExecutor.execute(request, signal);
          if (signal.aborted) return cancelled();
          const reply = prepareComputerActionReply(request.action.kind, executed);
          const partial = await readComputerPanelPartial(request.threadId, false);
          const snapshot = await buildPanelSnapshot(request.threadId, false, partial);
          recordComputerActivity(request.threadId, reply.step || request.action.kind, reply.state);
          const prior = computerOverlayState;
          const image = reply.image;
          if (
            !signal.aborted &&
            stillCurrent() &&
            (prior?.state !== "stopped" || reply.state === "stopped")
          )
            publishComputerOverlay({
              ...snapshot,
              threadId: request.threadId,
              environmentId: request.environmentId,
              threadTitle: request.threadTitle,
              agent: request.agent,
              step: reply.step,
              state: reply.state,
              ...(image ? { image: `data:${image.mimeType};base64,${image.data}` } : {}),
            });
          return {
            type: "cox:computer-reply",
            id: request.id,
            ok: true,
            result: reply.result,
            ...(reply.image ? { image: reply.image } : {}),
          };
        } catch (error) {
          if (signal.aborted) return cancelled();
          const detail: Partial<DesktopComputerError> =
            typeof error === "object" && error !== null
              ? (error as Partial<DesktopComputerError>)
              : {};
          const partial = await readComputerPanelPartial(request.threadId, false);
          const snapshot = await buildPanelSnapshot(request.threadId, false, partial);
          const failedState =
            computerState.stopped || detail.code === "stopped" ? "stopped" : "failed";
          recordComputerActivity(
            request.threadId,
            detail.message || request.action.kind,
            failedState,
          );
          if (!signal.aborted && stillCurrent())
            publishComputerOverlay({
              ...snapshot,
              threadId: request.threadId,
              environmentId: request.environmentId,
              threadTitle: request.threadTitle,
              agent: request.agent,
              step:
                computerFailureStep(
                  detail.code,
                  request.action.kind === "native"
                    ? request.action.command.op
                    : request.action.kind,
                  request.action.kind === "press" && process.platform === "darwin"
                    ? request.action.keys
                    : undefined,
                ) ||
                (detail.message ?? ""),
              state: failedState,
            });
          return {
            type: "cox:computer-reply",
            id: request.id,
            ok: false,
            error: {
              code: detail.code ?? "engine",
              message: detail.message ?? String(error),
              ...(detail.missing ? { missing: detail.missing } : {}),
              ...(detail.recovery ? { recovery: detail.recovery } : {}),
            },
          };
        } finally {
          if (signal.aborted && stillCurrent()) {
            computerThreadMeta.delete(request.threadId);
            computerPanelCache.delete(request.threadId);
            if (computerOverlayState?.threadId === request.threadId && !computerState.stopped) {
              publishComputerOverlay({ ...computerOverlayState, state: "stopped" });
              computerOverlayWindow?.hide();
            }
          }
        }
      },
      onComputerThread: (event) => {
        recordComputerActivity(event.threadId, "thread", event.state);
        if (event.state === "stopped" || event.state === "cancelled") {
          browserLink.revoke(event.threadId);
        }
        const ended = event.state !== "waiting-model" && event.state !== "waiting-user";
        if (ended) {
          computerThreadMeta.delete(event.threadId);
          computerPanelCache.delete(event.threadId);
          if (computerOverlayTaskThread === event.threadId) computerOverlayTaskEnded = true;
        }
        void computerExecutor?.threadEvent(event.threadId, event.state).catch((error: unknown) => {
          process.stderr.write(`Computer control thread event failed: ${String(error)}\n`);
        });
        const prior = computerOverlayState;
        if (!prior || prior.threadId !== event.threadId) return;
        if (
          (event.state === "waiting-model" || event.state === "waiting-user") &&
          (prior.state === "waiting-model" || prior.state === "waiting-user")
        )
          publishComputerOverlay({
            ...prior,
            state: event.state,
            step: event.state === "waiting-user" ? "waiting-answer" : "",
          });
        if (ended) {
          publishComputerOverlay({
            ...prior,
            state: event.state === "cancelled" ? "stopped" : event.state,
          });
          if (event.state === "cancelled" || (event.state === "stopped" && !computerState.stopped))
            computerOverlayWindow?.hide();
        }
      },
      onLog: (message) => log.write(message),
      onMigrationProgress: (progress) => {
        if (
          startingBackend &&
          connectionMode === "local" &&
          window &&
          !window.isDestroyed() &&
          localPageUrl &&
          window.webContents.getURL() === localPageUrl
        ) {
          window.webContents.send("cox:database-migration-progress", progress);
        }
      },
      onUnexpectedExit: (message) => {
        resetComputerOverlay();
        revokeBrowserLinks();
        if (startingBackend) return;
        if (macUpdateLaunch && !macUpdateLaunch.acknowledged) {
          void macUpdateLaunch.fail().then(() => finishQuit());
          return;
        }
        log.write(`${message}\n`);
        if (connectionMode !== "local") {
          if (origin === localOrigin) origin = undefined;
          localOrigin = undefined;
          return;
        }
        dialog.showErrorBox(
          text("Cox backend stopped"),
          `${message}\n${text("Reopen Cox to restart.")}\n${text("Logs")}: ${logPath}`,
        );
        approvedQuit = true;
        app.quit();
      },
    });
    const backendOrigin = await backend.start();
    runningBackendDirectory = directory;
    return backendOrigin;
  };
  recoverBackend = async () => {
    if (!runningBackendDirectory) return;
    const mainPath =
      window && origin && isBackendNavigation(window.webContents.getURL(), origin)
        ? window.webContents.getURL().slice(origin.length)
        : "/";
    origin = await startBackend(runningBackendDirectory, networkSettings.read());
    localOrigin = origin;
    connectionMode = "local";
    void startComputerEngine();
    await window?.loadURL(origin + mainPath);
    for (const [target, page] of pageWindows) {
      if (page.owner !== window || page.access.kind !== "local" || target.isDestroyed()) continue;
      page.access = { origin, kind: "local" };
      page.navigation = undefined;
      await target.loadURL(origin + (page.kind === "settings" ? "/settings/about" : "/usage"));
    }
  };
  function replaceMainWindow(partition: string) {
    const previous = window;
    if (!previous || previous.isDestroyed()) return;
    const [currentWidth = 1360, currentHeight = 900] = previous.getSize();
    readyWindows.delete(previous.webContents.id);
    closeOwnerPages(previous);
    settingsOwners.delete(previous);
    desktopReady = false;
    rendererUpdatesReady = false;
    localPageUrl = undefined;
    origin = undefined;
    window = createDesktopWindow(
      "main",
      currentWidth,
      currentHeight,
      previous.isVisible(),
      partition,
    );
    mainPartition = partition;
    configureMainWindow();
    previous.destroy();
  }

  async function loadStartupPage() {
    if (!window || window.isDestroyed()) return;
    localPageUrl = "data:text/html;charset=utf-8," + encodeURIComponent(startupPage);
    await window.loadURL(localPageUrl);
  }

  async function showConnections(
    error?: unknown,
    owner?: BrowserWindow,
    refresh = false,
    draft?: Pick<RemoteConnectionInput, "name" | "origin">,
  ) {
    if (!connectionStore || approvedQuit || quitPending) return;
    const connectedProfileIds = new Set<string>();
    for (const [target, profile] of remoteWindows)
      if (!target.isDestroyed()) connectedProfileIds.add(profile.id);
    if (connectionMode === "remote" && activeRemoteProfile && window && !window.isDestroyed())
      connectedProfileIds.add(activeRemoteProfile.id);
    const icon = "data:image/png;base64," + readFileSync(startupIcon).toString("base64");
    const focused = mainOwner(owner ?? BrowserWindow.getFocusedWindow());
    const requestedOwner =
      focused && (remoteWindows.has(focused) || focused === window) ? focused : undefined;
    if (!connectionsWindow || connectionsWindow.isDestroyed() || connectionsOwner?.isDestroyed())
      connectionsOwner = requestedOwner ?? window;
    if (connectionsWindow && !connectionsWindow.isDestroyed() && error === undefined && !refresh) {
      if (requestedOwner && !switchingConnections) connectionsOwner = requestedOwner;
      if (connectionsWindow.isMinimized()) connectionsWindow.restore();
      connectionsWindow.show();
      connectionsWindow.focus();
      return;
    }
    const existing =
      connectionsWindow && !connectionsWindow.isDestroyed() ? connectionsWindow : undefined;
    const target =
      existing ?? createDesktopWindow("main", 820, 720, true, "cox-connection-manager", true);
    connectionsWindow = target;
    connectionsPageUrl =
      "data:text/html;charset=utf-8," +
      encodeURIComponent(
        createConnectionPage(
          systemLocale(),
          connectionStore.snapshot(),
          icon,
          error === undefined ? undefined : desktopConnectionError(systemLocale(), error),
          draft,
          connectedProfileIds,
          networkSnapshot(),
        ),
      );
    if (!existing) {
      target.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      const block = (event: Event) => event.preventDefault();
      target.webContents.on("will-navigate", block);
      target.webContents.on("will-redirect", block);
      target.webContents.on("will-attach-webview", block);
      target.once("closed", () => {
        if (connectionsWindow === target) {
          connectionsWindow = undefined;
          connectionsPageUrl = undefined;
          connectionsOwner = undefined;
          if (
            process.platform !== "darwin" &&
            connectionMode === "manager" &&
            remoteWindows.size === 0 &&
            !approvedQuit
          )
            app.quit();
        }
      });
    }
    if (process.platform === "win32") target.setMenuBarVisibility(false);
    await target.loadURL(connectionsPageUrl);
    target.show();
    target.focus();
    void acknowledgeMacLaunch();
  }

  openConnectionManager = () => showConnections();

  async function showConnectionManager(
    error?: unknown,
    draft?: Pick<RemoteConnectionInput, "name" | "origin">,
  ) {
    if (!connectionStore || !window || window.isDestroyed() || approvedQuit || quitPending) return;
    connectionGeneration++;
    connectionMode = "manager";
    revokeBrowserLinks();
    origin = undefined;
    startingBackend = false;
    desktopReady = false;
    rendererUpdatesReady = false;
    settingsOwners.delete(window);
    closeOwnerPages(window);
    localPageUrl = undefined;
    window.excludedFromShownWindowsMenu = true;
    window.hide();
    await window.loadURL("about:blank");
    await showConnections(error, undefined, true, draft);
  }

  async function startLocal() {
    if (switchingConnections)
      throw new Error(
        "Another connection change is already in progress. Wait for it to finish and try again.",
      );
    if (approvedQuit || quitPending) return;
    const backendUpdates = updates;
    if (!backendUpdates) throw new Error("Cox updates are not initialized.");
    switchingConnections = true;
    const generation = ++connectionGeneration;
    try {
      activeRemoteProfile = undefined;
      ensureMainWindow("persist:cox-desktop");
      if (window)
        adoptInstance(
          window,
          { id: LOCAL_INSTANCE_ID, kind: "local", connectionKey: LOCAL_CONNECTION_KEY },
          LOCAL_BACKEND_PROCESS_ID,
          false,
        );
      connectionMode = "local";
      showWindow();
      void startComputerEngine();
      if (localOrigin) {
        origin = localOrigin;
        startingBackend = false;
        localPageUrl = undefined;
        await window?.loadURL(localOrigin);
        connectionStore.setActive({ kind: "local" });
        return;
      }
      origin = undefined;
      startingBackend = true;
      await loadStartupPage();
      while (true) {
        if (generation !== connectionGeneration || approvedQuit || quitPending) return;
        try {
          const network = networkSettings.read();
          const startedOrigin = await backendUpdates.launch(
            (directory) => startBackend(directory, network),
            () => backend?.stop() ?? Promise.resolve(),
          );
          if (
            generation !== connectionGeneration ||
            connectionMode !== "local" ||
            !ownership.isOpen(LOCAL_INSTANCE_ID)
          ) {
            await backend?.stop();
            localOrigin = undefined;
            return;
          }
          localOrigin = startedOrigin;
          origin = startedOrigin;
          localPageUrl = undefined;
          startingBackend = false;
          if (!approvedQuit) await window?.loadURL(startedOrigin);
          connectionStore.setActive({ kind: "local" });
          break;
        } catch (error) {
          if (generation !== connectionGeneration || approvedQuit || quitPending) return;
          if (macUpdateLaunch && !macUpdateLaunch.acknowledged) {
            await macUpdateLaunch.fail();
            throw error;
          }
          log.write(String(error) + "\n");
          const answer = await dialog.showMessageBox({
            type: "error",
            title: text("Cox startup"),
            message:
              text(
                "Cox could not start or finish its first installation. Check your connection and retry.",
              ) +
              "\n\n" +
              desktopConnectionError(systemLocale(), error),
            buttons: [text("Quit"), text("Retry"), text("Network settings")],
            defaultId: 1,
            cancelId: 0,
            noLink: true,
          });
          if (answer.response === 2) {
            await showConnectionManager(error);
            return;
          }
          if (answer.response !== 1) {
            await backendUpdates.close();
            await backend?.stop();
            approvedQuit = true;
            app.quit();
            return;
          }
        }
      }
    } finally {
      if (generation === connectionGeneration) startingBackend = false;
      switchingConnections = false;
    }
  }

  async function openRemoteWindow(profile: RemoteConnectionProfile) {
    const target = createDesktopWindow(
      "main",
      width,
      height,
      true,
      remotePartition(profile.id),
      true,
      true,
    );
    remoteWindows.set(target, profile);
    adoptInstance(
      target,
      { id: profile.id, kind: "remote", connectionKey: remoteConnectionKey(profile.id) },
      remoteClientProcessId(profile.id),
      true,
    );
    target.on("close", (event) => {
      if (approvedQuit || !windowInstances.has(target)) return;
      event.preventDefault();
      requestInstanceClose(target);
    });
    const targetId = target.webContents.id;
    target.webContents.setWindowOpenHandler(({ url }) => {
      void openExternal(url);
      return { action: "deny" };
    });
    let signingIn = false;
    let signInCompletion: Promise<void> | undefined;
    const guard = (event: Event, url: string) => {
      if (isBackendNavigation(url, profile.origin)) return;
      event.preventDefault();
      if (!isCloudflareAccessUrl(url)) {
        void openExternal(url);
        return;
      }
      signingIn = true;
      const completion = signInToGateway(remotePartition(profile.id), profile.origin, (line) =>
        log.write(line),
      )
        .then(async () => {
          if (!target.isDestroyed()) await target.loadURL(profile.origin);
        })
        .catch((error: unknown) => {
          log.write("Cloudflare Access sign-in or workspace reload failed.\n");
          if (isGatewayLoadFailureMessage(error)) showGatewaySignInFailure(error);
          throw error;
        })
        .finally(() => (signingIn = false));
      void completion.catch(() => {});
      signInCompletion = completion;
    };
    target.webContents.on("will-navigate", guard);
    target.webContents.on("will-redirect", guard);
    target.webContents.on("will-attach-webview", (event) => event.preventDefault());
    target.webContents.on("did-start-navigation", (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) {
        readyWindows.delete(target.webContents.id);
        settingsOwners.delete(target);
      }
    });
    target.on("enter-full-screen", () => syncWindowControls(target));
    target.on("leave-full-screen", () => syncWindowControls(target));
    target.webContents.on("did-finish-load", () => syncWindowControls(target));
    target.webContents.on("zoom-changed", () => setImmediate(() => syncWindowControls(target)));
    target.once("closed", () => {
      void releaseInstanceWindow(target);
      closeOwnerPages(target);
      readyWindows.delete(targetId);
      remoteWindows.delete(target);
      if (!switchingConnections && connectionsWindow && !connectionsWindow.isDestroyed())
        void showConnections(undefined, undefined, true);
      if (
        process.platform !== "darwin" &&
        connectionMode === "manager" &&
        remoteWindows.size === 0 &&
        (!connectionsWindow || connectionsWindow.isDestroyed()) &&
        !approvedQuit &&
        !quitPending
      )
        void openConnectionManager?.();
    });
    if (process.platform === "win32") target.setMenuBarVisibility(false);
    try {
      try {
        await target.loadURL(profile.origin);
      } catch (error) {
        if (!signingIn && !signInCompletion) throw error;
      }
      if (signInCompletion) await signInCompletion;
      return target;
    } catch (error) {
      if (!target.isDestroyed()) target.destroy();
      throw error;
    }
  }

  async function connectRemote(input: RemoteConnectionInput) {
    if (switchingConnections)
      throw new Error(
        "Another connection change is already in progress. Wait for it to finish and try again.",
      );
    if (approvedQuit || quitPending) return;
    switchingConnections = true;
    const manager = connectionsWindow;
    const owner = connectionsOwner && !connectionsOwner.isDestroyed() ? connectionsOwner : window;
    if (manager) connectionsOwner = owner;
    const generation = connectionGeneration;
    try {
      const existing = input.id ? connectionStore.profile(input.id) : undefined;
      if (input.id && !existing) throw new Error("Unknown remote server.");
      const targetOrigin = input.origin ?? existing?.origin;
      if (!targetOrigin) throw new Error("Enter an HTTPS server origin.");
      const connected = existing
        ? ([...remoteWindows.entries()].find(
            ([target, profile]) => !target.isDestroyed() && profile.id === existing.id,
          )?.[0] ??
          (connectionMode === "remote" &&
          activeRemoteProfile?.id === existing.id &&
          window &&
          !window.isDestroyed()
            ? window
            : undefined))
        : undefined;
      if (existing && connected) {
        if (connected.isMinimized()) connected.restore();
        connected.show();
        connected.focus();
        connectionStore.rememberOpenedRemote(existing.id);
        return;
      }
      const requestedOrigin = URL.parse(targetOrigin.trim())?.origin;
      const profileId =
        existing?.id ??
        connectionStore.snapshot().profiles.find((profile) => profile.origin === requestedOrigin)
          ?.id ??
        newRemoteProfileId();
      const partition = remotePartition(profileId);
      let inspection: RemoteServerInspection;
      try {
        inspection = await inspectRemoteServer(targetOrigin, remoteFetch(partition));
      } catch (error) {
        if (!(error instanceof RemoteGatewayRequiredError)) throw error;
        try {
          inspection = await signInToGateway(partition, error.origin, (line) => log.write(line));
        } catch (signInError) {
          if (!connectionStore.profile(profileId))
            await session.fromPartition(partition).clearStorageData();
          throw signInError;
        }
      }
      if (
        approvedQuit ||
        quitPending ||
        owner?.isDestroyed() ||
        (manager && (manager.isDestroyed() || connectionsWindow !== manager)) ||
        generation !== connectionGeneration
      )
        return;
      const profile = connectionStore.saveRemote(inspection, {
        id: profileId,
        ...(input.name !== undefined ? { name: input.name } : {}),
      });
      if (manager && !manager.isDestroyed())
        manager.webContents.send("cox:connection-saved", profile);
      const remoteSession = session.fromPartition(partition);
      remoteSession.webRequest.onCompleted(
        { urls: ["wss://*/ws*"], types: ["webSocket"] },
        onRemoteSocketConnected,
      );
      if (input.openInNewWindow || (owner && remoteWindows.has(owner))) {
        const target = await openRemoteWindow(profile);
        if (
          approvedQuit ||
          quitPending ||
          target.isDestroyed() ||
          owner?.isDestroyed() ||
          (manager &&
            (manager.isDestroyed() ||
              connectionsWindow !== manager ||
              connectionsOwner !== owner)) ||
          generation !== connectionGeneration
        ) {
          if (!target.isDestroyed()) target.destroy();
          return;
        }
        connectionStore.rememberOpenedRemote(profile.id);
        if (!input.openInNewWindow && owner && !owner.isDestroyed()) owner.destroy();
        if (!input.openInNewWindow && manager && !manager.isDestroyed()) manager.close();
        if (input.openInNewWindow && manager && !manager.isDestroyed()) {
          await showConnections(undefined, undefined, true);
          if (!target.isDestroyed()) {
            if (target.isMinimized()) target.restore();
            target.show();
            target.focus();
          }
        }
        return;
      }
      connectionGeneration++;
      if (window) closeOwnerPages(window);
      activeRemoteProfile = profile;
      if (window && windowInstances.get(window) === LOCAL_INSTANCE_ID) detachInstanceWindow(window);
      ensureMainWindow(partition);
      connectionMode = "remote";
      resetComputerOverlay();
      revokeBrowserLinks();
      showWindow();
      origin = profile.origin;
      startingBackend = false;
      localPageUrl = undefined;
      if (window && !window.isDestroyed())
        adoptInstance(
          window,
          { id: profile.id, kind: "remote", connectionKey: remoteConnectionKey(profile.id) },
          remoteClientProcessId(profile.id),
          true,
        );
      await window?.loadURL(profile.origin);
      connectionStore.setActive({ kind: "remote", profileId: profile.id });
      if (connectionsWindow && !connectionsWindow.isDestroyed()) connectionsWindow.close();
    } catch (error) {
      log.write(`${String(error)}\n`);
      if (!manager) await showConnectionManager(error, input);
      else if (!manager.isDestroyed() && connectionsWindow === manager)
        await showConnections(error, undefined, false, input);
    } finally {
      switchingConnections = false;
    }
  }

  async function disconnectRemote(id: string) {
    if (switchingConnections)
      throw new Error(
        "Another connection change is already in progress. Wait for it to finish and try again.",
      );
    if (approvedQuit || quitPending) return;
    switchingConnections = true;
    try {
      const profile = connectionStore.profile(id);
      if (!profile) return;
      const removedFromMain = connectionMode === "remote" && activeRemoteProfile?.id === profile.id;
      for (const [target, connected] of remoteWindows) {
        if (connected.id === profile.id && !target.isDestroyed()) target.destroy();
      }
      if (removedFromMain) {
        activeRemoteProfile = undefined;
        window?.hide();
        replaceMainWindow("persist:cox-desktop");
        connectionMode = "manager";
      }
      connectionStore.disconnectRemote(profile.id);
      await showConnections(undefined, undefined, true);
    } finally {
      switchingConnections = false;
    }
  }

  async function forgetRemote(id: string) {
    const profile = connectionStore.profile(id);
    if (!profile) return;
    const answer = await dialog.showMessageBox({
      type: "warning",
      title: text("Forget remote server"),
      message: text("Forget this server and clear its local session and cached data?"),
      detail: profile.origin,
      buttons: [text("Cancel"), text("Continue")],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (answer.response !== 1) return;
    const removedFromMain =
      activeRemoteProfile?.id === profile.id && mainPartition === remotePartition(profile.id);
    const remoteSession = session.fromPartition(remotePartition(profile.id));
    await remoteSession.clearStorageData();
    await remoteSession.clearCache();
    await remoteSession.clearAuthCache();
    connectionStore.remove(profile.id);
    for (const [target, connected] of remoteWindows) {
      if (connected.id === profile.id && !target.isDestroyed()) target.destroy();
    }
    if (removedFromMain) {
      activeRemoteProfile = undefined;
      window?.hide();
      replaceMainWindow("persist:cox-desktop");
      connectionMode = "manager";
    }
    if (activeRemoteProfile?.id === profile.id) activeRemoteProfile = undefined;
    if (removedFromMain) await showConnectionManager();
    else if (connectionsWindow && !connectionsWindow.isDestroyed()) {
      await showConnections(undefined, undefined, true);
    } else await showConnections();
  }

  const connectionsPageSender = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    Boolean(
      connectionsWindow &&
      !connectionsWindow.isDestroyed() &&
      event.sender === connectionsWindow.webContents &&
      event.senderFrame === connectionsWindow.webContents.mainFrame &&
      connectionsPageUrl &&
      event.senderFrame.url === connectionsPageUrl,
    );
  const connectionManagerSender = (event: Pick<IpcMainEvent, "sender" | "senderFrame">) =>
    Boolean(
      connectionsPageSender(event) ||
      (window &&
        !window.isDestroyed() &&
        event.sender === window.webContents &&
        event.senderFrame === window.webContents.mainFrame &&
        localPageUrl &&
        event.senderFrame.url === localPageUrl),
    );
  ipcMain.handle("cox:network-copy", (event, address: unknown) => {
    if (
      !connectionsPageSender(event) ||
      typeof address !== "string" ||
      !runningAddresses().includes(address)
    )
      throw new Error("Invalid network address.");
    clipboard.writeText(address);
  });
  let savingNetwork = false;
  ipcMain.handle("cox:network-save", async (event, input: unknown) => {
    if (!connectionsPageSender(event)) throw new Error("Untrusted network settings request.");
    if (savingNetwork || switchingConnections || approvedQuit || quitPending)
      return { error: text("Cox is busy. Try again shortly.") };
    savingNetwork = true;
    try {
      networkSettings.save(input);
      if (!localOrigin) return {};
      const answer = await dialog.showMessageBox({
        type: "warning",
        title: text("Network settings"),
        message: text("Network settings saved. Restart Cox now?"),
        detail: text(
          "Restarting interrupts local tasks and terminals. Until then, the current address and password remain active.",
        ),
        buttons: [text("Later"), text("Restart now")],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (answer.response !== 1 || approvedQuit || quitPending || switchingConnections) return {};
      restartAfterQuit = true;
      quitPending = true;
      await finishQuit();
      return { restarting: approvedQuit };
    } catch (error) {
      return { error: desktopConnectionError(systemLocale(), error) };
    } finally {
      savingNetwork = false;
    }
  });
  ipcMain.handle("cox:connections-show", (event) => {
    if (!isTrustedSender(event) && !connectionManagerSender(event))
      throw new Error("Untrusted connection request.");
    return showConnections(undefined, senderWindow(event));
  });
  ipcMain.handle("cox:connections-local", (event) => {
    if (!connectionManagerSender(event)) throw new Error("Untrusted connection request.");
    return startLocal().then(() => {
      if (connectionMode !== "local" || !origin || quitPending || approvedQuit) return;
      showWindow();
      if (connectionsWindow && !connectionsWindow.isDestroyed()) connectionsWindow.close();
    });
  });
  ipcMain.handle("cox:connections-new-window", (event, choice: unknown) => {
    if (!connectionManagerSender(event) || typeof choice !== "boolean")
      throw new Error("Invalid connection preference request.");
    connectionStore.setOpenInNewWindow(choice);
  });
  ipcMain.handle("cox:connections-connect", (event, input: unknown) => {
    if (!connectionManagerSender(event) || typeof input !== "object" || input === null)
      throw new Error("Invalid remote connection request.");
    const value = input as Record<string, unknown>;
    if (
      (value.id !== undefined && typeof value.id !== "string") ||
      (value.name !== undefined && typeof value.name !== "string") ||
      (value.origin !== undefined && typeof value.origin !== "string") ||
      (value.openInNewWindow !== undefined && typeof value.openInNewWindow !== "boolean")
    )
      throw new Error("Invalid remote connection request.");
    return connectRemote({
      ...(typeof value.id === "string" ? { id: value.id } : {}),
      ...(typeof value.name === "string" ? { name: value.name } : {}),
      ...(typeof value.origin === "string" ? { origin: value.origin } : {}),
      ...(typeof value.openInNewWindow === "boolean"
        ? { openInNewWindow: value.openInNewWindow }
        : {}),
    });
  });
  ipcMain.handle("cox:connections-disconnect", (event, id: unknown) => {
    if (!connectionManagerSender(event) || typeof id !== "string")
      throw new Error("Invalid remote connection request.");
    return disconnectRemote(id);
  });
  ipcMain.handle("cox:connections-forget", (event, id: unknown) => {
    if (!connectionManagerSender(event) || typeof id !== "string")
      throw new Error("Invalid remote connection request.");
    return forgetRemote(id);
  });

  const freshClientOnly =
    metadata.coxVersion === null && !existsSync(join(home, "backend-updates", "state.json"));
  let connectionRecoveryError: Error | undefined;
  try {
    connectionStore = new DesktopConnectionStore(home, freshClientOnly ? null : { kind: "local" });
  } catch (error) {
    const file = join(home, "connections.json");
    renameSync(file, `${file}.invalid-${randomUUID()}.bak`);
    connectionStore = new DesktopConnectionStore(home, null);
    connectionRecoveryError = new Error(
      `Cox could not read the saved connection settings. The original file was preserved.\n${String(error)}`,
    );
  }
  openRequestedInstance = focusInstance;
  presentExistingSurface = presentOpenSurface;
  const requested = instanceIdFromArgv(process.argv);
  const requestedProfile =
    requested && requested !== LOCAL_INSTANCE_ID
      ? connectionStore
          .snapshot()
          .profiles.find((profile) => profile.id === requested.toLowerCase())
      : undefined;
  const initialTarget =
    requested === LOCAL_INSTANCE_ID
      ? ({ kind: "local" } as const)
      : requestedProfile
        ? ({ kind: "remote", profileId: requestedProfile.id } as const)
        : connectionStore.startupTarget();
  if (initialTarget?.kind === "remote") await connectRemote({ id: initialTarget.profileId });
  else if (initialTarget?.kind === "local") await startLocal();
  else await showConnectionManager(connectionRecoveryError);
}

if (process.versions.electron) process.stderr.write("cox: single-instance\n");
if (
  (process.platform === "darwin" &&
    app.isPackaged &&
    (await macUpdateInProgress(home, app.commandLine.getSwitchValue("cox-update-transaction")))) ||
  !app.requestSingleInstanceLock()
) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv: unknown) => {
    const id = instanceIdFromArgv(
      Array.isArray(argv) ? argv.filter((item) => typeof item === "string") : [],
    );
    if (id && openRequestedInstance) openRequestedInstance(id);
    else if (presentExistingSurface) presentExistingSurface();
    else showWindow();
  });
  app.on("activate", () => {
    if (presentExistingSurface) presentExistingSurface();
    else showWindow();
  });
  app.on("before-quit", (event) => {
    if (approvedQuit) {
      void closeDesktopUpdates([updates, clientUpdates], reportUpdateCleanup);
      return;
    }
    event.preventDefault();
    void requestQuit();
  });
  if (process.versions.electron) process.stderr.write("cox: waiting for ready\n");
  void app
    .whenReady()
    .then(() => {
      if (process.versions.electron) process.stderr.write("cox: ready\n");
      powerMonitor.on("resume", () => {
        for (const target of BrowserWindow.getAllWindows()) {
          if (!target.isDestroyed() && readyWindows.has(target.webContents.id)) {
            target.webContents.send("cox:system-resume");
          }
        }
      });
      return start();
    })
    .catch(async (error: unknown) => {
      if (macUpdateLaunch && !macUpdateLaunch.acknowledged) await macUpdateLaunch.fail();
      else if (!approvedQuit)
        dialog.showErrorBox(
          text("Cox could not start"),
          `${String(error)}\n${text("Logs")}: ${join(home, "logs")}`,
        );
      try {
        await backend?.stop();
      } finally {
        approvedQuit = true;
        app.quit();
      }
    });
}
