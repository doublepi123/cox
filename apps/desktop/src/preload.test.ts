import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { stripTypeScriptTypes } from "node:module";
import { describe, expect, it, vi } from "vite-plus/test";

const source = stripTypeScriptTypes(
  readFileSync(new URL("./preload.cts", import.meta.url), "utf8"),
);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function loadBridge(args: string[], globals: Record<string, unknown> = {}, protocol = "https:") {
  const exposed = new Map<string, Record<string, unknown>>();
  const invoke = vi.fn(async () => undefined);
  const removeListener = vi.fn();
  const listeners = new Map<string, (...args: unknown[]) => void>();
  runInNewContext(source, {
    require: () => ({
      contextBridge: {
        exposeInMainWorld: (name: string, bridge: Record<string, unknown>) =>
          exposed.set(name, bridge),
      },
      ipcRenderer: {
        invoke,
        on: (name: string, handler: (...args: unknown[]) => void) => listeners.set(name, handler),
        send: vi.fn(),
        removeListener,
      },
      webUtils: { getPathForFile: (file: File) => "/local/" + file.name },
    }),
    process: { platform: "darwin", argv: args },
    window: { location: { protocol } },
    ...globals,
  });
  return { bridge: exposed.get("coxDesktop")!, exposed, invoke, listeners, removeListener };
}

