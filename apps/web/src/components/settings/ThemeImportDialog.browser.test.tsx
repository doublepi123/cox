import "~/index.css";
import { AppRouteModal } from "../AppRouteModal";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ThemeLibrary } from "./ThemeSettings";
import { useThemeEditorStore } from "./themeEditorStore";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  getCustomThemes,
  installCustomTheme,
  invalidateCustomThemes,
  parseThemeFile,
  THEME_FILE_VERSION,
} from "../../themePalette";
import type { OpenVsxThemeExtension } from "../../openVsxThemes";
import { parseVsCodeThemeFile } from "../../vscodeThemeImport";
import { ThemeImportDialog } from "./ThemeImportDialog";

it.each([
  ["Dusk", "a".repeat(47), "a".repeat(47)],
  ["Dusk", "dark", "Dusk (1)"],
  ["a".repeat(47), "a".repeat(47), "a".repeat(44) + " (1)"],
  ["a".repeat(46), "a".repeat(46) + " ", "a".repeat(44) + " (1)"],
])("keeps a well-formed copy name for %s", async (label, filename, expected) => {
  const previous = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
  invalidateCustomThemes();
  using _themes = {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
      else localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
      invalidateCustomThemes();
    },
  };
  const original = installCustomTheme(parseThemeFile(theme(label)));
  const imported = JSON.stringify(theme(label, "#f97316"));
  await using _screen = await render(
    <ThemeImportDialog
      open
      onOpenChange={() => {}}
      onImported={() => true}
      onImportedMany={() => {}}
    />,
  );
  await userEvent.upload(
    document.querySelector<HTMLInputElement>('input[type="file"]')!,
    new File([imported], filename + "🌙.json", { type: "application/json" }),
  );
  await expect.element(page.getByRole("textbox", { name: "Theme JSON" })).toHaveValue(imported);
  await page.getByRole("button", { name: "Add theme", exact: true }).click();
  await page.getByRole("button", { name: "Keep both" }).click();
  expect(getCustomThemes().find(({ id }) => id !== original.id)?.label).toBe(expected);
});

it("clears a stale import error as soon as the JSON is edited", async () => {
  await using _screen = await render(
    <ThemeImportDialog
      open
      onOpenChange={() => {}}
      onImported={() => true}
      onImportedMany={() => {}}
    />,
  );
  const editor = page.getByRole("textbox", { name: "Theme JSON" });
  await editor.fill("{");
  await page.getByRole("button", { name: "Add theme", exact: true }).click();
  await expect.element(page.getByRole("alert")).toBeVisible();
  await editor.fill(JSON.stringify(theme("New Theme")));
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
});

it.each(["paste", "batch"])("imports a VS Code JSONC theme via %s", async (source) => {
  const previous = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
  invalidateCustomThemes();
  using _themes = {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
      else localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
      invalidateCustomThemes();
    },
  };
  await using _screen = await render(
    <ThemeImportDialog
      open
      onOpenChange={() => {}}
      onImported={() => true}
      onImportedMany={() => {}}
    />,
  );
  const jsonc = `{
    // An editor theme may contain comments and trailing commas.
    "name": "JSONC Night",
    "type": "dark",
    "colors": { "editor.background": "#002b36", },
  }`;
  if (source === "paste") {
    await page.getByRole("textbox", { name: "Theme JSON" }).fill(jsonc);
    await page.getByRole("button", { name: "Add theme", exact: true }).click();
  } else {
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, [
      new File([jsonc], "night.json", { type: "application/json" }),
      themeFile("Dawn"),
    ]);
  }
  await vi.waitFor(() => {
    expect(getCustomThemes().map((theme) => theme.label)).toEqual(
      source === "paste" ? ["JSONC Night"] : ["JSONC Night", "Dawn"],
    );
  });
});

const searchOpenVsxThemes = vi.hoisted(() => vi.fn());

vi.mock("../../openVsxThemes", () => ({
  searchOpenVsxThemes,
  importOpenVsxThemeExtension: vi.fn(),
}));

