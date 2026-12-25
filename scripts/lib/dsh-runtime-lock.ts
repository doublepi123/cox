import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DSH_ACP_PLUS_PACKAGE_NAME,
  DSH_ACP_PLUS_TARBALL,
  DSH_PACKAGE_NAME,
  DSH_VERSION,
} from "../../packages/provider-dsh/src/server/acpSupport.ts";
import { dshRuntimeManifest } from "../../packages/provider-dsh/src/server/installation.ts";

export const DSH_RUNTIME_LOCK_PATH = fileURLToPath(
  new URL("../../packages/provider-dsh/src/server/runtime-lock.json", import.meta.url),
);
export const DSH_RUNTIME_REGISTRY = "https://registry.npmjs.org/";

const NPM_COMMON_ARGS = [
  "--strict-peer-deps",
  "--legacy-peer-deps=false",
  "--force=false",
  "--include=optional",
  "--no-fund",
  "--no-audit",
  "--workspaces=false",
] as const;
const NPM_INSTALL_ARGS = [
  "install",
  "--package-lock-only",
  "--ignore-scripts",
  `--registry=${DSH_RUNTIME_REGISTRY}`,
  ...NPM_COMMON_ARGS,
] as const;
const NPM_CI_ARGS = [
  "ci",
  "--dry-run",
  "--offline",
  "--ignore-scripts",
  ...NPM_COMMON_ARGS,
] as const;
const NPM_VIEW_ARGS = [
  "view",
  DSH_PACKAGE_NAME,
  "dist-tags.latest",
  "--prefer-online",
  `--registry=${DSH_RUNTIME_REGISTRY}`,
] as const;
const NPM_ENV_KEYS = ["PATH", "Path", "PATHEXT", "SystemRoot", "COMSPEC"] as const;

type Raw = Record<string, unknown>;
type NpmOptions = { readonly cwd: string; readonly env: NodeJS.ProcessEnv };
export type NpmRunner = (args: readonly string[], options: NpmOptions) => string;
export interface DshRuntimeLockResult {
  readonly lockPath: string;
  readonly dshVersion: string;
}
export interface UpdateDshRuntimeLockOptions {
  readonly lockPath?: string;
  readonly runNpm?: NpmRunner;
}

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const PACKAGE_VERSION =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/u;

