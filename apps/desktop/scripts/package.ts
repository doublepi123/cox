import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build, Platform, Arch } from "electron-builder";
import { desktopElectronFuses } from "./package-fuses.ts";
import {
  finalizeMacDiskImage,
  macDistributionRequired,
  macNotaryArguments,
  rebuildMacDiskImageBlockMap,
} from "./mac-distribution.ts";
import { pruneDesktopPayload } from "../src/package-payload.ts";
import { fetchBackendRelease, installBackendRelease } from "../src/backend-install.ts";
import { MAC_COMPUTER_ENGINE_BUILD, computerEngineFile } from "../src/computer/engine.ts";

const directory = resolve(import.meta.dirname, "..");
const root = resolve(directory, "../..");
const unpacked = process.argv.includes("--dir");
const clientOnly = process.env.COX_DESKTOP_CLIENT_ONLY === "true";
if (!["darwin", "win32"].includes(process.platform) && !unpacked) {
  throw new Error(
    "Build macOS installers on macOS and Windows installers on Windows. --dir is available for local validation.",
  );
}
if (!["x64", "arm64"].includes(process.arch)) throw new Error("Unsupported desktop architecture.");
const manifest = JSON.parse(await readFile(join(directory, "package.json"), "utf8")) as {
  version: string;
  dependencies: Record<string, string>;
  devDependencies: { electron: string };
  engines: { node: string };
};
const workspace = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
  version: string;
  engines: { node: string };
};
const nodeVersion = manifest.engines.node;
let coxVersion: string | null = null;
let backendIntegrity: string | null = null;
if (!/^\d+\.\d+\.\d+$/.test(nodeVersion))
  throw new Error("The desktop runtime must use an exact Node version.");
const platform = process.platform === "win32" ? "win" : process.platform;
const name = `node-v${nodeVersion}-${platform}-${process.arch}`;
const filename = `${name}.${process.platform === "win32" ? "zip" : "tar.gz"}`;
const cache = join(root, "release", "desktop-cache");
await mkdir(cache, { recursive: true });
const download = async (url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`);
  return Buffer.from(await response.arrayBuffer());
};
const checksums = (
  await download(`https://nodejs.org/dist/v${nodeVersion}/SHASUMS256.txt`)
).toString();
const expected = checksums
  .split("\n")
  .map((line) => line.trim().split(/\s+/))
  .find((entry) => entry[1] === filename)?.[0];
if (!expected || !/^[a-f0-9]{64}$/.test(expected))
  throw new Error("The Node distribution checksum is missing.");
const archive = join(cache, filename);
let bytes: Buffer;
try {
  bytes = await readFile(archive);
} catch {
  bytes = await download(`https://nodejs.org/dist/v${nodeVersion}/${filename}`);
}
if (createHash("sha256").update(bytes).digest("hex") !== expected)
  throw new Error(
    "The Node distribution checksum does not match; remove the cached archive and retry.",
  );
await writeFile(archive, bytes);
const stage = join(root, "release", "desktop-stage");
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
execFileSync("tar", ["-xf", archive, "-C", stage], { stdio: "inherit" });
const runtime = join(stage, "runtime");
await cp(join(stage, name), runtime, { recursive: true, verbatimSymlinks: true });
await rm(join(stage, name), { recursive: true, force: true });
const node =
  process.platform === "win32" ? join(runtime, "node.exe") : join(runtime, "bin", "node");
const npm =
  process.platform === "win32"
    ? join(runtime, "node_modules", "npm", "bin", "npm-cli.js")
    : join(runtime, "lib", "node_modules", "npm", "bin", "npm-cli.js");
await chmod(node, 0o755);
const server = join(stage, "server");
const environment = {
  ...process.env,
  PATH: `${dirname(node)}${delimiter}${process.env.PATH ?? ""}`,
};
await rm(join(runtime, "include"), { recursive: true, force: true });
await rm(join(runtime, "share", "man"), { recursive: true, force: true });
async function installPublishedBackend(input: {
  readonly release: Awaited<ReturnType<typeof fetchBackendRelease>>;
  readonly directory: string;
  readonly node: string;
  readonly npm: string;
  readonly environment: NodeJS.ProcessEnv;
}) {
  let failure: unknown;
  for (let attempt = 0; attempt < 24; attempt++) {
    try {
      return await installBackendRelease({
        release: input.release,
        directory: input.directory,
        node: input.node,
        npm: input.npm,
        environment: input.environment,
        signal: AbortSignal.timeout(600_000),
      });
    } catch (error) {
      failure = error;
      const message = error instanceof Error ? error.message : String(error);
      if (!message.includes("HTTP 404") || attempt === 23) throw error;
      console.warn("Waiting for the Cox tarball (attempt " + (attempt + 1) + "/24): " + message);
      await delay(30_000);
    }
  }
  throw failure;
}

