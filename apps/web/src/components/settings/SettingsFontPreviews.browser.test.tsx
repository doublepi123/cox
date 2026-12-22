import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { GhosttyTerminalSurface } from "~/terminal/ghostty/surface";
import { setLanguagePreference } from "../../i18n";
import { LANGUAGE_STORAGE_KEY, parseLanguagePreference } from "../../i18n/language";
import { PromptFontPreview, TerminalFontPreview } from "./SettingsFontPreviews";

it("scrolls Settings when wheeling over the initialized terminal preview", async () => {
  using create = vi.spyOn(GhosttyTerminalSurface, "create");
  await using screen = await render(
    <div data-testid="settings-scroll" className="h-96 w-160 overflow-y-auto">
      <div className="h-64" />
      <TerminalFontPreview family="monospace" size={13} />
      <button type="button">Next setting</button>
      <div className="h-160" />
    </div>,
  );
  await vi.waitFor(() => expect(create).toHaveBeenCalled());
  await Promise.all(create.mock.results.map((result) => result.value));
  const preview = screen.getByLabelText("Terminal font preview").element();
  const canvas = preview.querySelector("canvas");
  if (!canvas) throw new Error("Terminal preview canvas is missing");
  const viewport = screen.getByTestId("settings-scroll").element();

  viewport.scrollTop = 220;
  await userEvent.wheel(canvas, { delta: { y: -100 } });
  await vi.waitFor(() => expect(viewport.scrollTop).toBeLessThan(220));

  viewport.scrollTop = 220;
  await userEvent.wheel(canvas, { delta: { y: 100 } });
  await vi.waitFor(() => expect(viewport.scrollTop).toBeGreaterThan(220));

  await userEvent.click(canvas);
  await expect.element(screen.getByRole("textbox", { name: "Terminal input" })).toHaveFocus();
  await userEvent.keyboard("preview");
  await userEvent.tab();
  await expect.element(screen.getByRole("button", { name: "Next setting" })).toHaveFocus();
});

it("updates the prompt preview on language change without overwriting edits", async () => {
  const previous = parseLanguagePreference(localStorage.getItem(LANGUAGE_STORAGE_KEY));
  setLanguagePreference("en");
  using _language = { [Symbol.dispose]: () => setLanguagePreference(previous) };
  await using screen = await render(<PromptFontPreview />);
  const editor = screen.getByTestId("composer-editor");
  const text = () => editor.element().textContent;
  const english = /Use\s*frontend-design\s*to fix\s*surface\.test\.ts\s*and align the header\./;
  await expect.poll(text).toMatch(english);
  await act(() => setLanguagePreference("zh"));
  await expect
    .poll(text)
    .toMatch(/使用\s*frontend-design\s*修复\s*surface\.test\.ts\s*并对齐页头。/);
  await act(() => setLanguagePreference("en"));
  await expect.poll(text).toMatch(english);

  await userEvent.click(editor);
  await userEvent.keyboard("{End}");
  await userEvent.keyboard(" custom draft");
  await expect.poll(text).toContain("custom draft");
  const edited = text();
  await act(() => setLanguagePreference("zh"));
  expect(text()).toBe(edited);
  expect(text()).toMatch(english);
});
