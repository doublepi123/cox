// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import { constants as NodeFsConstants } from "node:fs";
import { lstat, open, unlink } from "node:fs/promises";
import { readCustomModelEntries } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Semaphore from "effect/Semaphore";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { stringify } from "yaml";
import { OMP_VERSION_GATED_SETTINGS, parseOmpSelector, type OmpSettings } from "../settings.ts";
import { isSupportedOmpVersion } from "./compatibility.ts";

export const OMP_CONFIG_OVERLAY_DIRECTORY = "config-overlays";

const ALL_MODEL_ROLES = new Set([
  "default",
  "smol",
  "slow",
  "plan",
  "task",
  "vision",
  "advisor",
  "commit",
  "tiny",
  "memory",
  "widget",
  "judge",
  "image",
  "web",
  "speech",
  "dictation",
]);

const DEFAULT_THINKING_LEVELS = new Set([
  "auto",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
]);

const MODEL_PRESET_NAME = /^[a-zA-Z][\w-]*$/;

function referencedRole(selector: string, knownModels?: ReadonlySet<string>): string | undefined {
  const parsed = parseOmpSelector(selector, knownModels);
  if (parsed === undefined) return undefined;
  if (parsed.target === "*") return "default";
  if (!parsed.target.startsWith("@")) return undefined;
  const role = parsed.target.slice(1);
  return role.length > 0 ? role : undefined;
}

const isNotFound = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";

const overlayError = (method: string, description: string, target: string) =>
  PlatformError.systemError({
    _tag: "InvalidData",
    module: "FileSystem",
    method,
    description,
    pathOrDescriptor: target,
  });

const lstatIfPresent = (fs: FileSystem.FileSystem, target: string) =>
  fs.lstat(target).pipe(Effect.catchIf(isNotFound, () => Effect.void));

export const ensureOmpPrivateDirectory = Effect.fn("ensureOmpPrivateDirectory")(function* (
  directory: string,
  label: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* lstatIfPresent(fs, directory);
  if (info === undefined) {
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const created = yield* fs.lstat(directory);
    if (created.type !== "Directory") {
      return yield* overlayError(
        "configOverlay",
        `${label} is not a directory: ${directory}`,
        directory,
      );
    }
  } else if (info.type === "SymbolicLink") {
    return yield* overlayError(
      "configOverlay",
      `${label} must not be a symbolic link: ${directory}`,
      directory,
    );
  } else if (info.type !== "Directory") {
    return yield* overlayError(
      "configOverlay",
      `${label} is not a directory: ${directory}`,
      directory,
    );
  }
  yield* fs.chmod(directory, 0o700);
});

function findRoleCycle(
  roles: Readonly<Record<string, string>>,
  knownModels?: ReadonlySet<string>,
): string | undefined {
  const edges = new Map<string, string>();
  for (const [role, selector] of Object.entries(roles)) {
    const target = referencedRole(selector, knownModels);
    if (target !== undefined) edges.set(role, target);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];
  const visit = (role: string): string | undefined => {
    if (visiting.has(role)) {
      const start = stack.indexOf(role);
      return [...stack.slice(start), role].join(" -> ");
    }
    if (visited.has(role)) return undefined;
    visiting.add(role);
    stack.push(role);
    const next = edges.get(role);
    const cycle = next === undefined ? undefined : visit(next);
    stack.pop();
    visiting.delete(role);
    visited.add(role);
    return cycle;
  };
  for (const role of edges.keys()) {
    const cycle = visit(role);
    if (cycle !== undefined) return cycle;
  }
  return undefined;
}