if (!clientOnly) {
  if (process.env.COX_DESKTOP_BACKEND_VERSION) {
    const release = await fetchBackendRelease(
      nodeVersion,
      AbortSignal.timeout(120_000),
      fetch,
      process.env.COX_DESKTOP_BACKEND_VERSION,
    );
    const installed = await installPublishedBackend({
      release,
      directory: join(stage, "backend-install"),
      node,
      npm,
      environment: process.env,
    });
    await cp(installed, server, { recursive: true, verbatimSymlinks: true });
    coxVersion = release.version;
    backendIntegrity = release.integrity;
  } else {
    execFileSync(node, [join(root, "scripts/package-npm.ts"), "--no-pack"], {
      cwd: root,
      stdio: "inherit",
    });
    await cp(join(root, "release/npm"), server, { recursive: true });
    const serverManifestPath = join(server, "package.json");
    const serverManifest = JSON.parse(await readFile(serverManifestPath, "utf8")) as {
      dependencies: Record<string, string>;
    };
    await writeFile(
      serverManifestPath,
      JSON.stringify(
        {
          ...serverManifest,
          allowScripts: { [`node-pty@${serverManifest.dependencies["node-pty"]}`]: true },
        },
        null,
        2,
      ),
    );
    execFileSync(node, [npm, "install", "--omit=dev", "--no-audit", "--no-fund"], {
      cwd: server,
      env: environment,
      stdio: "inherit",
    });
    coxVersion = workspace.version;
  }
  await pruneDesktopPayload({
    runtime,
    server,
    platform: process.platform,
    architecture: process.arch,
  });
  execFileSync(
    node,
    [
      "--input-type=module",
      "-e",
      "import { createRequire } from 'node:module'; const require = createRequire(process.cwd() + '/package.json'); require('node-pty'); require('@napi-rs/keyring');",
    ],
    { cwd: server, env: environment, stdio: "inherit" },
  );
}
const application = join(stage, "app");
const licenses = join(stage, "licenses");
await mkdir(licenses);
const macEngine = computerEngineFile("darwin");
if (process.platform === "darwin") {
  execFileSync(
    node,
    [
      join(root, "scripts/build-mac-computer-engine.mjs"),
      "--output",
      join(stage, macEngine),
      "--arch",
      process.arch,
    ],
    { cwd: root, stdio: "inherit" },
  );
  const notices = `${macEngine}-NOTICES`;
  await cp(join(stage, notices), join(licenses, notices), { recursive: true });
}
for (const filename of ["LICENSE", "LICENSES.chromium.html"]) {
  await cp(
    join(directory, "node_modules", "electron", "dist", filename),
    join(licenses, filename === "LICENSE" ? "LICENSE.electron.txt" : filename),
  );
}
await mkdir(application);
await cp(join(directory, "dist"), join(application, "dist"), { recursive: true });
await cp(join(root, "LICENSE"), join(application, "LICENSE"));
if (!clientOnly)
  await cp(join(server, "THIRD_PARTY_NOTICES.json"), join(application, "THIRD_PARTY_NOTICES.json"));
await writeFile(
  join(application, "package.json"),
  JSON.stringify(
    {
      name: "cox-desktop",
      productName: "Cox",
      version: manifest.version,
      bundledCoxVersion: coxVersion,
      description: "Coding agent workspace for local and user-operated remote servers",
      author: "Cox contributors",
      license: "MIT",
      type: "module",
      main: "dist/main.js",
      dependencies: manifest.dependencies,
    },
    null,
    2,
  ),
);
execFileSync(node, [npm, "install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
  cwd: application,
  env: environment,
  stdio: "inherit",
});
execFileSync(
  node,
  [
    "--input-type=module",
    "-e",
    "import { createRequire } from 'node:module'; import { pathToFileURL } from 'node:url'; import { resolve } from 'node:path'; const require = createRequire(process.cwd() + '/package.json'); require.resolve('electron-updater'); require.resolve('electron-updater/out/providers/Provider.js'); for (const file of ['dist/config.js', 'dist/computer/app-identity.js']) await import(pathToFileURL(resolve(file)).href);",
  ],
  {
    cwd: application,
    env: environment,
    stdio: "inherit",
  },
);
const targetPlatform =
  process.platform === "darwin"
    ? Platform.MAC
    : process.platform === "win32"
      ? Platform.WINDOWS
      : Platform.LINUX;
