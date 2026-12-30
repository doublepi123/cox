import { EventEmitter } from "node:events";
import { renameSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type {
  BrowserWindowConstructorOptions,
  HandlerDetails,
  MenuItemConstructorOptions,
} from "electron";
import { beforeEach, afterEach, describe, expect, it, vi } from "vite-plus/test";
import type { RemoteConnectionProfile } from "./connections.ts";
import { loadMacUpdateLaunch } from "./mac-update-transaction.ts";

const userHome = resolve("/fixture/user");
const resourcesPath = resolve("/fixture/resources");
const home = join(userHome, ".cox", "desktop");
const connectionsFile = join(home, "connections.json");
const backendMetadataFile = join(resourcesPath, "backend.json");
const localOrigin = "http://127.0.0.1:3773";
const inspection = {
  origin: "https://cox.example.com",
  environmentId: "environment-1",
  label: "Build server",
  serverVersion: "0.1.60",
};
const saved: RemoteConnectionProfile = {
  ...inspection,
  id: "7c9f22fc-6c0e-4d5b-9a6e-0b91e6aa1a20",
  name: "Office",
};

class TestContents extends EventEmitter {
  readonly reload = vi.fn();
  readonly id = fixture.windows.length + 1;
  readonly mainFrame = { url: "" };
  readonly send = vi.fn();
  readonly setWindowOpenHandler = vi.fn();
  readonly session: ReturnType<typeof createSession>;
  constructor(session: ReturnType<typeof createSession>) {
    super();
    this.session = session;
  }
  getURL() {
    return this.mainFrame.url;
  }
  getTitle() {
    return "";
  }
  isCrashed() {
    return false;
  }
  getZoomFactor() {
    return 1;
  }
}

function createSession() {
  type SocketResponse = {
    webContents: TestContents;
    frame: { url: string };
    url: string;
    statusCode: number;
  };
  let completed: ((details: SocketResponse) => void) | undefined;
  return {
    webRequest: {
      onCompleted: (_filter: unknown, listener: (details: SocketResponse) => void) => {
        completed = listener;
      },
    },
    completeSocket: (details: SocketResponse) => completed?.(details),
    setPermissionCheckHandler: vi.fn(),
    getSpellCheckerLanguages: () => ["en-US"],
    availableSpellCheckerLanguages: ["en-US", "en-GB"],
    setSpellCheckerLanguages: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    clearStorageData: vi.fn(async () => {}),
    flushStorageData: vi.fn(),
    clearCache: vi.fn(async () => {}),
    clearAuthCache: vi.fn(async () => {}),
    fetch: (input: unknown, init?: unknown) => fixture.shellFetch(input, init),
  };
}

function fromPartition(partition: string) {
  let value = fixture.sessions.get(partition);
  if (!value) {
    value = createSession();
    fixture.sessions.set(partition, value);
  }
  return value;
}

class TestWindow extends EventEmitter {
  static getFocusedWindow() {
    return fixture.focused;
  }
  static getAllWindows() {
    return fixture.windows.filter((target) => !target.destroyed);
  }
  static fromWebContents(contents: TestContents) {
    return fixture.windows.find((target) => target.webContents === contents);
  }
  readonly webContents: TestContents;
  readonly setMenuBarVisibility = vi.fn();
  readonly setTitle = vi.fn();
  readonly setAppDetails = vi.fn();
  readonly setOverlayIcon = vi.fn();
  excludedFromShownWindowsMenu = false;
  readonly setWindowButtonPosition = vi.fn();
  readonly setPosition = vi.fn();
  readonly maximize = vi.fn(() => {
    this.maximized = true;
  });
  readonly setBounds = vi.fn((bounds: { x: number; y: number; width: number; height: number }) => {
    this.boundOverride = bounds;
  });
  readonly unmaximize = vi.fn(() => {
    this.maximized = false;
  });
  readonly options: BrowserWindowConstructorOptions;
  visible: boolean;
  minimized = false;
  maximized = false;
  boundOverride: { x: number; y: number; width: number; height: number } | undefined;
  destroyed = false;
  constructor(options: BrowserWindowConstructorOptions) {
    super();
    this.options = options;
    this.visible = options.show !== false;
    this.webContents = new TestContents(fromPartition(options.webPreferences?.partition ?? ""));
    fixture.windows.push(this);
  }
  async loadURL(url: string) {
    await fixture.loadURL(url);
    this.webContents.mainFrame.url = url;
    this.webContents.emit("did-finish-load");
  }
  isDestroyed() {
    return this.destroyed;
  }
  isVisible() {
    return this.visible;
  }
  isMinimized() {
    return this.minimized;
  }
  isMaximized() {
    return this.maximized;
  }
  getBounds() {
    return (
      this.boundOverride ?? { x: 0, y: 0, width: this.options.width, height: this.options.height }
    );
  }
  getNormalBounds() {
    return this.getBounds();
  }
  isFullScreen() {
    return false;
  }
  restore() {
    this.minimized = false;
    this.visible = true;
  }
  show() {
    this.visible = true;
  }
  hide() {
    this.visible = false;
  }
  focus() {
    fixture.focused = this;
    this.emit("focus");
  }
  getSize() {
    return [this.options.width, this.options.height];
  }
  close() {
    const event = { preventDefault: vi.fn() };
    this.emit("close", event);
    if (!event.preventDefault.mock.calls.length) this.destroy();
  }
  destroy() {
    this.destroyed = true;
    this.visible = false;
    if (fixture.focused === this) fixture.focused = undefined;
    this.emit("closed");
  }
}

const fixture = {
  windows: [] as TestWindow[],
  displays: [] as Array<{ bounds: { x: number; y: number; width: number; height: number } }>,
  focused: undefined as TestWindow | undefined,
  files: new Map<string, string>(),
  sessions: new Map<string, ReturnType<typeof createSession>>(),
  handlers: new Map<string, (event: unknown, input?: unknown) => Promise<unknown>>(),
  listeners: new Map<string, (event: unknown, input?: unknown) => void>(),
  events: new EventEmitter(),
  power: new EventEmitter(),
  started: Promise.resolve() as Promise<unknown>,
  loadURL: vi.fn(async (_url: string) => {}),
  launchBackend: vi.fn(async (_start: (directory: string) => Promise<string>) => localOrigin),
  backendExit: undefined as ((message: string) => void) | undefined,
  backendConstructed: 0,
  backendStop: vi.fn(async () => {}),
  shellFetch: vi.fn(async (_input?: unknown, _init?: unknown) => ({
    ok: false,
    status: 403,
    headers: new Headers(),
    json: async () => ({}),
    text: async () => "{}",
  })),
  inspect: vi.fn(async (_origin: string) => inspection),
  locale: "en-US",
  transactionId: "",
  backendState: {} as {
    status?: string;
    currentVersion?: string | null;
    latestVersion?: string | null;
    message?: string | null;
  },
  clientCheck: vi.fn(async () => undefined),
  clientState: {} as { status?: string; currentVersion?: string; latestVersion?: string },
  clientApply: vi.fn(async () => {}),
  softwareCheck: vi.fn(async () => undefined),
  softwareApply: vi.fn(async () => {}),
  messageBox: vi.fn(async () => ({ response: 1 })),
  logWrite: vi.fn(),
  quit: vi.fn(),
  relaunch: vi.fn(),
  macRelaunch: vi.fn(async () => {}),
  errors: vi.fn(),
  menu: [] as MenuItemConstructorOptions[],
  popup: vi.fn(),
  copyText: vi.fn(),
  execFileSync: vi.fn(
    (_file: string, _args: string[], _options: { timeout: number }) => "v26.15.1",
  ),
  backendPath: undefined as string | undefined,
  gpuInfo: vi.fn(async () => ({}) as Record<string, never>),
  appendSwitch: vi.fn(),
};

vi.mock("./mac-relaunch.ts", () => ({ relaunchMacApplication: fixture.macRelaunch }));
vi.mock("node:os", () => ({
  homedir: () => userHome,
  networkInterfaces: () => ({
    ethernet: [
      { address: "192.168.1.4", family: "IPv4", internal: false },
      { address: "::1", family: "IPv6", internal: true },
    ],
  }),
}));
vi.mock("node:child_process", () => ({ execFileSync: fixture.execFileSync }));
vi.mock("node:fs", () => ({
  mkdirSync: vi.fn(),
  existsSync: (path: string) =>
    path.startsWith(join(resourcesPath, "runtime")) || fixture.files.has(path),
  readFileSync: (path: string) => {
    if (basename(path) === "icon.png") return Buffer.from("icon");
    const contents = fixture.files.get(path);
    if (contents === undefined)
      throw Object.assign(new Error("Missing fixture file: " + path), { code: "ENOENT" });
    return contents;
  },
  writeFileSync: (path: string, contents: string) => fixture.files.set(path, contents),
  renameSync: vi.fn((source: string, destination: string) => {
    fixture.files.set(destination, fixture.files.get(source)!);
    fixture.files.delete(source);
  }),
  statSync: () => ({ size: 0 }),
  createWriteStream: () => ({ on: vi.fn(), write: fixture.logWrite }),
}));
vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (value: string) => Buffer.from(value).reverse(),
    decryptString: (bytes: Buffer) => bytes.reverse().toString(),
  },
  powerMonitor: Object.assign(fixture.power, { getSystemIdleTime: () => 0 }),
  app: {
    isPackaged: true,
    setPath: vi.fn(),
    setAppLogsPath: vi.fn(),
    setName: vi.fn(),
    getVersion: () => "0.2.24",
    getPreferredSystemLanguages: () => [fixture.locale],
    requestSingleInstanceLock: () => true,
    commandLine: {
      getSwitchValue: () => fixture.transactionId,
      hasSwitch: () => true,
      appendSwitch: fixture.appendSwitch,
    },
    on: fixture.events.on.bind(fixture.events),
    off: fixture.events.off.bind(fixture.events),
    getGPUInfo: fixture.gpuInfo,
    quit: fixture.quit,
    relaunch: fixture.relaunch,
    whenReady: () => {
      const ready = Promise.resolve();
      vi.spyOn(ready, "then").mockImplementation((onFulfilled, onRejected) => {
        const result = Promise.resolve().then(onFulfilled, onRejected);
        fixture.started = result;
        return result;
      });
      return ready;
    },
  },
  BrowserWindow: TestWindow,
  ipcMain: {
    on: (name: string, action: (event: unknown, input?: unknown) => void) =>
      fixture.listeners.set(name, action),
    handle: (name: string, action: (event: unknown, input?: unknown) => Promise<unknown>) =>
      fixture.handlers.set(name, action),
  },
  dialog: { showErrorBox: fixture.errors, showMessageBox: fixture.messageBox },
  clipboard: { writeText: fixture.copyText },
  Menu: {
    setApplicationMenu: vi.fn(),
    buildFromTemplate: (menu: MenuItemConstructorOptions[]) => {
      fixture.menu = menu;
      return { popup: fixture.popup };
    },
    getApplicationMenu: () => ({ getMenuItemById: () => undefined }),
  },
  net: { fetch: vi.fn() },
  screen: {
    getAllDisplays: () => fixture.displays,
  },
  session: { fromPartition },
  shell: { openExternal: vi.fn(), openPath: vi.fn() },
  nativeImage: { createFromBitmap: vi.fn(() => ({ kind: "bitmap" })) },
}));
vi.mock("./backend.ts", () => ({
  BackendProcess: class {
    constructor(options: {
      onUnexpectedExit: (message: string) => void;
      environment: NodeJS.ProcessEnv;
    }) {
      fixture.backendConstructed += 1;
      fixture.backendPath = options.environment.PATH;
      fixture.backendExit = options.onUnexpectedExit;
    }
    async start() {
      return localOrigin;
    }
    async stop() {
      await fixture.backendStop();
    }
  },
  validateBackendInstallation: vi.fn(),
}));
vi.mock("./backend-updates.ts", () => ({
  BackendUpdates: class {
    launch = fixture.launchBackend;
    async close() {}
    getState() {
      return fixture.backendState;
    }
  },
}));
vi.mock("./client-updates.ts", () => ({
  ClientUpdates: class {
    async close() {}
    check = fixture.clientCheck;
    apply = fixture.clientApply;
    getState() {
      return fixture.clientState;
    }
  },
}));
vi.mock("./software-updates.ts", () => ({
  SoftwareUpdates: class {
    check = fixture.softwareCheck;
    apply = fixture.softwareApply;
    getState() {
      return { backend: fixture.backendState, client: fixture.clientState };
    }
  },
  softwareUpdateReady: vi.fn(),
}));
vi.mock("./mac-update.ts", () => ({ MacAppUpdate: vi.fn() }));
vi.mock("./mac-update-transaction.ts", () => ({
  loadMacUpdateLaunch: vi.fn(),
  macUpdateInProgress: async () => false,
}));
vi.mock("./remote.ts", async (original) => ({
  ...(await original<typeof import("./remote.ts")>()),
  inspectRemoteServer: fixture.inspect,
}));

function invoke(channel: string, target: TestWindow, input?: unknown) {
  const handler = fixture.handlers.get(channel);
  if (!handler) throw new Error("Missing IPC handler: " + channel);
  return handler({ sender: target.webContents, senderFrame: target.webContents.mainFrame }, input);
}

