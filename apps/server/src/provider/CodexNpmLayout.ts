import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

const MAX_PACKAGE_JSON_BYTES = 64 * 1024;

const PackageJson = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  os: Schema.Array(Schema.String),
  cpu: Schema.Array(Schema.String),
});
const decodePackageJson = Schema.decodeEffect(Schema.fromJsonString(PackageJson));

export interface PrepareCodexNpmLayoutInput {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly extracted: string;
  readonly runtime: string;
  readonly version: string;
  readonly target: string;
  readonly platform: string;
  readonly arch: string;
}

const layoutError = (detail: string, cause?: unknown): Error =>
  cause === undefined ? new Error(detail) : new Error(detail, { cause });

const isSafeEntryName = (name: string): boolean =>
  name.length > 0 &&
  name !== "." &&
  name !== ".." &&
  !name.includes("/") &&
  !name.includes("\\") &&
  !name.includes(":") &&
  !name.includes("\0");

const normalizeLayout = Effect.fn("CodexNpmLayout.normalize")(function* (input: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly platform: string;
  readonly executableNames: ReadonlySet<string>;
  readonly directory: string;
  readonly relative: string;
}): Effect.fn.Return<void, Error> {
  const { fs, path, platform, executableNames, directory, relative } = input;
  if (platform !== "win32") {
    yield* fs
      .chmod(directory, 0o755)
      .pipe(
        Effect.mapError((cause) =>
          layoutError("Could not set permissions on the Codex runtime directory.", cause),
        ),
      );
  }
  const entries = yield* fs
    .readDirectory(directory)
    .pipe(
      Effect.mapError((cause) =>
        layoutError("Could not inspect the Codex npm package layout.", cause),
      ),
    );
  for (const name of entries) {
    if (!isSafeEntryName(name))
      return yield* Effect.fail(layoutError("The Codex npm package contains an unsafe entry."));
    const entryPath = path.join(directory, name);
    const entryRelative = relative.length === 0 ? name : `${relative}/${name}`;
    const info = yield* fs
      .lstat(entryPath)
      .pipe(
        Effect.mapError((cause) =>
          layoutError("Could not inspect the Codex npm package layout.", cause),
        ),
      );
    if (info.type === "Directory") {
      yield* normalizeLayout({
        fs,
        path,
        platform,
        executableNames,
        directory: entryPath,
        relative: entryRelative,
      });
      continue;
    }
    if (info.type !== "File")
      return yield* Effect.fail(
        layoutError(`The Codex npm package contains an unsupported entry ${entryRelative}.`),
      );
    if (platform === "win32") continue;
    const executable = (info.mode & 0o111) !== 0 || executableNames.has(entryRelative);
    yield* fs
      .chmod(entryPath, executable ? 0o755 : 0o644)
      .pipe(
        Effect.mapError((cause) =>
          layoutError(
            `Could not set permissions on the Codex runtime entry ${entryRelative}.`,
            cause,
          ),
        ),
      );
  }
});

export const prepareCodexNpmLayout = Effect.fn("CodexNpmLayout.prepare")(function* (
  input: PrepareCodexNpmLayoutInput,
): Effect.fn.Return<void, Error> {
  const { fs, path, extracted, runtime, version, target, platform, arch } = input;

  if (!isSafeEntryName(target))
    return yield* Effect.fail(layoutError("The Codex npm package target is invalid."));

  const packageJsonPath = path.join(extracted, "package", "package.json");
  const packageJsonInfo = yield* fs
    .lstat(packageJsonPath)
    .pipe(
      Effect.mapError((cause) =>
        layoutError("The Codex npm package does not contain package/package.json.", cause),
      ),
    );
  if (packageJsonInfo.type !== "File" || Number(packageJsonInfo.size) > MAX_PACKAGE_JSON_BYTES)
    return yield* Effect.fail(layoutError("The Codex npm package has an invalid package.json."));

  const packageJsonText = yield* fs
    .readFileString(packageJsonPath)
    .pipe(
      Effect.mapError((cause) =>
        layoutError("Could not read the Codex npm package package.json.", cause),
      ),
    );
  const packageJson = yield* decodePackageJson(packageJsonText).pipe(
    Effect.mapError((cause) =>
      layoutError("The Codex npm package has an invalid package.json.", cause),
    ),
  );
  const expectedPlatformPackage = `${version}-${platform}-${arch}`;
  if (
    packageJson.name !== "@openai/codex" ||
    packageJson.version !== expectedPlatformPackage ||
    packageJson.os.length !== 1 ||
    packageJson.os[0] !== platform ||
    packageJson.cpu.length !== 1 ||
    packageJson.cpu[0] !== arch
  )
    return yield* Effect.fail(
      layoutError(`The Codex npm package does not match @openai/codex@${expectedPlatformPackage}.`),
    );

  const runtimeInfo = yield* fs
    .lstat(runtime)
    .pipe(
      Effect.mapError((cause) => layoutError("The Codex runtime directory is unavailable.", cause)),
    );
  if (runtimeInfo.type !== "Directory")
    return yield* Effect.fail(layoutError("The Codex runtime path is not a directory."));
  const existingRuntimeEntries = yield* fs
    .readDirectory(runtime)
    .pipe(
      Effect.mapError((cause) => layoutError("Could not read the Codex runtime directory.", cause)),
    );
  if (existingRuntimeEntries.length > 0)
    return yield* Effect.fail(layoutError("The Codex runtime directory must be empty."));

  const vendorRoot = path.join(extracted, "package", "vendor", target);
  const vendorInfo = yield* fs
    .lstat(vendorRoot)
    .pipe(
      Effect.mapError((cause) =>
        layoutError(`The Codex npm package does not contain vendor/${target}.`, cause),
      ),
    );
  if (vendorInfo.type !== "Directory")
    return yield* Effect.fail(
      layoutError(`The Codex npm package vendor/${target} is not a directory.`),
    );
  const vendorEntries = yield* fs
    .readDirectory(vendorRoot)
    .pipe(
      Effect.mapError((cause) =>
        layoutError(`Could not read the Codex npm package vendor/${target}.`, cause),
      ),
    );
  if (vendorEntries.length === 0)
    return yield* Effect.fail(layoutError(`The Codex npm package vendor/${target} is empty.`));
  if (vendorEntries.some((name) => !isSafeEntryName(name)))
    return yield* Effect.fail(layoutError("The Codex npm package contains an unsafe entry."));

  for (const name of vendorEntries) {
    yield* fs
      .rename(path.join(vendorRoot, name), path.join(runtime, name))
      .pipe(
        Effect.mapError((cause) =>
          layoutError(`Could not move the Codex npm package entry ${name}.`, cause),
        ),
      );
  }

  const suffix = platform === "win32" ? ".exe" : "";
  const executableNames = new Set([
    `bin/codex${suffix}`,
    `bin/codex-code-mode-host${suffix}`,
    `codex-path/rg${suffix}`,
  ]);
  yield* normalizeLayout({
    fs,
    path,
    platform,
    executableNames,
    directory: runtime,
    relative: "",
  });
});