const architecture = process.arch === "arm64" ? Arch.arm64 : Arch.x64;
const flavor = clientOnly ? "client-only" : "bundled";
const clientAutomaticUpdates =
  process.platform === "darwin" || process.env.COX_DESKTOP_SIGNED_UPDATES === "true";
const clientPublisherName =
  clientAutomaticUpdates && process.platform === "win32"
    ? process.env.COX_DESKTOP_PUBLISHER_NAME
    : undefined;
if (
  clientAutomaticUpdates &&
  process.platform !== "darwin" &&
  (process.platform !== "win32" || !clientPublisherName || !process.env.CSC_LINK)
)
  throw new Error(
    "Automatic Windows client updates require a signing certificate and COX_DESKTOP_PUBLISHER_NAME.",
  );
const output = join(root, "release", "desktop", flavor);
const signedMacDiskImage =
  process.platform === "darwin" &&
  !unpacked &&
  Boolean(process.env.CSC_NAME || process.env.CSC_LINK);
if (
  process.platform === "darwin" &&
  !unpacked &&
  macDistributionRequired(process.env) &&
  !signedMacDiskImage
)
  throw new Error("Official macOS distributions must use a Developer ID signing identity.");
const macNotaryCredentials =
  signedMacDiskImage &&
  (macDistributionRequired(process.env) ||
    process.env.APPLE_API_KEY ||
    process.env.APPLE_API_KEY_ID ||
    process.env.APPLE_API_ISSUER)
    ? macNotaryArguments(process.env)
    : undefined;
const artifactBaseName = clientOnly
  ? "cox-desktop-" + manifest.version + "-client-only"
  : "cox-desktop-" + manifest.version + "-cox-" + coxVersion;
