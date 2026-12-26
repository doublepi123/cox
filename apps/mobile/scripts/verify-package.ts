import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, isDeepStrictEqual } from "node:util";
import { createRequire } from "node:module";

import { MobilePackageVerificationError } from "./verification-error.ts";
import { verifyMobileReleaseMetadata } from "./verify-release.ts";
import { verifyMobileWorkflows } from "./verify-workflows.ts";

export { MobilePackageVerificationError, verifyMobileReleaseMetadata };

export type MobilePackagePaths = {
  readonly distDir: string;
  readonly iosPbxprojPath: string;
  readonly androidGradlePath: string;
  readonly workflowsDir?: string;
  readonly releaseDir?: string;
};

const forbiddenDistMarkers = [
  { marker: "_chat.settings", reason: "workspace chat route bundle" },
  { marker: "GhosttyTerminal", reason: "workspace terminal component" },
  { marker: "DiffPanel", reason: "workspace diff component" },
  { marker: "node-pty", reason: "local terminal spawner" },
  { marker: "cox-protocol-bridge", reason: "local protocol bridge" },
  { marker: "apps/server/dist", reason: "local server bundle" },
  { marker: "child_process", reason: "local process spawner" },
  { marker: "@clerk/", reason: "cloud account service" },
  { marker: "@t3tools/web", reason: "workspace web package" },
  { marker: "cloudflare-tunnel", reason: "relay tunnel infrastructure" },
  { marker: "t3-connect", reason: "cloud connect service" },
  { marker: "proot", reason: "local root filesystem runtime" },
  { marker: "alpine", reason: "local Linux root filesystem artifact" },
] as const;

const requiredAndroidGradleLines = [
  'applicationId "dev.doublepi.cox.mobile"',
  "minSdkVersion rootProject.ext.minSdkVersion",
  "targetSdkVersion rootProject.ext.targetSdkVersion",
  "androidx.webkit",
  "androidx.biometric",
  "androidx.security",
] as const;

const requiredAndroidVariableLines = ["minSdkVersion = 26", "targetSdkVersion = 35"] as const;

const requiredIosPbxprojLines = [
  "IPHONEOS_DEPLOYMENT_TARGET = 17.0;",
  "PRODUCT_BUNDLE_IDENTIFIER = dev.doublepi.cox.mobile;",
] as const;

const requiredIosSourceFiles = [
  "CoxLauncherViewController.swift",
  "CoxWorkspaceWebViewPlugin.swift",
  "CoxVaultPlugin.swift",
] as const;

function missingLines(content: string, lines: readonly string[]): readonly string[] {
  return lines.filter((line) => !content.includes(line));
}

async function readTextFile(path: string, label: string, failures: string[]): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    failures.push(
      `${label} cannot be read: ${error instanceof Error ? error.message : String(error)}`,
    );
    return "";
  }
}

async function listFilesRecursive(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listFilesRecursive(path)));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

async function verifyDist(distDir: string, failures: string[]): Promise<readonly string[]> {
  let files: readonly string[];
  try {
    const info = await stat(distDir);
    if (!info.isDirectory()) throw new Error("not a directory");
    files = await listFilesRecursive(distDir);
  } catch (error) {
    failures.push(
      `dist directory cannot be inspected: ${distDir} (${error instanceof Error ? error.message : String(error)})`,
    );
    return [];
  }
  const names = files.map((file) => relative(distDir, file));
  for (const line of missingLines(names.join("\n"), ["index.html"])) {
    failures.push(`dist must contain "${line}"`);
  }
  if (!names.some((name) => name.endsWith(".js"))) {
    failures.push("dist must contain bundled JavaScript assets");
  }
  for (const file of files) {
    const name = relative(distDir, file);
    const bytes = await readFile(file);
    for (const { marker, reason } of forbiddenDistMarkers) {
      if (name.includes(marker) || bytes.includes(marker)) {
        failures.push(`dist/${name} contains forbidden "${marker}" (${reason})`);
      }
    }
  }
  return names;
}

type PlistScalar = boolean | string | "collection";

