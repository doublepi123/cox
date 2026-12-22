import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
import { useSyncExternalStore, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";
import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../../appearanceFonts";
import { getLocalStorageItem, removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { TypographySection } from "./TypographySettings";
import type * as FontPreviews from "./SettingsFontPreviews";

const state = vi.hoisted(() => ({
  searchTargetId: null as string | null,
  settings: null as UnifiedSettings | null,
  listeners: new Set<() => void>(),
}));

vi.mock(import("./useScopedSettings"), async (original) => ({
  ...(await original()),
  useScopedSettings: (() =>
    useSyncExternalStore(
      (listener) => {
        state.listeners.add(listener);
        return () => state.listeners.delete(listener);
      },
      () => state.settings ?? DEFAULT_UNIFIED_SETTINGS,
    )) as never,
  useUpdateScopedSettings: (() => (patch: Partial<UnifiedSettings>) => {
    state.settings = { ...(state.settings ?? DEFAULT_UNIFIED_SETTINGS), ...patch };
    for (const listener of state.listeners) listener();
  }) as never,
}));
type PreviewProps<Name extends keyof typeof FontPreviews> = ComponentProps<
  (typeof FontPreviews)[Name]
>;

// The previews mount Ghostty and Shiki, which this test does not exercise.
vi.mock(import("./SettingsFontPreviews"), () => ({
  CodeFontPreview: ({ family, size }: PreviewProps<"CodeFontPreview"> = {}) => (
    <div data-testid="code-font-preview" data-family={family} data-size={size} />
  ),
  PromptFontPreview: ({ family, size }: PreviewProps<"PromptFontPreview"> = {}) => (
    <div data-testid="prompt-font-preview" data-family={family} data-size={size} />
  ),
  TerminalFontPreview: ({ family, size }: PreviewProps<"TerminalFontPreview">) => (
    <div data-testid="terminal-font-preview" data-family={family} data-size={size} />
  ),
}));
vi.mock(import("./settingsLayout"), async (original) => ({
  ...(await original()),
  useSettingsSearchTargetId: () => state.searchTargetId,
}));

function setup(searchTargetId: string | null) {
  state.searchTargetId = searchTargetId;
  state.settings = DEFAULT_UNIFIED_SETTINGS;
  state.listeners.clear();
  removeLocalStorageItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY);
  return {
    [Symbol.dispose]: () => {
      state.settings = DEFAULT_UNIFIED_SETTINGS;
      state.listeners.clear();
      removeLocalStorageItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY);
    },
  };
}

