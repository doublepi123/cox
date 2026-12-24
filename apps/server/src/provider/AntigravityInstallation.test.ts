import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Layer from "effect/Layer";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as NodeZlib from "node:zlib";

import * as AntigravityInstallation from "./AntigravityInstallation.ts";
import { antigravityCliManifestUrl } from "./antigravityRelease.ts";

const cliContents = "antigravity cli\n";
const previousVersion = "1.5.30";
const nextVersion = "1.6.0";
const downloadRoot = "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.0-1/";
const encodeJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface TarEntry {
  readonly name: string;
  readonly contents?: string;
  readonly type?: "0" | "2";
  readonly linkName?: string;
}

function tarHeader({ name, type = "0", linkName = "" }: TarEntry, size: number) {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, "utf8");
  header.write("0000755\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write(`${size.toString(8).padStart(11, "0")}\0`, 124);
  header.write("00000000000\0", 136);
  header.fill(" ", 148, 156);
  header.write(type, 156);
  header.write(linkName, 157, 100, "utf8");
  header.write("ustar\0", 257);
  header.write("00", 263);
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148);
  return header;
}

function tarGz(entries: ReadonlyArray<TarEntry>) {
  const blocks = entries.flatMap((entry) => {
    const body = Buffer.from(entry.type === "2" ? "" : (entry.contents ?? ""));
    return [tarHeader(entry, body.length), body, Buffer.alloc((512 - (body.length % 512)) % 512)];
  });
  return NodeZlib.gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const archives = {
  complete: tarGz([{ name: "antigravity", contents: cliContents }]),
  extraEntry: tarGz([
    { name: "antigravity", contents: cliContents },
    { name: "README", contents: "extra" },
  ]),
  wrongName: tarGz([{ name: "agy", contents: cliContents }]),
  traversal: tarGz([{ name: "../antigravity", contents: cliContents }]),
  symlink: tarGz([{ name: "antigravity", type: "2", linkName: "/bin/sh" }]),
};

// Linux platform mocks cannot enforce POSIX exec bits on NTFS; use the host platform.
const hostPlatform: NodeJS.Platform =
  HostProcess.Platform.defaultValue() === "win32" ? "win32" : "linux";
const windowsHost = hostPlatform === "win32";
const completeArchive = windowsHost ? Buffer.from(cliContents) : archives.complete;
const cliName = windowsHost ? "antigravity.exe" : "antigravity";
const executableName = windowsHost ? "agy_acp_server.exe" : "agy_acp_server.par";
const harnessName = windowsHost ? "localharness_external.exe" : "localharness_external";

const sha512 = Effect.fn("test.sha512")(function* (bytes: Uint8Array) {
  const digest = yield* Digest.Digest;
  return Hex.encode(yield* digest.digest(Digest.sha512, bytes).pipe(Effect.orDie));
});

const manifestFor = Effect.fn("test.antigravityManifest")(function* (
  archive: Uint8Array = completeArchive,
  platform: NodeJS.Platform = hostPlatform,
) {
  return {
    version: nextVersion,
    url: `${downloadRoot}${platform === "win32" ? "cli_windows_x64.exe" : "cli_linux_x64.tar.gz"}`,
    sha512: yield* sha512(archive),
  };
});

const writeRelease = Effect.fn("test.writeAntigravityRelease")(function* (
  managedDirectory: string,
  release: { readonly version: string; readonly sha512: string; readonly name?: string },
  active = true,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const name = release.name ?? cliName;
  const directory = path.join(managedDirectory, "versions", release.version);
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(path.join(directory, name), cliContents, { mode: 0o755 });
  yield* fs.writeFileString(
    path.join(directory, ".install-complete.json"),
    encodeJsonString({
      version: release.version,
      sha512: release.sha512,
      executable: { name, bytes: Buffer.byteLength(cliContents) },
    }),
  );
  if (active) {
    yield* fs.writeFileString(
      path.join(managedDirectory, "active.json"),
      encodeJsonString({ version: release.version }),
    );
  }
});

const writeLegacyRelease = Effect.fn("test.writeLegacyAntigravityRelease")(function* (
  managedDirectory: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const releaseId = "1".repeat(64);
  const directory = path.join(managedDirectory, "versions", releaseId);
  yield* fs.makeDirectory(directory, { recursive: true });
  yield* fs.writeFileString(path.join(directory, executableName), "legacy server", {
    mode: 0o755,
  });
  yield* fs.writeFileString(path.join(directory, harnessName), "legacy harness", { mode: 0o755 });
  yield* fs.writeFileString(
    path.join(directory, ".install-complete.json"),
    encodeJsonString({
      releaseId,
      version: "1.4.1",
      executable: { name: executableName, bytes: 13 },
      harness: { name: harnessName, bytes: 14 },
    }),
  );
  yield* fs.writeFileString(
    path.join(managedDirectory, "active.json"),
    encodeJsonString({ releaseId }),
  );
  return directory;
});

interface HarnessOptions {
  readonly baseDir?: string;
  readonly manifest?: unknown;
  readonly manifestStatus?: number;
  readonly archive?: Buffer;
  readonly body?: Stream.Stream<Uint8Array> | undefined;
  readonly download?: (
    request: HttpClientRequest.HttpClientRequest,
  ) => HttpClientResponse.HttpClientResponse;
  readonly contentLength?: number;
  readonly contentEncoding?: string;
  readonly platform?: NodeJS.Platform;
  readonly arch?: NodeJS.Architecture;
  readonly path?: string;
  readonly previous?: boolean;
  readonly fileSystem?: FileSystem.FileSystem;
  readonly spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly validate?: AntigravityInstallation.AntigravityInstallationOptions["validate"];
  readonly useDefaultValidation?: boolean;
}

const makeHarness = Effect.fn("test.makeAntigravityInstallation")(function* (
  options: HarnessOptions = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir =
    options.baseDir ?? (yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-test-" }));
  const platform = options.platform ?? hostPlatform;
  const arch = options.arch ?? "x64";
  const archive = options.archive ?? completeArchive;
  const manifest =
    options.manifest === undefined ? yield* manifestFor(archive, platform) : options.manifest;
  const manifestUrl = antigravityCliManifestUrl(platform, arch);
  const managedDirectory = path.join(baseDir, "tools", "antigravity-acp", `${platform}-${arch}`);
  if (options.baseDir === undefined && !windowsHost) {
    const versionsDir = path.join(managedDirectory, "versions");
    yield* Effect.addFinalizer(() =>
      fs.readDirectory(versionsDir).pipe(
        Effect.flatMap((entries) =>
          Effect.forEach(entries, (entry) =>
            fs.chmod(path.join(versionsDir, entry), 0o700).pipe(Effect.ignore),
          ),
        ),
        Effect.ignore,
      ),
    );
  }
  if (options.previous) {
    yield* writeRelease(managedDirectory, {
      version: previousVersion,
      sha512: yield* sha512(Buffer.from("previous")),
      name: platform === "win32" ? "antigravity.exe" : "antigravity",
    });
  }
  const stagingReleased = yield* Deferred.make<void>();
  const requests: string[] = [];
  const validations: Array<{
    executable: AntigravityInstallation.AntigravityExecutable;
    version: string;
  }> = [];
  const installationFs = options.fileSystem ?? fs;
  const trackedFs = FileSystem.FileSystem.of({
    ...installationFs,
    makeTempDirectoryScoped: (settings) =>
      settings?.prefix === ".install-"
        ? Effect.acquireRelease(installationFs.makeTempDirectory(settings), (directory) =>
            fs
              .remove(directory, { recursive: true, force: true })
              .pipe(Effect.orDie, Effect.andThen(Deferred.succeed(stagingReleased, undefined))),
          )
        : installationFs.makeTempDirectoryScoped(settings),
  });
  const installation = yield* AntigravityInstallation.makeAntigravityInstallation({
    baseDir,
    ...(options.useDefaultValidation
      ? {}
      : {
          validate: (executable: AntigravityInstallation.AntigravityExecutable, version: string) =>
            Effect.sync(() => validations.push({ executable, version })).pipe(
              Effect.andThen(options.validate?.(executable, version) ?? Effect.void),
            ),
        }),
  }).pipe(
    options.spawner
      ? Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, options.spawner)
      : (effect) => effect,
    Effect.provideService(FileSystem.FileSystem, trackedFs),
    Effect.provideService(HostProcess.Platform, platform),
    Effect.provideService(HostProcess.Architecture, arch),
    Effect.provideService(HostProcess.Environment, { PATH: options.path ?? "" }),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.sync(() => {
          requests.push(request.url);
          if (request.url === manifestUrl) {
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify(manifest), {
                status: options.manifestStatus ?? 200,
                headers: { "content-type": "application/json" },
              }),
            );
          }
          if (options.download) return options.download(request);
          const response = HttpClientResponse.fromWeb(
            request,
            new Response(null, {
              headers: {
                ...(options.contentLength === undefined
                  ? {}
                  : { "content-length": String(options.contentLength) }),
                ...(options.contentEncoding === undefined
                  ? {}
                  : { "content-encoding": options.contentEncoding }),
              },
            }),
          );
          return Object.defineProperty(response, "stream", {
            value:
              options.body ??
              Stream.make(archive.subarray(0, 31), archive.subarray(31, 49), archive.subarray(49)),
          });
        }),
      ),
    ),
  );
  const downloads = () => requests.filter((url) => url !== manifestUrl);
  return {
    installation,
    fs,
    path,
    baseDir,
    requests,
    downloads,
    manifestUrl,
    validations,
    stagingReleased,
  };
});

