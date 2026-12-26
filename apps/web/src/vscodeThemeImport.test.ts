import { describe, expect, it } from "vite-plus/test";

import {
  getThemeColorsForMode,
  parseThemeFile,
  serializeThemeFile,
  themeColorToHex,
  THEME_FILE_VERSION,
  toCanonicalThemeColor,
} from "./themePalette";
import {
  isVsCodeThemeFile,
  numberedThemeName,
  pairVsCodeThemes,
  parseVsCodeThemeFile,
  resolveThemeLabelCollisions,
} from "./vscodeThemeImport";

function asHex(value: string): string {
  const hex = themeColorToHex(value);
  if (!hex) throw new Error(`Expected a theme color, received ${value}`);
  return hex;
}

function contrastRatio(first: string, second: string): number {
  const toChannels = (value: string) => {
    const hex = asHex(value).slice(1);
    return [0, 1, 2].map(
      (channel) => Number.parseInt(hex.slice(channel * 2, channel * 2 + 2), 16) / 255,
    );
  };
  const luminance = (value: string) =>
    toChannels(value)
      .map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
      .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index]!, 0);
  const lighter = Math.max(luminance(first), luminance(second));
  const darker = Math.min(luminance(first), luminance(second));
  return (lighter + 0.05) / (darker + 0.05);
}

function oklchParts(value: string): { chroma: number; hue: number } {
  const [, chroma, hue] = /^oklch\(\S+ (\S+) (\S+)\)$/.exec(value)!;
  return { chroma: Number(chroma), hue: Number(hue) };
}

const VSCODE_DARK = {
  name: "pierre-dark-soft",
  type: "dark",
  colors: {
    "editor.background": "#171717",
    "editor.foreground": "#d4d4d4",
    foreground: "#d4d4d4",
    "sideBar.background": "#101010",
    "sideBar.foreground": "#8a8a8a",
    "sideBar.border": "#1d1d1d",
    focusBorder: "#69b1ff",
    "button.background": "#69b1ff",
    "button.foreground": "#171717",
    "input.border": "#2c2c2c",
    "input.placeholderForeground": "#525252",
    "terminal.background": "#101010",
    "terminal.foreground": "#8a8a8a",
    "list.hoverBackground": "#1f3e5e59",
    "list.activeSelectionBackground": "#1f3e5e99",
  },
  tokenColors: [],
};