describe("desktop preload connection roles", () => {
  it("exposes file copy and storage flush only to local windows", async () => {
    const local = loadBridge([]);
    const remote = loadBridge(["--cox-remote=true"]);
    for (const name of ["copyFile", "flushLocalStorage"]) {
      expect(remote.bridge[name]).toBeUndefined();
    }
    const { copyFile, flushLocalStorage } = local.bridge;
    if (typeof copyFile !== "function" || typeof flushLocalStorage !== "function")
      throw new Error("Missing desktop bridge methods");
    await copyFile("asset");
    await flushLocalStorage();
    expect(local.invoke.mock.calls).toEqual([
      ["cox:copy-file", "asset"],
      ["cox:flush-local-storage"],
    ]);
  });

  it("tracks migration time and releases the clock when the backend starts", () => {
    const status = { textContent: "" };
    const hint = { textContent: "" };
    const elapsed = { textContent: "" };
    const bar = { style: { width: "" }, classList: { toggle: vi.fn() } };
    const meter = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
    const elements: Record<string, unknown> = {
      "cox-startup": {
        dataset: {
          migration: "Step {current}/{total}",
          starting: "Starting",
          delay: "Large history",
        },
      },
      "cox-startup-status": status,
      "cox-startup-size": hint,
      "cox-startup-speed": elapsed,
      "cox-startup-progress": meter,
      "cox-startup-bar": bar,
    };
    let now = 0;
    const setInterval = vi.fn((_tick: () => void) => 7);
    const clearInterval = vi.fn();
    const { listeners } = loadBridge(
      [],
      {
        performance: { now: () => now },
        window: { location: { protocol: "data:" }, setInterval, clearInterval },
        document: { getElementById: (id: string) => elements[id], addEventListener: vi.fn() },
      },
      "data:",
    );
    const update = listeners.get("cox:database-migration-progress")!;
    update({}, { current: 2, total: 4 });
    expect(status.textContent).toBe("Step 2/4");
    expect(bar.style.width).toBe("25%");
    expect(hint.textContent).toBe("");
    now = 65000;
    setInterval.mock.calls[0]![0]();
    expect(hint.textContent).toBe("Large history");
    expect(elapsed.textContent).toBe("1:05");
    update({}, { current: 3, total: 4, long: true });
    expect(elapsed.textContent).toBe("");
    expect(hint.textContent).toBe("Large history");
    update({}, null);
    expect(clearInterval).toHaveBeenLastCalledWith(7);
    expect(status.textContent).toBe("Starting");
    expect(hint.textContent).toBe("");
    expect(meter.removeAttribute).toHaveBeenCalledWith("aria-valuenow");
  });

  it("shows the archive size, speed and progress correctly during Windows startup", () => {
    const status = { textContent: "" };
    const size = { textContent: "" };
    const speed = { textContent: "" };
    const bar = { style: { width: "" }, classList: { toggle: vi.fn() } };
    const progressbar = { setAttribute: vi.fn(), removeAttribute: vi.fn() };
    const elements: Record<string, unknown> = {
      "cox-startup": {
        dataset: {
          downloading: "正在下载 Cox…",
          verifying: "正在校验下载文件…",
          remaining: "预计还需 {seconds} 秒",
        },
      },
      "cox-startup-status": status,
      "cox-startup-progress": progressbar,
      "cox-startup-bar": bar,
      "cox-startup-size": size,
      "cox-startup-speed": speed,
    };
    const { listeners } = loadBridge(
      [],
      {
        process: { platform: "win32", argv: [] },
        document: { getElementById: (id: string) => elements[id], addEventListener: vi.fn() },
      },
      "data:",
    );
    const update = listeners.get("cox:startup-progress")!;
    const progress = {
      phase: "downloading",
      transferredBytes: 16 * 1024 * 1024,
      totalBytes: 128 * 1024 * 1024,
      bytesPerSecond: 2.5 * 1024 * 1024,
      remainingSeconds: 45,
    };
    update(undefined, { status: "installing", progress });
    expect(status.textContent).toBe("正在下载 Cox…");
    expect(size.textContent).toBe("16.0 MB / 128.0 MB · 12%");
    expect(speed.textContent).toBe("2.5 MB/s · 预计还需 45 秒");
    expect(progressbar.setAttribute).toHaveBeenCalledWith("aria-valuenow", "12");
    expect(bar.style.width).toBe("12%");

    update(undefined, {
      status: "installing",
      progress: {
        ...progress,
        transferredBytes: 256,
        totalBytes: null,
        bytesPerSecond: null,
        remainingSeconds: null,
      },
    });
    expect(size.textContent).toBe("256 B");
    expect(speed.textContent).toBe("");
    expect(progressbar.removeAttribute).toHaveBeenCalledWith("aria-valuenow");

    update(undefined, { status: "installing", progress: { ...progress, phase: "verifying" } });
    expect(status.textContent).toBe("正在校验下载文件…");
    expect(size.textContent).toBe("");
    expect(speed.textContent).toBe("");
  });

  it("gives remote satellites split-window roles without local update privileges", async () => {
    const { bridge, exposed, invoke } = loadBridge([
      "--cox-window-kind=main",
      "--cox-remote=true",
      "--cox-satellite=true",
    ]);
    expect(bridge.windowKind).toBe("main");
    expect(bridge.openSettings).toBeTypeOf("function");
    for (const name of [
      "checkUpdates",
      "applyUpdates",
      "getBackendUpdate",
      "applyBackendUpdate",
      "getClientUpdate",
      "applyClientUpdate",
    ])
      expect(bridge[name]).toBeUndefined();
    expect(exposed.has("coxConnections")).toBe(false);
    await (bridge.openSettings as (path: string) => Promise<void>)("/settings/general");
    expect(invoke).toHaveBeenCalledWith("cox:settings-open", "/settings/general");
    await (bridge.openUsage as (path: string) => Promise<void>)("/usage");
    expect(invoke).toHaveBeenCalledWith("cox:usage-open", "/usage");
  });

  it.each(["settings", "usage"])("keeps remote %s windows restricted", (kind) => {
    const { bridge } = loadBridge(["--cox-window-kind=" + kind, "--cox-remote=true"]);
    expect(bridge.windowKind).toBe(kind);
    expect(bridge.openMain).toBeTypeOf("function");
    expect(bridge.openUsage).toBeTypeOf("function");
    expect(bridge.checkUpdates).toBeUndefined();
    expect(bridge.applyBackendUpdate).toBeUndefined();
  });

  it("exposes the native menu language to local windows", () => {
    const args = ["--cox-window-kind=main", "--cox-system-language=zh-CN"];
    const { bridge } = loadBridge(args);
    expect(bridge.getSystemLanguage).toBeTypeOf("function");
    expect((bridge.getSystemLanguage as () => string)()).toBe("zh-CN");
    expect(loadBridge([...args, "--cox-remote=true"]).bridge.getSystemLanguage).toBeUndefined();
  });

  it("retains separate settings roles and update methods for the local primary", () => {
    const { bridge } = loadBridge(["--cox-window-kind=main"]);
    expect(bridge.windowKind).toBe("main");
    expect(bridge.checkUpdates).toBeTypeOf("function");
    expect(bridge.getPathForFile).toBeTypeOf("function");
    expect(loadBridge(["--cox-window-kind=settings"]).bridge.windowKind).toBe("settings");
  });

  it("exposes local file paths to local windows and withholds them from remote windows", () => {
    const local = loadBridge(["--cox-window-kind=main"]).bridge;
    if (typeof local.getPathForFile !== "function")
      throw new Error("Local file path bridge is missing.");
    expect(local.getPathForFile(new File([], "reports"))).toBe("/local/reports");
    expect(
      loadBridge(["--cox-window-kind=main", "--cox-remote=true"]).bridge.getPathForFile,
    ).toBeUndefined();
  });

  it("saves each checkbox change immediately without connecting or disabling the page", async () => {
    class Input {
      checked = true;
      addEventListener = vi.fn();
    }
    const choice = new Input();
    const ready = vi.fn();
    const querySelectorAll = vi.fn();
    const { invoke } = loadBridge(
      ["--cox-window-kind=main", "--cox-remote=true"],
      {
        HTMLInputElement: Input,
        document: {
          getElementById: (id: string) => (id === "cox-connection-new-window" ? choice : undefined),
          addEventListener: ready,
          querySelectorAll,
        },
      },
      "data:",
    );
    expect(invoke).not.toHaveBeenCalled();
    const onReady = ready.mock.calls.find(([name]) => name === "DOMContentLoaded")?.[1];
    expect(onReady).toBeTypeOf("function");
    onReady();
    const onChange = choice.addEventListener.mock.calls.find(([name]) => name === "change")?.[1];
    expect(onChange).toBeTypeOf("function");
    choice.checked = false;
    await onChange();
    choice.checked = true;
    await onChange();
    expect(invoke.mock.calls).toEqual([
      ["cox:connections-new-window", false],
      ["cox:connections-new-window", true],
    ]);
    expect(querySelectorAll).not.toHaveBeenCalled();
  });

  it("shows preference persistence failures without an unhandled rejection", async () => {
    class Input {
      checked = false;
      addEventListener = vi.fn();
    }
    const choice = new Input();
    const error = { hidden: true, textContent: "" };
    const ready = vi.fn();
    const { invoke } = loadBridge(
      ["--cox-window-kind=main", "--cox-remote=true"],
      {
        HTMLInputElement: Input,
        document: {
          getElementById: (id: string) =>
            id === "cox-connection-new-window"
              ? choice
              : id === "cox-connection-error"
                ? error
                : undefined,
          addEventListener: ready,
        },
      },
      "data:",
    );
    const onReady = ready.mock.calls.find(([name]) => name === "DOMContentLoaded")?.[1];
    onReady();
    invoke.mockRejectedValueOnce("Could not save connection preference");
    const onChange = choice.addEventListener.mock.calls.find(([name]) => name === "change")?.[1];
    onChange();
    await Promise.resolve();
    expect(error).toEqual({ hidden: false, textContent: "Could not save connection preference" });
  });

  it("restores the saved window choice after persistence fails and connects with it", async () => {
    class Input {
      checked: boolean;
      value = "";
      addEventListener = vi.fn();
      constructor(checked: boolean) {
        this.checked = checked;
      }
    }
    const choice = new Input(true);
    const name = new Input(false);
    name.value = "Studio";
    const origin = new Input(false);
    origin.value = "https://cox.example.com";
    const form = { addEventListener: vi.fn() };
    const error = { hidden: true, textContent: "" };
    const ready = vi.fn();
    const elements: Record<string, unknown> = {
      "cox-connection-new-window": choice,
      "cox-connection-name": name,
      "cox-connection-origin": origin,
      "cox-connection-form": form,
      "cox-connection-error": error,
    };
    const { invoke } = loadBridge(
      ["--cox-window-kind=main", "--cox-remote=true"],
      {
        HTMLInputElement: Input,
        document: {
          getElementById: (id: string) => elements[id],
          addEventListener: ready,
          querySelectorAll: vi.fn(() => []),
        },
      },
      "data:",
    );
    const onReady = ready.mock.calls.find(([event]) => event === "DOMContentLoaded")?.[1];
    onReady();
    const onChange = choice.addEventListener.mock.calls.find(([event]) => event === "change")?.[1];
    invoke.mockRejectedValueOnce("Could not save connection preference");
    choice.checked = false;
    onChange();
    await Promise.resolve();
    await Promise.resolve();
    expect(choice.checked).toBe(true);
    expect(error).toEqual({ hidden: false, textContent: "Could not save connection preference" });
    const onSubmit = form.addEventListener.mock.calls.find(([event]) => event === "submit")?.[1];
    onSubmit({ preventDefault: vi.fn() });
    expect(invoke).toHaveBeenLastCalledWith("cox:connections-connect", {
      name: "Studio",
      origin: "https://cox.example.com",
      openInNewWindow: true,
    });
  });

  it("does not restore a stale rejection over a later saved toggle", async () => {
    class Input {
      checked = true;
      addEventListener = vi.fn();
    }
    const choice = new Input();
    const error = { hidden: true, textContent: "" };
    const ready = vi.fn();
    const { invoke } = loadBridge(
      ["--cox-window-kind=main", "--cox-remote=true"],
      {
        HTMLInputElement: Input,
        document: {
          getElementById: (id: string) =>
            id === "cox-connection-new-window"
              ? choice
              : id === "cox-connection-error"
                ? error
                : undefined,
          addEventListener: ready,
        },
      },
      "data:",
    );
    const onReady = ready.mock.calls.find(([event]) => event === "DOMContentLoaded")?.[1];
    onReady();
    const onChange = choice.addEventListener.mock.calls.find(([event]) => event === "change")?.[1];
    const first = deferred<undefined>();
    const second = deferred<undefined>();
    invoke.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    choice.checked = false;
    onChange();
    choice.checked = true;
    onChange();
    second.resolve(undefined);
    await Promise.resolve();
    await Promise.resolve();
    first.reject("Could not save connection preference");
    await Promise.resolve();
    await Promise.resolve();
    expect(choice.checked).toBe(true);
  });

  it("keeps the last successfully saved choice when an overlapping save fails", async () => {
    class Input {
      checked = true;
      addEventListener = vi.fn();
    }
    const choice = new Input();
    const error = { hidden: true, textContent: "" };
    const ready = vi.fn();
    const { invoke } = loadBridge(
      ["--cox-window-kind=main", "--cox-remote=true"],
      {
        HTMLInputElement: Input,
        document: {
          getElementById: (id: string) =>
            id === "cox-connection-new-window"
              ? choice
              : id === "cox-connection-error"
                ? error
                : undefined,
          addEventListener: ready,
        },
      },
      "data:",
    );
    const onReady = ready.mock.calls.find(([event]) => event === "DOMContentLoaded")?.[1];
    onReady();
    const onChange = choice.addEventListener.mock.calls.find(([event]) => event === "change")?.[1];
    const first = deferred<undefined>();
    const second = deferred<undefined>();
    invoke.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    choice.checked = false;
    onChange();
    choice.checked = true;
    onChange();
    first.resolve(undefined);
    await Promise.resolve();
    await Promise.resolve();
    expect(choice.checked).toBe(true);
    second.reject("Could not save connection preference");
    await Promise.resolve();
    await Promise.resolve();
    expect(choice.checked).toBe(false);
    expect(error).toEqual({ hidden: false, textContent: "Could not save connection preference" });
  });

  it("adopts a late successful save after the latest save fails", async () => {
    class Input {
      checked = true;
      addEventListener = vi.fn();
    }
    const choice = new Input();
    const error = { hidden: true, textContent: "" };
    const ready = vi.fn();
    const { invoke } = loadBridge(
      ["--cox-window-kind=main", "--cox-remote=true"],
      {
        HTMLInputElement: Input,
        document: {
          getElementById: (id: string) =>
            id === "cox-connection-new-window"
              ? choice
              : id === "cox-connection-error"
                ? error
                : undefined,
          addEventListener: ready,
        },
      },
      "data:",
    );
    const onReady = ready.mock.calls.find(([event]) => event === "DOMContentLoaded")?.[1];
    onReady();
    const onChange = choice.addEventListener.mock.calls.find(([event]) => event === "change")?.[1];
    const first = deferred<undefined>();
    const second = deferred<undefined>();
    invoke.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    choice.checked = false;
    onChange();
    choice.checked = true;
    onChange();
    second.reject("Could not save connection preference");
    await Promise.resolve();
    await Promise.resolve();
    expect(choice.checked).toBe(true);
    first.resolve(undefined);
    await Promise.resolve();
    await Promise.resolve();
    expect(choice.checked).toBe(false);
  });

  it("updates retained connection cards using text rather than HTML and preserves form state", () => {
    class Card {
      readonly dataset: Record<string, string> = {};
      readonly name = { textContent: "" };
      readonly origin = { textContent: "" };
      readonly version = { textContent: "" };
      readonly buttons = [
        { dataset: {}, disabled: false },
        { dataset: {}, disabled: false },
      ];
      querySelector(selector: string) {
        return selector === "strong" ? this.name : selector === "span" ? this.origin : this.version;
      }
      querySelectorAll() {
        return this.buttons;
      }
    }
    const card = new Card();
    class Template {
      content = { firstElementChild: { cloneNode: () => card } };
    }
    const template = new Template();
    const profiles = {
      children: [] as Card[],
      dataset: { activeProfileId: "profile-1", currentLabel: "Current" },
      append: vi.fn((value: Card) => profiles.children.push(value)),
    };
    const error = { hidden: false };
    const getElementById = vi.fn((id: string) => {
      if (id === "cox-connection-profiles") return profiles;
      if (id === "cox-connection-profile") return template;
      if (id === "cox-connection-error") return error;
    });
    const { listeners, bridge, exposed } = loadBridge(
      ["--cox-window-kind=main", "--cox-remote=true"],
      {
        HTMLElement: Card,
        HTMLTemplateElement: Template,
        document: { getElementById, addEventListener: vi.fn() },
      },
      "data:",
    );
    const update = listeners.get("cox:connection-saved")!;
    const profile = {
      id: "profile-1",
      name: "<img src=x onerror=alert(1)>",
      origin: "https://cox.example.com",
      serverVersion: "0.1.60",
    };
    update(undefined, profile);
    expect(card.name.textContent).toBe(profile.name);
    expect(card.origin.textContent).toBe(profile.origin);
    expect(card.version.textContent).toBe("Cox 0.1.60 · Current");
    expect(card.buttons.every((button) => Reflect.get(button.dataset, "id") === profile.id)).toBe(
      true,
    );
    expect(error.hidden).toBe(true);
    update(undefined, { ...profile, serverVersion: "0.1.61" });
    expect(profiles.append).toHaveBeenCalledTimes(1);
    expect(card.version.textContent).toBe("Cox 0.1.61 · Current");
    expect(getElementById).not.toHaveBeenCalledWith("cox-connection-new-window");
    expect(getElementById).not.toHaveBeenCalledWith("cox-connection-name");
    expect(getElementById).not.toHaveBeenCalledWith("cox-connection-origin");
    expect(bridge.checkUpdates).toBeUndefined();
    expect(exposed.has("coxConnections")).toBe(true);
  });

  it("requests Disconnect for the selected saved profile", async () => {
    const { exposed, invoke } = loadBridge(
      ["--cox-window-kind=main", "--cox-remote=true"],
      { document: { addEventListener: vi.fn() } },
      "data:",
    );
    const connections = exposed.get("coxConnections")!;
    await (connections.disconnect as (id: string) => Promise<void>)("profile-1");
    expect(invoke).toHaveBeenCalledWith("cox:connections-disconnect", "profile-1");
  });

  it("exposes computer panel methods only on local supported platforms", async () => {
    const local = loadBridge(["--cox-window-kind=main"]);
    expect(local.bridge.getComputerPanel).toBeTypeOf("function");
    expect(local.bridge.controlComputerPanel).toBeTypeOf("function");
    await (
      local.bridge.getComputerPanel as (threadId: string, preview: boolean) => Promise<unknown>
    )("thread-1", true);
    expect(local.invoke).toHaveBeenCalledWith("cox:computer-panel-get", "thread-1", true);
    await (
      local.bridge.controlComputerPanel as (
        threadId: string,
        action: { kind: "revoke"; pid: number; processStart: number },
      ) => Promise<void>
    )("thread-1", { kind: "revoke", pid: 42, processStart: 1000 });
    expect(local.invoke).toHaveBeenCalledWith("cox:computer-panel-control", "thread-1", {
      kind: "revoke",
      pid: 42,
      processStart: 1000,
    });
    const remote = loadBridge(["--cox-window-kind=main", "--cox-remote=true"]);
    expect(remote.bridge.getComputerPanel).toBeUndefined();
    expect(remote.bridge.controlComputerPanel).toBeUndefined();
    const unsupported = loadBridge(["--cox-window-kind=main"], {
      process: { platform: "linux", argv: ["--cox-window-kind=main"] },
    });
    expect(unsupported.bridge.getComputerPanel).toBeUndefined();
    expect(unsupported.bridge.controlComputerPanel).toBeUndefined();
  });

  it("subscribes and unsubscribes the computer overlay to updates", async () => {
    const { exposed, listeners, invoke, removeListener } = loadBridge([
      "--cox-computer-overlay=true",
    ]);
    expect(exposed.has("coxDesktop")).toBe(false);
    const overlay = exposed.get("coxComputerOverlay")!;
    const listener = vi.fn();
    const unsubscribe = (overlay.onUpdate as (cb: (state: unknown) => void) => () => void)(
      listener,
    );
    const handler = listeners.get("cox:computer-overlay-update")!;
    const state = { threadId: "thread-1", mode: "paused" };
    handler({}, state);
    expect(listener).toHaveBeenCalledWith(state);
    unsubscribe();
    expect(removeListener).toHaveBeenCalledWith("cox:computer-overlay-update", handler);
    await (overlay.action as (action: string) => Promise<void>)("pause");
    expect(invoke).toHaveBeenCalledWith("cox:computer-overlay-action", "pause");
    await (overlay.action as (action: string) => Promise<void>)("takeover");
    expect(invoke).toHaveBeenCalledWith("cox:computer-overlay-action", "takeover");
  });
});