const terminalState = (installation: AntigravityInstallation.AntigravityInstallation["Service"]) =>
  installation.changes.pipe(
    Stream.filter((state) => ["succeeded", "failed", "cancelled"].includes(state.phase)),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

const expectPreviousRelease = Effect.fn("test.expectPreviousAntigravityRelease")(function* (
  installation: AntigravityInstallation.AntigravityInstallation["Service"],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const resolved = yield* installation.resolve();
  expect(resolved).toMatchObject({ version: previousVersion, harnessPath: null });
  expect(resolved.managedVersionDirectory).toBe(
    path.join(installation.managedDirectory, "versions", previousVersion),
  );
  expect(yield* fs.readFileString(resolved.executablePath)).toBe(cliContents);
  expect((yield* installation.state).installedVersion).toBe(previousVersion);
});

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("Antigravity installation", (it) => {
  it.effect("reports missing Node before downloading the CLI", () =>
    Effect.gen(function* () {
      const { installation, downloads, validations } = yield* makeHarness();
      yield* installation.start;
      expect(yield* terminalState(installation)).toMatchObject({
        phase: "failed",
        message: expect.stringContaining("Install Node.js"),
      });
      expect(downloads()).toEqual([]);
      expect(validations).toEqual([]);
    }).pipe(Effect.provideService(HostProcess.IsExecutable, true)),
  );

  it.effect("installs the manifest release after verifying it and keeps one release", () =>
    Effect.gen(function* () {
      const enteredValidation = yield* Deferred.make<void>();
      const finishValidation = yield* Deferred.make<void>();
      const { installation, fs, path, validations, requests, manifestUrl, stagingReleased } =
        yield* makeHarness({
          previous: true,
          validate: () =>
            Deferred.succeed(enteredValidation, undefined).pipe(
              Effect.andThen(Deferred.await(finishValidation)),
            ),
        });
      const initial = yield* installation.changes.pipe(
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      expect(initial).toMatchObject({
        phase: "idle",
        installedVersion: previousVersion,
        source: "managed",
      });
      const started = yield* installation.start;
      expect(started).toMatchObject({ phase: "downloading", downloadedBytes: 0 });
      yield* Deferred.await(enteredValidation);
      yield* expectPreviousRelease(installation);
      expect((yield* installation.state).version).toBe(nextVersion);
      const validation = validations[0];
      if (!validation) return yield* Effect.die("Expected runtime validation.");
      expect(validation).toMatchObject({
        version: nextVersion,
        executable: { harnessPath: null, version: nextVersion },
      });
      expect(yield* fs.readFileString(validation.executable.executablePath)).toBe(cliContents);

      yield* Deferred.succeed(finishValidation, undefined);
      expect(yield* terminalState(installation)).toMatchObject({
        phase: "succeeded",
        operationId: started.operationId,
        downloadedBytes: completeArchive.byteLength,
        installedVersion: nextVersion,
        source: "managed",
      });
      yield* Deferred.await(stagingReleased);
      const selected = yield* installation.resolve();
      expect(selected).toMatchObject({
        source: "managed",
        version: nextVersion,
        harnessPath: null,
      });
      expect(path.basename(selected.executablePath)).toBe(cliName);
      expect(yield* fs.readFileString(selected.executablePath)).toBe(cliContents);
      expect(yield* fs.readDirectory(path.join(installation.managedDirectory, "versions"))).toEqual(
        [nextVersion],
      );
      expect(requests).toEqual([manifestUrl, (yield* manifestFor()).url]);
    }),
  );

  it.effect("reports the latest manifest version for update checks", () =>
    Effect.gen(function* () {
      const { installation, requests, manifestUrl } = yield* makeHarness({ previous: true });
      expect(yield* installation.latestVersion).toBe(nextVersion);
      expect(yield* installation.state).toMatchObject({
        version: nextVersion,
        installedVersion: previousVersion,
      });
      expect(requests).toEqual([manifestUrl]);
      const unavailable = yield* makeHarness({ manifestStatus: 503 });
      expect(yield* unavailable.installation.latestVersion).toBeNull();
    }),
  );

  it.effect("accepts an encoded Content-Length when the body is compressed", () =>
    Effect.gen(function* () {
      const { installation, validations } = yield* makeHarness({
        contentLength: completeArchive.byteLength - 10,
        contentEncoding: "gzip",
      });
      yield* installation.start;
      expect((yield* terminalState(installation)).phase).toBe("succeeded");
      expect(validations).toHaveLength(1);
    }),
  );

  it.effect("resumes a download after the connection drops mid-stream", () =>
    Effect.gen(function* () {
      const archive = completeArchive;
      const dropAfter = 10;
      let attempts = 0;
      const { installation } = yield* makeHarness({
        archive,
        previous: true,
        download: (request) => {
          attempts += 1;
          const range = /^bytes=(\d+)-$/u.exec(request.headers["range"] ?? "");
          const start = range ? Number(range[1]) : 0;
          const body = archive.subarray(start);
          const response = HttpClientResponse.fromWeb(
            request,
            new Response(null, {
              status: range ? 206 : 200,
              headers: {
                "accept-ranges": "bytes",
                etag: '"antigravity-test"',
                "content-length": String(body.byteLength),
                ...(range
                  ? {
                      "content-range": `bytes ${start}-${archive.byteLength - 1}/${archive.byteLength}`,
                    }
                  : {}),
              },
            }),
          );
          const stream =
            attempts === 1
              ? Stream.make(body.subarray(0, dropAfter)).pipe(
                  Stream.concat(
                    Stream.fail(
                      new HttpClientError.HttpClientError({
                        reason: new HttpClientError.DecodeError({
                          request,
                          response,
                          cause: new TypeError("terminated"),
                        }),
                      }),
                    ),
                  ),
                )
              : Stream.make(body);
          return Object.defineProperty(response, "stream", { value: stream });
        },
      });
      yield* installation.start;
      expect(yield* terminalState(installation)).toMatchObject({
        phase: "succeeded",
        installedVersion: nextVersion,
      });
      expect(attempts).toBe(2);
    }),
  );

  it.effect.each([
    { name: "checksum mismatch", manifest: { sha512: "2".repeat(128) } },
    { name: "short download", contentLength: completeArchive.byteLength + 1 },
    { name: "oversized download", contentLength: completeArchive.byteLength - 1 },
    { name: "a release older than Cox supports", manifest: { version: "1.5.0" } },
    {
      name: "a download outside Google's bucket",
      manifest: { url: "https://example.com/cli_linux_x64.tar.gz" },
    },
    { name: "a malformed manifest", manifest: { sha512: undefined } },
    { name: "an unavailable manifest", manifestStatus: 404 },
  ])("rejects $name before runtime validation", ({ name: _name, manifest, ...options }) =>
    Effect.gen(function* () {
      const { installation, validations, fs, path } = yield* makeHarness({
        ...options,
        ...(manifest === undefined ? {} : { manifest: { ...(yield* manifestFor()), ...manifest } }),
        previous: true,
      });
      yield* installation.start;
      const state = yield* terminalState(installation);
      expect(state.phase).toBe("failed");
      expect(state.message).toBeTruthy();
      expect(validations).toEqual([]);
      yield* expectPreviousRelease(installation);
      expect(yield* fs.readDirectory(path.join(installation.managedDirectory, "versions"))).toEqual(
        [previousVersion],
      );
    }),
  );

  for (const { name, archive } of [
    { name: "an extra archive entry", archive: archives.extraEntry },
    { name: "a renamed executable", archive: archives.wrongName },
    { name: "path traversal", archive: archives.traversal },
    { name: "a symbolic link", archive: archives.symlink },
  ]) {
    it.effect.skipIf(windowsHost)(`rejects ${name} in the archive before runtime validation`, () =>
      Effect.gen(function* () {
        const { installation, validations, stagingReleased, fs, path } = yield* makeHarness({
          archive,
          previous: true,
        });
        yield* installation.start;
        expect(yield* terminalState(installation)).toMatchObject({
          phase: "failed",
          message: expect.stringContaining("Nothing was installed"),
        });
        expect(validations).toEqual([]);
        yield* Deferred.await(stagingReleased);
        yield* expectPreviousRelease(installation);
        expect(
          yield* fs.readDirectory(path.join(installation.managedDirectory, "versions")),
        ).toEqual([previousVersion]);
      }),
    );
  }

  it.effect("syncs managed state when active.json changes outside the process", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const { installation } = yield* makeHarness({ previous: true });
      expect(yield* installation.state).toMatchObject({
        source: "managed",
        installedVersion: previousVersion,
        canRemove: true,
      });
      const nextVersion = "1.5.40";
      yield* writeRelease(installation.managedDirectory, {
        version: nextVersion,
        sha512: yield* sha512(Buffer.from("next")),
        name: cliName,
      });
      const resolved = yield* installation.resolve();
      expect(resolved).toMatchObject({ source: "managed", version: nextVersion });
      expect(yield* installation.state).toMatchObject({
        source: "managed",
        installedVersion: nextVersion,
        executablePath: resolved.executablePath,
        canRemove: true,
      });

      // Removing the active pointer externally clears the installed state but keeps removal
      // available while the versions directory still holds runtimes.
      yield* fs.remove(path.join(installation.managedDirectory, "active.json"), { force: true });
      expect(yield* installation.resolve().pipe(Effect.option)).toEqual(Option.none());
      expect(yield* installation.state).toMatchObject({
        source: null,
        installedVersion: null,
        executablePath: null,
        canRemove: true,
      });
    }),
  );

  it.effect(
    "offers no removal when the managed directory holds only an empty versions folder",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-test-" });
        yield* fs.makeDirectory(
          path.join(baseDir, "tools", "antigravity-acp", `${hostPlatform}-x64`, "versions"),
          { recursive: true },
        );
        const { installation } = yield* makeHarness({ baseDir });
        expect((yield* installation.state).canRemove).toBe(false);
      }),
  );

  it.effect.skipIf(hostPlatform === "win32" || process.getuid?.() === 0)(
    "still offers removal when a nonempty versions folder cannot be listed",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-test-" });
        const versionsDir = path.join(
          baseDir,
          "tools",
          "antigravity-acp",
          `${hostPlatform}-x64`,
          "versions",
        );
        yield* fs.makeDirectory(path.join(versionsDir, ".install-partial"), { recursive: true });
        yield* fs.chmod(versionsDir, 0o300);
        yield* Effect.addFinalizer(() => fs.chmod(versionsDir, 0o700).pipe(Effect.ignore));
        const { installation } = yield* makeHarness({ baseDir });
        expect((yield* installation.state).canRemove).toBe(true);
      }),
  );

  it.effect("migrates a legacy ACP runtime pointer to the CLI and prunes the old release", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-legacy-test-" });
      const managedDirectory = path.join(
        baseDir,
        "tools",
        "antigravity-acp",
        `${hostPlatform}-x64`,
      );
      yield* writeLegacyRelease(managedDirectory);
      const { installation, stagingReleased } = yield* makeHarness({ baseDir });
      expect(yield* installation.state).toMatchObject({
        phase: "idle",
        installedVersion: null,
        canRemove: true,
        message: expect.stringContaining("not installed"),
      });
      expect(yield* installation.resolve().pipe(Effect.flip)).toMatchObject({
        operation: "resolve",
        detail: expect.stringContaining("not installed"),
      });
      yield* installation.start;
      expect(yield* terminalState(installation)).toMatchObject({
        phase: "succeeded",
        installedVersion: nextVersion,
      });
      yield* Deferred.await(stagingReleased);
      expect(yield* fs.readDirectory(path.join(managedDirectory, "versions"))).toEqual([
        nextVersion,
      ]);
      expect((yield* installation.resolve()).version).toBe(nextVersion);
      yield* installation.remove();
      expect(yield* fs.exists(managedDirectory)).toBe(false);
    }),
  );

  it.effect.each(["download", "release record", "active pointer"] as const)(
    "preserves the old runtime after an ENOSPC error writing the %s",
    (stage) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const noSpace = PlatformError.systemError({
          _tag: "Unknown",
          module: "FileSystem",
          method: "write",
          description: "ENOSPC: no space left on device",
        });
        const fileSystem = FileSystem.FileSystem.of({
          ...fs,
          sink: (target, options) =>
            stage === "download" && /download\.(?:tar\.gz|exe)$/u.test(target)
              ? fs.sink(target, options).pipe(Sink.mapInputEffect(() => Effect.fail(noSpace)))
              : fs.sink(target, options),
          writeFileString: (target, content, options) =>
            (stage === "active pointer" && target.endsWith("contents.tmp")) ||
            (stage === "release record" && target.endsWith(".install-complete.json"))
              ? Effect.fail(noSpace)
              : fs.writeFileString(target, content, options),
        });
        const { installation, stagingReleased, path } = yield* makeHarness({
          previous: true,
          fileSystem,
        });
        yield* installation.start;
        expect((yield* terminalState(installation)).phase).toBe("failed");
        yield* Deferred.await(stagingReleased);
        yield* expectPreviousRelease(installation);
        expect(
          yield* fs.readDirectory(path.join(installation.managedDirectory, "versions")),
        ).toEqual([previousVersion]);
        expect(yield* fs.readDirectory(installation.managedDirectory)).toEqual([
          "active.json",
          "versions",
        ]);
      }),
  );

  it.effect.each(["downloading", "extracting", "verifying"] as const)(
    "cancels during %s and waits for open resources to close",
    (phase) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const interrupted = yield* Deferred.make<void>();
        const barrier = Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined)),
        );
        const { installation, stagingReleased, path, validations } = yield* makeHarness({
          previous: true,
          platform: phase === "extracting" ? "linux" : hostPlatform,
          ...(phase === "extracting" ? { archive: archives.complete } : {}),
          body:
            phase === "downloading"
              ? Stream.concat(
                  Stream.make(completeArchive.subarray(0, 31)),
                  Stream.fromEffect(barrier.pipe(Effect.as(completeArchive.subarray(31)))),
                )
              : undefined,
          validate: phase === "verifying" ? () => barrier : undefined,
          spawner: ChildProcessSpawner.make((command) =>
            phase === "extracting" &&
            ChildProcess.isStandardCommand(command) &&
            command.args.includes("-xzf")
              ? barrier.pipe(Effect.andThen(spawner.spawn(command)))
              : spawner.spawn(command),
          ),
        });
        const started = yield* installation.start;
        yield* Deferred.await(entered);
        expect((yield* installation.state).phase).toBe(phase);
        expect(
          (yield* installation.cancel(started.operationId ?? "missing-operation-id")).phase,
        ).toBe("cancelled");
        yield* Deferred.await(interrupted);
        yield* Deferred.await(stagingReleased);
        yield* expectPreviousRelease(installation);
        expect(validations).toHaveLength(phase === "verifying" ? 1 : 0);
        expect(
          yield* fs.readDirectory(path.join(installation.managedDirectory, "versions")),
        ).toEqual([previousVersion]);
      }),
  );

  it.effect.each([
    { name: "the committed install", restart: false },
    { name: "a newer install", restart: true },
  ])("does not fail $name when old pointer cleanup fails", (testCase) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cleanupStarted = yield* Deferred.make<void>();
      const releaseCleanup = yield* Deferred.make<void>();
      const nextValidationStarted = yield* Deferred.make<void>();
      const releaseNextValidation = yield* Deferred.make<void>();
      const firstWorker = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
      const cleanupError = PlatformError.systemError({
        _tag: "PermissionDenied",
        module: "FileSystem",
        method: "remove",
        description: "EPERM: pointer temp directory is in use",
      });
      let firstPointer = true;
      let validationCount = 0;
      const { installation, stagingReleased } = yield* makeHarness({
        previous: true,
        validate: () => {
          validationCount += 1;
          return validationCount === 2
            ? Deferred.succeed(nextValidationStarted, undefined).pipe(
                Effect.andThen(Deferred.await(releaseNextValidation)),
              )
            : Effect.void;
        },
        fileSystem: FileSystem.FileSystem.of({
          ...fs,
          makeTempDirectoryScoped: (settings) => {
            if (settings?.prefix !== "active.json." || !firstPointer) {
              return fs.makeTempDirectoryScoped(settings);
            }
            firstPointer = false;
            return Effect.fiber.pipe(
              Effect.tap((worker) => Deferred.succeed(firstWorker, worker)),
              Effect.andThen(
                Effect.acquireRelease(fs.makeTempDirectory(settings), () =>
                  Deferred.succeed(cleanupStarted, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseCleanup)),
                    Effect.andThen(Effect.die(cleanupError)),
                  ),
                ),
              ),
            );
          },
        }),
      });
      yield* Effect.gen(function* () {
        const first = yield* installation.start;
        yield* Deferred.await(cleanupStarted);
        expect(yield* installation.state).toMatchObject({
          operationId: first.operationId,
          phase: "succeeded",
          installedVersion: nextVersion,
        });
        const current = testCase.restart ? yield* installation.start : first;
        if (testCase.restart) yield* Deferred.await(nextValidationStarted);

        yield* Deferred.succeed(releaseCleanup, undefined);
        yield* Fiber.await(yield* Deferred.await(firstWorker));
        yield* Deferred.await(stagingReleased);
        expect(yield* installation.state).toMatchObject({
          operationId: current.operationId,
          phase: testCase.restart ? "verifying" : "succeeded",
          installedVersion: nextVersion,
        });
        expect((yield* installation.resolve()).version).toBe(nextVersion);

        yield* Deferred.succeed(releaseNextValidation, undefined);
        expect(yield* terminalState(installation)).toMatchObject({
          operationId: current.operationId,
          phase: "succeeded",
          installedVersion: nextVersion,
        });
      }).pipe(
        Effect.ensuring(
          Deferred.succeed(releaseCleanup, undefined).pipe(
            Effect.andThen(Deferred.succeed(releaseNextValidation, undefined)),
          ),
        ),
      );
    }),
  );

  it.effect(
    "shares one install across callers and keeps it alive after the caller scope closes",
    () =>
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { installation, downloads, stagingReleased } = yield* makeHarness({
          body: Stream.fromEffect(
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.as(completeArchive),
            ),
          ),
        });
        const callerScope = yield* Scope.make();
        const started = yield* installation.start.pipe(Scope.provide(callerScope));
        yield* Deferred.await(entered);
        yield* Scope.close(callerScope, Exit.void);
        const concurrent = yield* Effect.all([installation.start, installation.start], {
          concurrency: "unbounded",
        });
        expect(concurrent.map((state) => state.operationId)).toEqual([
          started.operationId,
          started.operationId,
        ]);
        expect(
          yield* installation.changes.pipe(Stream.runHead, Effect.map(Option.getOrThrow)),
        ).toMatchObject({ phase: "downloading", operationId: started.operationId });
        yield* Deferred.succeed(release, undefined);
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        yield* Deferred.await(stagingReleased);

        const next = yield* installation.start;
        expect(next.operationId).not.toBe(started.operationId);
        expect(
          yield* installation
            .cancel(started.operationId ?? "missing-operation-id")
            .pipe(Effect.flip),
        ).toMatchObject({ operation: "cancel" });
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        expect(downloads()).toHaveLength(1);
      }),
  );

  it.effect("re-signs the Intel Mac CLI ad hoc before validation", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const real = yield* ChildProcessSpawner.ChildProcessSpawner;
      const signed: Array<ReadonlyArray<string>> = [];
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.gen(function* () {
          if (!ChildProcess.isStandardCommand(command) || command.command !== "/usr/bin/codesign")
            return yield* real.spawn(command);
          const args = command.args.map(String);
          signed.push([String(command.command), ...args]);
          for (const file of args.slice(3)) {
            yield* fs.writeFileString(file, "signature", { flag: "a" });
          }
          return ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(900_000_301),
            exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(0)),
            isRunning: Effect.succeed(false),
            kill: () => Effect.void,
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.empty,
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          });
        }).pipe(Effect.orDie),
      );
      const { installation, validations } = yield* makeHarness({
        platform: "darwin",
        arch: "x64",
        archive: archives.complete,
        spawner,
      });
      yield* installation.start;
      expect((yield* terminalState(installation)).phase).toBe("succeeded");
      expect(signed).toEqual([
        ["/usr/bin/codesign", "--force", "--sign", "-", validations[0]?.executable.executablePath],
      ]);
      const selected = yield* installation.resolve();
      expect(yield* fs.readFileString(selected.executablePath)).toBe(`${cliContents}signature`);
    }),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "accepts the agy CLI without a harness sibling but still requires one for other binaries",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-cli-test-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const cliDirectory = path.join(baseDir, "cli");
        yield* fs.makeDirectory(cliDirectory);
        const cli = path.join(cliDirectory, "antigravity");
        const alias = path.join(cliDirectory, "agy");
        const other = path.join(cliDirectory, "custom-acp");
        yield* fs.writeFileString(
          cli,
          "#!/bin/sh\ncase \"$1\" in\n--version) printf '1.5.18\\n';;\nacp) exit 0;;\n*) exit 1;;\nesac\n",
          { mode: 0o755 },
        );
        yield* fs.symlink(cli, alias);
        yield* fs.writeFileString(other, "other", { mode: 0o755 });
        const { installation } = yield* makeHarness({ baseDir });

        expect(yield* installation.resolve(cli)).toMatchObject({
          executablePath: cli,
          harnessPath: null,
          source: "override",
          version: null,
        });
        expect(yield* installation.resolve(alias)).toMatchObject({
          executablePath: alias,
          harnessPath: null,
        });
        expect(yield* installation.resolve("agy", { PATH: cliDirectory })).toMatchObject({
          executablePath: alias,
          harnessPath: null,
        });
        expect(yield* installation.resolve(other).pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });

        const shims = path.join(baseDir, "shims");
        const mise = path.join(baseDir, "mise");
        yield* fs.makeDirectory(shims);
        yield* fs.writeFileString(mise, "mise", { mode: 0o755 });
        yield* fs.symlink(mise, path.join(shims, "agy"));
        expect(yield* installation.resolve("agy", { PATH: shims })).toMatchObject({
          executablePath: path.join(shims, "agy"),
          harnessPath: null,
        });

        const { installation: windows } = yield* makeHarness({ baseDir, platform: "win32" });
        for (const name of ["agy.EXE", "agy.cmd"]) {
          const windowsDirectory = path.join(baseDir, `windows-${name}`);
          yield* fs.makeDirectory(windowsDirectory);
          yield* fs.writeFileString(path.join(windowsDirectory, name), "cli");
          expect(yield* windows.resolve("agy", { PATH: windowsDirectory })).toMatchObject({
            executablePath: path.join(windowsDirectory, name),
            harnessPath: null,
          });
        }
      }),
  );

  // The mocked Linux PATH walk needs POSIX paths; Windows temp paths contain colons.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "honors explicit paths and reports invalid overrides without falling back",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-path-test-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const externalDirectory = path.join(baseDir, "external");
        const externalExecutable = path.join(externalDirectory, executableName);
        const externalHarness = path.join(externalDirectory, harnessName);
        yield* fs.makeDirectory(externalDirectory);
        yield* fs.writeFileString(externalExecutable, "external server", { mode: 0o755 });
        yield* fs.writeFileString(externalHarness, "external harness", { mode: 0o755 });
        const { installation } = yield* makeHarness({
          baseDir,
          path: externalDirectory,
          previous: true,
        });
        yield* expectPreviousRelease(installation);
        expect(yield* installation.resolve(undefined, { PATH: externalDirectory })).toMatchObject({
          source: "managed",
          version: previousVersion,
        });
        expect(yield* installation.resolve(externalExecutable)).toMatchObject({
          executablePath: externalExecutable,
          source: "override",
          managedVersionDirectory: null,
        });
        expect(yield* installation.resolve(executableName)).toMatchObject({
          source: "override",
        });
        expect(
          yield* installation
            .resolve(`~/external/${executableName}`)
            .pipe(Effect.provideService(HostProcess.HomeDirectory, baseDir)),
        ).toMatchObject({ source: "override", executablePath: externalExecutable });
        yield* fs.remove(externalHarness);
        expect(yield* installation.resolve(externalExecutable).pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });
        expect(
          yield* installation.resolve(path.join(baseDir, "missing")).pipe(Effect.flip),
        ).toMatchObject({
          operation: "resolve",
        });
        yield* expectPreviousRelease(installation);
        yield* fs.writeFileString(externalHarness, "external harness", { mode: 0o755 });
        yield* installation.remove();
        expect(yield* installation.resolve()).toMatchObject({
          source: "path",
          executablePath: externalExecutable,
        });
        const isolated = yield* makeHarness({ baseDir });
        expect(yield* isolated.installation.resolve().pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });
        expect(
          yield* isolated.installation.resolve(undefined, { PATH: externalDirectory }),
        ).toMatchObject({
          source: "path",
          executablePath: externalExecutable,
        });
        expect(
          yield* isolated.installation.resolve(executableName, { PATH: externalDirectory }),
        ).toMatchObject({ source: "override", executablePath: externalExecutable });

        const incompleteDirectory = path.join(baseDir, "incomplete");
        yield* fs.makeDirectory(incompleteDirectory);
        yield* fs.writeFileString(path.join(incompleteDirectory, executableName), "no harness", {
          mode: 0o755,
        });
        const shadowedPath = { PATH: `${incompleteDirectory}:${externalDirectory}` };
        expect(yield* isolated.installation.resolve(undefined, shadowedPath)).toMatchObject({
          source: "path",
          executablePath: externalExecutable,
        });
        expect(yield* isolated.installation.resolve(executableName, shadowedPath)).toMatchObject({
          source: "override",
          executablePath: externalExecutable,
        });
      }),
  );

  // process.env enumeration costs O(N) getenv scans per key, so each copy is O(N²) in its size.
  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "does not copy the process environment once per PATH entry when resolving PATH agy",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs
          .makeTempDirectoryScoped({ prefix: "t3-agy-env-test-" })
          .pipe(Effect.flatMap((directory) => fs.realPath(directory)));
        const emptyDirectories = ["a", "b", "c", "d", "e"].map((name) => path.join(baseDir, name));
        for (const directory of emptyDirectories) yield* fs.makeDirectory(directory);
        const agyDirectory = path.join(baseDir, "bin");
        yield* fs.makeDirectory(agyDirectory);
        yield* fs.writeFileString(
          path.join(agyDirectory, "agy"),
          `#!/bin/sh\ncase "$1" in\n--version) printf '%s\\n' '1.5.18';;\nacp) exit 0;;\n*) exit 1;;\nesac\n`,
          { mode: 0o755 },
        );
        let enumerations = 0;
        const environment = new Proxy<NodeJS.ProcessEnv>(
          { PATH: [...emptyDirectories, agyDirectory].join(":"), HOME: baseDir },
          {
            ownKeys: (target) => {
              enumerations += 1;
              return Reflect.ownKeys(target);
            },
          },
        );
        const { installation } = yield* makeHarness({ baseDir });
        expect(yield* installation.resolve(undefined, environment)).toMatchObject({
          source: "path",
          executablePath: path.join(agyDirectory, "agy"),
          version: null,
        });
        expect(enumerations).toBe(0);
        enumerations = 0;
        expect(yield* installation.resolve(undefined, environment)).toMatchObject({
          source: "path",
          executablePath: path.join(agyDirectory, "agy"),
          version: null,
        });
        expect(enumerations).toBe(0);
      }),
  );

  it.effect("keeps leased releases available while new sessions resolve the new release", () =>
    Effect.gen(function* () {
      const { installation, fs, stagingReleased } = yield* makeHarness({ previous: true });
      const processScope = yield* Scope.make();
      const oldExecutable = yield* installation.acquire().pipe(Scope.provide(processScope));
      yield* installation.start;
      expect((yield* terminalState(installation)).phase).toBe("succeeded");
      yield* Deferred.await(stagingReleased);
      const current = yield* installation.resolve();
      expect(current.version).toBe(nextVersion);
      expect(current.executablePath).not.toBe(oldExecutable.executablePath);
      expect(yield* fs.readFileString(oldExecutable.executablePath)).toBe(cliContents);
      expect(yield* installation.remove().pipe(Effect.flip)).toMatchObject({ operation: "remove" });
      yield* Scope.close(processScope, Exit.void);
      yield* installation.remove();
      expect(yield* fs.exists(installation.managedDirectory)).toBe(false);
    }),
  );

  it.effect(
    "removes an incomplete active release before reinstalling without a PATH fallback",
    () =>
      Effect.gen(function* () {
        const { installation, baseDir, fs, path } = yield* makeHarness({ previous: true });
        const previous = yield* installation.resolve();
        if (hostPlatform !== "win32") {
          yield* fs.chmod(previous.managedVersionDirectory!, 0o700);
        }
        yield* fs.remove(previous.executablePath);
        const externalDirectory = path.join(baseDir, "external");
        yield* fs.makeDirectory(externalDirectory);
        yield* fs.writeFileString(path.join(externalDirectory, executableName), "external server", {
          mode: 0o755,
        });
        yield* fs.writeFileString(path.join(externalDirectory, harnessName), "external harness", {
          mode: 0o755,
        });
        const restarted = yield* makeHarness({ baseDir, path: externalDirectory });
        expect(yield* restarted.installation.state).toMatchObject({
          phase: "failed",
          installedVersion: null,
          canRemove: true,
        });
        expect(yield* restarted.installation.resolve().pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });
        yield* restarted.installation.remove();
        expect(yield* restarted.installation.state).toMatchObject({
          phase: "idle",
          canRemove: false,
        });
        expect(yield* fs.exists(installation.managedDirectory)).toBe(false);
        yield* restarted.installation.start;
        expect(yield* terminalState(restarted.installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: nextVersion,
          canRemove: true,
        });
        yield* Deferred.await(restarted.stagingReleased);
        expect((yield* restarted.installation.resolve()).source).toBe("managed");
      }),
  );

  it.effect(
    "blocks removal of custom managed paths and leaves external executables and profiles intact",
    () =>
      Effect.gen(function* () {
        let externalSpawns = 0;
        const trackingSpawner = ChildProcessSpawner.make(() => {
          externalSpawns += 1;
          return Effect.die("remove() must not spawn external CLIs while checking protected paths");
        });
        const { installation, fs, path, baseDir } = yield* makeHarness({
          previous: true,
          spawner: trackingSpawner,
        });
        const managed = yield* installation.resolve();
        const externalDirectory = path.join(baseDir, "external");
        const profileDirectory = path.join(baseDir, "providers", "antigravity", "profile");
        yield* fs.makeDirectory(externalDirectory);
        yield* fs.makeDirectory(profileDirectory, { recursive: true });
        const externalExecutable = path.join(externalDirectory, executableName);
        const externalHarness = path.join(externalDirectory, harnessName);
        const profilePath = path.join(profileDirectory, "preferences.json");
        yield* fs.writeFileString(externalExecutable, "external server", { mode: 0o755 });
        yield* fs.writeFileString(externalHarness, "external harness", { mode: 0o755 });
        yield* fs.writeFileString(profilePath, "{}");
        expect(
          yield* installation.remove([managed.executablePath]).pipe(Effect.flip),
        ).toMatchObject({
          operation: "remove",
        });
        yield* expectPreviousRelease(installation);
        yield* installation.remove([externalExecutable]);
        expect(externalSpawns).toBe(0);
        expect(yield* installation.state).toMatchObject({
          phase: "idle",
          operationId: null,
          installedVersion: null,
        });
        expect(yield* fs.readFileString(externalExecutable)).toBe("external server");
        expect(yield* fs.readFileString(externalHarness)).toBe("external harness");
        expect(yield* fs.readFileString(profilePath)).toBe("{}");
      }),
  );

  it.effect("installs on Windows when the validation process exits during cleanup", () =>
    Effect.gen(function* () {
      const nodeSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const initializeResult = {
        protocolVersion: 1,
        agentInfo: { name: "Antigravity ACP Server", version: nextVersion },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {} },
          auth: { logout: {} },
        },
        authMethods: [{ id: "oauth-personal", name: "Google" }],
      };
      const agent = `
        const result = ${JSON.stringify(initializeResult)};
        require("node:readline")
          .createInterface({ input: process.stdin })
          .once("line", (line) => {
            const { id } = JSON.parse(line);
            const response = JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n";
            process.stdout.write(response);
          });
      `;
      const node = yield* HostProcess.ExecutablePath;
      const { installation } = yield* makeHarness({
        platform: "win32",
        archive: Buffer.from(cliContents),
        useDefaultValidation: true,
        spawner: ChildProcessSpawner.make((command) => {
          if (
            !ChildProcess.isStandardCommand(command) ||
            !command.command.endsWith("antigravity.exe")
          ) {
            return nodeSpawner.spawn(command);
          }
          return nodeSpawner.spawn(ChildProcess.make(node, ["-e", agent])).pipe(
            Effect.map((child) =>
              ChildProcessSpawner.makeHandle({
                ...child,
                kill: () =>
                  Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "ChildProcess",
                      method: "kill",
                      description: "Failed to kill child process",
                    }),
                  ),
              }),
            ),
          );
        }),
      });
      yield* installation.start;
      expect(yield* terminalState(installation)).toMatchObject({
        phase: "succeeded",
        installedVersion: nextVersion,
      });
    }),
  );

  it.effect(
    "reuses an immutable Windows release and preserves the pointer when rename is denied",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const archive = Buffer.from(cliContents);
        let denyPointerRename = true;
        const renameTargets: string[] = [];
        const { installation, downloads, validations } = yield* makeHarness({
          previous: true,
          platform: "win32",
          archive,
          fileSystem: FileSystem.FileSystem.of({
            ...fs,
            rename: (source, target) => {
              renameTargets.push(target);
              return denyPointerRename
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "PermissionDenied",
                      module: "FileSystem",
                      method: "rename",
                      pathOrDescriptor: target,
                      description: "EPERM: file is in use",
                    }),
                  )
                : fs.rename(source, target);
            },
          }),
        });
        yield* writeRelease(
          installation.managedDirectory,
          { version: nextVersion, sha512: yield* sha512(archive), name: "antigravity.exe" },
          false,
        );
        yield* installation.start;
        expect((yield* terminalState(installation)).phase).toBe("failed");
        yield* expectPreviousRelease(installation);
        expect(renameTargets).toEqual([path.join(installation.managedDirectory, "active.json")]);

        denyPointerRename = false;
        yield* installation.start;
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        expect((yield* installation.resolve()).version).toBe(nextVersion);
        expect(downloads()).toEqual([]);
        expect(validations).toHaveLength(2);
        expect(renameTargets.slice(0, 2)).toEqual([
          path.join(installation.managedDirectory, "active.json"),
          path.join(installation.managedDirectory, "active.json"),
        ]);
        expect(renameTargets).toHaveLength(3);
        expect(path.dirname(renameTargets[2]!)).toBe(
          path.join(installation.managedDirectory, "versions"),
        );
        expect(path.basename(renameTargets[2]!)).toMatch(/^\.remove-/u);
      }),
  );

  it.effect("reports unsupported hosts without downloading or changing state", () =>
    Effect.gen(function* () {
      const { installation, requests } = yield* makeHarness({ platform: "freebsd" });
      expect(yield* installation.start.pipe(Effect.flip)).toMatchObject({ operation: "start" });
      expect(yield* installation.resolve().pipe(Effect.flip)).toMatchObject({
        operation: "resolve",
      });
      expect(yield* installation.state).toMatchObject({ phase: "idle", operationId: null });
      expect(requests).toEqual([]);
    }),
  );

  it.effect(
    "locks CLI releases on POSIX, detects on-disk changes, and recovers on same-releaseId reinstall",
    () =>
      Effect.gen(function* () {
        const { installation, fs, path, baseDir, stagingReleased } = yield* makeHarness({});
        yield* installation.start;
        expect(yield* terminalState(installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: nextVersion,
        });
        yield* Deferred.await(stagingReleased);

        const installed = yield* installation.resolve();
        const releaseDir = installed.managedVersionDirectory!;
        const recordPath = path.join(releaseDir, ".install-complete.json");

        if (hostPlatform !== "win32") {
          expect((yield* fs.stat(releaseDir)).mode & 0o777).toBe(0o500);
          expect((yield* fs.stat(installed.executablePath)).mode & 0o777).toBe(0o555);
          expect((yield* fs.stat(recordPath)).mode & 0o777).toBe(0o400);
          if (process.getuid?.() !== 0) {
            const stagingAttempt = yield* fs
              .makeDirectory(path.join(releaseDir, "auto-update-staging"))
              .pipe(Effect.exit);
            expect(Exit.isFailure(stagingAttempt)).toBe(true);
          }

          // Existing writable CLI releases are re-locked on startup.
          yield* fs.chmod(releaseDir, 0o700);
          yield* fs.chmod(installed.executablePath, 0o755);
          yield* fs.chmod(recordPath, 0o600);
          const relocked = yield* makeHarness({ baseDir });
          expect(yield* relocked.installation.state).toMatchObject({
            phase: "idle",
            installedVersion: nextVersion,
          });
          expect((yield* fs.stat(releaseDir)).mode & 0o777).toBe(0o500);
          expect((yield* fs.stat(installed.executablePath)).mode & 0o777).toBe(0o555);
          expect((yield* fs.stat(recordPath)).mode & 0o777).toBe(0o400);
        }

        // Simulate an external self-update mutating the managed binary in place.
        if (hostPlatform !== "win32") {
          yield* fs.chmod(releaseDir, 0o700);
          yield* fs.chmod(installed.executablePath, 0o755);
        }
        yield* fs.writeFileString(installed.executablePath, `${cliContents}self-updated\n`, {
          mode: 0o755,
        });

        const resolveError = yield* installation.resolve().pipe(Effect.flip);
        expect(resolveError.detail).toContain("changed on disk");

        const restarted = yield* makeHarness({ baseDir });
        expect(yield* restarted.installation.state).toMatchObject({
          phase: "failed",
          installedVersion: null,
        });
        expect((yield* restarted.installation.state).message).toContain("changed on disk");

        // Reinstalling the same releaseId replaces the damaged directory cleanly.
        yield* restarted.installation.start;
        expect(yield* terminalState(restarted.installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: nextVersion,
        });
        yield* Deferred.await(restarted.stagingReleased);

        const repaired = yield* restarted.installation.resolve();
        expect(repaired.version).toBe(nextVersion);
        expect(yield* fs.readFileString(repaired.executablePath)).toBe(cliContents);
        if (hostPlatform !== "win32") {
          expect((yield* fs.stat(releaseDir)).mode & 0o777).toBe(0o500);
          expect((yield* fs.stat(repaired.executablePath)).mode & 0o777).toBe(0o555);
        }

        // remove() unlocks and deletes read-only CLI releases cleanly.
        yield* restarted.installation.remove();
        expect(yield* fs.exists(restarted.installation.managedDirectory)).toBe(false);
      }),
  );

  it.effect(
    "restores displaced files on repair publish failure and rejects symlinked managed binaries",
    () =>
      Effect.gen(function* () {
        const { installation, fs, path, baseDir, stagingReleased } = yield* makeHarness({});
        yield* installation.start;
        expect((yield* terminalState(installation)).phase).toBe("succeeded");
        yield* Deferred.await(stagingReleased);
        const installed = yield* installation.resolve();
        const releaseDir = installed.managedVersionDirectory!;
        const recordPath = path.join(releaseDir, ".install-complete.json");
        const damagedContents = `${cliContents}damaged\n`;

        if (hostPlatform !== "win32") {
          yield* fs.chmod(releaseDir, 0o700);
          yield* fs.chmod(installed.executablePath, 0o755);
        }
        yield* fs.writeFileString(installed.executablePath, damagedContents, { mode: 0o755 });

        // Fail the publish rename (staged -> destination) after moving the damaged release aside.
        let renameToDestinationCount = 0;
        const failingRepair = yield* makeHarness({
          baseDir,

          fileSystem: FileSystem.FileSystem.of({
            ...fs,
            rename: (from, to) => {
              if (to === releaseDir && ++renameToDestinationCount === 1) {
                return Effect.fail(
                  PlatformError.systemError({
                    _tag: "AlreadyExists",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: to,
                    description: "EEXIST: simulated publish failure",
                  }),
                );
              }
              return fs.rename(from, to);
            },
          }),
        });
        yield* failingRepair.installation.start;
        expect(yield* terminalState(failingRepair.installation)).toMatchObject({
          phase: "failed",
        });
        yield* Deferred.await(failingRepair.stagingReleased);
        // The damaged directory was rolled back instead of being left missing.
        expect(yield* fs.readFileString(installed.executablePath)).toBe(damagedContents);

        // If pointer write fails (e.g. ENOSPC) after repair swapped files in, rollback restores the displaced copy.
        const failingPointerWrite = yield* makeHarness({
          baseDir,

          fileSystem: FileSystem.FileSystem.of({
            ...fs,
            writeFileString: (target, content, options) =>
              path.basename(target) === "contents.tmp"
                ? Effect.fail(
                    PlatformError.systemError({
                      _tag: "Unknown",
                      module: "FileSystem",
                      method: "writeFileString",
                      pathOrDescriptor: target,
                      description: "ENOSPC: no space left on device",
                    }),
                  )
                : fs.writeFileString(target, content, options),
          }),
        });
        yield* failingPointerWrite.installation.start;
        expect(yield* terminalState(failingPointerWrite.installation)).toMatchObject({
          phase: "failed",
        });
        yield* Deferred.await(failingPointerWrite.stagingReleased);
        expect(yield* fs.readFileString(installed.executablePath)).toBe(damagedContents);

        // A symlinked executable is rejected and startup does not chmod its target.
        if (hostPlatform !== "win32") {
          const outsideTarget = path.join(baseDir, "outside-target");
          yield* fs.writeFileString(outsideTarget, cliContents, { mode: 0o755 });
          yield* fs.remove(installed.executablePath);
          yield* fs.symlink(outsideTarget, installed.executablePath);
          const symlinked = yield* makeHarness({ baseDir });
          expect((yield* symlinked.installation.state).phase).toBe("failed");
          expect(yield* symlinked.installation.resolve().pipe(Effect.flip)).toMatchObject({
            operation: "resolve",
          });
          expect((yield* fs.stat(outsideTarget)).mode & 0o777).toBe(0o755);

          // An unreadable completion record is repairable on reinstall.
          if (process.getuid?.() !== 0) {
            yield* fs.remove(installed.executablePath);
            yield* fs.writeFileString(installed.executablePath, cliContents, { mode: 0o755 });
            yield* fs.chmod(recordPath, 0o000);
            const unreadableRecord = yield* makeHarness({ baseDir });
            expect((yield* unreadableRecord.installation.state).phase).toBe("failed");
            yield* unreadableRecord.installation.start;
            expect(yield* terminalState(unreadableRecord.installation)).toMatchObject({
              phase: "succeeded",
              installedVersion: nextVersion,
            });
            yield* Deferred.await(unreadableRecord.stagingReleased);
          }
        }

        // A regular file occupying the release directory path is classified as incomplete and replaced on reinstall.
        if (hostPlatform !== "win32") {
          yield* fs.chmod(releaseDir, 0o700);
        }
        yield* fs.remove(releaseDir, { recursive: true, force: true });
        yield* fs.writeFileString(releaseDir, "not a directory");
        expect(yield* installation.resolve().pipe(Effect.flip)).toMatchObject({
          operation: "resolve",
        });
        const repairedFromFile = yield* makeHarness({ baseDir });
        yield* repairedFromFile.installation.start;
        expect(yield* terminalState(repairedFromFile.installation)).toMatchObject({
          phase: "succeeded",
          installedVersion: nextVersion,
        });
        yield* Deferred.await(repairedFromFile.stagingReleased);
        expect(yield* fs.readFileString(installed.executablePath)).toBe(cliContents);

        // A second service acquiring a custom binaryPath (or external symlink to it) during a
        // repair swap waits for the managed lock instead of missing the briefly displaced binary.
        if (hostPlatform !== "win32") {
          yield* fs.chmod(releaseDir, 0o700);
          yield* fs.chmod(installed.executablePath, 0o755);
        }
        yield* fs.writeFileString(installed.executablePath, damagedContents, { mode: 0o755 });
        const externalSymlink = path.join(baseDir, "external-agy-link");
        if (hostPlatform !== "win32") {
          yield* fs.symlink(installed.executablePath, externalSymlink);
          // Even when the release is broken, remove() expands `~` and blocks deletion of a protected symlink.
          expect(
            yield* installation
              .remove(["~/external-agy-link"])
              .pipe(Effect.provideService(HostProcess.HomeDirectory, baseDir), Effect.flip),
          ).toMatchObject({ operation: "remove" });
        }
        const displacedPaused = yield* Deferred.make<void>();
        const resumeSwap = yield* Deferred.make<void>();
        const pausedRepair = yield* makeHarness({
          baseDir,

          fileSystem: FileSystem.FileSystem.of({
            ...fs,
            rename: (from, to) =>
              from === releaseDir && path.basename(to) === "displaced"
                ? fs
                    .rename(from, to)
                    .pipe(
                      Effect.andThen(Deferred.succeed(displacedPaused, undefined)),
                      Effect.andThen(Deferred.await(resumeSwap)),
                    )
                : fs.rename(from, to),
          }),
        });
        const managedDir = pausedRepair.installation.managedDirectory;
        let watchResolveExists = false;
        const expectedResolves = hostPlatform !== "win32" ? 2 : 1;
        let seenResolves = 0;
        const resolversEntered = yield* Deferred.make<void>();
        const secondServer = yield* makeHarness({
          baseDir,

          fileSystem: FileSystem.FileSystem.of({
            ...fs,
            exists: (target) =>
              watchResolveExists && target === managedDir
                ? Effect.suspend(() => {
                    seenResolves += 1;
                    return seenResolves >= expectedResolves
                      ? Deferred.succeed(resolversEntered, undefined).pipe(
                          Effect.andThen(fs.exists(target)),
                        )
                      : fs.exists(target);
                  })
                : fs.exists(target),
          }),
        });
        yield* Effect.gen(function* () {
          yield* pausedRepair.installation.start;
          yield* Deferred.await(displacedPaused);
          expect(yield* fs.exists(releaseDir)).toBe(false);
          watchResolveExists = true;
          const acquireFiber = yield* secondServer.installation
            .acquire(installed.executablePath)
            .pipe(Effect.scoped, Effect.forkScoped);
          const symlinkResolveFiber =
            hostPlatform !== "win32"
              ? yield* secondServer.installation.resolve(externalSymlink).pipe(Effect.forkScoped)
              : null;
          yield* Deferred.await(resolversEntered);
          expect(yield* fs.exists(`${managedDir}.lock`)).toBe(true);
          expect(yield* fs.exists(releaseDir)).toBe(false);
          expect(acquireFiber.pollUnsafe()).toBeUndefined();
          if (symlinkResolveFiber !== null) {
            expect(symlinkResolveFiber.pollUnsafe()).toBeUndefined();
          }
          yield* Deferred.succeed(resumeSwap, undefined);
          expect(yield* terminalState(pausedRepair.installation)).toMatchObject({
            phase: "succeeded",
          });
          const acquired = yield* Fiber.join(acquireFiber);
          expect(acquired).toMatchObject({
            source: "override",
            executablePath: installed.executablePath,
            version: nextVersion,
          });
          if (symlinkResolveFiber !== null) {
            expect(yield* Fiber.join(symlinkResolveFiber)).toMatchObject({
              source: "override",
              executablePath: installed.executablePath,
              version: nextVersion,
            });
          }
          expect(yield* fs.readFileString(acquired.executablePath)).toBe(cliContents);
          yield* Deferred.await(pausedRepair.stagingReleased);
        }).pipe(Effect.ensuring(Deferred.succeed(resumeSwap, undefined).pipe(Effect.asVoid)));

        if (hostPlatform !== "win32" && process.getuid?.() !== 0) {
          // A valid external CLI override resolves even when the managed directory's parent is read-only.
          const externalCli = path.join(baseDir, "agy");
          yield* fs.writeFileString(externalCli, "external cli", { mode: 0o755 });
          const managedParent = path.dirname(managedDir);
          yield* fs.chmod(managedParent, 0o500);
          yield* Effect.gen(function* () {
            expect(yield* installation.resolve(externalCli)).toMatchObject({
              executablePath: externalCli,
              source: "override",
              managedVersionDirectory: null,
            });
          }).pipe(Effect.ensuring(fs.chmod(managedParent, 0o700).pipe(Effect.ignore)));

          // A symlinked versions/ root is rejected on startup without chmodding outside targets,
          // and a dangling managedDirectory symlink can still be removed.
          const outsideVersions = path.join(baseDir, "outside-versions");
          const outsideReleaseDir = path.join(outsideVersions, path.basename(releaseDir));
          const outsideBinary = path.join(outsideReleaseDir, executableName);
          yield* fs.makeDirectory(outsideReleaseDir, { recursive: true });
          yield* fs.writeFileString(outsideBinary, cliContents, { mode: 0o755 });
          yield* fs.writeFileString(
            path.join(outsideReleaseDir, ".install-complete.json"),
            encodeJsonString({
              releaseId: path.basename(releaseDir),
              version: nextVersion,
              executable: { name: executableName, bytes: Buffer.byteLength(cliContents) },
            }),
          );
          yield* fs.chmod(releaseDir, 0o700);
          yield* fs.remove(path.dirname(releaseDir), { recursive: true, force: true });
          yield* fs.symlink(outsideVersions, path.dirname(releaseDir));

          const symlinkedRoot = yield* makeHarness({ baseDir });
          expect((yield* symlinkedRoot.installation.state).phase).toBe("failed");
          expect((yield* fs.stat(outsideBinary)).mode & 0o777).toBe(0o755);

          yield* symlinkedRoot.installation.remove();
          expect(yield* fs.exists(managedDir)).toBe(false);
          expect(yield* fs.readFileString(outsideBinary)).toBe(cliContents);

          yield* fs.symlink(path.join(baseDir, "nonexistent-target"), managedDir);
          const danglingManaged = yield* makeHarness({ baseDir });
          expect((yield* danglingManaged.installation.state).canRemove).toBe(true);
          yield* danglingManaged.installation.remove();
          expect(
            yield* fs.readLink(managedDir).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            ),
          ).toBe(false);
        }
      }),
  );
});