describe("TypographySection", () => {
  it("persists the advanced flag the terminal reads when a deep link targets an advanced row", async () => {
    using _storage = setup("terminal-font");
    await using screen = await render(<TypographySection />);

    await expect.element(screen.getByRole("heading", { name: "Terminal font" })).toBeVisible();
    expect(getLocalStorageItem(TYPOGRAPHY_ADVANCED_STORAGE_KEY, Schema.Boolean)).toBe(true);
  });

  it("previews the live draft without saving it until commit", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    using _timers = fakeTimers();
    const input = screen.getByRole("textbox", { name: "Interface font family" });
    const preview = screen.getByTestId("prompt-font-preview");

    await expect.element(preview).toHaveAttribute("data-family", "");
    await expect
      .element(preview)
      .toHaveAttribute("data-size", String(DEFAULT_UNIFIED_SETTINGS.fontSizeInterface));
    await input.fill("Noto Sans");
    await expect.element(preview).toHaveAttribute("data-family", "Noto Sans");
    expect(state.settings?.fontFamilySans).toBe(DEFAULT_UNIFIED_SETTINGS.fontFamilySans);

    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    await act(() => input.element().dispatchEvent(escape));
    await expect.element(preview).toHaveAttribute("data-family", "");
  });

  it("previews the live monospace draft in code and terminal previews", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    using _timers = fakeTimers();
    const input = screen.getByRole("textbox", { name: "Monospace font family" });
    const codePreview = screen.getByTestId("code-font-preview");
    const terminalPreview = screen.getByTestId("terminal-font-preview");

    await input.fill("monospace");
    await expect.element(codePreview).toHaveAttribute("data-family", "monospace");
    await expect.element(terminalPreview).toHaveAttribute("data-family", "monospace");
    await expect
      .element(terminalPreview)
      .toHaveAttribute("data-size", String(DEFAULT_UNIFIED_SETTINGS.fontSizeCode));
    expect(state.settings?.fontFamilyCode).toBe(DEFAULT_UNIFIED_SETTINGS.fontFamilyCode);
  });

  it("keeps the typed font family when an IME Escape cancels a conversion", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    const input = screen.getByRole("textbox", { name: "Interface font family" });
    await input.fill("Noto ゴシック");

    for (const composition of [
      { key: "Escape", isComposing: true, keyCode: 27 },
      { key: "Escape", isComposing: false, keyCode: 229 },
    ]) {
      const event = new KeyboardEvent("keydown", {
        ...composition,
        bubbles: true,
        cancelable: true,
      });
      await act(() => input.element().dispatchEvent(event));
      await expect.element(input).toHaveValue("Noto ゴシック");
    }

    await userEvent.keyboard("{Escape}");
    await expect.element(input).toHaveValue(DEFAULT_UNIFIED_SETTINGS.fontFamilySans);
  });

  it("only intercepts Escape when discarding a draft", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    const input = screen.getByRole("textbox", { name: "Interface font family" });
    const dispatchEscape = async () => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      let propagated = false;
      const onDocumentKeyDown = (received: KeyboardEvent) => {
        if (received === event) propagated = true;
      };
      document.addEventListener("keydown", onDocumentKeyDown);
      try {
        await act(() => input.element().dispatchEvent(event));
      } finally {
        document.removeEventListener("keydown", onDocumentKeyDown);
      }
      return { defaultPrevented: event.defaultPrevented, propagated };
    };

    await expect.element(input).toHaveValue(DEFAULT_UNIFIED_SETTINGS.fontFamilySans);
    expect(await dispatchEscape()).toEqual({ defaultPrevented: false, propagated: true });

    await input.fill("Noto Sans");
    expect(await dispatchEscape()).toEqual({ defaultPrevented: true, propagated: false });
    await expect.element(input).toHaveValue(DEFAULT_UNIFIED_SETTINGS.fontFamilySans);

    expect(await dispatchEscape()).toEqual({ defaultPrevented: false, propagated: true });
  });

  it("trims whitespace from font family input before saving", async () => {
    using _storage = setup(null);
    await using screen = await render(<TypographySection />);
    using _timers = fakeTimers();
    const input = screen.getByRole("textbox", { name: "Interface font family" });
    const resetButton = screen.getByRole("button", { name: "Reset interface font to default" });

    const initialSettings = state.settings;
    await input.fill("   ");
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveValue("");
    await expect.element(resetButton).not.toBeInTheDocument();
    expect(state.settings).toBe(initialSettings);

    await input.fill("  monospace  ");
    await userEvent.keyboard("{Enter}");
    await expect.element(input).toHaveValue("monospace");
    expect(state.settings?.fontFamilySans).toBe("monospace");

    // A debounced save of the trimmed value must not strip the space the user is typing.
    const savedSettings = state.settings;
    await userEvent.keyboard(" ");
    await act(() => vi.advanceTimersByTime(400));
    expect(state.settings).toBe(savedSettings);
    await expect.element(input).toHaveValue("monospace ");
    const escape = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    await act(() => input.element().dispatchEvent(escape));
    expect(escape.defaultPrevented).toBe(false);
    await userEvent.tab();
    await expect.element(input).toHaveValue("monospace");

    await input.fill("  NoSuchFont  ");
    await userEvent.tab();
    await expect.element(input).toHaveValue("  NoSuchFont  ");
    await expect.element(input).toHaveAttribute("aria-invalid", "true");
    expect(state.settings).toBe(savedSettings);
  });
});