const extension: OpenVsxThemeExtension = {
  id: "acme.nightfall",
  collectionId: "acme.nightfall",
  name: "Nightfall",
  publisher: "acme",
  description: "A dark theme",
  downloadCount: 10,
  iconUrl: null,
  sourceUrl: null,
  manifestUrl: "https://example.test/manifest",
  sha256Url: "https://example.test/sha256",
  vsixUrl: "https://example.test/vsix",
  version: "1.0.0",
  license: "MIT",
};

describe("ThemeImportDialog", () => {
  it.each([
    ["en", 1, "acme · 1 download"],
    ["zh", 10, "acme · 10 次下载"],
  ] as const)("localizes download counts in %s", async (locale, downloadCount, line) => {
    searchOpenVsxThemes.mockReset().mockResolvedValue([{ ...extension, downloadCount }]);
    setLanguagePreference(locale);
    try {
      await using _screen = await render(
        <ThemeImportDialog
          open
          onOpenChange={() => {}}
          onImported={() => true}
          onImportedMany={() => {}}
        />,
      );
      await userEvent.fill(page.getByRole("searchbox"), "night");
      await expect.element(page.getByText(line, { exact: true })).toBeVisible();
    } finally {
      setLanguagePreference("system");
    }
  });

  it("reformats the count when the app language changes", async () => {
    searchOpenVsxThemes.mockReset().mockResolvedValue([{ ...extension, downloadCount: 1_200_000 }]);
    setLanguagePreference("en");
    using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
    await using _screen = await render(
      <ThemeImportDialog
        open
        onOpenChange={() => {}}
        onImported={() => true}
        onImportedMany={() => {}}
      />,
    );
    await userEvent.fill(page.getByRole("searchbox"), "night");
    await expect.element(page.getByText("acme · 1.2M downloads", { exact: true })).toBeVisible();
    setLanguagePreference("zh");
    await expect.element(page.getByText("acme · 120万 次下载", { exact: true })).toBeVisible();
  });

  // StrictMode replays ref attach/detach on mount, which must not end the session.
  it("searches Open VSX under StrictMode", async () => {
    searchOpenVsxThemes.mockReset();
    searchOpenVsxThemes.mockResolvedValue([extension]);
    await using _screen = await render(
      <StrictMode>
        <ThemeImportDialog
          open
          onOpenChange={() => {}}
          onImported={() => true}
          onImportedMany={() => {}}
        />
      </StrictMode>,
    );

    await userEvent.type(page.getByLabelText("Search Open VSX themes"), "night");

    await expect.element(page.getByRole("heading", { name: "Nightfall" })).toBeVisible();
    expect(searchOpenVsxThemes).toHaveBeenCalledWith(
      "night",
      expect.objectContaining({ sortBy: "downloadCount" }),
    );
  });

  it("clears the search on Escape before closing the dialog", async () => {
    searchOpenVsxThemes.mockReset();
    searchOpenVsxThemes.mockResolvedValue([]);
    const onOpenChange = vi.fn();
    await using _screen = await render(
      <ThemeImportDialog
        open
        onOpenChange={onOpenChange}
        onImported={() => true}
        onImportedMany={() => {}}
      />,
    );
    const search = page.getByRole("searchbox", { name: "Search Open VSX themes" });
    await expect.element(search).toHaveAttribute("type", "text");
    await userEvent.fill(search, "nord");
    await userEvent.keyboard("{Escape}");
    await expect.element(search).toHaveValue("");
    search.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        key: "Escape",
        repeat: true,
      }),
    );
    expect(onOpenChange).not.toHaveBeenCalled();

    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

const theme = (name: string, accent = "#3b82f6") => ({
  version: THEME_FILE_VERSION,
  name,
  appearance: "dark",
  colors: { accent },
});

it("keeps a numbered copy when the theme name expands in its ID", async () => {
  const previous = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
  invalidateCustomThemes();
  using _themes = {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
      else localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
      invalidateCustomThemes();
    },
  };
  const name = "İstanbul İncisi İzmir İskenderun İnegöl İpsala";
  const original = installCustomTheme(parseThemeFile(theme(name)));
  const updated = theme(name, "#f97316");
  await using _screen = await render(
    <ThemeImportDialog
      open
      onOpenChange={() => {}}
      onImported={() => true}
      onImportedMany={() => {}}
    />,
  );

  await userEvent.fill(page.getByRole("textbox", { name: "Theme JSON" }), JSON.stringify(updated));
  await page.getByRole("button", { name: "Add theme", exact: true }).click();
  await expect.element(page.getByText("Already installed")).toBeVisible();
  await page.getByRole("button", { name: "Keep both" }).click();

  const themes = getCustomThemes();
  expect(themes).toHaveLength(2);
  expect(themes.find(({ id }) => id === original.id)).toEqual(original);
  expect(themes.find(({ id }) => id !== original.id)).toMatchObject({
    label: "İstanbul İncisi İzmir İskenderun İnegöl İ (1)",
    colors: parseThemeFile(updated).colors,
  });
});

