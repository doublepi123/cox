import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { expect, it } from "vite-plus/test";

const require = createRequire(import.meta.url);
const electronBuilderRequire = createRequire(require.resolve("electron-builder/package.json"));
const generatorPath = electronBuilderRequire.resolve(
  "app-builder-lib/out/targets/nsis/nsisScriptGenerator.js",
);
const packageRoot = join(dirname(generatorPath), "../../..");
const generatorModule = electronBuilderRequire(generatorPath) as {
  readonly NsisScriptGenerator: new () => {
    flags(names: ReadonlyArray<string>): void;
    build(): string;
  };
};

it("uses the NSIS command line parameter macros instead of StdUtils parameters", () => {
  const generator = new generatorModule.NsisScriptGenerator();
  generator.flags(["updated", "currentuser"]);
  const script = generator.build();
  expect(script).toContain('!insertmacro TestCommandLineParameter $R9 "updated"');
  expect(script).toContain('!insertmacro TestCommandLineParameter $R9 "currentuser"');
  expect(script).not.toContain("StdUtils.TestParameter");

  const installer = readFileSync(join(packageRoot, "templates/nsis/include/installer.nsh"), "utf8");
  expect(installer).toContain(
    '!insertmacro GetCommandLineParameter $packageFile "package-file" ""',
  );
  expect(installer).not.toContain("StdUtils.GetParameter");

  const parameterMacros = readFileSync(
    join(packageRoot, "templates/nsis/include/commandLineParameter.nsh"),
    "utf8",
  );
  expect(parameterMacros).toContain("!macro GetCommandLineParameter");
  expect(parameterMacros).toContain("!macro TestCommandLineParameter");

  const target = readFileSync(join(packageRoot, "out/targets/nsis/NsisTarget.js"), "utf8");
  expect(target).toContain('"commandLineParameter.nsh"');
});

it("treats an old uninstaller exit after removing the app as a completed uninstall", () => {
  const installUtil = readFileSync(
    join(packageRoot, "templates/nsis/include/installUtil.nsh"),
    "utf8",
  );
  expect(installUtil).toContain("${if} $R0 == -1073740940");
  expect(installUtil).toContain(
    '${andIfNot} ${FileExists} "$installationDir\\${APP_EXECUTABLE_FILENAME}"',
  );
});