function parseRecord(value: unknown, at: string): Raw {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${at} must be a JSON object.`);
  return value as Raw;
}

function loadRuntimeManifest(): Raw {
  const manifest = parseRecord(JSON.parse(dshRuntimeManifest()), "dshRuntimeManifest()");
  const dependencies = parseRecord(manifest.dependencies, "dshRuntimeManifest().dependencies");
  if (
    typeof manifest.name !== "string" ||
    Object.keys(dependencies).length !== 2 ||
    dependencies[DSH_PACKAGE_NAME] !== DSH_VERSION ||
    dependencies[DSH_ACP_PLUS_PACKAGE_NAME] !== DSH_ACP_PLUS_TARBALL
  )
    throw new Error("dshRuntimeManifest() does not match the pinned DeepSeek Harness runtime.");
  return manifest;
}

const runtimeManifest = loadRuntimeManifest();

function installedPackageName(path: string): string {
  const broken = () => new Error(`Invalid DSH runtime lock package path: ${path}`);
  const segments = path.split("/");
  let name = "";
  for (let index = 0; index < segments.length;) {
    if (segments[index++] !== "node_modules") throw broken();
    const first = segments[index++];
    const second = first?.startsWith("@") ? segments[index++] : undefined;
    if (!first || (first.startsWith("@") && !second)) throw broken();
    name = second ? `${first}/${second}` : first;
    if (!PACKAGE_NAME.test(name)) throw broken();
  }
  if (name === "") throw broken();
  return name;
}

export function validateDshRuntimeLock(value: unknown): void {
  const lock = parseRecord(value, "DSH runtime lock");
  if (lock.lockfileVersion !== 3) throw new Error("DSH runtime lock must use lockfileVersion 3.");
  if (lock.name !== runtimeManifest.name)
    throw new Error(`DSH runtime lock name must be ${runtimeManifest.name}.`);
  if (lock.overrides !== undefined) throw new Error("DSH runtime lock must not declare overrides.");
  const packages = parseRecord(lock.packages, "DSH runtime lock packages");
  const root = parseRecord(packages[""], "DSH runtime lock root package");
  if (root.name !== runtimeManifest.name)
    throw new Error(`DSH runtime lock root name must be ${runtimeManifest.name}.`);
  for (const field of [
    "link",
    "overrides",
    "devDependencies",
    "optionalDependencies",
    "peerDependencies",
  ] as const)
    if (root[field] !== undefined)
      throw new Error(`DSH runtime lock root must not declare ${field}.`);
  const dependencies = parseRecord(root.dependencies, "DSH runtime lock root dependencies");
  const expected = parseRecord(runtimeManifest.dependencies, "dshRuntimeManifest().dependencies");
  if (
    Object.keys(dependencies).length !== 2 ||
    Object.entries(expected).some(([name, spec]) => dependencies[name] !== spec)
  )
    throw new Error("DSH runtime lock root dependencies must match the pinned runtime manifest.");
  const installed = new Map<string, Raw>();
  for (const [path, raw] of Object.entries(packages)) {
    if (path === "") continue;
    const entry = parseRecord(raw, `DSH runtime lock package ${path}`);
    const name = installedPackageName(path);
    for (const field of ["link", "overrides"] as const)
      if (entry[field] !== undefined)
        throw new Error(`DSH runtime lock package ${path} must not declare ${field}.`);
    const version = entry.version;
    if (typeof version !== "string" || !PACKAGE_VERSION.test(version))
      throw new Error(`DSH runtime lock package ${path} must declare a valid version.`);
    const resolved = entry.resolved;
    if (typeof resolved !== "string")
      throw new Error(`DSH runtime lock package ${path} is missing its resolved source.`);
    if (name === DSH_PACKAGE_NAME && path !== `node_modules/${DSH_PACKAGE_NAME}`)
      throw new Error(`DSH runtime lock must not contain a nested ${DSH_PACKAGE_NAME} copy.`);
    if (name === DSH_ACP_PLUS_PACKAGE_NAME) {
      if (path !== `node_modules/${DSH_ACP_PLUS_PACKAGE_NAME}` || resolved !== DSH_ACP_PLUS_TARBALL)
        throw new Error(
          `DSH runtime lock must resolve ${DSH_ACP_PLUS_PACKAGE_NAME} from the approved tarball.`,
        );
    } else {
      const unscoped = name.startsWith("@") ? name.slice(name.indexOf("/") + 1) : name;
      if (resolved !== `${DSH_RUNTIME_REGISTRY}${name}/-/${unscoped}-${version}.tgz`)
        throw new Error(
          `DSH runtime lock package ${path} must resolve from ${DSH_RUNTIME_REGISTRY}.`,
        );
    }
    if (typeof entry.integrity !== "string" || !SHA512_INTEGRITY.test(entry.integrity))
      throw new Error(`DSH runtime lock package ${path} must include sha512 tarball integrity.`);
    if (
      (name === DSH_PACKAGE_NAME || name.startsWith(`${DSH_PACKAGE_NAME}-`)) &&
      version !== DSH_VERSION
    )
      throw new Error(
        `DSH runtime lock package ${path} must be version ${DSH_VERSION}, found ${version}.`,
      );
    installed.set(path, entry);
  }
  if (!installed.has(`node_modules/${DSH_PACKAGE_NAME}`))
    throw new Error(`DSH runtime lock is missing ${DSH_PACKAGE_NAME}.`);
  const bridge = installed.get(`node_modules/${DSH_ACP_PLUS_PACKAGE_NAME}`);
  if (!bridge) throw new Error(`DSH runtime lock is missing ${DSH_ACP_PLUS_PACKAGE_NAME}.`);
  const peers = parseRecord(
    bridge.peerDependencies,
    `DSH runtime lock package node_modules/${DSH_ACP_PLUS_PACKAGE_NAME} peerDependencies`,
  );
  for (const peer of Object.keys(peers))
    if (
      (peer === DSH_PACKAGE_NAME || peer.startsWith(`${DSH_PACKAGE_NAME}-`)) &&
      !installed.has(`node_modules/${peer}`)
    )
      throw new Error(`DSH runtime lock is missing top-level bridge peer ${peer}.`);
}

function parseLockText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new Error(
      `DSH runtime lock is not valid JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }
}