const themeFile = (name: string, accent?: string) =>
  new File([JSON.stringify(theme(name, accent))], `${name}.json`, { type: "application/json" });

function vsCodeThemeFile(
  fileName: string,
  name: string,
  type: "light" | "dark",
  background: string,
) {
  return new File(
    [JSON.stringify({ name, type, colors: { "editor.background": background }, tokenColors: [] })],
    fileName,
    { type: "application/json" },
  );
}

const githubBatch = [
  vsCodeThemeFile("github-dark.json", "GitHub Dark", "dark", "#0d1117"),
  vsCodeThemeFile("github-light.json", "GitHub Light", "light", "#ffffff"),
  vsCodeThemeFile("github.json", "GitHub", "dark", "#111827"),
];

describe("ThemeImportDialog batch imports", () => {
  it.each([false, true])(
    "numbers a paired theme that collides within the batch (installed: %s)",
    async (alreadyInstalled) => {
      const previous = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
      localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
      invalidateCustomThemes();
      using _themes = {
        [Symbol.dispose]() {
          if (previous === null) localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
          else localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
          invalidateCustomThemes();
        },
      };
      if (alreadyInstalled) {
        installCustomTheme(
          parseVsCodeThemeFile({ name: "GitHub", colors: { "editor.background": "#222222" } }),
        );
      }
      const onOpenChange = vi.fn();
      await using _screen = await render(
        <ThemeImportDialog
          open
          onOpenChange={onOpenChange}
          onImported={() => true}
          onImportedMany={() => {}}
        />,
      );
      await userEvent.upload(
        document.querySelector<HTMLInputElement>('input[type="file"]')!,
        githubBatch,
      );

      if (alreadyInstalled) {
        await expect.element(page.getByText("Already installed")).toBeVisible();
      } else {
        await vi.waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      }
      expect(getCustomThemes().map((theme) => [theme.id, theme.label])).toEqual([
        ["github", "GitHub"],
        ["github-2", "GitHub 2"],
      ]);
      if (!alreadyInstalled) expect(getCustomThemes()[0]!.variants?.dark).toBeDefined();
    },
  );
});

it.each(["Update existing", "Keep both"])(
  "keeps batch failures visible after %s",
  async (choice) => {
    using _themes = {
      [Symbol.dispose]() {
        window.localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
        invalidateCustomThemes();
      },
    };
    installCustomTheme(parseThemeFile(theme("Dusk")));
    const onOpenChange = vi.fn();
    await using _screen = await render(
      <ThemeImportDialog
        open
        onOpenChange={onOpenChange}
        onImported={() => true}
        onImportedMany={() => {}}
      />,
    );
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    await userEvent.upload(input, [
      themeFile("Dawn"),
      themeFile("Dusk", "#f97316"),
      new File(["{"], "broken.json", { type: "application/json" }),
    ]);

    await expect.element(page.getByText("Already installed")).toBeVisible();
    await expect.element(page.getByText(/^broken\.json:/)).toBeVisible();
    expect(getCustomThemes().map((theme) => theme.label)).toContain("Dawn");
    await page.getByRole("button", { name: choice }).click();
    invalidateCustomThemes();
    const label = choice === "Update existing" ? "Dusk" : "Dusk (1)";
    expect(getCustomThemes().find((theme) => theme.label === label)?.colors).toEqual(
      parseThemeFile(theme("Dusk", "#f97316")).colors,
    );
    await expect.element(page.getByText(/^broken\.json:/)).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  },
);