const backendMetadata = join(stage, "backend.json");
const buildMetadata = {
  version: manifest.version,
  desktopVersion: manifest.version,
  coxVersion,
  flavor,
  artifactBaseName,
  backendIntegrity,
  clientCommit: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  sourceDirty:
    execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" }).trim().length >
    0,
  platform: process.platform,
  architecture: process.arch,
  nodeVersion,
  electron: manifest.devDependencies.electron,
  clientAutomaticUpdates,
  clientPublisherName: clientPublisherName ?? null,
  ...(process.platform === "darwin"
    ? { macUpdateProtocol: 1, computerEngineBuild: MAC_COMPUTER_ENGINE_BUILD }
    : {}),
};
await writeFile(backendMetadata, JSON.stringify(buildMetadata));
await mkdir(output, { recursive: true });
const artifacts = await build({
  targets: targetPlatform.createTarget(
    unpacked ? ["dir"] : process.platform === "darwin" ? ["dmg"] : ["nsis"],
    architecture,
  ),
  projectDir: directory,
  config: {
    appId: "dev.cox.desktop",
    productName: "Cox",
    electronVersion: manifest.devDependencies.electron,
    electronFuses: desktopElectronFuses(
      process.platform,
      Boolean(process.env.CSC_NAME || process.env.CSC_LINK),
    ),
    directories: { app: application, output },
    files: [
      "dist/**",
      "node_modules/**",
      "!**/*.map",
      "package.json",
      "LICENSE",
      "THIRD_PARTY_NOTICES.json",
    ],
    compression: process.platform === "darwin" ? "normal" : "maximum",
    asar: true,
    npmRebuild: false,
    publish: clientAutomaticUpdates
      ? {
          provider: "generic",
          url: `https://github.com/doublepi123/cox/releases/download/desktop-v${manifest.version}/`,
        }
      : null,
    artifactName: artifactBaseName + "-${os}-${arch}.${ext}",
    extraResources: [
      { from: join(directory, "dist", "backend-parent.js"), to: "backend-parent.mjs" },
      { from: join(directory, "chrome-pair.cjs"), to: "chrome-pair.cjs" },
      {
        from: join(directory, "browser-link-extension"),
        to: "browser-link-extension",
        filter: [
          "manifest.json",
          "native.html",
          "native.js",
          "operate.js",
          "popup.css",
          "popup.html",
          "popup.js",
          "worker.js",
        ],
      },
      { from: licenses, to: "licenses" },
      { from: runtime, to: "runtime" },
      { from: backendMetadata, to: "backend.json" },
      ...(process.platform === "darwin" ? [{ from: join(stage, macEngine), to: macEngine }] : []),
      ...(process.platform === "win32"
        ? [{ from: join(runtime, "node_modules"), to: "runtime/node_modules" }]
        : []),
      ...(!clientOnly
        ? [
            { from: server, to: "server", filter: ["**/*", "!**/*.map", "!**/package-lock.json"] },
            { from: join(server, "node_modules"), to: "server/node_modules" },
          ]
        : []),
      { from: join(root, "apps/web/public/icon-512.png"), to: "icon.png" },
    ],
    mac: {
      extendInfo: {
        CFBundleDevelopmentRegion: "en",
        CFBundleLocalizations: ["en", "zh-Hans", "zh-Hant"],
        NSCalendarsUsageDescription: "Commands you run in Cox may need access to your calendars.",
        NSCalendarsFullAccessUsageDescription:
          "Commands you run in Cox may need to read and write your calendar events.",
        NSCalendarsWriteOnlyAccessUsageDescription:
          "Commands you run in Cox may need to add events to your calendars.",
        NSAppleEventsUsageDescription: "Commands you run in Cox may need to control other apps.",
      },
      ...(process.env.CSC_NAME
        ? { identity: process.env.CSC_NAME }
        : process.env.CSC_LINK
          ? {}
          : { identity: "-" }),
      category: "public.app-category.developer-tools",
      icon: join(root, "apps/web/public/icon-512.png"),
      hardenedRuntime: true,
      entitlements: join(directory, "entitlements.mac.plist"),
      entitlementsInherit: join(directory, "entitlements.mac.plist"),
      binaries: ["Contents/Resources/runtime/bin/node", `Contents/Resources/${macEngine}`],
    },
    dmg: { sign: signedMacDiskImage },
    win: {
      icon: join(root, "apps/web/public/icon-512.png"),
      ...(clientPublisherName
        ? { publisherName: clientPublisherName, verifyUpdateCodeSignature: true }
        : {}),
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      deleteAppDataOnUninstall: false,
    },
    linux: { icon: join(root, "apps/web/public/icon-512.png") },
  },
});
if (macNotaryCredentials) {
  const images = artifacts.filter((artifact) => artifact.endsWith(".dmg"));
  if (images.length !== 1) throw new Error("Expected exactly one signed macOS disk image.");
  await finalizeMacDiskImage(images[0]!, macNotaryCredentials, rebuildMacDiskImageBlockMap);
  if (!artifacts.includes(images[0]! + ".blockmap")) artifacts.push(images[0]! + ".blockmap");
}
const installers: { filename: string; size: number; sha256: string; sha512: string }[] = [];
for (const artifact of artifacts) {
  const contents = await readFile(artifact);
  if (/\.(?:dmg|exe)$/.test(artifact)) {
    if (clientAutomaticUpdates && process.platform === "win32") {
      const signature = execFileSync(
        "powershell.exe",
        [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "$signature = Get-AuthenticodeSignature -LiteralPath $env:COX_INSTALLER_VERIFY_PATH; if ($signature.Status -ne 'Valid') { throw 'Installer code signature is invalid' }; $signature.SignerCertificate.GetNameInfo([System.Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)",
        ],
        { env: { ...process.env, COX_INSTALLER_VERIFY_PATH: artifact }, encoding: "utf8" },
      );
      if (signature.trim() !== clientPublisherName)
        throw new Error("The installer publisher does not match the signed update configuration.");
    }
    installers.push({
      filename: artifact.split(/[\\/]/).at(-1)!,
      size: contents.length,
      sha256: createHash("sha256").update(contents).digest("hex"),
      sha512: createHash("sha512").update(contents).digest("base64"),
    });
  }
  await writeFile(
    `${artifact}.sha256`,
    `${createHash("sha256").update(contents).digest("hex")}  ${artifact.split(/[\\/]/).at(-1)}\n`,
  );
}
if (!unpacked) {
  if (installers.length !== 1)
    throw new Error("Each desktop target must produce exactly one installer.");
  await writeFile(
    join(output, `UPDATE-${flavor}-${process.platform}-${process.arch}.json`),
    JSON.stringify(
      {
        schema: 1,
        version: manifest.version,
        platform: process.platform,
        architecture: process.arch,
        flavor,
        backendVersion: coxVersion,
        installMode: clientAutomaticUpdates ? "automatic" : "manual",
        ...(process.platform === "darwin" ? { macUpdateProtocol: 1 } : {}),
        clientCommit: buildMetadata.clientCommit,
        sourceDirty: buildMetadata.sourceDirty,
        ...installers[0],
      },
      null,
      2,
    ) + "\n",
  );
}
await writeFile(
  join(output, `BUILD-${flavor}-${process.platform}-${process.arch}.json`),
  `${JSON.stringify({ ...buildMetadata, unpacked, artifacts }, null, 2)}\n`,
);
console.log(`Desktop output: ${output}`);
console.log(`Output entries: ${(await readdir(output)).join(", ")}`);
