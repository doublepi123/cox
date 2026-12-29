import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function getTestWindow(): Window & typeof globalThis {
  const localStorage = createLocalStorageStub();
  const testWindow = Object.assign(new EventTarget(), {
    localStorage,
  }) as Window & typeof globalThis;
  vi.stubGlobal("window", testWindow);
  vi.stubGlobal("localStorage", localStorage);
  return testWindow;
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("clientPersistenceStorage", () => {
  it("merges a local edit with another window's latest saved settings", async () => {
    const testWindow = getTestWindow();
    const key = "cox:client-settings:v1";
    testWindow.localStorage.setItem(key, JSON.stringify(DEFAULT_CLIENT_SETTINGS));
    const { readBrowserClientSettings, writeBrowserClientSettings } =
      await import("./clientPersistenceStorage");
    readBrowserClientSettings();
    testWindow.localStorage.setItem(
      key,
      JSON.stringify({ ...DEFAULT_CLIENT_SETTINGS, wordWrap: false }),
    );
    await writeBrowserClientSettings({ ...DEFAULT_CLIENT_SETTINGS, timestampFormat: "12-hour" });
    expect(readBrowserClientSettings()).toMatchObject({
      wordWrap: false,
      timestampFormat: "12-hour",
    });
  });

  it("does not overwrite corrupt settings while merging a window's edit", async () => {
    const testWindow = getTestWindow();
    const key = "cox:client-settings:v1";
    testWindow.localStorage.setItem(key, JSON.stringify(DEFAULT_CLIENT_SETTINGS));
    const { readBrowserClientSettings, writeBrowserClientSettings } =
      await import("./clientPersistenceStorage");
    readBrowserClientSettings();
    testWindow.localStorage.setItem(key, "broken");
    await expect(
      writeBrowserClientSettings({ ...DEFAULT_CLIENT_SETTINGS, wordWrap: false }),
    ).rejects.toThrow();
    expect(testWindow.localStorage.getItem(key)).toBe("broken");
  });
  it("does not treat invalid JSON as absent", async () => {
    const testWindow = getTestWindow();
    const value = "not-json";
    testWindow.localStorage.setItem("cox:client-settings:v1", value);
    const { readBrowserClientSettings } = await import("./clientPersistenceStorage");

    expect(() => readBrowserClientSettings()).toThrow(
      expect.objectContaining({
        _tag: "LocalStorageOperationError",
        operation: "decode",
        storageKey: "cox:client-settings:v1",
      }),
    );
    expect(testWindow.localStorage.getItem("cox:client-settings:v1")).toBe(value);
  });

  it("keeps readable settings when one saved field cannot be decoded", async () => {
    const testWindow = getTestWindow();
    const value = JSON.stringify({
      ...DEFAULT_CLIENT_SETTINGS,
      wordWrap: "invalid",
      timestampFormat: "12-hour",
    });
    testWindow.localStorage.setItem("cox:client-settings:v1", value);
    const { readBrowserClientSettings } = await import("./clientPersistenceStorage");

    expect(readBrowserClientSettings()).toMatchObject({
      wordWrap: DEFAULT_CLIENT_SETTINGS.wordWrap,
      timestampFormat: "12-hour",
    });
    expect(testWindow.localStorage.getItem("cox:client-settings:v1")).toBe(value);
  });

  it("preserves saved settings across a transient read failure", async () => {
    const testWindow = getTestWindow();
    const settings = { ...DEFAULT_CLIENT_SETTINGS, timestampFormat: "12-hour" as const };
    testWindow.localStorage.setItem("cox:client-settings:v1", JSON.stringify(settings));
    const write = vi.spyOn(testWindow.localStorage, "setItem");
    const failure = new Error("storage unavailable");
    vi.spyOn(testWindow.localStorage, "getItem").mockImplementationOnce(() => {
      throw failure;
    });
    const { readBrowserClientSettings } = await import("./clientPersistenceStorage");

    expect(() => readBrowserClientSettings()).toThrow(
      expect.objectContaining({
        _tag: "LocalStorageOperationError",
        operation: "read",
        storageKey: "cox:client-settings:v1",
        cause: failure,
      }),
    );
    expect(readBrowserClientSettings()).toEqual(settings);
    expect(write).not.toHaveBeenCalled();
  });
});