export function buildOmpConfigOverlay(
  settings: OmpSettings,
  version?: string | null,
): Record<string, unknown> {
  const overlay: Record<string, unknown> = {};
  if (settings.roleModels !== undefined) {
    overlay.modelRoles = { ...settings.roleModels };
  }
  if (settings.roleFallbacks !== undefined) {
    overlay.retry = {
      fallbackChains: Object.fromEntries(
        Object.entries(settings.roleFallbacks).map(([role, chain]) => [role, [...chain]]),
      ),
    };
  }
  const task: Record<string, unknown> = {};
  if (settings.agentModels !== undefined) {
    task.agentModelOverrides = { ...settings.agentModels };
  }
  if (settings.taskMaxConcurrency !== undefined) {
    task.maxConcurrency = settings.taskMaxConcurrency;
  }
  if (settings.taskMaxRecursionDepth !== undefined) {
    task.maxRecursionDepth = settings.taskMaxRecursionDepth;
  }
  if (settings.taskIsolation !== undefined) {
    task.isolation = { enabled: settings.taskIsolation };
  }
  if (
    settings.taskCapEffortAtParent !== undefined &&
    version != null &&
    isSupportedOmpVersion(version) &&
    compareSemverVersions(version, OMP_VERSION_GATED_SETTINGS.taskCapEffortAtParent) >= 0
  ) {
    task.capEffortAtParent = settings.taskCapEffortAtParent;
  }
  if (settings.prewalkEnabled !== undefined) {
    task.prewalk = settings.prewalkEnabled;
  }
  if (Object.keys(task).length > 0) {
    overlay.task = task;
  }
  if (settings.advisorEnabled !== undefined) {
    overlay.advisor = { enabled: settings.advisorEnabled };
  }
  if (settings.modelPresets !== undefined) {
    overlay.modelPresets = Object.fromEntries(
      Object.entries(settings.modelPresets).map(([name, preset]) => [
        name,
        {
          modelRoles: { ...preset.modelRoles },
          ...(preset.defaultThinkingLevel === undefined
            ? {}
            : { defaultThinkingLevel: preset.defaultThinkingLevel }),
        },
      ]),
    );
  }
  if (settings.modelPreset !== undefined) {
    overlay.modelPreset = settings.modelPreset;
  }
  const compaction: Record<string, unknown> = {};
  if (settings.compactionEnabled !== undefined) {
    compaction.enabled = settings.compactionEnabled;
  }
  if (settings.compactionThresholdPercent !== undefined) {
    compaction.thresholdPercent = settings.compactionThresholdPercent;
  }
  if (settings.compactionKeepRecentTokens !== undefined) {
    compaction.keepRecentTokens = settings.compactionKeepRecentTokens;
  }
  if (Object.keys(compaction).length > 0) {
    overlay.compaction = compaction;
  }
  if (settings.memoryBackend !== undefined) {
    overlay.memory = { backend: settings.memoryBackend };
  }
  if (settings.editMode !== undefined) {
    overlay.edit = { mode: settings.editMode };
  }
  if (settings.lspEnabled !== undefined) {
    overlay.lsp = { enabled: settings.lspEnabled };
  }
  const evaluation: Record<string, unknown> = {};
  if (settings.evalPython !== undefined) {
    evaluation.py = settings.evalPython;
  }
  if (settings.evalJavaScript !== undefined) {
    evaluation.js = settings.evalJavaScript;
  }
  if (Object.keys(evaluation).length > 0) {
    overlay.eval = evaluation;
  }
  if (settings.mcpNamespaceThreshold !== undefined) {
    overlay.mcp = { namespaceThreshold: settings.mcpNamespaceThreshold };
  }
  if (
    settings.thinkingTitles !== undefined &&
    version != null &&
    isSupportedOmpVersion(version) &&
    compareSemverVersions(version, OMP_VERSION_GATED_SETTINGS.thinkingTitles) >= 0
  ) {
    overlay.thinkingTitles = settings.thinkingTitles;
  }
  overlay.computer = { enabled: false, takeover: "refuse" };
  overlay.browser = { relay: false };
  return overlay;
}