function parseRootPlistDict(xml: string): ReadonlyMap<string, PlistScalar> {
  const entries = new Map<string, PlistScalar>();
  const tokenPattern =
    /<(\/?)(dict|array)\s*>|<(true|false)\s*\/>|<key>([\s\S]*?)<\/key>|<string>([\s\S]*?)<\/string>/g;
  let depth = 0;
  let pendingKey: string | undefined;
  for (const match of xml.matchAll(tokenPattern)) {
    const closing = match[1] === "/";
    const collectionTag = match[2];
    const boolTag = match[3];
    const keyText = match[4];
    const stringText = match[5];
    if (collectionTag !== undefined) {
      if (closing) {
        depth -= 1;
      } else {
        if (depth === 1 && pendingKey !== undefined) {
          entries.set(pendingKey, "collection");
          pendingKey = undefined;
        }
        depth += 1;
      }
    } else if (depth === 1 && keyText !== undefined) {
      pendingKey = keyText.trim();
    } else if (depth === 1 && pendingKey !== undefined) {
      if (boolTag !== undefined) {
        entries.set(pendingKey, boolTag === "true");
        pendingKey = undefined;
      } else if (stringText !== undefined) {
        entries.set(pendingKey, stringText.trim());
        pendingKey = undefined;
      }
    }
  }
  return entries;
}

async function verifyIosInfoPlist(pbxprojPath: string, failures: string[]): Promise<void> {
  const plistPath = join(dirname(pbxprojPath), "..", "App", "Info.plist");
  const content = await readTextFile(plistPath, "ios/App/App/Info.plist", failures);
  if (content === "") return;
  const entries = parseRootPlistDict(content);
  if (entries.get("ITSAppUsesNonExemptEncryption") !== false) {
    failures.push("ios/App/App/Info.plist must set ITSAppUsesNonExemptEncryption to false");
  }
  if (entries.has("NSCameraUsageDescription")) {
    failures.push("ios/App/App/Info.plist must not declare NSCameraUsageDescription");
  }
  for (const key of ["NSFaceIDUsageDescription"] as const) {
    const value = entries.get(key);
    if (typeof value !== "string" || value.length === 0) {
      failures.push(`ios/App/App/Info.plist must declare non-empty ${key}`);
    }
  }
}

async function verifyIosPrivacyManifest(
  pbxprojPath: string,
  pbxproj: string,
  failures: string[],
): Promise<void> {
  const path = join(dirname(pbxprojPath), "..", "App", "PrivacyInfo.xcprivacy");
  const content = await readTextFile(path, "ios/App/App/PrivacyInfo.xcprivacy", failures);
  if (content === "") return;
  try {
    const require = createRequire(import.meta.url);
    const capacitorRequire = createRequire(require.resolve("@capacitor/cli"));
    const plist = capacitorRequire("plist");
    if (
      !isDeepStrictEqual(plist.parse(content), {
        NSPrivacyTracking: false,
        NSPrivacyTrackingDomains: [],
        NSPrivacyCollectedDataTypes: [],
        NSPrivacyAccessedAPITypes: [
          {
            NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
            NSPrivacyAccessedAPITypeReasons: ["CA92.1"],
          },
        ],
      })
    )
      failures.push(
        "PrivacyInfo.xcprivacy must declare CA92.1 for app-only UserDefaults without tracking or collection",
      );
  } catch {
    failures.push("PrivacyInfo.xcprivacy is not a valid privacy manifest");
  }
  const file = pbxproj.match(
    /([0-9A-F]{24})[^\n]*= \{isa = PBXFileReference;[^\n]*path = PrivacyInfo\.xcprivacy;/,
  );
  const build =
    file?.[1] &&
    pbxproj.match(
      new RegExp(
        `([0-9A-F]{24})[^\\n]*= \\{isa = PBXBuildFile; fileRef = ${file[1]}(?:\\s*\\/\\*[^*]*\\*\\/)?;`,
      ),
    );
  const resources = [...pbxproj.matchAll(/\/\* Resources \*\/ = \{[^}]*\};/g)];
  if (!build || !resources.some(([phase]) => phase.includes(build[1] ?? ""))) {
    failures.push(
      "project.pbxproj is missing PrivacyInfo.xcprivacy in the App PBXResourcesBuildPhase",
    );
  }
}