describe("VS Code theme import", () => {
  it("recognises workbench themes and rejects our own files", () => {
    expect(isVsCodeThemeFile(VSCODE_DARK)).toBe(true);
    expect(isVsCodeThemeFile({ type: "dark", tokenColors: [] })).toBe(true);
    expect(
      isVsCodeThemeFile({
        version: THEME_FILE_VERSION,
        name: "Aurora",
        appearance: "light",
        colors: { canvas: "#ffffff" },
      }),
    ).toBe(false);
    expect(isVsCodeThemeFile("nope")).toBe(false);
  });

  it("carries the editor surfaces and accent across", () => {
    const theme = parseVsCodeThemeFile(VSCODE_DARK);
    expect(theme.label).toBe("Pierre Dark Soft");
    expect(theme.appearance).toBe("dark");
    expect(asHex(theme.colors.canvas)).toBe("#171717");
    expect(asHex(theme.colors.text)).toBe("#d4d4d4");
    expect(asHex(theme.colors.accent)).toBe("#69b1ff");
    expect(asHex(theme.colors.sidebar)).toBe("#101010");
    expect(asHex(theme.colors.terminalBackground)).toBe("#101010");
  });

  it("keeps a fallback placeholder dimmer than entered text", () => {
    const theme = parseVsCodeThemeFile({
      name: "Dark placeholder fallback",
      type: "dark",
      colors: {
        "editor.background": "#1e1e2e",
        "editor.foreground": "#cdd6f4",
        "input.placeholderForeground": "#cdd6f473",
      },
    });

    expect(
      contrastRatio(theme.colors.placeholder, theme.colors.surfaceRaised),
    ).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(theme.colors.placeholder, theme.colors.canvas)).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrastRatio(theme.colors.placeholder, theme.colors.canvas)).toBeLessThan(
      contrastRatio(theme.colors.text, theme.colors.canvas),
    );
  });

  it("moves reserved VS Code names to a non-reserved id", () => {
    const darkPlus = parseVsCodeThemeFile({
      name: "Dark+",
      type: "dark",
      colors: { "editor.background": "#1e1e1e" },
    });
    expect(darkPlus.label).toBe("Dark+");
    expect(darkPlus.id).not.toBe("dark");
    expect(darkPlus.id).toBe("dark-vscode");
  });

  it("keeps Dark+ and Light+ as separate themes instead of pairing them as +", () => {
    const themes = pairVsCodeThemes([
      parseVsCodeThemeFile({
        name: "Light+",
        type: "light",
        colors: { "editor.background": "#ffffff" },
      }),
      parseVsCodeThemeFile({
        name: "Dark+",
        type: "dark",
        colors: { "editor.background": "#1e1e1e" },
      }),
    ]);
    expect(themes.map((theme) => [theme.id, theme.label])).toEqual([
      ["light-vscode", "Light+"],
      ["dark-vscode", "Dark+"],
    ]);
  });

  it("prefers a visible input background over a transparent border", () => {
    const catppuccin = parseVsCodeThemeFile({
      name: "Catppuccin Mocha",
      type: "dark",
      colors: {
        "editor.background": "#1e1e2e",
        "input.border": "#00000000",
        "input.background": "#313244",
      },
    });
    expect(asHex(catppuccin.colors.input)).toBe("#313244");
  });

  it("keeps unchecked inputs distinct from the checked action color", () => {
    const gruvbox = parseVsCodeThemeFile({
      name: "Gruvbox Light Soft",
      type: "light",
      colors: {
        "editor.background": "#f2e5bc",
        "button.background": "#45858880",
        "input.background": "#45858880",
        "input.border": "#928374",
      },
    });
    expect(
      contrastRatio(gruvbox.colors.input, gruvbox.colors.messageAction),
    ).toBeGreaterThanOrEqual(1.1);
  });

  it("skips a transparent focus border for a visible accent key", () => {
    const vitesse = parseVsCodeThemeFile({
      name: "Vitesse Dark",
      type: "dark",
      colors: {
        "editor.background": "#121212",
        focusBorder: "#00000000",
        "button.background": "#4d9375",
      },
    });
    expect(asHex(vitesse.colors.accent)).toBe("#4d9375");
    expect(asHex(vitesse.colors.focus)).toBe("#4d9375");
    expect(contrastRatio(vitesse.colors.focus, vitesse.colors.canvas)).toBeGreaterThanOrEqual(1.1);
  });

  it("keeps focus visible against an explicit raised surface", () => {
    const theme = parseVsCodeThemeFile({
      name: "Raised focus",
      type: "dark",
      colors: {
        "editor.background": "#000000",
        focusBorder: "#111111",
        "editorWidget.background": "#111111",
        "button.background": "#4d9375",
      },
    });
    expect(contrastRatio(theme.colors.focus, theme.colors.surfaceRaised)).toBeGreaterThanOrEqual(
      1.1,
    );
    expect(asHex(theme.colors.focus)).toBe("#4d9375");
  });

  it("skips a transparent button background for the action color", () => {
    const theme = parseVsCodeThemeFile({
      name: "Transparent button",
      type: "dark",
      colors: {
        "editor.background": "#121212",
        focusBorder: "#4d9375",
        "button.background": "#00000000",
      },
    });
    expect(asHex(theme.colors.messageAction)).toBe("#4d9375");
  });
  it("composites find backgrounds onto the canvas and foregrounds onto their match", () => {
    const { colors } = parseVsCodeThemeFile({
      type: "dark",
      colors: {
        "editor.background": "#202020",
        "editor.findMatchBackground": "#33669980",
        "editor.findMatchForeground": "#ffffffcc",
        "editor.findMatchHighlightBackground": "#ffcc0040",
        "editor.findMatchHighlightForeground": "#ffffff",
      },
    });

    expect(asHex(colors.searchMatchActiveBackground)).toBe("#2a435d");
    expect(asHex(colors.searchMatchActiveForeground)).toBe("#d4d9df");
    expect(asHex(colors.searchMatchBackground)).toBe("#584b18");
    expect(asHex(colors.searchMatchForeground)).toBe("#ffffff");
  });

  it.each(["light", "dark"])(
    "keeps missing or invalid find colours readable in %s themes",
    (type) => {
      const base = {
        "editor.background": type === "dark" ? "#101010" : "#fafafa",
      };
      const missing = parseVsCodeThemeFile({ type, colors: base }).colors;
      const invalid = parseVsCodeThemeFile({
        type,
        colors: {
          ...base,
          "editor.findMatchBackground": "not-a-colour",
          "editor.findMatchForeground": 42,
          "editor.findMatchHighlightBackground": null,
          "editor.findMatchHighlightForeground": "invalid",
        },
      }).colors;
      const unreadable = parseVsCodeThemeFile({
        type,
        colors: {
          ...base,
          "editor.findMatchBackground": "#ffffcc",
          "editor.findMatchForeground": "#ffffff",
          "editor.findMatchHighlightBackground": "#101020",
          "editor.findMatchHighlightForeground": "#111111",
        },
      }).colors;

      for (const colors of [missing, invalid, unreadable]) {
        expect(
          contrastRatio(colors.searchMatchForeground, colors.searchMatchBackground),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(colors.searchMatchActiveForeground, colors.searchMatchActiveBackground),
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(invalid.searchMatchBackground).toBe(missing.searchMatchBackground);
      expect(invalid.searchMatchActiveBackground).toBe(missing.searchMatchActiveBackground);
      expect(missing.searchMatchBackground).not.toBe(missing.searchMatchActiveBackground);
      expect(missing.searchMatchBackground).not.toBe(missing.canvas);
      expect(missing.searchMatchActiveBackground).not.toBe(missing.canvas);
    },
  );

  it("fills every role the file omits with a readable derived value", () => {
    const theme = parseVsCodeThemeFile(VSCODE_DARK);
    const colors = getThemeColorsForMode(theme, "dark")!;
    for (const value of Object.values(colors)) {
      expect(value).toMatch(/^oklch\(/);
    }
    expect(contrastRatio(colors.text, colors.canvas)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(colors.sidebarForeground, colors.sidebar)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(colors.messageActionForeground, colors.messageAction),
    ).toBeGreaterThanOrEqual(4.5);
    expect(asHex(colors.messageActionHover)).not.toBe(asHex(colors.messageAction));
    expect(
      contrastRatio(colors.messageActionForeground, colors.messageActionHover),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("replaces a button hover color the button label is unreadable on", () => {
    const { colors } = parseVsCodeThemeFile({
      name: "Light",
      type: "light",
      colors: {
        "editor.background": "#ffffff",
        "button.background": "#007acc",
        "button.foreground": "#ffffff",
        "button.hoverBackground": "#b8b5df",
      },
    });
    expect(asHex(colors.messageActionHover)).toBe("#006bb4");
  });

  it("falls back to the editor background when the type is missing or odd", () => {
    const untyped = parseVsCodeThemeFile({
      name: "Untyped",
      colors: { "editor.background": "#fdfdfd", "editor.foreground": "#202020" },
    });
    expect(untyped.appearance).toBe("light");
    const hc = parseVsCodeThemeFile({
      name: "High contrast",
      type: "hc-light",
      colors: { "editor.background": "#ffffff" },
    });
    expect(hc.appearance).toBe("light");
  });

  it.each([
    ["dark", "#282828"],
    ["light", "#ffffff"],
  ] as const)(
    "keeps a dim status color's hue on a %s canvas instead of replacing it",
    (type, canvas) => {
      const theme = parseVsCodeThemeFile({
        name: "Gruvbox",
        type,
        colors: {
          "editor.background": canvas,
          "editorError.foreground": "#fb4934",
          "editorWarning.foreground": "#b57614",
        },
      });
      for (const [role, source] of [
        ["error", "#fb4934"],
        ["warning", "#b57614"],
      ] as const) {
        const imported = oklchParts(theme.colors[role]);
        expect(contrastRatio(theme.colors[role], theme.colors.canvas)).toBeGreaterThanOrEqual(4.5);
        expect(imported.chroma).toBeGreaterThan(0.1);
        // 8-bit sRGB can only approximate the source hue at the new lightness.
        expect(
          Math.abs(imported.hue - oklchParts(toCanonicalThemeColor(source)!).hue),
        ).toBeLessThan(2);
      }
    },
  );

  it("keeps the derived status color when the file hides its own", () => {
    const theme = parseVsCodeThemeFile({
      name: "Hidden squiggles",
      type: "dark",
      colors: { "editor.background": "#101010", "editorError.foreground": "#ff000000" },
    });
    expect(oklchParts(theme.colors.error).chroma).toBeGreaterThan(0.1);
  });

  it("stays readable when the file replaces a surface but not its foreground", () => {
    const theme = parseVsCodeThemeFile({
      name: "Split",
      type: "dark",
      colors: {
        "editor.background": "#101010",
        "editor.foreground": "#f5f5f5",
        "sideBar.background": "#fafafa",
        "terminal.background": "#fbfbfb",
      },
    });
    expect(asHex(theme.colors.sidebar)).toBe("#fafafa");
    expect(
      contrastRatio(theme.colors.sidebarForeground, theme.colors.sidebar),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(theme.colors.terminalForeground, theme.colors.terminalBackground),
    ).toBeGreaterThanOrEqual(4.5);
  });

  it("reads wide-gamut color() notation", () => {
    const theme = parseVsCodeThemeFile({
      name: "Vibrant",
      type: "dark",
      colors: {
        "editor.background": "color(display-p3 0.039216 0.039216 0.039216)",
        "editor.foreground": "color(display-p3 0.980392 0.980392 0.980392)",
        focusBorder: "color(display-p3 0.308664 0.645271 1.000000)",
        "editor.selectionBackground": "color(display-p3 0.308664 0.645271 1.000000 / 0.300000)",
      },
    });
    expect(asHex(theme.colors.canvas)).toMatch(/^#0[89ab]/);
    expect(asHex(theme.colors.text)).toMatch(/^#f[a-f0-9]/);
    const accent = asHex(theme.colors.accent);
    const [red, green, blue] = [1, 3, 5].map((index) =>
      Number.parseInt(accent.slice(index, index + 2), 16),
    ) as [number, number, number];
    expect(blue).toBeGreaterThan(200);
    expect(blue).toBeGreaterThan(red);
    expect(green).toBeGreaterThan(red);
  });

  it("keeps the theme's syntax colors with TextMate precedence", () => {
    const theme = parseVsCodeThemeFile({
      type: "dark",
      colors: { "editor.background": "#101820", "editor.foreground": "#aabbcc" },
      tokenColors: [
        { scope: "keyword", settings: { foreground: "#ff00ff" } },
        { scope: "keyword.control", settings: { foreground: "#ff0000" } },
        { scope: ["string", "source.ts comment"], settings: { foreground: "#00ff00" } },
        { scope: "comment", settings: { foreground: "#ffff0080", fontStyle: "italic bold" } },
        { scope: "markup.heading", settings: { fontStyle: "bold" } },
        { scope: "variable", settings: { fontStyle: "italic bold" } },
        { scope: "variable.parameter", settings: { fontStyle: "" } },
        { scope: "markup.inserted.diff", settings: { foreground: "#a6e3a1" } },
        { scope: "markup.deleted", settings: { foreground: "#f38ba8" } },
      ],
    });
    expect(theme.syntax?.dark).toMatchObject({
      keyword: { color: "#ff0000" },
      operator: { color: "#ff00ff" },
      string: { color: "#00ff00" },
      comment: { color: "#888c10", font_style: "italic", font_weight: 700 },
      "diff.plus": { color: "#a6e3a1" },
      "diff.minus": { color: "#f38ba8" },
      foreground: { color: "#aabbcc" },
    });
    expect(theme.syntax?.dark?.title).toEqual({ font_weight: 700 });
    expect(theme.syntax?.dark?.variable).toEqual({ font_style: "italic", font_weight: 700 });
    expect(theme.syntax?.dark?.["variable.parameter"]).toEqual({
      font_style: "normal",
      font_weight: 400,
    });
    expect(parseThemeFile(JSON.parse(serializeThemeFile(theme))).syntax).toEqual(theme.syntax);
  });

  it("pairs light and dark files from one family into dual-mode themes", () => {
    const make = (name: string, type: "light" | "dark") =>
      parseVsCodeThemeFile({
        name,
        type,
        colors: {
          "editor.background": type === "dark" ? "#101014" : "#fdfdfd",
          "editor.foreground": type === "dark" ? "#e6e6e6" : "#1f1f1f",
          focusBorder: "#69b1ff",
        },
      });
    const themes = pairVsCodeThemes([
      make("github-dark", "dark"),
      make("github-light", "light"),
      make("github-dark-colorblind", "dark"),
      make("github-light-colorblind", "light"),
      make("github-dark-dimmed", "dark"),
    ]);

    const labels = themes.map((theme) => theme.label);
    expect(labels).toEqual(["Github", "Github Colorblind", "Github Dark Dimmed"]);
    const github = themes[0]!;
    expect(github.appearance).toBe("light");
    expect(getThemeColorsForMode(github, "dark")).not.toBeNull();
    expect(asHex(getThemeColorsForMode(github, "dark")!.canvas)).toBe("#101014");
    expect(asHex(github.colors.canvas)).toBe("#fdfdfd");
    expect(getThemeColorsForMode(themes[2]!, "light")).toBeNull();
  });

  it("does not guess when a family is ambiguous", () => {
    const make = (name: string, type: "light" | "dark") =>
      parseVsCodeThemeFile({
        name,
        type,
        colors: { "editor.background": type === "dark" ? "#101014" : "#fdfdfd" },
      });
    const themes = pairVsCodeThemes([
      make("solar-dark", "dark"),
      make("solar-dark-soft", "dark"),
      make("solar-light", "light"),
    ]);
    expect(themes.map((theme) => theme.label).sort()).toEqual(["Solar", "Solar Dark Soft"]);
  });

  it("cleans leftover delimiters and separators when pairing themes", () => {
    const make = (name: string, type: "light" | "dark") =>
      parseVsCodeThemeFile({
        name,
        type,
        colors: {
          "editor.background": type === "dark" ? "#101014" : "#fdfdfd",
          "editor.foreground": type === "dark" ? "#e6e6e6" : "#1f1f1f",
        },
      });
    const pairLabels = (lightName: string, darkName: string) =>
      pairVsCodeThemes([make(lightName, "light"), make(darkName, "dark")]).map(
        (theme) => theme.label,
      );

    expect(pairLabels("Solarized (Light)", "Solarized (Dark)")).toEqual(["Solarized"]);
    expect(pairLabels("One - Light", "One - Dark")).toEqual(["One"]);
    expect(pairLabels("GitHub (Light Default)", "GitHub (Dark Default)")).toEqual([
      "GitHub (Default)",
    ]);
    expect(pairLabels("Catppuccin (Light)", "Catppuccin Dark")).toEqual(["Catppuccin"]);
    expect(pairLabels("Gruvbox-Material Light", "Gruvbox-Material Dark")).toEqual([
      "Gruvbox-Material",
    ]);
    expect(pairLabels("(Light)", "(Dark)")).toEqual(["(Light)", "(Dark)"]);
    expect(pairLabels("- Custom", "- Custom")).toEqual(["- Custom", "- Custom"]);
  });

  it("pairs non-Latin and cross-case names and keeps unpaired variants in import order", () => {
    const make = (name: string, type: "light" | "dark") =>
      parseVsCodeThemeFile({
        name,
        type,
        colors: {
          "editor.background": type === "dark" ? "#101014" : "#fdfdfd",
          "editor.foreground": type === "dark" ? "#e6e6e6" : "#1f1f1f",
        },
      });
    const labels = (themes: Parameters<typeof pairVsCodeThemes>[0]) =>
      pairVsCodeThemes(themes).map((theme) => theme.label);

    const paired = pairVsCodeThemes([
      make("Other", "dark"),
      make("桜-dark", "dark"),
      make("Москва Light", "light"),
      make("桜-light", "light"),
      make("москва Dark", "dark"),
    ]);
    expect(paired.map((theme) => theme.label)).toEqual(["Other", "桜", "Москва"]);
    expect(new Set(paired.map((theme) => theme.id)).size).toBe(3);
    for (const theme of paired.slice(1)) {
      expect(getThemeColorsForMode(theme, "light")).not.toBeNull();
      expect(getThemeColorsForMode(theme, "dark")).not.toBeNull();
    }

    expect(labels([make("*** Light", "light"), make("*** Dark", "dark")])).toEqual([
      "*** Light",
      "*** Dark",
    ]);

    expect(
      labels([
        make("Light SOLAR", "light"),
        make("Solar Light", "light"),
        make("Solar Dark", "dark"),
      ]),
    ).toEqual(["Light SOLAR", "Solar"]);
    expect(
      labels([make("海 Dark", "dark"), make("Other", "light"), make("Dark 海", "dark")]),
    ).toEqual(["海 Dark", "Other", "Dark 海"]);
  });

  it("tells same-named variants apart by their file names", () => {
    // Both Dracula theme files declare the same internal name.
    const dracula = (bg: string) =>
      parseVsCodeThemeFile({
        name: "Dracula",
        type: "dark",
        colors: { "editor.background": bg, "editor.foreground": "#f8f8f2" },
      });
    const themes = resolveThemeLabelCollisions([
      { theme: dracula("#282a36"), sourceName: "dracula.json" },
      { theme: dracula("#22232e"), sourceName: "dracula-soft.json" },
    ]);
    expect(themes.map((theme) => theme.label)).toEqual(["Dracula", "Dracula Soft"]);
    expect(themes.map((theme) => theme.id)).toEqual(["dracula", "dracula-soft"]);
    const numbered = resolveThemeLabelCollisions([
      { theme: dracula("#282a36") },
      { theme: dracula("#22232e") },
    ]);
    expect(numbered.map((theme) => theme.label)).toEqual(["Dracula", "Dracula 2"]);
  });

  const darkVsCodeTheme = (name: string, background: string) =>
    parseVsCodeThemeFile({
      name,
      type: "dark",
      colors: { "editor.background": background, "editor.foreground": "#cdd6f4" },
    });

  it("keeps both digits of a suffix when a one-digit suffix just fits", () => {
    const name = "GitHub Dark High Contrast Deuteranopia Preview";
    const backgrounds = [
      "#1e1e2e",
      "#25203b",
      "#152a26",
      "#181825",
      "#11111b",
      "#232136",
      "#101014",
      "#24273a",
      "#282a36",
      "#22232e",
    ];
    const themes = resolveThemeLabelCollisions(
      backgrounds.map((background) => ({ theme: darkVsCodeTheme(name, background) })),
    );
    expect(themes.map((theme) => theme.label)).toEqual([
      name,
      ...Array.from({ length: 8 }, (_, index) => `${name} ${index + 2}`),
      "GitHub Dark High Contrast Deuteranopia Previe 10",
    ]);
    expect(new Set(themes.map((theme) => theme.id)).size).toBe(backgrounds.length);
  });

  it.each([
    {
      name: "Catppuccin Mocha High Contrast Accessible v2 🌙",
      numberedBase: "Catppuccin Mocha High Contrast Accessible v2",
    },
    {
      name: "İstanbul İncisi İzmir İskenderun İnegöl İpsala",
      numberedBase: "İstanbul İncisi İzmir İskenderun İnegöl İ",
    },
  ])("keeps all numbered variants of $name", ({ name, numberedBase }) => {
    const themes = resolveThemeLabelCollisions(
      ["#1e1e2e", "#25203b", "#152a26"].map((background) => ({
        theme: darkVsCodeTheme(name, background),
      })),
    );
    expect(themes.map((theme) => theme.label)).toEqual([
      name,
      `${numberedBase} 2`,
      `${numberedBase} 3`,
    ]);
    expect(new Set(themes.map((theme) => theme.id)).size).toBe(3);
  });

  it("does not take the ID of a later theme already named with that number", () => {
    const name = "Catppuccin Mocha High Contrast Accessible Themes";
    const numberedBase = "Catppuccin Mocha High Contrast Accessible Them";
    const duplicates = ["#1e1e2e", "#25203b"].map((background) => ({
      theme: darkVsCodeTheme(name, background),
    }));
    const peer = { theme: darkVsCodeTheme(`${numberedBase} 2`, "#152a26") };
    const themes = resolveThemeLabelCollisions([...duplicates, peer]);
    expect(themes.map(({ label }) => label)).toEqual([
      name,
      `${numberedBase} 3`,
      `${numberedBase} 2`,
    ]);
    expect(themes.find(({ id }) => id === peer.theme.id)?.colors.canvas).toBe(
      peer.theme.colors.canvas,
    );
  });

  it("makes the appended number reach the ID when the name already contains that number", () => {
    const name = "İzmir İzmit İznik İğdır İdil İspir İncir 2 Ö";
    const themes = resolveThemeLabelCollisions(
      ["#1e1e2e", "#25203b"].map((canvas) => ({
        theme: parseThemeFile({
          version: THEME_FILE_VERSION,
          id: "izmir-nightfall",
          name,
          appearance: "dark",
          colors: { canvas },
        }),
      })),
    );
    expect(themes.map(({ label, id }) => [label, id])).toEqual([
      [name, "izmir-nightfall"],
      [
        "İzmir İzmit İznik İğdır İdil İspir İncir 2",
        "i-zmir-i-zmit-i-znik-i-d-r-i-dil-i-spir-i-ncir-2",
      ],
    ]);
  });

  it.each([
    { label: "surrogate pair", input: `${"a".repeat(47)}🌙`, expected: "a".repeat(47) },
    { label: "flag emoji", input: `${"a".repeat(46)}🇺🇸`, expected: "a".repeat(46) },
    {
      label: "ZWJ sequence",
      input: `${"a".repeat(45)}👨\u200D👩\u200D👧`,
      expected: "a".repeat(45),
    },
    {
      label: "oversized cluster",
      input: `e${"\u0301".repeat(50)}`,
      expected: "VS Code theme",
      renamed: "Dracula 2",
    },
  ])(
    "does not split a $label when truncating a 48-character theme name",
    ({ input, expected, renamed }) => {
      const imported = darkVsCodeTheme(input, "#101010");
      const collided = resolveThemeLabelCollisions([
        { theme: darkVsCodeTheme("Dracula", "#282a36"), sourceName: "dracula.json" },
        { theme: darkVsCodeTheme("Dracula", "#22232e"), sourceName: `${input}.json` },
      ]);
      expect([imported.label, collided[1]?.label]).toEqual([expected, renamed ?? expected]);
    },
  );

  it("does not split a grapheme cluster when trimming for a numbered suffix", () => {
    const flagLabel = `${"a".repeat(44)}🇺🇸`;
    const collided = resolveThemeLabelCollisions([
      { theme: darkVsCodeTheme(flagLabel, "#282a36") },
      { theme: darkVsCodeTheme(flagLabel, "#22232e") },
    ]);
    expect(collided[1]?.label).toBe(`${"a".repeat(44)} 2`);
    expect(numberedThemeName(`${"a".repeat(42)}🇺🇸`, " (1)")).toBe(`${"a".repeat(42)} (1)`);
  });
});

describe("paired VS Code themes with reserved shared names", () => {
  it("pairs light and dark files whose shared name is reserved", () => {
    const make = (name: string, type: "light" | "dark") =>
      parseVsCodeThemeFile({
        name,
        type,
        colors: {
          "editor.background": type === "dark" ? "#101014" : "#fdfdfd",
          "editor.foreground": type === "dark" ? "#e6e6e6" : "#1f1f1f",
        },
      });
    const themes = pairVsCodeThemes([make("Ocean Light", "light"), make("Ocean Dark", "dark")]);

    expect(themes).toHaveLength(1);
    expect(themes[0]).toMatchObject({ id: "ocean-vscode", label: "Ocean", appearance: "light" });
    expect(getThemeColorsForMode(themes[0]!, "light")).not.toBeNull();
    expect(getThemeColorsForMode(themes[0]!, "dark")).not.toBeNull();
  });
});