export function validateOmpConfigSettings(settings: OmpSettings): string | undefined {
  const knownModelSlugs = new Set(
    readCustomModelEntries(settings.customModels).map((entry) => entry.slug),
  );
  const boundSlugs = settings.provider?.trim() === "cox" ? knownModelSlugs : undefined;
  const baseRoles = settings.roleModels ?? {};
  const presetEntries = Object.entries(settings.modelPresets ?? {});
  const configuredRoles = new Set([
    ...Object.keys(baseRoles),
    ...presetEntries.flatMap(([, preset]) => Object.keys(preset.modelRoles)),
  ]);
  const configuredRoleSet = new Set([...ALL_MODEL_ROLES, ...configuredRoles]);
  const validateSelector = (
    selector: string,
    context: string,
    allowedRoles: ReadonlySet<string> = ALL_MODEL_ROLES,
  ): string | undefined => {
    const trimmed = selector.trim();
    if (trimmed.length === 0) return undefined;
    const parsed = parseOmpSelector(trimmed, knownModelSlugs);
    if (parsed === undefined) return undefined;
    if (
      parsed.target.startsWith("cox/") &&
      boundSlugs !== undefined &&
      parsed.target !== "cox/*" &&
      !boundSlugs.has(parsed.target)
    ) {
      return `Oh My Pi ${context} uses model '${parsed.target}', which is not in this instance's bound Cox model list. Choose a bound model or clear the reference.`;
    }
    const role =
      parsed.target === "*"
        ? "default"
        : parsed.target.startsWith("@")
          ? parsed.target.slice(1)
          : undefined;
    if (role !== undefined && role.length > 0 && !allowedRoles.has(role)) {
      return `Oh My Pi ${context} references unknown role '@${role}'. Add the role to Cox role models or use a built-in role.`;
    }
    return undefined;
  };
  for (const [role, selector] of Object.entries(baseRoles)) {
    const error = validateSelector(selector, `role model '${role}'`, configuredRoleSet);
    if (error !== undefined) return error;
  }
  const baseCycle = findRoleCycle(baseRoles, knownModelSlugs);
  if (baseCycle !== undefined) {
    return `Oh My Pi role models form a cycle: ${baseCycle}.`;
  }
  for (const [role, chain] of Object.entries(settings.roleFallbacks ?? {})) {
    if (!role.startsWith("@")) {
      const keyError = validateSelector(role, `fallback chain key '${role}'`);
      if (keyError !== undefined) return keyError;
    }
    for (const selector of chain) {
      const error = validateSelector(selector, `fallback chain '${role}'`, configuredRoleSet);
      if (error !== undefined) return error;
    }
  }
  for (const [agent, selector] of Object.entries(settings.agentModels ?? {})) {
    const error = validateSelector(selector, `agent model '${agent}'`, configuredRoleSet);
    if (error !== undefined) return error;
  }
  for (const [name, preset] of presetEntries) {
    if (!MODEL_PRESET_NAME.test(name)) {
      return `Oh My Pi model preset name '${name}' is invalid. Use a letter followed by letters, digits, hyphens or underscores.`;
    }
    if (
      preset.defaultThinkingLevel !== undefined &&
      !DEFAULT_THINKING_LEVELS.has(preset.defaultThinkingLevel.trim())
    ) {
      return `Oh My Pi model preset '${name}' has an unsupported default thinking level '${preset.defaultThinkingLevel}'.`;
    }
    const presetRoles = new Set([...Object.keys(baseRoles), ...Object.keys(preset.modelRoles)]);
    const allowedRoles = new Set([...ALL_MODEL_ROLES, ...presetRoles, ...configuredRoles]);
    for (const [role, selector] of Object.entries(preset.modelRoles)) {
      const error = validateSelector(
        selector,
        `model preset '${name}' role '${role}'`,
        allowedRoles,
      );
      if (error !== undefined) return error;
    }
    const effectiveRoles: Record<string, string> = { ...baseRoles, ...preset.modelRoles };
    const cycle = findRoleCycle(effectiveRoles, knownModelSlugs);
    if (cycle !== undefined) {
      return `Oh My Pi model preset '${name}' roles form a cycle: ${cycle}.`;
    }
  }
  return undefined;
}

const overlayFileName = (content: string | Uint8Array) =>
  `${NodeCrypto.createHash("sha256").update(content).digest("hex").slice(0, 16)}.yml`;

export const materializeOmpConfigOverlay = Effect.fn("materializeOmpConfigOverlay")(function* (
  settings: OmpSettings,
  instanceDirectory: string,
  path: Path.Path,
  version?: string | null,
) {
  return yield* writeOverlay(buildOmpConfigOverlay(settings, version), instanceDirectory, path);
});

const writeOverlay = Effect.fnUntraced(function* (
  overlay: Record<string, unknown>,
  instanceDirectory: string,
  path: Path.Path,
) {
  const content = stringify(overlay);
  const fs = yield* FileSystem.FileSystem;
  const directory = path.resolve(instanceDirectory, OMP_CONFIG_OVERLAY_DIRECTORY);
  const overlayPath = path.resolve(directory, overlayFileName(content));
  yield* ensureOmpPrivateDirectory(instanceDirectory, "Oh My Pi instance directory");
  yield* ensureOmpPrivateDirectory(directory, "Oh My Pi config overlay directory");
  const existing = yield* lstatIfPresent(fs, overlayPath);
  if (existing !== undefined) {
    if (existing.type === "SymbolicLink") {
      return yield* overlayError(
        "configOverlay",
        `Oh My Pi config overlay must not be a symbolic link: ${overlayPath}`,
        overlayPath,
      );
    }
    if (existing.type !== "File") {
      return yield* overlayError(
        "configOverlay",
        `Oh My Pi config overlay is not a regular file: ${overlayPath}`,
        overlayPath,
      );
    }
    const existingBytes = yield* fs.readFile(overlayPath);
    const expectedBytes = new TextEncoder().encode(content);
    const contentMatches =
      existingBytes.length === expectedBytes.length &&
      expectedBytes.every((byte, index) => existingBytes[index] === byte);
    if (contentMatches && (existing.mode & 0o777) === 0o600) return overlayPath;
  }
  const temporary = yield* fs.makeTempFile({ directory, prefix: ".overlay-", suffix: ".tmp" });
  yield* Effect.gen(function* () {
    yield* fs.writeFileString(temporary, content, { mode: 0o600 });
    yield* fs.chmod(temporary, 0o600);
    yield* fs.rename(temporary, overlayPath);
  }).pipe(Effect.ensuring(fs.remove(temporary, { force: true }).pipe(Effect.ignore)));
  return overlayPath;
});