function verifyIosProject(pbxproj: string, failures: string[]): void {
  for (const line of missingLines(pbxproj, requiredIosPbxprojLines)) {
    failures.push(`ios/App/App.xcodeproj/project.pbxproj must contain "${line}"`);
  }
  const sourcesPhases = [...pbxproj.matchAll(/\/\* Sources \*\/ = \{[^}]*\};/g)].map(
    (match) => match[0] ?? "",
  );
  for (const filename of requiredIosSourceFiles) {
    const fileReference = pbxproj.match(
      new RegExp(`([0-9A-F]{24})[^\\n]*= \\{isa = PBXFileReference;[^\\n]*path = ${filename};`),
    );
    if (fileReference?.[1] === undefined) {
      failures.push(`project.pbxproj has no PBXFileReference for ${filename}`);
      continue;
    }
    const buildFile = pbxproj.match(
      new RegExp(`([0-9A-F]{24})[^\\n]*= \\{isa = PBXBuildFile; fileRef = ${fileReference[1]};`),
    );
    if (buildFile?.[1] === undefined) {
      failures.push(`project.pbxproj has no PBXBuildFile for ${filename}`);
      continue;
    }
    if (!sourcesPhases.some((phase) => phase.includes(buildFile[1] ?? ""))) {
      failures.push(`project.pbxproj is missing ${filename} in the App PBXSourcesBuildPhase`);
    }
  }
}

async function verifyAndroidProject(gradlePath: string, failures: string[]): Promise<void> {
  const gradle = await readTextFile(gradlePath, "android/app/build.gradle", failures);
  for (const line of missingLines(gradle, requiredAndroidGradleLines)) {
    failures.push(`android/app/build.gradle must contain "${line}"`);
  }
  const variablesPath = join(dirname(gradlePath), "..", "variables.gradle");
  const variables = await readTextFile(variablesPath, "android/variables.gradle", failures);
  for (const line of missingLines(variables, requiredAndroidVariableLines)) {
    failures.push(`android/variables.gradle must contain "${line}"`);
  }
}

export async function verifyMobilePackage(paths: MobilePackagePaths): Promise<readonly string[]> {
  const failures: string[] = [];
  const distNames = await verifyDist(paths.distDir, failures);
  const pbxproj = await readTextFile(
    paths.iosPbxprojPath,
    "ios/App/App.xcodeproj/project.pbxproj",
    failures,
  );
  verifyIosProject(pbxproj, failures);
  await verifyIosInfoPlist(paths.iosPbxprojPath, failures);
  await verifyIosPrivacyManifest(paths.iosPbxprojPath, pbxproj, failures);
  await verifyAndroidProject(paths.androidGradlePath, failures);
  if (failures.length > 0) throw new MobilePackageVerificationError(failures);
  await verifyMobileWorkflows(
    paths.workflowsDir ?? resolve(packageRoot, "../../.github/workflows"),
  );
  if (paths.releaseDir !== undefined) await verifyMobileReleaseMetadata(paths.releaseDir);
  return distNames;
}

const packageRoot = resolve(import.meta.dirname, "..");

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    options: { "release-dir": { type: "string" } },
    allowPositionals: true,
  });
  const paths: MobilePackagePaths = {
    distDir: positionals[0] === undefined ? join(packageRoot, "dist") : resolve(positionals[0]),
    iosPbxprojPath: join(packageRoot, "ios/App/App.xcodeproj/project.pbxproj"),
    androidGradlePath: join(packageRoot, "android/app/build.gradle"),
    ...(values["release-dir"] === undefined ? {} : { releaseDir: resolve(values["release-dir"]) }),
  };
  try {
    const names = await verifyMobilePackage(paths);
    console.log(
      `PASS: ${names.length} dist files stay remote-only; native configurations, workflows and supplied release metadata are valid.`,
    );
  } catch (error) {
    if (!(error instanceof MobilePackageVerificationError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
