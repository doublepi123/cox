import { getFiletypeFromFileName } from "@pierre/diffs";
import { describe, expect, it, vi } from "vite-plus/test";

import { subscribeToThemeSyntax } from "../themePalette";
import { getSyntaxHighlighterPromise } from "./syntaxHighlighting";
import { DIFF_THEME_NAMES, resolveDiffThemeName } from "./diffRendering";

vi.mock(import("../themePalette"), async (original) => ({
  ...(await original()),
  getAppliedThemeSyntax: (appearance) =>
    appearance === "dark"
      ? { keyword: { color: "#ff00ff" }, foreground: { color: "#aabbcc" } }
      : undefined,
}));

it("highlights with the applied theme's syntax colors once they load", async () => {
  const highlighter = await getSyntaxHighlighterPromise("typescript");
  const loaded = new Promise<void>((resolve) => {
    const unsubscribe = subscribeToThemeSyntax(() => {
      unsubscribe();
      resolve();
    });
  });
  expect(resolveDiffThemeName("dark")).toBe(DIFF_THEME_NAMES.dark);
  await loaded;
  const theme = resolveDiffThemeName("dark");
  const { tokens } = highlighter.codeToTokens("if (x) {}", { lang: "typescript", theme });
  expect(tokens[0]?.[0]).toMatchObject({ content: "if ", color: "#ff00ff" });
  expect(tokens[0]?.find((token) => token.content.includes("x"))?.color).toBe("#aabbcc");
  expect(resolveDiffThemeName("light")).toBe(DIFF_THEME_NAMES.light);
});

describe("dialect file types", () => {
  it.each([
    ["src/init.luau", "lua"],
    ["styles/page.xsl", "xml"],
    ["styles/page.xslt", "xml"],
    ["docs/MAIN.PY", "python"],
    ["src/foo.D.TS", "typescript"],
    ["include/widget.hxx", "cpp"],
    ["include/vector.ipp", "cpp"],
    ["include/vector.tpp", "cpp"],
    ["include/inline.inl", "cpp"],
    ["app/build.gradle", "groovy"],
    ["APP/BUILD.GRADLE", "groovy"],
    ["deps.edn", "clojure"],
    ["templates/page.mustache", "handlebars"],
    ["scripts/build.csx", "csharp"],
    ["icons/logo.svg", "xml"],
    ["App/App.csproj", "xml"],
    ["Lib/Lib.fsproj", "xml"],
    ["Lib/Lib.vbproj", "xml"],
    ["Directory.Build.props", "xml"],
    ["Directory.Build.targets", "xml"],
    ["Pkg.nuspec", "xml"],
    ["Strings.resx", "xml"],
    ["MainWindow.xaml", "xml"],
    ["Info.plist", "xml"],
    ["Main.storyboard", "xml"],
    ["LaunchScreen.xib", "xml"],
    ["schema.xsd", "xml"],
    ["service.wsdl", "xml"],
    ["places.kml", "xml"],
    ["track.gpx", "xml"],
    ["ICONS/LOGO.SVG", "xml"],
  ])("%s highlights as %s", (path, language) => {
    expect(getFiletypeFromFileName(path)).toBe(language);
  });
});

const SAMPLES = [
  {
    name: "assembly",
    code: "mov eax, 42 ; answer\nret",
    hints: [
      "asm",
      "assembly",
      "s",
      ...["asm", "ASM", "s", "S", "nasm", "NASM"].map((ext) => `src/start.${ext}`),
    ],
  },
  {
    name: "verilog",
    code: "module top(input wire clk);\n  reg [7:0] q; // count\nendmodule",
    hints: ["verilog", "src/top.v", "src/defs.vh"],
  },
  {
    name: "systemverilog",
    code: "module top(input logic clk);\n  always_ff @(posedge clk) q <= 8'd1; // count\nendmodule",
    hints: ["systemverilog", "system-verilog", "src/top.sv", "src/defs.svh", "src/TOP.SV"],
  },
  {
    name: "vhdl",
    code: "entity top is\n  port (clk : in std_logic); -- clock\nend entity;",
    hints: ["vhdl", "src/top.vhd", "src/top.vhdl"],
  },
  {
    name: "groovy",
    code: "plugins {\n  id 'java' // build\n}",
    hints: ["app/build.gradle"],
  },
  {
    name: "clojure",
    code: '{:deps {org.clojure/clojure {:mvn/version "1.12.0"}}}',
    hints: ["app/deps.edn"],
  },
  {
    name: "handlebars",
    code: "<p>{{#if user}}{{user.name}}{{/if}}</p>",
    hints: ["templates/page.mustache"],
  },
  {
    name: "cpp",
    code: "template <typename T> inline T twice(T x) { return x * 2; }",
    hints: ["include/widget.hxx", "include/vector.tpp"],
  },
  {
    name: "xml",
    code: '<svg xmlns="http://www.w3.org/2000/svg"><!-- logo --><path d="M0 0" /></svg>',
    hints: ["icons/logo.svg", "App/App.csproj", "Info.plist"],
  },
].flatMap(({ name, code, hints }) => hints.map((hint) => ({ name, code, hint })));

it.each(SAMPLES)("highlights $name in $hint", async ({ code, hint }) => {
  const language = hint.includes("/") ? getFiletypeFromFileName(hint) : hint;
  const highlighter = await getSyntaxHighlighterPromise(language);
  for (const theme of Object.values(DIFF_THEME_NAMES)) {
    const { tokens } = highlighter.codeToTokens(code, { lang: language, theme });
    expect(tokens.map((line) => line.map((token) => token.content).join("")).join("\n")).toBe(code);
    expect(new Set(tokens.flat().map((token) => token.color)).size).toBeGreaterThan(1);
  }
});