const SNAPSHOT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SNAPSHOT_SCAN_BYTES = 1024 * 1024;
const SNAPSHOT_HEADER =
  /^(?:modelRoles|retry|task|advisor|modelPresets?|compaction|memory|edit|lsp|eval|mcp|thinkingTitles|computer|browser|disabledProviders):/;
const activeSnapshots = new Map<string, number>();
const withSnapshotLock = Semaphore.makeUnsafe(1).withPermits(1);

const collectStaleSnapshots = Effect.fn("collectStaleOmpSnapshots")(function* (
  instanceDirectory: string,
  path: Path.Path,
  isBaseDirShared: Effect.Effect<boolean>,
) {
  const fs = yield* FileSystem.FileSystem;
  const directory = path.resolve(instanceDirectory, OMP_CONFIG_OVERLAY_DIRECTORY);
  const provider = path.dirname(instanceDirectory);
  for (const parent of [path.dirname(provider), provider, instanceDirectory]) {
    if ((yield* lstatIfPresent(fs, parent))?.type !== "Directory") return;
  }
  const cutoff = (yield* Clock.currentTimeMillis) - SNAPSHOT_RETENTION_MS;
  const root = yield* Effect.tryPromise(() => lstat(directory));
  if (!root.isDirectory()) return;
  for (const name of yield* fs.readDirectory(directory)) {
    if (!/^[0-9a-f]{16}\.yml$/.test(name)) continue;
    const target = path.join(directory, name);
    if (activeSnapshots.has(target)) continue;
    const stale = yield* Effect.tryPromise(async () => {
      const info = await lstat(target);
      if (
        !info.isFile() ||
        info.nlink !== 1 ||
        info.mtimeMs >= cutoff ||
        info.size > MAX_SNAPSHOT_SCAN_BYTES
      ) {
        return undefined;
      }
      const file = await open(
        target,
        NodeFsConstants.O_RDONLY |
          (NodeFsConstants.O_NOFOLLOW ?? 0) |
          (NodeFsConstants.O_NONBLOCK ?? 0),
      );
      try {
        const opened = await file.stat();
        if (opened.ino !== info.ino || opened.dev !== info.dev || opened.size !== info.size) {
          return undefined;
        }
        const bytes = await file.readFile();
        if (
          overlayFileName(bytes) !== name ||
          !SNAPSHOT_HEADER.test(bytes.toString("utf8", 0, 32))
        ) {
          return undefined;
        }
        return info;
      } finally {
        await file.close();
      }
    }).pipe(Effect.orElseSucceed(() => undefined));
    if (stale === undefined) continue;
    if (yield* isBaseDirShared) return;
    yield* Effect.tryPromise(async () => {
      const parent = await lstat(directory);
      if (!parent.isDirectory() || parent.dev !== root.dev || parent.ino !== root.ino) return;
      const current = await lstat(target);
      if (
        current.isFile() &&
        current.nlink === 1 &&
        current.ino === stale.ino &&
        current.dev === stale.dev &&
        current.ctimeMs === stale.ctimeMs
      ) {
        await unlink(target);
      }
    }).pipe(Effect.uninterruptible, Effect.ignore);
  }
});

export const acquireOmpConfigOverlay = Effect.fn("acquireOmpConfigOverlay")(function* (
  settings: OmpSettings,
  instanceDirectory: string,
  path: Path.Path,
  isBaseDirShared: Effect.Effect<boolean>,
  version?: string | null,
) {
  const target = yield* materializeOmpConfigOverlay(settings, instanceDirectory, path, version);
  yield* leaseSnapshot(target);
  yield* collectStaleSnapshots(instanceDirectory, path, isBaseDirShared).pipe(Effect.ignore);
  return target;
}, withSnapshotLock);

const leaseSnapshot = (target: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      activeSnapshots.set(target, (activeSnapshots.get(target) ?? 0) + 1);
    }),
    () =>
      Effect.sync(() => {
        const remaining = activeSnapshots.get(target)! - 1;
        if (remaining === 0) activeSnapshots.delete(target);
        else activeSnapshots.set(target, remaining);
      }),
  );

export const acquireOmpDiscoveryOverlay = Effect.fn("acquireOmpDiscoveryOverlay")(function* (
  disabledProviders: readonly unknown[],
  instanceDirectory: string,
  path: Path.Path,
) {
  const target = yield* writeOverlay({ disabledProviders }, instanceDirectory, path);
  yield* leaseSnapshot(target);
  return target;
}, withSnapshotLock);