it.each(["failed read", "batch install"])(
  "keeps the oversized replacement warning after a superseded %s",
  async (earlierImport) => {
    const previous = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
    localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
    invalidateCustomThemes();
    using _themes = {
      [Symbol.dispose]() {
        if (previous === null) localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
        else localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
        invalidateCustomThemes();
      },
    };
    await using _screen = await render(
      <ThemeImportDialog
        open
        onOpenChange={() => {}}
        onImported={() => true}
        onImportedMany={() => {}}
      />,
    );
    let resolveRead!: (text: string) => void;
    let rejectRead!: (cause: Error) => void;
    const earlierRead = new Promise<string>((resolve, reject) => {
      resolveRead = resolve;
      rejectRead = reject;
    });
    let signalReadStarted!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      signalReadStarted = resolve;
    });
    const earlierFile = Object.assign(themeFile("Dusk"), {
      text() {
        signalReadStarted();
        return earlierRead;
      },
    });
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const files = new DataTransfer();
    if (earlierImport === "batch install") files.items.add(themeFile("Dawn"));
    files.items.add(earlierFile);
    await act(async () => {
      input.files = files.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await readStarted;
    });
    await expect.element(page.getByRole("button", { name: "Reading…" })).toBeDisabled();
    await userEvent.upload(
      input,
      new File([" ".repeat(256 * 1024 + 1)], earlierFile.name, { type: "application/json" }),
    );
    const warning = page.getByText(/^That file is/);
    await expect.element(warning).toBeVisible();

    await act(async () => {
      if (earlierImport === "batch install") {
        resolveRead(JSON.stringify(theme("Dusk")));
      } else {
        rejectRead(new Error("Could not read Dusk"));
      }
      await earlierRead.catch(() => {});
    });

    expect(getCustomThemes().map((theme) => theme.label)).toEqual([]);
    await expect.element(warning).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Choose files" })).toBeEnabled();
  },
);

it("names an oversized file in a batch import in the UI language", async () => {
  const previous = localStorage.getItem(CUSTOM_THEMES_STORAGE_KEY);
  localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
  invalidateCustomThemes();
  using _themes = {
    [Symbol.dispose]() {
      if (previous === null) localStorage.removeItem(CUSTOM_THEMES_STORAGE_KEY);
      else localStorage.setItem(CUSTOM_THEMES_STORAGE_KEY, previous);
      invalidateCustomThemes();
    },
  };
  setLanguagePreference("zh");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  await using _screen = await render(
    <ThemeImportDialog
      open
      onOpenChange={() => {}}
      onImported={() => true}
      onImportedMany={() => {}}
    />,
  );
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await userEvent.upload(input, [
    themeFile("Dawn"),
    new File(["x".repeat(1_048_100)], "huge.json", { type: "application/json" }),
  ]);

  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "huge.json: 该文件大小为 1024 KB。主题文件通常仅为几 KB，因此未读取此文件（限制为 256 KB）。",
    );
});