function runSystemNpm(args: readonly string[], options: NpmOptions): string {
  const windows = process.platform === "win32";
  const command = windows ? process.execPath : "npm";
  const argv = windows
    ? [join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), ...args]
    : [...args];
  return execFileSync(command, argv, {
    cwd: options.cwd,
    env: options.env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

async function withNpmSandbox<T>(
  run: (workspace: string, env: NodeJS.ProcessEnv) => T | Promise<T>,
): Promise<T> {
  const workspace = await mkdtemp(join(tmpdir(), "cox-dsh-runtime-lock-"));
  try {
    const home = join(workspace, "home"),
      cache = join(workspace, "cache"),
      temp = join(workspace, "tmp");
    await Promise.all([home, cache, temp].map((directory) => mkdir(directory)));
    const userConfig = join(home, "user.npmrc"),
      globalConfig = join(home, "global.npmrc");
    await Promise.all([writeFile(userConfig, ""), writeFile(globalConfig, "")]);
    const env: NodeJS.ProcessEnv = {
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TMPDIR: temp,
      TMP: temp,
      TEMP: temp,
      NO_COLOR: "1",
      npm_config_userconfig: userConfig,
      npm_config_globalconfig: globalConfig,
      npm_config_registry: DSH_RUNTIME_REGISTRY,
      npm_config_cache: cache,
      npm_config_audit: "false",
      npm_config_fund: "false",
      npm_config_update_notifier: "false",
    };
    for (const key of NPM_ENV_KEYS) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    return await run(workspace, env);
  } finally {
    await rm(workspace, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function verifyDshDependencyGraph(lockText: string, runNpm: NpmRunner): Promise<void> {
  await withNpmSandbox(async (workspace, env) => {
    await writeFile(join(workspace, "package.json"), dshRuntimeManifest());
    await writeFile(join(workspace, "package-lock.json"), lockText);
    runNpm(NPM_CI_ARGS, { cwd: workspace, env });
  });
}

export async function checkDshRuntimeLock(
  options: { readonly lockPath?: string } = {},
): Promise<DshRuntimeLockResult> {
  const lockPath = options.lockPath ?? DSH_RUNTIME_LOCK_PATH;
  let text: string;
  try {
    text = await readFile(lockPath, "utf8");
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Could not read DSH runtime lock at ${lockPath}: ${detail}`, { cause });
  }
  validateDshRuntimeLock(parseLockText(text));
  await verifyDshDependencyGraph(text, runSystemNpm);
  return { lockPath, dshVersion: DSH_VERSION };
}

export async function updateDshRuntimeLock(
  options: UpdateDshRuntimeLockOptions = {},
): Promise<DshRuntimeLockResult> {
  const lockPath = options.lockPath ?? DSH_RUNTIME_LOCK_PATH;
  const runNpm = options.runNpm ?? runSystemNpm;
  await withNpmSandbox(async (workspace, env) => {
    const latest = runNpm(NPM_VIEW_ARGS, { cwd: workspace, env }).trim();
    if (latest !== DSH_VERSION)
      throw new Error(
        `The latest npm version of ${DSH_PACKAGE_NAME} is ${latest}, but this checkout pins ${DSH_VERSION}.`,
      );
    await writeFile(
      join(workspace, "package.json"),
      `${JSON.stringify({ ...runtimeManifest, dependencies: { [DSH_PACKAGE_NAME]: DSH_VERSION } }, null, 2)}\n`,
    );
    runNpm(NPM_INSTALL_ARGS, { cwd: workspace, env });
    await writeFile(join(workspace, "package.json"), dshRuntimeManifest());
    runNpm(NPM_INSTALL_ARGS, { cwd: workspace, env });
    const lockText = await readFile(join(workspace, "package-lock.json"), "utf8");
    validateDshRuntimeLock(parseLockText(lockText));
    await verifyDshDependencyGraph(lockText, runNpm);
    const sibling = join(
      dirname(lockPath),
      `.${basename(lockPath)}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      await writeFile(sibling, lockText);
      await rename(sibling, lockPath);
    } finally {
      await rm(sibling, { force: true });
    }
  });
  return { lockPath, dshVersion: DSH_VERSION };
}
