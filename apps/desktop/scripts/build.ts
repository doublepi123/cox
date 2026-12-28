import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { stageMacUpdateHelper } from "../src/mac-update.ts";

const directory = resolve(import.meta.dirname, "..");
const compiler = join(
  dirname(fileURLToPath(import.meta.resolve("typescript/package.json"))),
  "bin/tsc",
);
const temporary = await mkdtemp(join(tmpdir(), "cox-desktop-build-"));
const dist = join(directory, "dist");
try {
  execFileSync(process.execPath, [compiler, "-p", "tsconfig.build.json", "--outDir", temporary], {
    cwd: directory,
    stdio: "inherit",
  });
  await rm(dist, { recursive: true, force: true });
  for (const [sourceDirectory, outputDirectory] of [
    [join(temporary, "apps/desktop/src"), dist],
    [join(temporary, "packages/shared/src"), join(dist, "_shared")],
    [join(temporary, "packages/contracts/src"), join(dist, "_contracts")],
  ] as const) {
    for (const entry of await readdir(sourceDirectory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (
        outputDirectory === join(dist, "_contracts") &&
        !/^nativeForegroundChoice\.js(?:\.map)?$/.test(entry.name)
      )
        continue;
      const source = join(entry.parentPath, entry.name);
      const output = join(outputDirectory, relative(sourceDirectory, source));
      const contents = await readFile(source, "utf8");
      let emitted: string;
      if (entry.name.endsWith(".map")) {
        const map: { readonly sources: readonly string[] } = JSON.parse(contents);
        emitted = JSON.stringify({
          ...map,
          sources: map.sources.map((path) =>
            relative(dirname(output), resolve(dirname(source), path)).replaceAll("\\", "/"),
          ),
        });
      } else {
        emitted = contents
          .replaceAll(
            /(["'])@t3tools\/shared\/(remoteServerAdmission|databaseMigrationLog|windowsSystem)\1/g,
            (_match, _quote, moduleName: string) => {
              const imported = relative(
                dirname(output),
                join(dist, "_shared", `${moduleName}.js`),
              ).replaceAll("\\", "/");
              return JSON.stringify(imported.startsWith(".") ? imported : `./${imported}`);
            },
          )
          .replaceAll(/(["'])@t3tools\/contracts\/nativeForegroundChoice\1/g, () => {
            const imported = relative(
              dirname(output),
              join(dist, "_contracts", "nativeForegroundChoice.js"),
            ).replaceAll("\\", "/");
            return JSON.stringify(imported.startsWith(".") ? imported : `./${imported}`);
          });
      }
      await mkdir(dirname(output), { recursive: true });
      await writeFile(output, emitted);
    }
  }
  // A workspace import can typecheck while failing at startup in the packaged
  // application. Exercise the emitted native module outside the workspace.
  const runtimeCheck = join(temporary, "runtime-check");
  await mkdir(runtimeCheck);
  await cp(dist, join(runtimeCheck, "dist"), { recursive: true });
  await writeFile(join(runtimeCheck, "package.json"), '{"type":"module"}');
  execFileSync(process.execPath, [join(runtimeCheck, "dist", "computer", "native.js")], {
    cwd: runtimeCheck,
    stdio: "inherit",
  });
  const helper = join(temporary, "mac-update-check");
  await mkdir(helper);
  await stageMacUpdateHelper(dist, helper);
  await import(pathToFileURL(join(helper, "mac-update-helper.js")).href);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