function send(channel: string, target: TestWindow, input?: unknown) {
  const listener = fixture.listeners.get(channel);
  if (!listener) throw new Error("Missing IPC listener: " + channel);
  listener({ sender: target.webContents, senderFrame: target.webContents.mainFrame }, input);
}

function connectSocket({ webContents }: TestWindow, statusCode = 101) {
  webContents.session.completeSocket({
    webContents,
    frame: webContents.mainFrame,
    url: webContents.getURL().replace(/^https:/, "wss:") + "/ws?version=1",
    statusCode,
  });
}

function pages(kind: "settings" | "usage") {
  return fixture.windows.filter(
    (target) =>
      !target.destroyed &&
      target.options.webPreferences?.additionalArguments?.includes("--cox-window-kind=" + kind),
  );
}

function satellites() {
  return fixture.windows.filter(
    (target) =>
      !target.destroyed &&
      target.options.webPreferences?.additionalArguments?.includes("--cox-satellite=true"),
  );
}

function gatewayWindow() {
  return fixture.windows.find(
    (target) => !target.destroyed && target.options.title === "Cloudflare Access sign-in",
  );
}

function clickMenu(match: (item: MenuItemConstructorOptions) => boolean) {
  const flatten = (items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] =>
    items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])]);
  const item = flatten(fixture.menu).find(match);
  if (!item?.click) throw new Error("Missing menu action");
  Reflect.apply(item.click, undefined, []);
}

function manager() {
  const target = fixture.windows.find(
    (value) =>
      !value.destroyed && value.options.webPreferences?.partition === "cox-connection-manager",
  );
  if (!target) throw new Error("Missing connection manager");
  return target;
}

function primary() {
  const target = fixture.windows.find(
    (value) =>
      !value.destroyed &&
      value.options.webPreferences?.partition !== "cox-connection-manager" &&
      value.options.webPreferences?.additionalArguments?.includes("--cox-window-kind=main") &&
      !value.options.webPreferences?.additionalArguments?.includes("--cox-satellite=true"),
  );
  if (!target) throw new Error("Missing primary window");
  return target;
}

async function start() {
  await import("./main.ts");
  await fixture.started;
  expect(fixture.errors).not.toHaveBeenCalled();
}

function stubArgv(...args: string[]) {
  vi.stubGlobal(
    "process",
    Object.assign(Object.create(process), { resourcesPath, argv: ["Cox", ...args] }),
  );
}

it("forwards system resume only after a window reports ready", async () => {
  fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
  await start();
  await invoke("cox:connections-show", primary());
  await invoke("cox:connections-connect", manager(), {
    origin: inspection.origin,
    openInNewWindow: true,
  });
  const target = satellites()[0]!;
  fixture.power.emit("resume");
  expect(target.webContents.send).not.toHaveBeenCalledWith("cox:system-resume");
  send("cox:desktop-ready", target);
  fixture.power.emit("resume");
  expect(target.webContents.send).toHaveBeenCalledWith("cox:system-resume");
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubGlobal("process", Object.assign(Object.create(process), { resourcesPath }));
  fixture.windows.length = 0;
  fixture.displays = [];
  fixture.focused = undefined;
  fixture.files.clear();
  fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: null }));
  fixture.sessions.clear();
  fixture.handlers.clear();
  fixture.listeners.clear();
  fixture.events.removeAllListeners();
  fixture.power.removeAllListeners();
  fixture.launchBackend.mockReset().mockResolvedValue(localOrigin);
  fixture.backendExit = undefined;
  fixture.backendConstructed = 0;
  fixture.backendStop.mockReset().mockResolvedValue(undefined);
  fixture.shellFetch.mockReset().mockResolvedValue({
    ok: false,
    status: 403,
    headers: new Headers(),
    json: async () => ({}),
    text: async () => "{}",
  });
  fixture.backendPath = undefined;
  fixture.execFileSync.mockReset().mockReturnValue("v26.15.1");
  fixture.inspect.mockReset().mockResolvedValue(inspection);
  fixture.loadURL.mockReset().mockResolvedValue(undefined);
  fixture.messageBox.mockReset().mockResolvedValue({ response: 1 });
  fixture.locale = "en-US";
  fixture.transactionId = "";
  fixture.backendState = {};
  fixture.clientState = {};
  fixture.gpuInfo.mockReset().mockResolvedValue({});
  fixture.appendSwitch.mockReset();
});

afterEach(() => vi.unstubAllGlobals());

it("latches native stop changes, requires an explicit resume and retires heartbeats on disable", async () => {
  fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
  Object.defineProperty(process, "platform", { value: "darwin" });
  const engine = await import("./computer/engine.ts");
  const resolveEngine = vi
    .spyOn(engine, "resolveComputerEngine")
    .mockResolvedValue("/fixture/engine");
  let suspended = false;
  let announce = false;
  let disconnected = false;
  let notify: (method: string, params: unknown) => void = () => {};
  const request = vi.fn(async (method: string) => {
    if (method === "capabilities")
      return { capturePermission: "granted", axPermission: "granted", inputPermission: "granted" };
    if (method === "stopPath.status") return { suspended, globalLive: true };
    if (method === "stopPath.stop") suspended = true;
    if (method === "stopPath.resume") suspended = false;
    if (method === "stopPath.heartbeat") {
      if (disconnected) throw new Error("heartbeat timeout");
      if (announce) {
        announce = false;
        notify("stopPath.changed", { suspended, globalLive: true });
      }
    }
    return null;
  });
  const client = {
    request,
    onClose: vi.fn(),
    onNotification: (listener: typeof notify) => {
      notify = listener;
    },
    close: vi.fn(async () => {}),
  };
  const open = vi.spyOn(engine, "openEngine").mockResolvedValue({
    client: client as unknown as import("./computer/engine.ts").EngineClient,
    resumeToken: "fixture",
    capabilities: {},
  });
  try {
    await start();
    const target = primary();
    vi.useFakeTimers();
    const status = () => invoke("cox:computer-use-state", target);
    const resume = () => invoke("cox:computer-use-resume", target);
    await expect(invoke("cox:computer-use-enabled", target, true)).resolves.toMatchObject({
      ready: true,
      stopped: false,
    });
    suspended = announce = true;
    await vi.advanceTimersByTimeAsync(500);
    await expect(status()).resolves.toMatchObject({ stopped: true, ready: false });
    expect(target.webContents.send).toHaveBeenCalledWith(
      "cox:computer-use",
      expect.objectContaining({ stopped: true, ready: false }),
    );
    await expect(resume()).resolves.toMatchObject({ ready: true, stopped: false });
    suspended = true;
    await expect(invoke("cox:computer-use-recheck", target)).resolves.toMatchObject({
      stopped: true,
      ready: false,
    });
    await expect(resume()).resolves.toMatchObject({ ready: true });
    disconnected = true;
    await vi.advanceTimersByTimeAsync(500);
    await expect(resume()).resolves.toMatchObject({ stopped: true, ready: false });
    disconnected = false;
    await vi.advanceTimersByTimeAsync(500);
    await expect(status()).resolves.toMatchObject({ stopped: true, ready: false });
    await expect(resume()).resolves.toMatchObject({ ready: true });
    await invoke("cox:computer-use-enabled", target, false);
    request.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(request).not.toHaveBeenCalled();
    expect(client.close).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
    open.mockRestore();
    resolveEngine.mockRestore();
  }
});

it("keeps running when the GPU process crashes in the last fallback mode", async () => {
  await start();
  fixture.gpuInfo.mockRejectedValueOnce(new Error("GPU access is blocked"));
  fixture.events.emit("child-process-gone", {}, { type: "GPU" });
  await Promise.resolve();
  await Promise.resolve();
  expect(fixture.gpuInfo).toHaveBeenCalledWith("basic");
  expect(fixture.appendSwitch).toHaveBeenCalledWith("disable-gpu-process-crash-limit");
  expect(fixture.events.listenerCount("child-process-gone")).toBe(0);

  fixture.gpuInfo.mockClear();
  fixture.appendSwitch.mockClear();
  fixture.events.emit("child-process-gone", {}, { type: "Utility" });
  await Promise.resolve();
  expect(fixture.gpuInfo).not.toHaveBeenCalled();
  expect(fixture.appendSwitch).not.toHaveBeenCalled();
});

