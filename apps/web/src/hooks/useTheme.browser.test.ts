import { describe, expect, it, vi } from "vite-plus/test";

const STORAGE_KEY = "cox:theme";
const APPEARANCE_MODE_KEY = "cox:theme-appearance-mode";

function storedThemeScope(theme: string) {
  localStorage.setItem(STORAGE_KEY, theme);
  localStorage.setItem(APPEARANCE_MODE_KEY, theme);
  return {
    [Symbol.dispose]() {
      vi.restoreAllMocks();
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(APPEARANCE_MODE_KEY);
      vi.resetModules();
    },
  };
}

it("restores the saved theme after a failed startup read", async () => {
  using _stored = storedThemeScope("dark");
  const getItem = Storage.prototype.getItem;
  let failures = 1;
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key) {
    if (key === STORAGE_KEY && failures > 0) {
      failures -= 1;
      throw new DOMException("Storage is busy", "SecurityError");
    }
    return getItem.call(this, key);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.resetModules();

  const { getThemeSnapshot } = await import("./useTheme");
  expect(getThemeSnapshot().theme).toBe("system");
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

  expect(getThemeSnapshot()).toMatchObject({ theme: "dark", resolvedTheme: "dark" });
  expect(document.documentElement.classList.contains("dark")).toBe(true);
});

class FakeMediaQueryList extends EventTarget {
  constructor(public matches: boolean) {
    super();
  }
  media = "(prefers-color-scheme: dark)";
  flip(matches: boolean) {
    this.matches = matches;
    this.dispatchEvent(new Event("change"));
  }
}

const realMatchMedia = window.matchMedia;

async function loadThemeModuleWithSystemDark(systemDark: boolean) {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
  const mq = new FakeMediaQueryList(systemDark);
  window.matchMedia = ((query: string) =>
    query === mq.media ? mq : realMatchMedia.call(window, query)) as typeof window.matchMedia;
  vi.resetModules();
  const moduleUrl = new URL(
    `./useTheme.ts?system-dark=${systemDark ? "1" : "0"}-${Math.random()}`,
    import.meta.url,
  ).href;
  const theme = (await import(/* @vite-ignore */ moduleUrl)) as typeof import("./useTheme");
  return {
    mq,
    theme,
    [Symbol.dispose]: () => {
      window.matchMedia = realMatchMedia;
      localStorage.clear();
      document.documentElement.classList.remove("dark");
    },
  };
}

describe("system appearance before the first subscriber", () => {
  it.each([
    { from: true, to: false, appearance: "light" },
    { from: false, to: true, appearance: "dark" },
  ] as const)(
    "a change before the first subscription is applied once it subscribes ($appearance)",
    async ({ from, to, appearance }) => {
      using system = await loadThemeModuleWithSystemDark(from);
      const { mq, theme } = system;
      expect(document.documentElement.classList.contains("dark")).toBe(from);

      mq.flip(to);
      const unsubscribe = theme.subscribeRenderedAppearance(() => {});

      expect(document.documentElement.classList.contains("dark")).toBe(to);
      expect(theme.getRenderedAppearance()).toBe(appearance);
      unsubscribe();
    },
  );

  it("tells a listener that read the appearance before subscribing about the change", async () => {
    using system = await loadThemeModuleWithSystemDark(true);
    const { mq, theme } = system;
    expect(theme.getRenderedAppearance()).toBe("dark");

    mq.flip(false);
    const seen = theme.getRenderedAppearance();
    const listener = vi.fn();
    const unsubscribe = theme.subscribeRenderedAppearance(listener);

    expect(seen).toBe("dark");
    expect(theme.getRenderedAppearance()).toBe("light");
    expect(listener).toHaveBeenCalled();
    unsubscribe();
  });
});
