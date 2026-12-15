import { expect, it, vi } from "vite-plus/test";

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