describe("desktop connection manager windows", () => {
  it("only accepts network changes from the exact Connections main frame", async () => {
    await start();
    const target = manager();
    const input = { host: "0.0.0.0", port: 3773, password: "test-credential" };
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await expect(invoke("cox:network-save", satellites()[0]!, input)).rejects.toThrow("Untrusted");
    await expect(
      fixture.handlers.get("cox:network-save")!(
        { sender: target.webContents, senderFrame: { url: target.webContents.getURL() } },
        input,
      ),
    ).rejects.toThrow("Untrusted");
    expect(fixture.files.has(join(home, "network.json"))).toBe(false);
    await expect(invoke("cox:network-save", target, input)).resolves.toEqual({});
    fixture.launchBackend.mockImplementationOnce((startBackend) => startBackend(resourcesPath));
    await invoke("cox:connections-local", target);
    await invoke("cox:connections-show", primary());
    const page = decodeURIComponent(manager().webContents.getURL());
    expect(page).toContain("http://192.168.1.4:3773");
    expect(page).not.toContain(input.password);
    expect(() => invoke("cox:network-copy", manager(), "http://0.0.0.0:3773")).toThrow();
    await invoke("cox:network-copy", manager(), "http://192.168.1.4:3773");
    expect(fixture.copyText).toHaveBeenCalledWith("http://192.168.1.4:3773");
    fixture.messageBox.mockResolvedValueOnce({ response: 0 });
    await invoke("cox:network-save", manager(), { host: "127.0.0.1", port: null, password: null });
    expect(fixture.backendStop).not.toHaveBeenCalled();
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("can repair corrupt network settings before launching any server", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    fixture.files.set(join(home, "network.json"), "{");
    fixture.messageBox.mockResolvedValueOnce({ response: 2 });
    await start();
    expect(fixture.launchBackend).not.toHaveBeenCalled();
    await invoke("cox:network-save", manager(), { host: "127.0.0.1", port: null, password: null });
    await invoke("cox:connections-local", manager());
    expect(primary().webContents.getURL()).toBe(localOrigin);
  });

  it("stops the owned backend before a confirmed network restart", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    fixture.launchBackend.mockImplementationOnce((startBackend) => startBackend(resourcesPath));
    await start();
    await invoke("cox:connections-show", primary());
    fixture.messageBox.mockResolvedValueOnce({ response: 1 });
    await expect(
      invoke("cox:network-save", manager(), { host: "127.0.0.1", port: 45001, password: null }),
    ).resolves.toEqual({ restarting: true });
    const relaunch = process.platform === "darwin" ? fixture.macRelaunch : fixture.relaunch;
    expect(fixture.backendStop).toHaveBeenCalledBefore(relaunch);
    expect(relaunch).toHaveBeenCalledBefore(fixture.quit);
  });

  it("sets the Windows Chromium spellchecker to the OS languages", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    fixture.locale = "en-GB";
    await start();
    expect(primary().webContents.session.setSpellCheckerLanguages).toHaveBeenCalledWith(["en-GB"]);
    expect(primary().options.webPreferences?.additionalArguments).toContain(
      "--cox-system-language=en-GB",
    );
  });

  it("uses the PATH from a login shell that needs more than five seconds", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    fixture.launchBackend.mockImplementationOnce((startBackend) => startBackend(resourcesPath));
    fixture.execFileSync.mockImplementation((_file, args, options) => {
      if (args[0] !== "-ilc") return "v26.15.1";
      if (options.timeout === 5_000)
        throw Object.assign(new Error("probe timed out"), { code: "ETIMEDOUT" });
      return "\0/opt/slow-shell/bin:/usr/bin\0";
    });
    await start();
    expect(fixture.backendPath?.split(":")).toContain("/opt/slow-shell/bin");
  });

  it("backs off after repeated renderer crashes and still reloads the window", async () => {
    await start();
    const target = primary();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const crash = () => target.webContents.emit("render-process-gone", {}, { reason: "oom" });
      for (let attempt = 0; attempt < 3; attempt++) {
        crash();
        await vi.advanceTimersByTimeAsync(1_000);
      }
      crash();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(target.webContents.reload).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(target.webContents.reload).toHaveBeenCalledTimes(4);
      crash();
      target.destroy();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(target.webContents.reload).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("copies the address from a mailto link without its query parameters", async () => {
    await start();
    const target = primary();
    target.webContents.emit("context-menu", {}, { linkURL: "https://example.com" });
    expect(fixture.popup).not.toHaveBeenCalled();
    target.webContents.emit(
      "context-menu",
      {},
      {
        linkURL: "mailto:help%40example.com?subject=Hi",
      },
    );
    expect(fixture.popup).toHaveBeenCalledWith({ window: target });
    fixture.menu[0]!.click?.({} as Electron.MenuItem, undefined, {});
    expect(fixture.copyText).toHaveBeenCalledWith("help@example.com");
  });

  it.each([undefined, "unreadable JSON"])(
    "only initializes a missing window file (%s)",
    async (saved) => {
      const boundsFile = join(home, "window.json");
      if (saved !== undefined) fixture.files.set(boundsFile, saved);
      await start();
      primary().emit("resize");
      expect(fixture.files.get(boundsFile)).toBe(
        saved ?? JSON.stringify({ width: 1360, height: 900 }),
      );
    },
  );

  it("returns a restored Windows window to its previous display while that display is connected", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    await start();
    const target = primary();
    const displayOne = { x: 0, y: 0, width: 1920, height: 1080 };
    const displayTwo = { x: 1920, y: 0, width: 1920, height: 1080 };
    const normalBounds = { x: 2330, y: 126, width: 1100, height: 780 };
    fixture.displays = [{ bounds: displayOne }, { bounds: displayTwo }];
    vi.spyOn(target, "getNormalBounds").mockReturnValue(normalBounds);
    vi.useFakeTimers({ toFake: ["setImmediate"] });
    try {
      target.maximized = true;
      target.boundOverride = displayTwo;
      target.emit("move");
      target.minimized = true;
      target.boundOverride = { x: -32000, y: -32000, width: 160, height: 28 };
      target.emit("minimize");
      target.minimized = false;
      target.boundOverride = displayOne;
      target.emit("move");
      target.emit("restore");
      expect(target.setBounds).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(0);
      expect(target.unmaximize).toHaveBeenCalledTimes(1);
      expect(target.setBounds).toHaveBeenCalledWith(normalBounds);
      expect(target.maximize).toHaveBeenCalledTimes(1);
      expect(target.unmaximize.mock.invocationCallOrder[0]).toBeLessThan(
        target.setBounds.mock.invocationCallOrder[0]!,
      );
      expect(target.setBounds.mock.invocationCallOrder[0]).toBeLessThan(
        target.maximize.mock.invocationCallOrder[0]!,
      );

      target.maximized = true;
      target.boundOverride = displayTwo;
      target.emit("move");
      target.minimized = true;
      target.boundOverride = { x: -32000, y: -32000, width: 160, height: 28 };
      target.emit("minimize");
      fixture.displays = [{ bounds: displayOne }];
      target.minimized = false;
      target.boundOverride = displayOne;
      target.emit("restore");
      await vi.advanceTimersByTimeAsync(0);
      expect(target.setBounds).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes only the trusted local renderer's storage", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:flush-local-storage", local);
    expect(local.webContents.session.flushStorageData).toHaveBeenCalledOnce();
    for (const channel of ["cox:flush-local-storage", "cox:copy-file"]) {
      expect(() =>
        fixture.handlers.get(channel)!({
          sender: local.webContents,
          senderFrame: { url: localOrigin },
        }),
      ).toThrow("Untrusted");
    }
  });

  it("opens and reuses a separate local usage window without navigating the main window", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:usage-open", local, "/usage?metric=tokens#models");
    const target = pages("usage")[0]!;
    expect(target.webContents.getURL()).toBe(localOrigin + "/usage?metric=tokens#models");
    expect(target.options.webPreferences?.partition).toBe("persist:cox-desktop");
    expect(local.webContents.getURL()).toBe(localOrigin);
    target.close();
    expect(target.destroyed).toBe(false);
    expect(target.visible).toBe(false);
    await invoke("cox:usage-open", local, "/usage");
    expect(pages("usage")).toEqual([target]);
    expect(target.visible).toBe(true);
    expect(fixture.launchBackend).toHaveBeenCalledTimes(1);
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("warms each remote owner's settings after login and reopens without a document load", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    await start();
    const first = primary();
    await invoke("cox:connections-show", first);
    const origin = "https://second.example.com";
    fixture.inspect.mockResolvedValueOnce({ ...inspection, origin, environmentId: "second" });
    await invoke("cox:connections-connect", manager(), { origin, openInNewWindow: true });
    const second = satellites()[0]!;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      send("cox:desktop-ready", first, { settingsWindow: true });
      connectSocket(first, 401);
      connectSocket(second);
      await vi.advanceTimersByTimeAsync(500);
      expect(pages("settings")).toHaveLength(0);
      connectSocket(first);
      send("cox:desktop-ready", second, { settingsWindow: true });
      await vi.advanceTimersByTimeAsync(500);
      const warmed = pages("settings");
      expect(warmed).toHaveLength(2);
      fixture.loadURL.mockClear();
      for (const owner of [first, second]) {
        const target = warmed.find(
          (page) => page.webContents.session === owner.webContents.session,
        )!;
        expect(target.visible).toBe(false);
        expect(target.webContents.getURL()).toBe(owner.webContents.getURL() + "/settings/general");
        expect(() => invoke("cox:backend-update-state", target)).toThrow("Untrusted");
        send("cox:desktop-ready", target, { settingsWindow: true });
        await invoke("cox:settings-open", owner, "/settings");
        expect(target.visible).toBe(true);
        send("cox:settings-close", target);
        await invoke("cox:settings-open", owner, "/settings/providers?instanceId=omp");
        expect(target.visible).toBe(true);
        expect(target.webContents.send).toHaveBeenCalledWith(
          "cox:navigate",
          "/settings/providers?instanceId=omp",
        );
      }
      expect(fixture.loadURL).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not override an early settings deep link or warm a departed remote document", async () => {
    await start();
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const owner = satellites()[0]!;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      send("cox:desktop-ready", owner, { settingsWindow: true });
      connectSocket(owner);
      owner.webContents.emit("did-start-navigation", {}, inspection.origin, false, true);
      await vi.advanceTimersByTimeAsync(500);
      expect(pages("settings")).toHaveLength(0);
      send("cox:desktop-ready", owner, { settingsWindow: true });
      connectSocket(owner);
      await invoke("cox:settings-open", owner, "/settings/providers#models");
      const target = pages("settings")[0]!;
      send("cox:desktop-ready", target, { settingsWindow: true });
      target.minimized = true;
      await vi.advanceTimersByTimeAsync(500);
      expect(target.minimized).toBe(true);
      expect(target.webContents.getURL()).toBe(inspection.origin + "/settings/providers#models");
      expect(target.webContents.send).not.toHaveBeenCalledWith("cox:navigate", expect.anything());
      expect(pages("settings")).toEqual([target]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens settings separately for the remote primary with its own session and restricted IPC", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    await start();
    const remote = primary();
    await invoke("cox:settings-open", remote, "/settings/providers?instanceId=codex#models");
    const target = pages("settings")[0]!;
    expect(target).not.toBe(remote);
    expect(target.webContents.getURL()).toBe(
      inspection.origin + "/settings/providers?instanceId=codex#models",
    );
    expect(target.webContents.session).toBe(remote.webContents.session);
    expect(target.options.webPreferences?.additionalArguments).toContain("--cox-remote=true");
    expect(remote.webContents.getURL()).toBe(inspection.origin);
    expect(() => invoke("cox:backend-update-state", target)).toThrow("Untrusted");
    expect(() => invoke("cox:client-update-state", target)).toThrow("Untrusted");
    expect(() => invoke("cox:flush-local-storage", target)).toThrow("Untrusted");
    expect(() => invoke("cox:copy-file", target)).toThrow("Untrusted");
    await invoke("cox:settings-open", remote, "/settings/appearance");
    send("cox:desktop-ready", target, { settingsWindow: true, usageWindow: true });
    expect(target.webContents.send).toHaveBeenCalledWith("cox:navigate", "/settings/appearance");
    target.close();
    expect(target.destroyed).toBe(false);
    expect(target.webContents.send).toHaveBeenCalledWith("cox:settings-close-requested");
    send("cox:settings-close", target);
    expect(target.visible).toBe(false);
    await invoke("cox:settings-open", remote, "/settings");
    expect(pages("settings")).toEqual([target]);
    expect(target.visible).toBe(true);
    expect(fixture.launchBackend).not.toHaveBeenCalled();
  });

  it("keeps each remote connection's settings and usage separate and returns links to their owner", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    const connections = manager();
    for (let index = 0; index < 2; index++) {
      fixture.inspect.mockResolvedValueOnce({
        ...inspection,
        origin: `https://remote-${index}.example.com`,
        environmentId: "environment-" + index,
      });
      await invoke("cox:connections-connect", connections, {
        origin: `https://remote-${index}.example.com`,
        openInNewWindow: true,
      });
    }
    const [first, second] = satellites() as [TestWindow, TestWindow];
    for (const remote of [first, second]) {
      await invoke("cox:settings-open", remote, "/settings/general");
      await invoke("cox:usage-open", remote, "/usage");
    }
    expect(pages("settings")).toHaveLength(2);
    expect(pages("usage")).toHaveLength(2);
    const [firstSettings, secondSettings] = pages("settings") as [TestWindow, TestWindow];
    const [firstUsage, secondUsage] = pages("usage") as [TestWindow, TestWindow];
    expect(firstSettings.webContents.session).toBe(first.webContents.session);
    expect(firstUsage.webContents.session).toBe(first.webContents.session);
    expect(secondSettings.webContents.session).toBe(second.webContents.session);
    expect(firstUsage.webContents.session).not.toBe(secondUsage.webContents.session);
    for (const target of [firstSettings, secondSettings, firstUsage, secondUsage]) {
      expect(() => invoke("cox:backend-update-state", target)).toThrow("Untrusted");
      send("cox:desktop-ready", target, { settingsWindow: true, usageWindow: true });
      expect(target.webContents.send).not.toHaveBeenCalledWith(
        "cox:backend-update",
        expect.anything(),
      );
      expect(target.webContents.send).not.toHaveBeenCalledWith(
        "cox:client-update",
        expect.anything(),
      );
    }
    await invoke("cox:main-open", firstSettings, "/threads/first");
    expect(first.webContents.send).toHaveBeenCalledWith("cox:navigate", "/threads/first");
    expect(second.webContents.send).not.toHaveBeenCalledWith("cox:navigate", "/threads/first");
    expect(local.webContents.send).not.toHaveBeenCalledWith("cox:navigate", "/threads/first");
    await invoke("cox:usage-open", firstSettings, "/usage");
    expect(pages("usage")).toHaveLength(2);
    send("cox:usage-close", firstUsage);
    expect(firstUsage.visible).toBe(false);
    expect(first.visible).toBe(true);
    first.destroy();
    expect(firstSettings.destroyed).toBe(true);
    expect(firstUsage.destroyed).toBe(true);
    expect(secondSettings.destroyed).toBe(false);
    expect(secondUsage.destroyed).toBe(false);
    expect(local.webContents.getURL()).toBe(localOrigin);
    expect(fixture.launchBackend).toHaveBeenCalledTimes(1);
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it.each(["cox:settings-open", "cox:usage-open"])(
    "rejects other-frame and untrusted %s requests",
    async (channel) => {
      await start();
      expect(() => invoke(channel, manager(), "/usage")).toThrow("Untrusted");
      expect(() => invoke(channel, primary(), "/usage")).toThrow("Untrusted");
      await invoke("cox:connections-connect", manager(), {
        origin: inspection.origin,
        openInNewWindow: true,
      });
      const remote = satellites()[0]!;
      expect(() =>
        fixture.handlers.get(channel)!(
          { sender: remote.webContents, senderFrame: { url: remote.webContents.getURL() } },
          "/usage",
        ),
      ).toThrow("Untrusted");
      for (const path of [
        "//evil.test/usage",
        "/\\evil.test/settings",
        "https://evil.test/settings",
        "/api/auth/session",
      ])
        await expect(invoke(channel, remote, path)).rejects.toThrow("Invalid");
      expect(pages("usage")).toHaveLength(0);
      expect(pages("settings")).toHaveLength(0);
    },
  );

  it("blocks foreign-origin navigation and cleans up failed auxiliary page loads", async () => {
    await start();
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    await invoke("cox:usage-open", remote, "/usage");
    const usage = pages("usage")[0]!;
    for (const url of ["https://evil.test/usage", inspection.origin + "/api/auth/session"]) {
      const event = { preventDefault: vi.fn() };
      usage.webContents.emit("will-navigate", event, url);
      expect(event.preventDefault).toHaveBeenCalledOnce();
    }
    fixture.loadURL.mockRejectedValueOnce(new Error("Auxiliary page failed"));
    await expect(invoke("cox:settings-open", remote, "/settings/general")).rejects.toThrow(
      "Auxiliary page failed",
    );
    expect(pages("settings")).toHaveLength(0);
    expect(remote.destroyed).toBe(false);
  });

  it("uses the focused remote owner for native settings, Connections, Open Cox and update actions", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    await invoke("cox:usage-open", remote, "/usage");
    const usage = pages("usage")[0]!;
    usage.focus();
    clickMenu((item) => item.accelerator === "CmdOrCtrl+,");
    const settings = pages("settings")[0]!;
    expect(settings.webContents.session).toBe(remote.webContents.session);
    await vi.waitFor(() =>
      expect(settings.webContents.getURL()).toBe(inspection.origin + "/settings/general"),
    );
    settings.focus();
    clickMenu((item) => item.label === "Open Cox");
    expect(fixture.focused).toBe(remote);
    settings.focus();
    clickMenu((item) => item.accelerator === "CmdOrCtrl+Shift+O");
    clickMenu((item) => item.accelerator === "CmdOrCtrl+,");
    expect(pages("settings")).toEqual([settings]);
    settings.focus();
    clickMenu((item) => item.id === "cox-check-updates");
    expect(fixture.clientCheck).toHaveBeenCalledWith(true);
    expect(fixture.softwareCheck).not.toHaveBeenCalled();
    expect(local.webContents.getURL()).toBe(localOrigin);
    expect(fixture.launchBackend).toHaveBeenCalledTimes(1);
  });

  it("keeps distinct remote owners from reusing each other's pages", async () => {
    await start();
    const connections = manager();
    for (let index = 0; index < 2; index++) {
      fixture.inspect.mockResolvedValueOnce({
        ...inspection,
        origin: `https://remote-${index}.example.com`,
        environmentId: "environment-" + index,
      });
      await invoke("cox:connections-connect", connections, {
        origin: `https://remote-${index}.example.com`,
        openInNewWindow: true,
      });
    }
    const [first, second] = satellites() as [TestWindow, TestWindow];
    for (const owner of [first, second]) {
      await invoke("cox:settings-open", owner, "/settings/general");
      await invoke("cox:usage-open", owner, "/usage");
    }
    expect(first.webContents.session).not.toBe(second.webContents.session);
    expect(pages("settings")).toHaveLength(2);
    expect(pages("usage")).toHaveLength(2);
    await invoke("cox:main-open", pages("usage")[1]!, "/threads/second");
    expect(second.webContents.send).toHaveBeenCalledWith("cox:navigate", "/threads/second");
    expect(first.webContents.send).not.toHaveBeenCalledWith("cox:navigate", "/threads/second");
    first.destroy();
    expect(pages("settings")).toHaveLength(1);
    expect(pages("usage")).toHaveLength(1);
  });

  it("keeps native remote update confirmation client-only and warns about a running local backend", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    await invoke("cox:connections-show", primary());
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    send("cox:desktop-ready", remote);
    await invoke("cox:usage-open", remote, "/usage");
    pages("usage")[0]!.focus();
    fixture.clientState = { status: "ready", currentVersion: "0.2.25", latestVersion: "0.2.26" };
    fixture.messageBox.mockResolvedValueOnce({ response: 0 });
    clickMenu((item) => item.id === "cox-check-updates");
    await vi.waitFor(() =>
      expect(fixture.messageBox).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Restart and install updates?",
          message: "Updating quits Cox and interrupts running agent tasks and terminals.",
          detail: "Cox Desktop 0.2.25 → 0.2.26",
        }),
      ),
    );
    expect(fixture.softwareApply).not.toHaveBeenCalled();
    expect(fixture.clientApply).not.toHaveBeenCalled();
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("rejects cross-frame, foreign-origin and wrong-role auxiliary close and navigation IPC", async () => {
    await start();
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    await invoke("cox:settings-open", remote, "/settings/general");
    await invoke("cox:usage-open", remote, "/usage");
    const settings = pages("settings")[0]!;
    const usage = pages("usage")[0]!;
    send("cox:settings-close", usage);
    send("cox:usage-close", settings);
    for (const target of [settings, usage]) {
      const childFrame = {
        sender: target.webContents,
        senderFrame: { url: target.webContents.getURL() },
      };
      expect(() => fixture.handlers.get("cox:main-open")!(childFrame, "/threads/other")).toThrow(
        "Invalid",
      );
      fixture.listeners.get("cox:" + (target === settings ? "settings" : "usage") + "-close")!(
        childFrame,
      );
      expect(target.visible).toBe(true);
      target.webContents.mainFrame.url = "https://untrusted.example.com/usage";
      expect(() => invoke("cox:settings-open", target, "/settings/general")).toThrow("Untrusted");
      expect(() => invoke("cox:usage-open", target, "/usage")).toThrow("Untrusted");
      send("cox:" + (target === settings ? "settings" : "usage") + "-close", target);
      expect(target.visible).toBe(true);
    }
    expect(remote.webContents.send).not.toHaveBeenCalledWith("cox:navigate", "/threads/other");
  });

  it("revokes stale page IPC and navigation when the owner's document no longer matches its origin", async () => {
    await start();
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const owner = satellites()[0]!;
    await invoke("cox:usage-open", owner, "/usage");
    const usage = pages("usage")[0]!;
    owner.webContents.mainFrame.url = "https://untrusted.example.com";
    expect(() => invoke("cox:main-open", usage, "/threads/selected")).toThrow("Invalid");
    expect(() => invoke("cox:settings-open", usage, "/settings/general")).toThrow("Untrusted");
    send("cox:usage-close", usage);
    expect(usage.visible).toBe(true);
    const event = { preventDefault: vi.fn() };
    usage.webContents.emit("will-redirect", event, inspection.origin + "/usage");
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it("cleans primary-owned pages on connection switch and owner close", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    await start();
    const remote = primary();
    await invoke("cox:settings-open", remote, "/settings/general");
    await invoke("cox:usage-open", remote, "/usage");
    const previous = [...pages("settings"), ...pages("usage")];
    await invoke("cox:connections-show", remote);
    fixture.inspect.mockResolvedValueOnce({ ...inspection, origin: "https://other.example.com" });
    await invoke("cox:connections-connect", manager(), {
      origin: "https://other.example.com",
      openInNewWindow: false,
    });
    expect(previous.every((page) => page.destroyed)).toBe(true);
    expect(remote.destroyed).toBe(true);
    const next = primary();
    await invoke("cox:settings-open", next, "/settings/general");
    await invoke("cox:usage-open", next, "/usage");
    next.destroy();
    expect(pages("settings")).toHaveLength(0);
    expect(pages("usage")).toHaveLength(0);
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("destroys a page whose owner closes before its load resolves", async () => {
    await start();
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const owner = satellites()[0]!;
    const loading = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    fixture.loadURL.mockImplementation(async (url) => {
      if (!url.endsWith("/usage")) return;
      reached.resolve();
      await loading.promise;
    });
    const pending = invoke("cox:usage-open", owner, "/usage");
    await reached.promise;
    const usage = pages("usage")[0]!;
    owner.destroy();
    loading.resolve();
    await pending;
    expect(usage.destroyed).toBe(true);
    expect(pages("usage")).toHaveLength(0);
  });

  it("starts a fresh client-only app in a separate restricted connection window", async () => {
    await start();
    expect(primary().visible).toBe(false);
    expect(primary().webContents.getURL()).toBe("about:blank");
    expect(manager().visible).toBe(true);
    expect(decodeURIComponent(manager().webContents.getURL())).toContain('id="cox-connections"');
    expect(decodeURIComponent(manager().webContents.getURL())).toContain('type="checkbox" checked');
    expect(manager().options.webPreferences?.additionalArguments).toContain("--cox-remote=true");
    expect(fixture.launchBackend).not.toHaveBeenCalled();
  });

  it("acknowledges a pending macOS update when failed remote preflight finishes loading Connections", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    fixture.transactionId = "pending-update";
    const launch = {
      acknowledged: false,
      ready: vi.fn(async () => {
        launch.acknowledged = true;
      }),
      fail: vi.fn(async () => {}),
    };
    vi.mocked(loadMacUpdateLaunch).mockResolvedValueOnce(launch);
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    fixture.inspect.mockRejectedValueOnce(new Error("Remote server returned HTTP 503."));
    await start();
    expect(manager().visible).toBe(true);
    expect(launch.ready).toHaveBeenCalledOnce();
    expect(launch.fail).not.toHaveBeenCalled();
  });

  it("presents an available manual update while only Connections is visible", async () => {
    await start();
    expect(primary().visible).toBe(false);
    expect(manager().visible).toBe(true);
    fixture.clientState = {
      status: "available",
      currentVersion: "0.2.24",
      latestVersion: "0.2.25",
    };
    fixture.messageBox.mockResolvedValueOnce({ response: 0 });
    clickMenu((item) => item.id === "cox-check-updates");
    await vi.waitFor(() =>
      expect(fixture.messageBox).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Software updates",
          message: "Software updates are available.",
          detail: "Cox Desktop 0.2.24 → 0.2.25",
        }),
      ),
    );
    expect(fixture.softwareCheck).toHaveBeenCalledWith(true);
  });

  it("presents a manual update error while only Connections is visible", async () => {
    await start();
    fixture.backendState = {
      status: "error",
      currentVersion: "0.1.60",
      latestVersion: "0.1.61",
      message: "Error: ECONNRESET",
    };
    clickMenu((item) => item.id === "cox-check-updates");
    await vi.waitFor(() =>
      expect(fixture.messageBox).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "warning",
          title: "Software updates",
          message: "Could not finish updating. Check for updates again.",
          detail: "Cox 0.1.60 → 0.1.61\nError: ECONNRESET",
        }),
      ),
    );
    expect(fixture.softwareCheck).toHaveBeenCalledWith(true);
  });

  it.each([false, true])(
    "saves choice %s without connecting and restores it on reopen",
    async (choice) => {
      fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
      await start();
      const local = primary();
      await invoke("cox:connections-show", local);
      const target = manager();
      const previousUrl = target.webContents.getURL();
      await invoke("cox:connections-new-window", target, !choice);
      await invoke("cox:connections-new-window", target, choice);
      expect(target.webContents.getURL()).toBe(previousUrl);
      expect(fixture.inspect).not.toHaveBeenCalled();
      expect(JSON.parse(fixture.files.get(connectionsFile)!)).toMatchObject({
        active: { kind: "local" },
        profiles: [],
        openInNewWindow: choice,
      });
      target.close();
      await invoke("cox:connections-show", local);
      const page = decodeURIComponent(manager().webContents.getURL());
      expect(page.includes('type="checkbox" checked')).toBe(choice);
      expect(local.webContents.getURL()).toBe(localOrigin);
    },
  );

  it.each([false, true])("restores saved choice %s when starting the client", async (choice) => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({ version: 1, active: null, profiles: [], openInNewWindow: choice }),
    );
    await start();
    const page = decodeURIComponent(manager().webContents.getURL());
    expect(page.includes('type="checkbox" checked')).toBe(choice);
    expect(primary().visible).toBe(false);
    expect(fixture.launchBackend).not.toHaveBeenCalled();
  });

  it("keeps the saved unchecked choice after a failed connection refreshes Connections", async () => {
    await start();
    const target = manager();
    await invoke("cox:connections-new-window", target, false);
    fixture.inspect.mockRejectedValueOnce(new Error("Remote server is unavailable"));
    await invoke("cox:connections-connect", target, {
      name: 'Office <"West"> & Co',
      origin: inspection.origin,
      openInNewWindow: false,
    });
    expect(manager()).toBe(target);
    const page = decodeURIComponent(target.webContents.getURL());
    expect(page).toContain("Remote server is unavailable");
    expect(page).toContain('value="Office &lt;&quot;West&quot;&gt; &amp; Co"');
    expect(page).toContain(`value="${inspection.origin}"`);
    expect(page).not.toContain('type="checkbox" checked');
  });

  it("does not let the new-window preference change startup restoration of the main remote", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
        openInNewWindow: true,
      }),
    );
    await start();
    expect(primary().visible).toBe(true);
    expect(primary().webContents.getURL()).toBe(inspection.origin);
    expect(fixture.windows.filter((value) => !value.destroyed)).toHaveLength(1);
    expect(JSON.parse(fixture.files.get(connectionsFile)!)).toMatchObject({
      active: { kind: "remote", profileId: saved.id },
      openInNewWindow: true,
    });
  });

  it("restores the last opened remote satellite on a cold launch", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "local" },
        profiles: [saved],
        lastOpenedProfileId: saved.id,
      }),
    );
    await start();
    const restored = primary();
    expect(restored.visible).toBe(true);
    expect(restored.webContents.getURL()).toBe(inspection.origin);
    expect(restored.options.webPreferences?.partition).toBe("persist:cox-remote-" + saved.id);
    expect(fixture.windows.filter((value) => !value.destroyed)).toEqual([restored]);
    expect(fixture.launchBackend).not.toHaveBeenCalled();
    const stored = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(stored.active).toEqual({ kind: "remote", profileId: saved.id });
    expect(stored.lastOpenedProfileId).toBeUndefined();
  });

  it("opens an explicitly requested local instance on a cold launch", async () => {
    stubArgv("--cox-instance=local");
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
        lastOpenedProfileId: saved.id,
      }),
    );
    await start();
    const local = primary();
    expect(local.visible).toBe(true);
    expect(local.webContents.getURL()).toBe(localOrigin);
    expect(local.options.webPreferences?.partition).toBe("persist:cox-desktop");
    expect(fixture.windows.filter((value) => !value.destroyed)).toEqual([local]);
    expect(fixture.launchBackend).toHaveBeenCalledOnce();
    expect(fixture.inspect).not.toHaveBeenCalled();
    const stored = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(stored.active).toEqual({ kind: "local" });
    expect(stored.lastOpenedProfileId).toBeUndefined();
  });

  it("opens an explicitly requested known remote instance on a cold launch", async () => {
    stubArgv("--cox-instance=" + saved.id);
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    fixture.files.set(
      connectionsFile,
      JSON.stringify({ version: 1, active: { kind: "local" }, profiles: [saved] }),
    );
    await start();
    const restored = primary();
    expect(restored.visible).toBe(true);
    expect(restored.webContents.getURL()).toBe(inspection.origin);
    expect(restored.options.webPreferences?.partition).toBe("persist:cox-remote-" + saved.id);
    expect(fixture.windows.filter((value) => !value.destroyed)).toEqual([restored]);
    expect(fixture.launchBackend).not.toHaveBeenCalled();
    const stored = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(stored.active).toEqual({ kind: "remote", profileId: saved.id });
    expect(stored.lastOpenedProfileId).toBeUndefined();
  });

  it("falls back to the saved startup target for an unknown requested instance", async () => {
    stubArgv("--cox-instance=00000000-0000-4000-8000-000000000000");
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "local" },
        profiles: [saved],
        lastOpenedProfileId: saved.id,
      }),
    );
    await start();
    const restored = primary();
    expect(restored.webContents.getURL()).toBe(inspection.origin);
    expect(restored.options.webPreferences?.partition).toBe("persist:cox-remote-" + saved.id);
    expect(fixture.windows.filter((value) => !value.destroyed)).toEqual([restored]);
    const stored = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(stored.active).toEqual({ kind: "remote", profileId: saved.id });
    expect(stored.lastOpenedProfileId).toBeUndefined();
  });

  it.each([null, "false", 0, {}, undefined])(
    "rejects an invalid new-window preference %j",
    async (choice) => {
      await start();
      expect(() => invoke("cox:connections-new-window", manager(), choice)).toThrow(
        "Invalid connection preference request.",
      );
      expect(fixture.files.has(connectionsFile)).toBe(false);
    },
  );

  it("restricts new-window preference writes to the connection manager main frame", async () => {
    await start();
    expect(() => invoke("cox:connections-new-window", primary(), false)).toThrow(
      "Invalid connection preference request.",
    );
    const target = manager();
    const handler = fixture.handlers.get("cox:connections-new-window")!;
    expect(() =>
      handler(
        { sender: target.webContents, senderFrame: { url: target.webContents.getURL() } },
        false,
      ),
    ).toThrow("Invalid connection preference request.");
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const satellite = fixture.windows.find((value) =>
      value.options.webPreferences?.additionalArguments?.includes("--cox-satellite=true"),
    )!;
    expect(() => invoke("cox:connections-new-window", satellite, false)).toThrow(
      "Invalid connection preference request.",
    );
    expect(JSON.parse(fixture.files.get(connectionsFile)!)).not.toMatchObject({
      openInNewWindow: false,
    });
  });

  it("reuses the connection window when reactivated instead of showing the hidden primary", async () => {
    await start();
    const target = manager();
    target.hide();
    fixture.events.emit("activate");
    fixture.events.emit("second-instance");
    expect(manager()).toBe(target);
    expect(fixture.windows).toHaveLength(2);
    expect(target.visible).toBe(true);
    expect(fixture.focused).toBe(target);
    expect(primary().visible).toBe(false);
  });

  it.each([false, true])(
    "focuses the existing window for repeated connections with openInNewWindow=%s without changing the main target",
    async (openInNewWindow) => {
      await start();
      const target = manager();
      await invoke("cox:connections-connect", target, {
        origin: inspection.origin,
        openInNewWindow: true,
      });
      const remote = satellites()[0]!;
      const reload = vi.spyOn(remote, "loadURL");
      remote.minimized = true;
      remote.hide();
      const stored = JSON.parse(fixture.files.get(connectionsFile)!);
      expect(stored.active).toBe(null);
      expect(target.destroyed).toBe(false);
      expect(primary().visible).toBe(false);
      expect(target.webContents.send).toHaveBeenCalledWith(
        "cox:connection-saved",
        stored.profiles[0],
      );
      await invoke("cox:connections-connect", target, {
        id: stored.profiles[0].id,
        openInNewWindow,
      });
      expect(satellites()).toEqual([remote]);
      expect(remote.visible).toBe(true);
      expect(remote.minimized).toBe(false);
      expect(fixture.focused).toBe(remote);
      expect(reload).not.toHaveBeenCalled();
      expect(fixture.windows.filter((value) => value.visible && value !== target)).toHaveLength(1);
      expect(manager()).toBe(target);
      expect(fixture.quit).not.toHaveBeenCalled();
    },
  );

  it("disconnects one satellite and its pages without clearing its profile or session", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    const target = manager();
    for (let index = 0; index < 2; index++) {
      fixture.inspect.mockResolvedValueOnce({
        ...inspection,
        origin: `https://remote-${index}.example.com`,
        environmentId: "environment-" + index,
      });
      await invoke("cox:connections-connect", target, {
        origin: `https://remote-${index}.example.com`,
        openInNewWindow: true,
      });
    }
    const [first, second] = satellites() as [TestWindow, TestWindow];
    await invoke("cox:settings-open", first, "/settings/general");
    await invoke("cox:usage-open", first, "/usage");
    const ownedPages = [...pages("settings"), ...pages("usage")];
    const stored = JSON.parse(fixture.files.get(connectionsFile)!) as {
      profiles: RemoteConnectionProfile[];
    };
    await invoke("cox:connections-disconnect", target, stored.profiles[0]!.id);
    expect(first.destroyed).toBe(true);
    expect(ownedPages.every((page) => page.destroyed)).toBe(true);
    expect(second.destroyed).toBe(false);
    expect(local.visible).toBe(true);
    expect(local.webContents.getURL()).toBe(localOrigin);
    expect(first.webContents.session.clearStorageData).not.toHaveBeenCalled();
    expect(first.webContents.session.clearCache).not.toHaveBeenCalled();
    expect(first.webContents.session.clearAuthCache).not.toHaveBeenCalled();
    const remaining = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(remaining).toMatchObject({
      active: { kind: "local" },
      profiles: stored.profiles,
    });
    expect(remaining.lastOpenedProfileId).toBe(stored.profiles[1]!.id);
    expect(
      decodeURIComponent(target.webContents.getURL()).match(/data-action="disconnect"/g),
    ).toHaveLength(1);
    second.destroy();
    await vi.waitFor(() =>
      expect(decodeURIComponent(target.webContents.getURL())).not.toContain(
        'data-action="disconnect"',
      ),
    );
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("disconnects the primary remote without quitting or clearing its saved session", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    await start();
    const remote = primary();
    const remoteSession = remote.webContents.session;
    await invoke("cox:settings-open", remote, "/settings/general");
    const settings = pages("settings")[0]!;
    await invoke("cox:connections-show", remote);
    const target = manager();
    fixture.inspect.mockResolvedValueOnce({
      ...inspection,
      origin: "https://other.example.com",
      environmentId: "environment-other",
    });
    await invoke("cox:connections-connect", target, {
      origin: "https://other.example.com",
      openInNewWindow: true,
    });
    const satellite = satellites()[0]!;
    await invoke("cox:connections-disconnect", target, saved.id);
    expect(remote.destroyed).toBe(true);
    expect(settings.destroyed).toBe(true);
    expect(primary()).not.toBe(remote);
    expect(primary().visible).toBe(false);
    expect(primary().options.webPreferences?.partition).toBe("persist:cox-desktop");
    expect(satellite.destroyed).toBe(false);
    expect(target.destroyed).toBe(false);
    expect(target.visible).toBe(true);
    expect(remoteSession.clearStorageData).not.toHaveBeenCalled();
    expect(remoteSession.clearCache).not.toHaveBeenCalled();
    expect(remoteSession.clearAuthCache).not.toHaveBeenCalled();
    const stored = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(stored.active).toBe(null);
    expect(stored.profiles).toHaveLength(2);
    expect(
      stored.profiles.some((profile: RemoteConnectionProfile) => profile.id === saved.id),
    ).toBe(true);
    const other = stored.profiles.find(
      (profile: RemoteConnectionProfile) => profile.origin === "https://other.example.com",
    ) as RemoteConnectionProfile;
    expect(stored.lastOpenedProfileId).toBe(other.id);
    expect(
      decodeURIComponent(target.webContents.getURL()).match(/data-action="disconnect"/g),
    ).toHaveLength(1);
    expect(fixture.launchBackend).not.toHaveBeenCalled();
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("clears a matching last-opened remote when disconnecting a satellite", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    const target = manager();
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    const stored = JSON.parse(fixture.files.get(connectionsFile)!);
    const profileId = stored.profiles[0].id as string;
    expect(stored).toMatchObject({ active: { kind: "local" }, lastOpenedProfileId: profileId });
    await invoke("cox:connections-disconnect", target, profileId);
    expect(remote.destroyed).toBe(true);
    const remaining = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(remaining).toMatchObject({
      active: { kind: "local" },
      profiles: [{ id: profileId }],
    });
    expect(remaining.lastOpenedProfileId).toBeUndefined();
  });

  it("restricts Disconnect to a valid id from the trusted Connections main frame", async () => {
    await start();
    const target = manager();
    expect(() => invoke("cox:connections-disconnect", target, 1)).toThrow("Invalid");
    expect(() => invoke("cox:connections-disconnect", primary(), saved.id)).toThrow("Invalid");
    expect(() =>
      fixture.handlers.get("cox:connections-disconnect")!(
        { sender: target.webContents, senderFrame: { url: target.webContents.getURL() } },
        saved.id,
      ),
    ).toThrow("Invalid");
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    expect(() => invoke("cox:connections-disconnect", remote, saved.id)).toThrow("Invalid");
    expect(remote.destroyed).toBe(false);
  });

  it("keeps unchecked connection switching and reveals the primary only for its server", async () => {
    await start();
    const target = manager();
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: false,
    });
    expect(target.destroyed).toBe(true);
    expect(primary().visible).toBe(true);
    expect(primary().webContents.getURL()).toBe(inspection.origin);
    expect(fixture.launchBackend).not.toHaveBeenCalled();
    expect(JSON.parse(fixture.files.get(connectionsFile)!).active.kind).toBe("remote");
  });

  it("starts local mode in the main window, not in the connection window", async () => {
    await start();
    const target = manager();
    await invoke("cox:connections-local", target);
    expect(target.destroyed).toBe(true);
    expect(primary().visible).toBe(true);
    expect(primary().webContents.getURL()).toBe(localOrigin);
    expect(fixture.launchBackend).toHaveBeenCalledTimes(1);
  });

  it("preserves a running local primary and leaves its manager open for new windows", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    expect(local.webContents.getURL()).toBe(localOrigin);
    await invoke("cox:connections-show", local);
    const target = manager();
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    expect(local.visible).toBe(true);
    expect(local.webContents.getURL()).toBe(localOrigin);
    expect(target.destroyed).toBe(false);
    expect(JSON.parse(fixture.files.get(connectionsFile)!).active).toEqual({
      kind: "local",
    });
    expect(fixture.launchBackend).toHaveBeenCalledTimes(1);
  });

  it("remembers a remote opened in a new window without changing the local primary", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    const stored = JSON.parse(fixture.files.get(connectionsFile)!);
    const profileId = stored.profiles[0].id as string;
    expect(remote.options.webPreferences?.partition).toBe("persist:cox-remote-" + profileId);
    expect(stored).toMatchObject({
      active: { kind: "local" },
      lastOpenedProfileId: profileId,
      openInNewWindow: true,
    });
    expect(local.visible).toBe(true);
    expect(local.webContents.getURL()).toBe(localOrigin);
  });

  it("returns a failed last-opened remote startup to Connections without local fallback", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "local" },
        profiles: [saved],
        lastOpenedProfileId: saved.id,
      }),
    );
    fixture.inspect.mockRejectedValueOnce(new Error("Remote server is unavailable"));
    await start();
    expect(primary().visible).toBe(false);
    expect(primary().webContents.getURL()).toBe("about:blank");
    expect(decodeURIComponent(manager().webContents.getURL())).toContain(
      "Remote server is unavailable",
    );
    expect(fixture.launchBackend).not.toHaveBeenCalled();
  });

  it("returns a failed startup connection to its own window with no local fallback", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    fixture.inspect.mockRejectedValueOnce(new Error("Remote server is unavailable"));
    await start();
    expect(primary().visible).toBe(false);
    expect(primary().webContents.getURL()).toBe("about:blank");
    expect(decodeURIComponent(manager().webContents.getURL())).toContain(
      "Remote server is unavailable",
    );
    expect(fixture.launchBackend).not.toHaveBeenCalled();
  });

  it("renders known remote preflight errors in Chinese and retains technical details in the log", async () => {
    fixture.locale = "zh-CN";
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    fixture.inspect.mockRejectedValueOnce(new Error("Remote server returned HTTP 503."));
    await start();
    const page = decodeURIComponent(manager().webContents.getURL());
    expect(page).toContain("远程服务器返回 HTTP 503。");
    expect(page).not.toContain("Remote server returned HTTP 503.");
    expect(fixture.logWrite).toHaveBeenCalledWith("Error: Remote server returned HTTP 503.\n");
  });

  it("hides a failed main-page load and opens Connections separately after successful preflight", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    fixture.loadURL.mockImplementation(async (url) => {
      if (url === inspection.origin) throw new Error("Remote page failed to load");
    });
    await start();
    expect(primary().visible).toBe(false);
    expect(primary().webContents.getURL()).toBe("about:blank");
    expect(decodeURIComponent(manager().webContents.getURL())).toContain(
      "Remote page failed to load",
    );
    expect(fixture.launchBackend).not.toHaveBeenCalled();
  });

  it("forgets the main remote server without replacing or closing its connection window", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    await start();
    await invoke("cox:connections-show", primary());
    const target = manager();
    await invoke("cox:connections-forget", target, saved.id);
    expect(manager()).toBe(target);
    expect(target.destroyed).toBe(false);
    expect(primary().visible).toBe(false);
    expect(primary().webContents.getURL()).toBe("about:blank");
    expect(decodeURIComponent(target.webContents.getURL())).not.toContain(saved.name);
    expect(JSON.parse(fixture.files.get(connectionsFile)!)).toMatchObject({
      active: null,
      profiles: [],
    });
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("forgets a last-opened satellite and clears its startup selection", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    const target = manager();
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    const profileId = JSON.parse(fixture.files.get(connectionsFile)!).profiles[0].id as string;
    await invoke("cox:connections-forget", target, profileId);
    expect(remote.destroyed).toBe(true);
    const forgotten = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(forgotten).toMatchObject({ active: { kind: "local" }, profiles: [] });
    expect(forgotten.lastOpenedProfileId).toBeUndefined();
  });

  it("activates the most recently focused instance without restoring a closed one", async () => {
    await start();
    const connections = manager();
    for (const [name, origin] of [
      ["Office", inspection.origin],
      ["Lab", "https://lab.example.com"],
    ] as const) {
      fixture.inspect.mockResolvedValueOnce({
        ...inspection,
        origin,
        environmentId: "environment-" + name,
        label: name,
      });
      await invoke("cox:connections-connect", connections, {
        name,
        origin,
        openInNewWindow: true,
      });
    }
    const [office, lab] = satellites() as [TestWindow, TestWindow];
    office.focus();
    connections.hide();
    fixture.events.emit("activate");
    expect(fixture.focused).toBe(office);
    expect(connections.visible).toBe(false);
    expect(manager()).toBe(connections);
    lab.close();
    office.minimized = true;
    office.visible = false;
    fixture.events.emit("second-instance");
    expect(office.visible).toBe(true);
    expect(office.minimized).toBe(false);
    expect(fixture.focused).toBe(office);
    expect(lab.destroyed).toBe(true);
    expect(connections.visible).toBe(false);
    expect(fixture.launchBackend).not.toHaveBeenCalled();
  });

  it("remembers repeated explicit connects but not focus, hide, local switching or close", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    const firstManager = manager();
    await invoke("cox:connections-connect", firstManager, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    const profileId = JSON.parse(fixture.files.get(connectionsFile)!).profiles[0].id as string;
    await invoke("cox:connections-local", firstManager);
    let stored = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(stored.active).toEqual({ kind: "local" });
    expect(stored.lastOpenedProfileId).toBeUndefined();
    remote.focus();
    remote.hide();
    expect(JSON.parse(fixture.files.get(connectionsFile)!).lastOpenedProfileId).toBeUndefined();
    await invoke("cox:connections-show", remote);
    const nextManager = manager();
    await invoke("cox:connections-connect", nextManager, {
      id: profileId,
      openInNewWindow: true,
    });
    stored = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(stored).toMatchObject({ active: { kind: "local" }, lastOpenedProfileId: profileId });
    expect(satellites()).toEqual([remote]);
    expect(fixture.focused).toBe(remote);
    await invoke("cox:connections-local", nextManager);
    expect(JSON.parse(fixture.files.get(connectionsFile)!).lastOpenedProfileId).toBeUndefined();
    remote.focus();
    remote.hide();
    remote.close();
    await vi.waitFor(() => expect(remote.destroyed).toBe(true));
    expect(JSON.parse(fixture.files.get(connectionsFile)!).lastOpenedProfileId).toBeUndefined();
  });

  it("focuses an open instance on activation instead of opening Connections", async () => {
    await start();
    const target = manager();
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    target.close();
    expect(fixture.quit).not.toHaveBeenCalled();
    remote.minimized = true;
    remote.visible = false;
    fixture.events.emit("activate");
    fixture.events.emit("second-instance");
    expect(remote.minimized).toBe(false);
    expect(remote.visible).toBe(true);
    expect(fixture.focused).toBe(remote);
    expect(primary().visible).toBe(false);
    expect(fixture.windows.filter((value) => !value.destroyed)).toEqual([primary(), remote]);
    expect(fixture.launchBackend).not.toHaveBeenCalled();
  });

  it("continues using the retained manager after its original remote owner has closed", async () => {
    await start();
    const target = manager();
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const satellite = fixture.windows.find((value) =>
      value.options.webPreferences?.additionalArguments?.includes("--cox-satellite=true"),
    )!;
    await invoke("cox:connections-show", satellite);
    satellite.destroy();
    await vi.waitFor(() =>
      expect(decodeURIComponent(target.webContents.getURL())).not.toContain(
        'data-action="disconnect"',
      ),
    );
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    expect(target.destroyed).toBe(false);
    expect(fixture.windows.filter((value) => !value.destroyed && value.visible)).toHaveLength(2);
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("cancels a pending new window when Connections closes without disturbing the local primary", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    const target = manager();
    const loading = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    fixture.loadURL.mockImplementation(async (url) => {
      if (url !== inspection.origin) return;
      reached.resolve();
      await loading.promise;
    });
    const pending = invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await reached.promise;
    target.close();
    loading.resolve();
    await pending;
    expect(fixture.windows.filter((value) => !value.destroyed)).toEqual([local]);
    expect(local.webContents.getURL()).toBe(localOrigin);
    expect(local.visible).toBe(true);
    const stored = JSON.parse(fixture.files.get(connectionsFile)!);
    expect(stored.active).toEqual({ kind: "local" });
    expect(stored).not.toHaveProperty("lastOpenedProfileId");
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("returns to Connections instead of quitting when the last satellite closes with no active primary", async () => {
    await start();
    const target = manager();
    await invoke("cox:connections-connect", target, {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    target.close();
    fixture.windows.find((value) => !value.destroyed && value.visible)?.close();
    expect(fixture.quit).not.toHaveBeenCalled();
    if (process.platform !== "darwin") expect(manager()).not.toBe(target);
  });

  it("quits instead of leaving an invisible process when the last manager-only window closes", async () => {
    await start();
    manager().close();
    expect(fixture.quit).toHaveBeenCalledTimes(process.platform === "darwin" ? 0 : 1);
  });

  it("does not accept connection management from a hidden blank primary or another frame", async () => {
    await start();
    expect(() =>
      invoke("cox:connections-connect", primary(), { origin: inspection.origin }),
    ).toThrow("Invalid remote connection request");
    const target = manager();
    const handler = fixture.handlers.get("cox:connections-connect")!;
    expect(() =>
      handler(
        { sender: target.webContents, senderFrame: { url: target.webContents.getURL() } },
        { origin: inspection.origin },
      ),
    ).toThrow("Invalid remote connection request");
    expect(fixture.inspect).not.toHaveBeenCalled();
  });

  it.each([
    "{",
    JSON.stringify({
      version: 1,
      active: { kind: "remote", profileId: saved.id },
      profiles: [],
    }),
  ])("recovers malformed connection settings into a usable manager", async (contents) => {
    fixture.files.set(connectionsFile, contents);
    await import("./main.ts");
    await fixture.started;
    expect(fixture.quit).not.toHaveBeenCalled();
    expect(fixture.errors).not.toHaveBeenCalled();
    const backup = [...fixture.files.keys()].find((path) =>
      path.startsWith(connectionsFile + ".invalid-"),
    );
    expect(backup).toBeDefined();
    expect(fixture.files.get(backup!)).toBe(contents);
    const target = manager();
    expect(target.visible).toBe(true);
    expect(decodeURIComponent(target.webContents.getURL())).toContain(
      "Cox could not read the saved connection settings.",
    );
    await invoke("cox:connections-local", target);
    expect(primary().webContents.getURL()).toBe(localOrigin);
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  it("keeps a remote session alive after the inactive local backend exits and can restart local", async () => {
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    fixture.launchBackend.mockImplementationOnce(async (start) =>
      start(resolve("/fixture/backend")),
    );
    await start();
    await invoke("cox:connections-show", primary());
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: false,
    });
    const remote = primary();
    expect(remote.webContents.getURL()).toBe(inspection.origin);
    expect(fixture.backendExit).toBeTypeOf("function");
    fixture.backendExit!("The local backend stopped");
    expect(remote.destroyed).toBe(false);
    expect(remote.visible).toBe(true);
    expect(fixture.errors).not.toHaveBeenCalled();
    expect(fixture.quit).not.toHaveBeenCalled();
    await invoke("cox:connections-show", remote);
    await invoke("cox:connections-local", manager());
    expect(primary().webContents.getURL()).toBe(localOrigin);
    expect(fixture.launchBackend).toHaveBeenCalledTimes(2);
  });

  it("rejects a remote connection while a local launch is pending", async () => {
    await start();
    const target = manager();
    const launching = Promise.withResolvers<string>();
    fixture.launchBackend.mockImplementationOnce(() => launching.promise);
    const local = invoke("cox:connections-local", target);
    await vi.waitFor(() => expect(fixture.launchBackend).toHaveBeenCalledOnce());
    try {
      await expect(
        invoke("cox:connections-connect", target, { origin: inspection.origin }),
      ).rejects.toThrow("already in progress");
      expect(fixture.inspect).not.toHaveBeenCalled();
    } finally {
      launching.resolve(localOrigin);
      await local;
    }
  });

  it("rejects a local connection while remote inspection is pending", async () => {
    await start();
    const target = manager();
    const inspecting = Promise.withResolvers<typeof inspection>();
    fixture.inspect.mockImplementationOnce(() => inspecting.promise);
    const remote = invoke("cox:connections-connect", target, { origin: inspection.origin });
    await vi.waitFor(() => expect(fixture.inspect).toHaveBeenCalledOnce());
    try {
      await expect(invoke("cox:connections-local", target)).rejects.toThrow("already in progress");
      expect(fixture.launchBackend).not.toHaveBeenCalled();
    } finally {
      inspecting.resolve(inspection);
      await remote;
    }
  });

  it.each(["storage", "persistence"])(
    "preserves remote windows and selection when Forget %s cleanup fails",
    async (failure) => {
      fixture.files.set(
        connectionsFile,
        JSON.stringify({
          version: 1,
          active: { kind: "remote", profileId: saved.id },
          profiles: [saved],
        }),
      );
      await start();
      const main = primary();
      await invoke("cox:connections-show", main);
      const target = manager();
      if (failure === "storage")
        main.webContents.session.clearStorageData.mockRejectedValueOnce(
          new Error("Storage cleanup failed"),
        );
      else
        vi.mocked(renameSync).mockImplementationOnce(() => {
          throw new Error("Settings removal failed");
        });
      await expect(invoke("cox:connections-forget", target, saved.id)).rejects.toThrow(
        failure === "storage" ? "Storage cleanup failed" : "Settings removal failed",
      );
      expect(primary()).toBe(main);
      expect(main.visible).toBe(true);
      expect(main.webContents.getURL()).toBe(inspection.origin);
      expect(manager()).toBe(target);
      expect(JSON.parse(fixture.files.get(connectionsFile)!)).toMatchObject({
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      });
      expect(fixture.quit).not.toHaveBeenCalled();
    },
  );

  it("signs in to Cloudflare Access in the profile session before saving the connection", async () => {
    await start();
    const { RemoteGatewayRequiredError } = await import("./remote.ts");
    fixture.inspect.mockRejectedValueOnce(new RemoteGatewayRequiredError(inspection.origin));
    const pending = invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await vi.waitFor(() => expect(gatewayWindow()).toBeDefined());
    const signIn = gatewayWindow()!;
    expect(signIn.options.webPreferences?.preload).toBeUndefined();
    const partition = signIn.options.webPreferences?.partition;
    const event = { preventDefault: vi.fn() };
    signIn.webContents.emit("will-navigate", event, "http://team.cloudflareaccess.com/");
    expect(event.preventDefault).toHaveBeenCalledOnce();
    const subframe = { preventDefault: vi.fn() };
    signIn.webContents.emit(
      "will-redirect",
      subframe,
      "http://challenges.cloudflare.com/cdn-cgi/challenge-platform/",
      false,
      false,
    );
    expect(subframe.preventDefault).toHaveBeenCalledOnce();
    for (const url of ["about:blank", "about:srcdoc", "https://challenges.cloudflare.com/frame"]) {
      const frameEvent = { preventDefault: vi.fn(), isMainFrame: false, url };
      signIn.webContents.emit("will-redirect", frameEvent, url, false, false);
      expect(frameEvent.preventDefault).not.toHaveBeenCalled();
    }
    signIn.webContents.emit(
      "did-navigate",
      {},
      "https://team.cloudflareaccess.com/cdn-cgi/access/login/cox",
      200,
      "OK",
    );
    signIn.webContents.emit(
      "did-navigate",
      {},
      inspection.origin + "/cdn-cgi/access/authorized",
      200,
      "OK",
    );
    signIn.webContents.emit("did-navigate", {}, inspection.origin + "/", 403, "Forbidden");
    await Promise.resolve();
    expect(fixture.inspect).toHaveBeenCalledTimes(1);
    expect(signIn.destroyed).toBe(false);
    signIn.webContents.emit("did-navigate", {}, inspection.origin + "/", 200, "OK");
    await pending;
    expect(signIn.destroyed).toBe(true);
    expect(fixture.inspect).toHaveBeenCalledTimes(2);
    expect(fixture.shellFetch).not.toHaveBeenCalled();
    expect(satellites()[0]?.options.webPreferences?.partition).toBe(partition);
    expect(JSON.parse(fixture.files.get(connectionsFile)!).profiles).toHaveLength(1);
  });

  it("waits for a gated origin confirmation without polling before completing sign-in", async () => {
    await start();
    const { RemoteGatewayRequiredError } = await import("./remote.ts");
    const gated = Promise.withResolvers<typeof inspection>();
    fixture.inspect
      .mockRejectedValueOnce(new RemoteGatewayRequiredError(inspection.origin))
      .mockImplementationOnce(() => gated.promise);
    const pending = invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await vi.waitFor(() => expect(gatewayWindow()).toBeDefined());
    const signIn = gatewayWindow()!;
    signIn.webContents.emit("did-navigate", {}, inspection.origin + "/", 200, "OK");
    await vi.waitFor(() => expect(fixture.inspect).toHaveBeenCalledTimes(2));
    gated.reject(new RemoteGatewayRequiredError(inspection.origin));
    await gated.promise.catch(() => {});
    expect(fixture.inspect).toHaveBeenCalledTimes(2);
    expect(signIn.destroyed).toBe(false);
    signIn.webContents.emit(
      "did-start-navigation",
      {},
      inspection.origin + "/thread",
      false,
      true,
      1,
      1,
    );
    signIn.webContents.emit("did-navigate", {}, inspection.origin + "/thread", 200, "OK");
    await pending;
    expect(fixture.inspect).toHaveBeenCalledTimes(3);
    expect(signIn.destroyed).toBe(true);
    expect(fixture.shellFetch).not.toHaveBeenCalled();
  });

  it("fails sign-in when the desktop confirmation fails instead of swallowing it", async () => {
    await start();
    const { RemoteGatewayRequiredError } = await import("./remote.ts");
    fixture.inspect
      .mockRejectedValueOnce(new RemoteGatewayRequiredError(inspection.origin))
      .mockRejectedValueOnce(new Error("https://cox.example.com/secret?token=abc"));
    const pending = invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await vi.waitFor(() => expect(gatewayWindow()).toBeDefined());
    const signIn = gatewayWindow()!;
    signIn.webContents.emit("did-navigate", {}, inspection.origin + "/", 200, "OK");
    await pending;
    expect(signIn.destroyed).toBe(true);
    expect(decodeURIComponent(manager().webContents.getURL())).toContain(
      "Cloudflare Access sign-in page failed to load. Check your network or firewall, then try again.",
    );
    const logs = fixture.logWrite.mock.calls.map(([line]) => String(line)).join("");
    expect(logs).toContain("Cloudflare Access sign-in confirmation failed");
    expect(logs).not.toContain("secret");
    expect(logs).not.toContain("token=abc");
    expect(logs).not.toContain("cox.example.com");
  });

  it("ignores stale confirmation results after another navigation", async () => {
    await start();
    const { RemoteGatewayRequiredError } = await import("./remote.ts");
    const stale = Promise.withResolvers<typeof inspection>();
    fixture.inspect
      .mockRejectedValueOnce(new RemoteGatewayRequiredError(inspection.origin))
      .mockImplementationOnce(() => stale.promise);
    const pending = invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await vi.waitFor(() => expect(gatewayWindow()).toBeDefined());
    const signIn = gatewayWindow()!;
    signIn.webContents.emit("did-navigate", {}, inspection.origin + "/", 200, "OK");
    await vi.waitFor(() => expect(fixture.inspect).toHaveBeenCalledTimes(2));
    signIn.webContents.emit(
      "did-start-navigation",
      {},
      "https://team.cloudflareaccess.com/cdn-cgi/access/login/cox",
      false,
      true,
      1,
      1,
    );
    stale.resolve(inspection);
    await stale.promise;
    expect(signIn.destroyed).toBe(false);
    signIn.webContents.emit("did-navigate", {}, inspection.origin + "/thread", 200, "OK");
    await pending;
    expect(fixture.inspect).toHaveBeenCalledTimes(3);
    expect(signIn.destroyed).toBe(true);
  });

  it.each([
    {
      frame: "verification",
      isMainFrame: false,
      url: "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/secret?token=abc",
      message:
        "Cloudflare verification failed to load. Check your network or firewall, then try again.",
      log: "Cloudflare verification frame failed to load (error -105)",
    },
    {
      frame: "main",
      isMainFrame: true,
      url: inspection.origin + "/secret-path?token=abc",
      message:
        "Cloudflare Access sign-in page failed to load. Check your network or firewall, then try again.",
      log: "Cloudflare Access sign-in page failed to load (error -105)",
    },
  ])(
    "diagnoses $frame frame load failures without logging URLs",
    async ({ isMainFrame, url, message, log }) => {
      await start();
      const { RemoteGatewayRequiredError } = await import("./remote.ts");
      fixture.inspect.mockRejectedValueOnce(new RemoteGatewayRequiredError(inspection.origin));
      const pending = invoke("cox:connections-connect", manager(), {
        origin: inspection.origin,
        openInNewWindow: true,
      });
      await vi.waitFor(() => expect(gatewayWindow()).toBeDefined());
      const signIn = gatewayWindow()!;
      signIn.webContents.emit(
        "did-fail-load",
        {},
        -105,
        "ERR_NAME_NOT_RESOLVED",
        url,
        isMainFrame,
        1,
        1,
      );
      await pending;
      expect(signIn.destroyed).toBe(true);
      expect(decodeURIComponent(manager().webContents.getURL())).toContain(message);
      const logs = fixture.logWrite.mock.calls.map(([line]) => String(line)).join("");
      expect(logs).toContain(log);
      expect(logs).not.toContain("secret-path");
      expect(logs).not.toContain("token=abc");
      expect(logs).not.toContain("challenges.cloudflare.com");
      expect(logs).not.toContain(inspection.origin);
      expect(fixture.messageBox).not.toHaveBeenCalled();
    },
  );

  it("sanitizes Cloudflare sign-in navigation failures", async () => {
    await start();
    const { RemoteGatewayRequiredError } = await import("./remote.ts");
    fixture.inspect.mockRejectedValueOnce(new RemoteGatewayRequiredError(inspection.origin));
    fixture.loadURL.mockRejectedValueOnce(
      new Error("ERR_NAME_NOT_RESOLVED https://cox.example.com/secret-path?token=abc"),
    );
    const pending = invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await pending;
    expect(decodeURIComponent(manager().webContents.getURL())).toContain(
      "Cloudflare Access sign-in page failed to load. Check your network or firewall, then try again.",
    );
    const logs = fixture.logWrite.mock.calls.map(([line]) => String(line)).join("");
    expect(logs).toContain("Cloudflare Access sign-in page failed to load (ERR_FAILED)");
    expect(logs).not.toContain("secret-path");
    expect(logs).not.toContain("token=abc");
    expect(logs).not.toContain(inspection.origin);
  });

  it("allows only challenges.cloudflare.com storage access embedded by Access or the server", async () => {
    await start();
    const { RemoteGatewayRequiredError } = await import("./remote.ts");
    fixture.inspect.mockRejectedValueOnce(new RemoteGatewayRequiredError(inspection.origin));
    const pending = invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await vi.waitFor(() => expect(gatewayWindow()).toBeDefined());
    const signIn = gatewayWindow()!;
    const checkHandler = signIn.webContents.session.setPermissionCheckHandler.mock.calls.at(
      -1,
    )?.[0] as
      | ((
          contents: unknown,
          permission: string,
          requestingOrigin: string,
          details: Record<string, unknown>,
        ) => boolean)
      | undefined;
    const requestHandler = signIn.webContents.session.setPermissionRequestHandler.mock.calls.at(
      -1,
    )?.[0] as
      | ((
          contents: unknown,
          permission: string,
          callback: (granted: boolean) => void,
          details: Record<string, unknown>,
        ) => void)
      | undefined;
    expect(checkHandler).toBeTypeOf("function");
    expect(requestHandler).toBeTypeOf("function");
    const requesting = "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x";
    expect(
      checkHandler!(signIn.webContents, "storage-access", requesting, {
        isMainFrame: false,
        requestingUrl: requesting,
        embeddingOrigin: "https://team.cloudflareaccess.com",
      }),
    ).toBe(true);
    expect(
      checkHandler!(signIn.webContents, "storage-access", requesting, {
        isMainFrame: false,
        requestingUrl: requesting,
        embeddingOrigin: inspection.origin,
      }),
    ).toBe(true);
    expect(
      checkHandler!(signIn.webContents, "storage-access", requesting, {
        isMainFrame: false,
        requestingUrl: requesting,
      }),
    ).toBe(false);
    expect(
      checkHandler!(signIn.webContents, "storage-access", requesting, {
        isMainFrame: false,
        requestingUrl: requesting,
        embeddingOrigin: "https://evil.example",
      }),
    ).toBe(false);
    expect(
      checkHandler!(signIn.webContents, "storage-access", requesting, {
        isMainFrame: true,
        requestingUrl: requesting,
        embeddingOrigin: "https://team.cloudflareaccess.com",
      }),
    ).toBe(false);
    expect(
      checkHandler!(
        signIn.webContents,
        "storage-access",
        "https://challenges.cloudflare.com:444/x",
        {
          isMainFrame: false,
          requestingUrl: "https://challenges.cloudflare.com:444/x",
          embeddingOrigin: "https://team.cloudflareaccess.com",
        },
      ),
    ).toBe(false);
    expect(
      checkHandler!(signIn.webContents, "storage-access", "https://other.example/x", {
        isMainFrame: false,
        requestingUrl: "https://other.example/x",
        embeddingOrigin: "https://team.cloudflareaccess.com",
      }),
    ).toBe(false);
    expect(
      checkHandler!(signIn.webContents, "camera", requesting, {
        isMainFrame: false,
        requestingUrl: requesting,
        embeddingOrigin: "https://team.cloudflareaccess.com",
      }),
    ).toBe(false);
    const granted = vi.fn();
    requestHandler!(signIn.webContents, "storage-access", granted, {
      isMainFrame: false,
      requestingUrl: requesting,
    });
    expect(granted).toHaveBeenCalledWith(true);
    signIn.webContents.mainFrame.url = "https://team.cloudflareaccess.com/cdn-cgi/access/login/cox";
    const grantedByAccess = vi.fn();
    requestHandler!(signIn.webContents, "storage-access", grantedByAccess, {
      isMainFrame: false,
      requestingUrl: requesting,
    });
    expect(grantedByAccess).toHaveBeenCalledWith(true);
    signIn.webContents.mainFrame.url = "https://evil.example/login";
    const deniedTopLevel = vi.fn();
    requestHandler!(signIn.webContents, "storage-access", deniedTopLevel, {
      isMainFrame: false,
      requestingUrl: requesting,
    });
    expect(deniedTopLevel).toHaveBeenCalledWith(false);
    const deniedWrongHost = vi.fn();
    requestHandler!(signIn.webContents, "storage-access", deniedWrongHost, {
      isMainFrame: false,
      requestingUrl: "https://other.example/x",
    });
    expect(deniedWrongHost).toHaveBeenCalledWith(false);
    const denied = vi.fn();
    requestHandler!(signIn.webContents, "camera", denied, {
      isMainFrame: false,
      requestingUrl: requesting,
    });
    expect(denied).toHaveBeenCalledWith(false);
    signIn.destroy();
    await pending;
  });

  it("keeps subframe storage access for sign-in sharing a configured remote session", async () => {
    fixture.files.set(
      connectionsFile,
      JSON.stringify({
        version: 1,
        active: { kind: "remote", profileId: saved.id },
        profiles: [saved],
      }),
    );
    await start();
    const remote = primary();
    const event = { preventDefault: vi.fn() };
    remote.webContents.emit(
      "will-navigate",
      event,
      "https://team.cloudflareaccess.com/cdn-cgi/access/login/cox",
    );
    expect(event.preventDefault).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(gatewayWindow()).toBeDefined());
    const signIn = gatewayWindow()!;
    expect(signIn.options.webPreferences?.partition).toBe(remote.options.webPreferences?.partition);
    const checkHandler = remote.webContents.session.setPermissionCheckHandler.mock.calls[0]?.[0] as
      | ((
          contents: unknown,
          permission: string,
          requestingOrigin: string,
          details: Record<string, unknown>,
        ) => boolean)
      | undefined;
    expect(checkHandler).toBeTypeOf("function");
    const requesting = "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x";
    expect(
      checkHandler!(signIn.webContents, "storage-access", requesting, {
        isMainFrame: false,
        requestingUrl: requesting,
        embeddingOrigin: "https://team.cloudflareaccess.com",
      }),
    ).toBe(true);
    expect(
      checkHandler!(remote.webContents, "storage-access", requesting, {
        isMainFrame: false,
        requestingUrl: requesting,
        embeddingOrigin: "https://team.cloudflareaccess.com",
      }),
    ).toBe(false);
    const requestHandler = remote.webContents.session.setPermissionRequestHandler.mock
      .calls[0]?.[0] as
      | ((
          contents: unknown,
          permission: string,
          callback: (granted: boolean) => void,
          details: Record<string, unknown>,
        ) => void)
      | undefined;
    expect(requestHandler).toBeTypeOf("function");
    const grantedSignIn = vi.fn();
    requestHandler!(signIn.webContents, "storage-access", grantedSignIn, {
      isMainFrame: false,
      requestingUrl: requesting,
    });
    expect(grantedSignIn).toHaveBeenCalledWith(true);
    const deniedRemote = vi.fn();
    requestHandler!(remote.webContents, "storage-access", deniedRemote, {
      isMainFrame: false,
      requestingUrl: requesting,
    });
    expect(deniedRemote).toHaveBeenCalledWith(false);
    signIn.destroy();
  });

  it("denies arbitrary popups and preserves trusted Cloudflare auxiliary windows", async () => {
    await start();
    const { RemoteGatewayRequiredError } = await import("./remote.ts");
    fixture.inspect.mockRejectedValueOnce(new RemoteGatewayRequiredError(inspection.origin));
    const pending = invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await vi.waitFor(() => expect(gatewayWindow()).toBeDefined());
    const signIn = gatewayWindow()!;
    const partition = signIn.options.webPreferences?.partition;
    const openHandler = signIn.webContents.setWindowOpenHandler.mock.calls[0]?.[0] as
      | ((details: HandlerDetails) => {
          readonly action: "allow" | "deny";
          readonly overrideBrowserWindowOptions?: BrowserWindowConstructorOptions;
        })
      | undefined;
    expect(openHandler).toBeTypeOf("function");
    const details = (url: string, postBody?: HandlerDetails["postBody"]): HandlerDetails => ({
      url,
      frameName: "",
      features: "",
      disposition: "new-window",
      referrer: { url: "https://team.cloudflareaccess.com/", policy: "default" },
      ...(postBody ? { postBody } : {}),
    });
    const postBody: HandlerDetails["postBody"] = {
      contentType: "application/x-www-form-urlencoded",
      data: [{ type: "rawData", bytes: Buffer.from("token=opaque") }],
    };
    expect(openHandler!(details("https://evil.example/popup", postBody))).toEqual({
      action: "deny",
    });
    expect(
      openHandler!(
        details("http://challenges.cloudflare.com/cdn-cgi/challenge-platform/x", postBody),
      ),
    ).toEqual({ action: "deny" });
    expect(
      openHandler!(
        details("https://challenges.cloudflare.com:8443/cdn-cgi/challenge-platform/x", postBody),
      ),
    ).toEqual({ action: "deny" });
    expect(openHandler!(details("https://challenges.cloudflare.com/other", postBody))).toEqual({
      action: "deny",
    });
    const trusted =
      "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1";
    const allowed = openHandler!(details(trusted, postBody));
    expect(allowed.action).toBe("allow");
    expect(allowed.overrideBrowserWindowOptions?.webPreferences).toMatchObject({
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      partition,
    });
    expect(allowed.overrideBrowserWindowOptions?.webPreferences?.preload).toBeUndefined();
    expect(fixture.loadURL).not.toHaveBeenCalledWith(trusted);
    const popup = new TestWindow(allowed.overrideBrowserWindowOptions!);
    signIn.webContents.emit("did-create-window", popup, { url: trusted });
    const popupOpenHandler = popup.webContents.setWindowOpenHandler.mock.calls[0]?.[0] as
      | ((details: HandlerDetails) => { readonly action: "allow" | "deny" })
      | undefined;
    expect(popupOpenHandler!(details(trusted))).toEqual({ action: "deny" });
    const popupEvent = { preventDefault: vi.fn() };
    popup.webContents.emit("will-navigate", popupEvent, "https://evil.test/");
    expect(popupEvent.preventDefault).toHaveBeenCalledOnce();
    const wrongPath = { preventDefault: vi.fn() };
    popup.webContents.emit("will-navigate", wrongPath, "https://team.cloudflareaccess.com/other");
    expect(wrongPath.preventDefault).toHaveBeenCalledOnce();
    const serverReturn = { preventDefault: vi.fn() };
    popup.webContents.emit("will-navigate", serverReturn, inspection.origin + "/thread");
    expect(serverReturn.preventDefault).not.toHaveBeenCalled();
    popup.destroy();
    signIn.destroy();
    await pending;
  });

  it("discards an unsaved profile session when Cloudflare Access sign-in is closed", async () => {
    await start();
    const { RemoteGatewayRequiredError } = await import("./remote.ts");
    const stale = Promise.withResolvers<typeof inspection>();
    fixture.inspect
      .mockRejectedValueOnce(new RemoteGatewayRequiredError(inspection.origin))
      .mockImplementationOnce(() => stale.promise);
    const pending = invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    await vi.waitFor(() => expect(gatewayWindow()).toBeDefined());
    const signIn = gatewayWindow()!;
    signIn.webContents.emit("did-navigate", {}, inspection.origin + "/", 200, "OK");
    await vi.waitFor(() => expect(fixture.inspect).toHaveBeenCalledTimes(2));
    signIn.destroy();
    await pending;
    stale.resolve(inspection);
    await stale.promise;
    expect(fixture.inspect).toHaveBeenCalledTimes(2);
    expect(signIn.webContents.session.clearStorageData).toHaveBeenCalledOnce();
    expect(satellites()).toHaveLength(0);
    expect(decodeURIComponent(manager().webContents.getURL())).toContain(
      "Cloudflare Access sign-in was closed before it finished.",
    );
  });

  it("retains the escaped remote draft after the remote page fails to load", async () => {
    await start();
    const target = manager();
    fixture.loadURL.mockImplementation(async (url) => {
      if (url === inspection.origin) throw new Error("Remote page failed to load");
    });
    await invoke("cox:connections-connect", target, {
      name: 'Office <"West"> & Co',
      origin: inspection.origin + "/?first=1&second=2",
      openInNewWindow: false,
    });
    const page = decodeURIComponent(target.webContents.getURL());
    expect(page).toContain("Remote page failed to load");
    expect(page).toContain('value="Office &lt;&quot;West&quot;&gt; &amp; Co"');
    expect(page).toContain(`value="${inspection.origin}/?first=1&amp;second=2"`);
    expect(JSON.parse(fixture.files.get(connectionsFile)!)).not.toHaveProperty(
      "lastOpenedProfileId",
    );
    expect(fixture.quit).not.toHaveBeenCalled();
  });

  function launchOwnedBackend() {
    fixture.launchBackend.mockImplementation(
      async (start: (directory: string) => Promise<string>) => start(resolve("/fixture/backend")),
    );
  }

  it("closes one connection window without stopping the other instance", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    launchOwnedBackend();
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    const remoteUrl = remote.webContents.getURL();
    remote.close();
    expect(remote.destroyed).toBe(true);
    expect(remote.webContents.session.clearStorageData).not.toHaveBeenCalled();
    expect(local.destroyed).toBe(false);
    expect(local.webContents.getURL()).toBe(localOrigin);
    expect(fixture.backendStop).not.toHaveBeenCalled();
    expect(fixture.quit).not.toHaveBeenCalled();
    fixture.events.emit("activate");
    expect(local.visible).toBe(true);
    expect(local.webContents.getURL()).toBe(localOrigin);
    expect(
      fixture.windows.filter(
        (value) => !value.destroyed && value.webContents.getURL() === remoteUrl,
      ),
    ).toHaveLength(0);
    expect(fixture.launchBackend).toHaveBeenCalledOnce();
  });

  it("disconnects a closed local instance and does not restore or reconnect it", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    launchOwnedBackend();
    await start();
    const local = primary();
    await invoke("cox:connections-show", local);
    await invoke("cox:connections-connect", manager(), {
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    local.close();
    await vi.waitFor(() => expect(local.destroyed).toBe(true));
    expect(fixture.backendStop).toHaveBeenCalledOnce();
    expect(fixture.backendConstructed).toBe(1);
    expect(remote.destroyed).toBe(false);
    expect(remote.webContents.getURL()).toBe(inspection.origin);
    expect(JSON.parse(fixture.files.get(connectionsFile)!).active).toEqual({ kind: "local" });
    expect(fixture.quit).not.toHaveBeenCalled();
    const connections = manager();
    connections.close();
    fixture.events.emit("activate");
    expect(fixture.focused).toBe(remote);
    expect(remote.visible).toBe(true);
    expect(connections.destroyed).toBe(true);
    expect(fixture.windows.filter((value) => !value.destroyed)).toEqual([remote]);
    expect(fixture.launchBackend).toHaveBeenCalledOnce();
    expect(
      fixture.windows.filter(
        (value) => !value.destroyed && value.webContents.getURL() === localOrigin,
      ),
    ).toHaveLength(0);
    expect(remote.destroyed).toBe(false);
  });

  it("starts a new local backend when a closed instance is opened again", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    launchOwnedBackend();
    await start();
    const local = primary();
    local.close();
    await vi.waitFor(() => expect(local.destroyed).toBe(true));
    expect(fixture.backendStop).toHaveBeenCalledOnce();
    fixture.events.emit("activate");
    await vi.waitFor(() => expect(manager().visible).toBe(true));
    expect(fixture.launchBackend).toHaveBeenCalledOnce();
    await invoke("cox:connections-local", manager());
    expect(fixture.backendConstructed).toBe(2);
    expect(fixture.launchBackend).toHaveBeenCalledTimes(2);
    expect(primary()).not.toBe(local);
    expect(primary().webContents.getURL()).toBe(localOrigin);
    expect(JSON.parse(fixture.files.get(connectionsFile)!).active).toEqual({ kind: "local" });
  });

  it("leaves a window open when closing it would interrupt work and the user cancels", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    launchOwnedBackend();
    await start();
    const local = primary();
    fixture.shellFetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ threads: [{ status: "running", pendingBackgroundTasks: [] }] }),
      text: async () => "",
    });
    fixture.messageBox.mockResolvedValueOnce({ response: 0 });
    local.close();
    await vi.waitFor(() => expect(fixture.messageBox).toHaveBeenCalled());
    expect(local.destroyed).toBe(false);
    expect(local.visible).toBe(true);
    expect(local.webContents.getURL()).toBe(localOrigin);
    expect(fixture.backendStop).not.toHaveBeenCalled();
    expect(fixture.quit).not.toHaveBeenCalled();
    fixture.messageBox.mockResolvedValueOnce({ response: 1 });
    local.close();
    await vi.waitFor(() => expect(local.destroyed).toBe(true));
    expect(fixture.backendStop).toHaveBeenCalledOnce();
    expect(fixture.quit).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(manager().visible).toBe(true));
    expect(
      fixture.windows.filter(
        (value) => !value.destroyed && value.webContents.getURL() === localOrigin,
      ),
    ).toHaveLength(0);
  });

  it("keeps the app on macOS after the last instance window closes without restoring it", async () => {
    Object.defineProperty(process, "platform", { value: "darwin" });
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    launchOwnedBackend();
    await start();
    const local = primary();
    local.close();
    await vi.waitFor(() => expect(local.destroyed).toBe(true));
    expect(fixture.backendStop).toHaveBeenCalledOnce();
    expect(fixture.quit).not.toHaveBeenCalled();
    expect(fixture.windows.filter((value) => !value.destroyed)).toHaveLength(0);
    fixture.events.emit("activate");
    await vi.waitFor(() => expect(manager().visible).toBe(true));
    expect(fixture.launchBackend).toHaveBeenCalledOnce();
    expect(fixture.backendConstructed).toBe(1);
  });

  it("names each instance window and keeps the renderer from renaming it to Cox", async () => {
    fixture.locale = "zh-CN";
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    expect(local.setTitle).toHaveBeenCalledWith("本地 — Cox");
    const event = { preventDefault: vi.fn() };
    local.webContents.emit("page-title-updated", event, "Cox");
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(local.setTitle).toHaveBeenLastCalledWith("本地 — Cox");
    local.webContents.emit("page-title-updated", { preventDefault: vi.fn() }, "账单 · Cox");
    expect(local.setTitle).toHaveBeenLastCalledWith("本地 — 账单");
    await invoke("cox:connections-show", local);
    await invoke("cox:connections-connect", manager(), {
      name: "Office",
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    expect(remote.setTitle).toHaveBeenCalledWith("Office — Cox");
    remote.webContents.emit("page-title-updated", { preventDefault: vi.fn() }, "Cox");
    expect(remote.setTitle).toHaveBeenLastCalledWith("Office — Cox");
    await invoke("cox:settings-open", remote, "/settings/general");
    expect(pages("settings")[0]?.setTitle).toHaveBeenCalledWith("Office — 设置");
    expect(local.setTitle).not.toHaveBeenCalledWith("Cox");
    expect(remote.webContents.getTitle()).toBe("");
  });

  it("groups Windows taskbar windows by instance and relaunches the requested one", async () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    fixture.files.set(backendMetadataFile, JSON.stringify({ coxVersion: "0.1.60" }));
    await start();
    const local = primary();
    expect(local.setAppDetails).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: "dev.cox.desktop.instance.local",
        relaunchDisplayName: "Local",
        relaunchCommand: expect.stringContaining("--cox-instance=local"),
      }),
    );
    expect(local.setOverlayIcon).toHaveBeenCalled();
    await invoke("cox:connections-show", local);
    await invoke("cox:connections-connect", manager(), {
      name: "Office",
      origin: inspection.origin,
      openInNewWindow: true,
    });
    const remote = satellites()[0]!;
    const remoteId = JSON.parse(fixture.files.get(connectionsFile)!).profiles[0].id as string;
    expect(remote.setAppDetails).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: "dev.cox.desktop.instance." + remoteId,
        relaunchDisplayName: "Office",
      }),
    );
    expect(local.setAppDetails.mock.calls[0]?.[0].appId).not.toBe(
      remote.setAppDetails.mock.calls[0]?.[0].appId,
    );
    remote.hide();
    fixture.events.emit("second-instance", {}, ["Cox.exe", "--cox-instance=" + remoteId]);
    expect(remote.visible).toBe(true);
    expect(fixture.focused).toBe(remote);
    expect(local.webContents.getURL()).toBe(localOrigin);
  });
});