it("closes an open theme variant radial picker on Escape before closing Settings", async () => {
  const collection = { id: "acme.cat", label: "Catppuccin" };
  const customThemes = [
    {
      ...parseThemeFile({
        version: THEME_FILE_VERSION,
        name: "Catppuccin Latte",
        appearance: "light",
        colors: { accent: "#3b82f6" },
      }),
      collection,
    },
    { ...parseThemeFile(theme("Catppuccin Mocha")), collection },
    { ...parseThemeFile(theme("Catppuccin Frappe", "#f97316")), collection },
  ];
  const renderSettings = (key: string) => (
    <SharedTooltipProvider>
      <AppRouteModal key={key} label="Settings">
        <ThemeLibrary
          appearanceMode="dark"
          customThemes={customThemes}
          initialAppearance="dark"
          isImportOpen={false}
          onImportOpenChange={() => {}}
          refreshTheme={() => {}}
          setAppearanceMode={() => true}
          setTheme={() => true}
          setThemeHalf={() => true}
          theme="dark"
          themeHalves={null}
        />
      </AppRouteModal>
    </SharedTooltipProvider>
  );

  await using screen = await render(renderSettings("multi"), { router: "/settings/appearance" });
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings).toHaveFocus();
  await page.getByRole("button", { name: "Themes", exact: true }).click();

  const darkPicker = page.getByRole("button", {
    name: "Choose dark variant, 2 options, currently Mocha",
  });
  const mochaOption = page.getByRole("button", { name: "Use Mocha for dark mode" });
  (darkPicker.element() as HTMLElement).focus();
  await expect.element(mochaOption).toHaveStyle({ opacity: "1", pointerEvents: "auto" });

  await userEvent.keyboard("{Escape}");
  await expect.element(mochaOption).toHaveStyle({ opacity: "0", pointerEvents: "none" });
  await expect.element(darkPicker).toHaveFocus();
  await expect.element(settings).toHaveAttribute("data-open");

  await userEvent.tab();
  await expect.element(mochaOption).toHaveFocus();
  await expect.element(mochaOption).toHaveStyle({ opacity: "1", pointerEvents: "auto" });

  await userEvent.keyboard("{Escape}");
  await expect.element(mochaOption).toHaveStyle({ opacity: "0", pointerEvents: "none" });
  await expect.element(darkPicker).toHaveFocus();
  await expect.element(settings).toHaveAttribute("data-open");

  (settings.element() as HTMLElement).focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(settings).not.toBeInTheDocument();

  await screen.rerender(renderSettings("single"));
  await expect.element(settings).toHaveFocus();
  await page.getByRole("button", { name: "Themes", exact: true }).click();

  const lightVariant = page.getByRole("button", { name: "Use light variant, currently Latte" });
  (lightVariant.element() as HTMLElement).focus();
  const key = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  lightVariant.element().dispatchEvent(key);
  if (settings.query() !== null) {
    (settings.element() as HTMLElement).focus();
    await userEvent.keyboard("{Escape}");
  }
  await expect.element(settings).not.toBeInTheDocument();
});

it("seeds duplicated theme names in the current UI language", async () => {
  const customThemes = [parseThemeFile(theme("Dawn"))];
  setLanguagePreference("zh");
  using _language = { [Symbol.dispose]: () => setLanguagePreference("system") };
  using _editor = { [Symbol.dispose]: () => useThemeEditorStore.getState().closeThemeEditor() };
  await using _screen = await render(
    <SharedTooltipProvider>
      <AppRouteModal label="Settings">
        <ThemeLibrary
          appearanceMode="dark"
          customThemes={customThemes}
          initialAppearance="dark"
          isImportOpen={false}
          onImportOpenChange={() => {}}
          refreshTheme={() => {}}
          setAppearanceMode={() => true}
          setTheme={() => true}
          setThemeHalf={() => true}
          theme="dark"
          themeHalves={null}
        />
      </AppRouteModal>
    </SharedTooltipProvider>,
    { router: "/settings/appearance" },
  );

  await page.getByRole("button", { name: "主题", exact: true }).click();
  const duplicateButton = page.getByRole("button", { name: "复制 Dawn" });
  (duplicateButton.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");

  expect(useThemeEditorStore.getState().session?.seedName).toBe("Dawn 副本");
});

it("leaves quotes in JSONC comments unstyled", async () => {
  await using screen = await render(
    <ThemeImportDialog
      open
      onOpenChange={() => {}}
      onImported={() => true}
      onImportedMany={() => {}}
    />,
  );
  const json = '{\n// Tuned for 16" MacBook\n"name": "Night", /* "night" */ "colors": {}\n}';
  await page.getByRole("textbox", { name: "Theme JSON" }).fill(json);
  expect(
    Array.from(
      screen.container.ownerDocument.querySelectorAll("pre code span"),
      (token) => token.textContent,
    ),
  ).toEqual(['"name"', '"Night"', '"colors"']);
});
