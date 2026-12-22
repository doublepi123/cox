import * as Layer from "effect/Layer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as ModelManifest from "./ModelManifest.ts";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as PlatformError from "effect/PlatformError";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as TestClock from "effect/testing/TestClock";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as CodexInstallation from "./CodexInstallation.ts";

const archive = Buffer.from(
  "H4sIAAAAAAAC/+3W0W6DIBQGYB/FcD0sKNSkD7J7aom6tmAQtzXL3n3QZM3qdWVt+n8XoCckJp78wLY3q8bu9Ge2HBbUUp7nYD4H8s9zrNdSsCxnWQLT6JULn8ye09K9h/u2/c0/jSM9xqGzo0+bf3Gdf15WQiD/Kdy61/CA+z8dlO9Wrv2387+c5Z9VZY38p7BY0+Gh8t/sVauLt9Ga9Pnnop7ln1e4/6fxRQ7qZCf/qt3YW0M2OX/JyfvljbCCy3XBSaiGH9VqH4tKuaZbC6qG4aDpTrmP3sQV2nh3Gmxvzqsud0vyjaABAAAAAAAAAAAAAAAk8gOq19rvACgAAA==",
  "base64",
);
const npmArchive = Buffer.from(
  "H4sIAAAAAAAC/+2WQU+DMBTHOe9TYL3KaLFjiScPfgYvZofKmsHc2qaF6WL87lKYmJElxmUjS/b/HVryWkLC6++9GpG9iYWMTTuPl06r4MTQmulk0sw1/Zky/vvcxBlLEx6ENBiAypXC1p8PrpNPosRakoeQPGojlSjiTM/lB7kLyUZaV2jl1+iYpemYRnNh3wsVCbtOud+iXb36QtowmdWRzFRNqN0y+wrARbPzPt5INdc2FsJmecojYcxK7tLdnojo+Arxl/9JOt33P6GUw/+B/F+Jra7K5052dlB9b3v9oxay9MFDx6QpGcIWQjVbujIiVWm3Rhdt+PXnPPklK52ubCbdU2G7d6Iu6rcYUeZ7qz5AUFaG9L/L2Zn6P+Ws1//r9s/g/xDc3jTpdflIZrkOW8eyVRHuvB9BEfjf3QH8GK39kGtXnsx/ynv9n1E+gf9D8J88guu+/5d5bBfn6P806fX/Kb2n8H8IjkooAAAAAAAAAAAAAAAAgIvnG2d2oQAAKAAA",
  "base64",
);
const downloadUrl =
  "https://github.com/openai/codex/releases/download/rust-v0.156.1/codex-package-aarch64-apple-darwin.tar.gz";
const githubRelease = (
  version: string,
  assets: ReadonlyArray<{ readonly name: string; readonly size: number; readonly digest?: string }>,
  flags: { readonly draft?: boolean; readonly prerelease?: boolean } = {},
) => ({ tag_name: `rust-v${version}`, draft: false, prerelease: false, ...flags, assets });
const packageAsset = (target: string, sha256: string, size = archive.length) => ({
  name: `codex-package-${target}.tar.gz`,
  size,
  digest: `sha256:${sha256}`,
});
const makeHarness = Effect.fn("test.makeCodexInstallation")(function* (
  input: {
    options?: Partial<CodexInstallation.CodexInstallationOptions>;
    runVersionProbe?: boolean;
    manifestCurrent?: Effect.Effect<ModelManifest.ModelManifestData>;
    body?: Stream.Stream<Uint8Array, HttpClientError.HttpClientError>;
    downloadStatus?: number;
    stalledCheck?: Deferred.Deferred<void>;
    npm?: { readonly body: Uint8Array; readonly version: string; readonly corrupt?: boolean };
    baseDir?: string;
    local?: { version: string; appServerFails?: boolean; versionFails?: boolean };
    platform?: NodeJS.Platform;
    arch?: string;
    environment?: NodeJS.ProcessEnv;
    releases?: (sha256: string) => ReadonlyArray<unknown>;
    releasePage?: (
      page: number,
      sha256: string,
    ) => {
      releases?: ReadonlyArray<unknown>;
      status?: number;
      headers?: Record<string, string>;
      message?: string;
    } | null;
    spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"];
    runtimeRenameFailures?: number;
  } = {},
) {
  const fs = yield* FileSystem.FileSystem;
  const baseDir =
    input.baseDir ?? (yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-install-test-" }));
  const localDirectory = `${baseDir}/local`;
  const localBinaryPath = `${localDirectory}/codex${input.platform === "win32" ? ".exe" : ""}`;
  const probeLog = `${baseDir}/local-probes.txt`;
  // A restarted harness on the same baseDir keeps the existing binary, and with it its fingerprint.
  if (input.local && !(yield* fs.exists(localBinaryPath))) {
    yield* fs.makeDirectory(localDirectory, { recursive: true });
    yield* fs.writeFileString(
      localBinaryPath,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${probeLog}'\ncase "$1" in\n--version) ${input.local.versionFails ? "exit 1" : `printf '%s\\n' 'codex-cli ${input.local.version}'`};;\napp-server) exit ${input.local.appServerFails ? "1" : "0"};;\nesac\n`,
      { mode: 0o755 },
    );
  }
  let downloads = 0;
  const requests: Array<string> = [];
  const etags: Array<string | undefined> = [];
  const crypto = yield* Digest.Digest;
  const sha256 = Hex.encode(yield* crypto.digest(Digest.sha256, archive).pipe(Effect.orDie));
  const integrity = `sha512-${Buffer.from(yield* crypto.digest(Digest.sha512, input.npm?.body ?? archive).pipe(Effect.orDie)).toString("base64")}`;
  let runtimeRenameFailures = input.runtimeRenameFailures ?? 0;
  const failedRenames = yield* Queue.unbounded<void>();
  const lockingFs: FileSystem.FileSystem = {
    ...fs,
    // Suspended so each retry of the same effect is a fresh attempt, like the real rename.
    rename: (from, to) =>
      Effect.suspend(() =>
        /[/\\]runtime$/u.test(from) && runtimeRenameFailures-- > 0
          ? Queue.offer(failedRenames, undefined).pipe(
              Effect.andThen(
                Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "rename",
                    pathOrDescriptor: from,
                  }),
                ),
              ),
            )
          : fs.rename(from, to),
      ),
  };
  const spawner = input.spawner ?? (yield* ChildProcessSpawner.ChildProcessSpawner);
  const installation = yield* CodexInstallation.makeCodexInstallation({
    baseDir,
    ...(input.runVersionProbe ? {} : { validate: () => Effect.void }),
    ...input.options,
  }).pipe(
    Effect.provideService(ModelManifest.ModelManifest, {
      current: input.manifestCurrent ?? Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      refresh: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      forceRefresh: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      refreshOnDemand: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      refreshInBackground: Effect.void,
    }),
    Effect.provideService(HostProcess.Platform, input.platform ?? "darwin"),
    Effect.provideService(HostProcess.Architecture, input.arch ?? "arm64"),
    Effect.provideService(HostProcess.Environment, {
      PATH: input.local ? localDirectory : "",
      SystemRoot: "C:\\Windows",
      ...input.environment,
    }),
    Effect.provideService(FileSystem.FileSystem, lockingFs),
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.suspend(() => {
          requests.push(request.url);
          if (request.url.startsWith("https://api.github.com/")) {
            etags.push(request.headers["if-none-match"]);
            if (input.stalledCheck)
              return Deferred.succeed(input.stalledCheck, undefined).pipe(
                Effect.andThen(Effect.never),
              );
            const page = Number(new URL(request.url).searchParams.get("page") ?? 1);
            const reply = input.releasePage?.(page, sha256);
            if (reply === null)
              return Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request }),
                }),
              );
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  reply?.status === 304
                    ? null
                    : JSON.stringify(
                        (reply?.message === undefined
                          ? reply?.releases
                          : { message: reply.message }) ??
                          input.releases?.(sha256) ?? [
                            githubRelease("0.156.1", [
                              packageAsset("aarch64-apple-darwin", sha256),
                            ]),
                          ],
                      ),
                  {
                    status: request.headers["user-agent"] ? (reply?.status ?? 200) : 403,
                    headers: { "content-type": "application/json", ...reply?.headers },
                  },
                ),
              ),
            );
          }
          if (request.url.startsWith("https://registry.npmjs.org/")) {
            const npm = input.npm;
            if (!npm)
              return Effect.succeed(
                HttpClientResponse.fromWeb(request, new Response(null, { status: 503 })),
              );
            const version = npm.version;
            const platformVersion = `${version}-darwin-arm64`;
            const tarball = `https://registry.npmjs.org/@openai/codex/-/codex-${platformVersion}.tgz`;
            if (request.url === tarball) {
              downloads++;
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(Buffer.from(npm.corrupt ? archive : npm.body)),
                ),
              );
            }
            const name = "@openai/codex";
            const versions = {
              [version]: {
                name,
                version,
                optionalDependencies: {
                  "@openai/codex-darwin-arm64": `npm:@openai/codex@${platformVersion}`,
                },
              },
              [platformVersion]: {
                name,
                version: platformVersion,
                os: ["darwin"],
                cpu: ["arm64"],
                dist: { integrity, tarball },
              },
            };
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                Response.json({ name, "dist-tags": { latest: version }, versions }),
              ),
            );
          }
          downloads++;
          return Effect.succeed(
            Object.defineProperty(
              HttpClientResponse.fromWeb(
                request,
                new Response(null, { status: input.downloadStatus ?? 200 }),
              ),
              "stream",
              {
                value: input.body ?? Stream.succeed(archive),
              },
            ),
          );
        }),
      ),
    ),
  );
  return {
    installation,
    fs,
    baseDir,
    localBinaryPath,
    probeLog,
    failedRenames,
    downloads: () => downloads,
    requests: () => requests,
    etags,
  };
});
const terminalState = (installation: CodexInstallation.CodexInstallation["Service"]) =>
  installation.changes.pipe(
    Stream.filter((state) => ["succeeded", "failed", "cancelled"].includes(state.phase)),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  );

it.effect.each([
  { platform: "darwin", arch: "arm64", target: "aarch64-apple-darwin" },
  { platform: "darwin", arch: "x64", target: "x86_64-apple-darwin" },
  { platform: "linux", arch: "arm64", target: "aarch64-unknown-linux-musl" },
  { platform: "linux", arch: "x64", target: "x86_64-unknown-linux-musl" },
  { platform: "win32", arch: "arm64", target: "aarch64-pc-windows-msvc" },
  { platform: "win32", arch: "x64", target: "x86_64-pc-windows-msvc" },
] as const)(
  "targets the newest supported stable official release for $platform/$arch",
  ({ platform, arch, target }) =>
    Effect.gen(function* () {
      const other =
        target === "x86_64-apple-darwin" ? "aarch64-apple-darwin" : "x86_64-apple-darwin";
      const h = yield* makeHarness({
        platform,
        arch,
        releases: (sha256) => [
          githubRelease("0.190.0-alpha.1", [packageAsset(target, sha256)], { prerelease: true }),
          githubRelease("0.190.0", [packageAsset(target, sha256)], { prerelease: true }),
          githubRelease("0.185.0", [packageAsset(target, sha256)], { draft: true }),
          githubRelease("0.180.0", [packageAsset(other, sha256)]),
          githubRelease("0.175.0", [{ name: `codex-package-${target}.tar.gz`, size: 1 }]),
          githubRelease("0.160.0", [packageAsset(target, sha256)]),
          githubRelease("0.172.0", [packageAsset(target, sha256)]),
          githubRelease("0.150.0", [packageAsset(target, sha256)]),
        ],
      });
      expect(yield* h.installation.state).toMatchObject({ version: null, installedVersion: null });
      expect(h.requests()).toEqual([]);
      expect(yield* h.installation.latestVersion).toBe("0.172.0");
      expect(h.downloads()).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

const nextReleasePage = (page: number) => ({
  link: `<https://api.github.com/repositories/952966197/releases?per_page=10&page=${page}>; rel="next"`,
});

it.effect(
  "finds and downloads the Windows x64 stable package beyond two pages of ineligible releases",
  () =>
    Effect.gen(function* () {
      const target = "x86_64-pc-windows-msvc";
      const h = yield* makeHarness({
        platform: "win32",
        arch: "x64",
        downloadStatus: 503,
        releasePage: (page, sha256) => {
          if (page === 1)
            return {
              releases: Array.from({ length: 10 }, (_, i) =>
                githubRelease(`0.175.0-alpha.${20 - i}`, [packageAsset(target, sha256)], {
                  prerelease: true,
                }),
              ),
              headers: nextReleasePage(2),
            };
          if (page === 2)
            return {
              releases: [
                githubRelease("0.175.0-alpha.10", [packageAsset(target, sha256)], {
                  prerelease: true,
                }),
                githubRelease("0.175.0", [packageAsset(target, sha256)], { draft: true }),
                githubRelease("0.174.2", [packageAsset("aarch64-pc-windows-msvc", sha256)]),
                githubRelease("0.174.1", [{ name: `codex-package-${target}.tar.gz`, size: 1 }]),
                githubRelease("0.174.0", [packageAsset(target, sha256, 0)]),
                githubRelease("0.155.0", [packageAsset(target, sha256)]),
              ],
              headers: nextReleasePage(3),
            };
          return {
            releases: [githubRelease("0.173.0", [packageAsset(target, sha256)])],
            headers: nextReleasePage(4),
          };
        },
      });
      yield* h.installation.start;
      expect(yield* terminalState(h.installation)).toMatchObject({
        version: "0.173.0",
        message: expect.stringMatching(/download server returned HTTP 503.*npm Registry/),
      });
      expect(h.requests()).toHaveLength(5);
      expect(
        h
          .requests()
          .slice(0, 3)
          .map((url) => new URL(url).searchParams.get("page") ?? "1"),
      ).toEqual(["1", "2", "3"]);
      expect(h.requests()[3]).toBe(
        `https://github.com/openai/codex/releases/download/rust-v0.173.0/codex-package-${target}.tar.gz`,
      );
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "shares release checks with the installer and revalidates the first page after 15 minutes",
  () =>
    Effect.gen(function* () {
      let count = 0;
      const h = yield* makeHarness({
        releasePage: () => (++count === 1 ? { headers: { etag: '"codex"' } } : { status: 304 }),
      });
      expect(
        yield* Effect.all([h.installation.latestVersion, h.installation.latestVersion], {
          concurrency: 2,
        }),
      ).toEqual(["0.156.1", "0.156.1"]);
      yield* h.installation.start;
      expect((yield* terminalState(h.installation)).phase).toBe("succeeded");
      expect(h.etags).toEqual([undefined]);
      yield* TestClock.adjust("15 minutes");
      expect(yield* h.installation.latestVersion).toBe("0.156.1");
      expect(h.etags).toEqual([undefined, '"codex"']);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("respects the GitHub reset time while reporting both unavailable sources", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness({
      releasePage: () => ({
        status: 403,
        headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "120" },
      }),
    });
    expect(yield* h.installation.latestVersion).toBeNull();
    expect(yield* h.installation.state).toMatchObject({
      phase: "idle",
      releaseCheckError: expect.stringMatching(/1970-01-01T00:02:00.*npm Registry.*503/),
    });
    yield* TestClock.adjust("1 minute");
    expect(yield* h.installation.latestVersion).toBeNull();
    expect(h.etags).toHaveLength(1);
    yield* TestClock.adjust("1 minute");
    expect(yield* h.installation.latestVersion).toBeNull();
    expect(h.etags).toHaveLength(2);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("respects GitHub-only mode on rate limits", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness({
      environment: { COX_CODEX_UPDATE_SOURCE: "github" },
      releasePage: () => ({ status: 429 }),
    });
    expect(yield* h.installation.latestVersion).toBeNull();
    expect(h.requests()).toHaveLength(1);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.each(["403", "429", "network", "download", "npm-only"] as const)(
  "installs the verified npm platform package after %s",
  (reason) =>
    Effect.gen(function* () {
      const version = "0.166.0";
      const h = yield* makeHarness({
        npm: { body: npmArchive, version },
        runVersionProbe: process.platform !== "win32",
        environment: { COX_CODEX_UPDATE_SOURCE: reason === "npm-only" ? "npm" : "auto" },
        releasePage: (_, hash) =>
          reason === "network"
            ? null
            : reason === "download"
              ? { releases: [githubRelease(version, [packageAsset("aarch64-apple-darwin", hash)])] }
              : { status: Number(reason), headers: { "x-ratelimit-remaining": "0" } },
        downloadStatus: 503,
      });
      expect(yield* h.installation.latestVersion).toBe(version);
      expect((yield* h.installation.state).releaseSource).toBe(
        reason === "download" ? "github" : "npm",
      );
      yield* h.installation.start;
      expect(yield* terminalState(h.installation)).toMatchObject({
        phase: "succeeded",
        installedVersion: version,
        releaseSource: "npm",
        downloadedBytes: npmArchive.length,
      });
      expect(h.etags).toHaveLength(reason === "npm-only" ? 0 : 1);
      expect(h.downloads()).toBe(reason === "download" ? 2 : 1);
      expect((yield* h.installation.resolve()).version).toBe(version);
      const restarted = yield* makeHarness({ baseDir: h.baseDir });
      expect((yield* restarted.installation.resolve()).version).toBe(version);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("uses npm when GitHub release metadata times out", () =>
  Effect.gen(function* () {
    const stalledCheck = yield* Deferred.make<void>();
    const h = yield* makeHarness({ stalledCheck, npm: { body: npmArchive, version: "0.166.0" } });
    yield* h.installation.start;
    yield* Deferred.await(stalledCheck);
    yield* TestClock.adjust("10 seconds");
    expect(yield* terminalState(h.installation)).toMatchObject({
      phase: "succeeded",
      releaseSource: "npm",
    });
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("keeps the active release when the fallback archive fails SRI", () =>
  Effect.gen(function* () {
    const original = yield* makeHarness();
    yield* original.installation.start;
    yield* terminalState(original.installation);
    const h = yield* makeHarness({
      baseDir: original.baseDir,
      releasePage: () => ({ status: 429 }),
      npm: { body: npmArchive, version: "0.166.0", corrupt: true },
    });
    yield* h.installation.start;
    expect(yield* terminalState(h.installation)).toMatchObject({
      phase: "failed",
      installedVersion: "0.156.1",
      message: expect.stringContaining("SHA-512"),
    });
    expect((yield* h.installation.resolve()).version).toBe("0.156.1");
    expect(h.downloads()).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("skips stable releases outside the supported Codex range", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness({
      releases: (sha256) => [
        githubRelease("0.150.0", [packageAsset("aarch64-apple-darwin", sha256)]),
      ],
    });
    expect(yield* h.installation.latestVersion).toBeNull();
    yield* h.installation.start;
    expect(yield* terminalState(h.installation)).toMatchObject({
      phase: "failed",
      installedVersion: null,
      message:
        "No official Codex release for this computer is supported by this Cox version yet. Try again later.",
    });
    expect(h.downloads()).toBe(0);
    expect(yield* h.fs.exists(`${h.installation.managedDirectory}/active.json`)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("reports a failed release lookup without downloading", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness({ releasePage: () => null });
    expect(yield* h.installation.latestVersion).toBeNull();
    yield* h.installation.start;
    expect(yield* terminalState(h.installation)).toMatchObject({
      phase: "failed",
      message: expect.stringMatching(
        /Could not check the latest official Codex release.*npm Registry/,
      ),
    });
    expect(h.downloads()).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.each([
  { status: 429 },
  { status: 403, headers: { "x-ratelimit-remaining": "0" } },
  { status: 403, headers: { "retry-after": "60" } },
  { status: 403, message: "You have exceeded a secondary rate limit." },
])("reports GitHub rate limits on subsequent pages: %j", (limited) =>
  Effect.gen(function* () {
    const h = yield* makeHarness({
      releasePage: (page) =>
        page === 1
          ? { releases: [], headers: nextReleasePage(2) }
          : { ...limited, headers: { ...limited.headers, ...nextReleasePage(3) } },
    });
    yield* h.installation.start;
    expect(yield* terminalState(h.installation)).toMatchObject({
      phase: "failed",
      message: expect.stringMatching(
        /GitHub is rate-limiting Codex release checks.*Retry after.*npm Registry/,
      ),
    });
    expect(h.requests()).toHaveLength(3);
    expect(h.downloads()).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("stops at the final page and reports no supported release only after exhaustion", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness({
      releasePage: (page) => ({
        releases: [],
        headers:
          page === 1
            ? nextReleasePage(2)
            : {
                link: '<https://api.github.com/repositories/952966197/releases?page=1>; rel="prev"',
              },
      }),
    });
    yield* h.installation.start;
    expect(yield* terminalState(h.installation)).toMatchObject({
      phase: "failed",
      message:
        "No official Codex release for this computer is supported by this Cox version yet. Try again later.",
    });
    expect(h.requests()).toHaveLength(2);
    expect(h.downloads()).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.each(["0.156.0", "0.156.1", "0.156.2", "0.157.0", "0.166.0"])(
  "reuses installed Codex %s without downloading or taking ownership of it",
  (version) =>
    Effect.gen(function* () {
      const h = yield* makeHarness({ local: { version } });
      expect(yield* h.installation.start).toMatchObject({
        source: "local",
        phase: "succeeded",
        installedVersion: version,
        executablePath: h.localBinaryPath,
        canRemove: false,
      });
      expect(yield* h.installation.resolve()).toMatchObject({
        source: "local",
        executablePath: h.localBinaryPath,
        managedVersionDirectory: null,
        version,
      });
      yield* h.installation.acquire().pipe(Effect.scoped);
      expect(h.downloads()).toBe(0);
      expect(yield* h.fs.exists(h.installation.managedDirectory)).toBe(false);
      expect((yield* h.fs.readFileString(h.probeLog)).trim().split("\n")).toEqual([
        "--version",
        "app-server --help",
      ]);
      yield* h.installation.remove();
      expect(yield* h.fs.exists(h.localBinaryPath)).toBe(true);
      expect((yield* h.installation.state).source).toBe("local");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
it.effect.each([
  { version: "0.128.9" },
  { version: "0.145.0" },
  { version: "0.155.1" },
  { version: "0.155.9" },
  { version: "0.156.1-alpha.1" },
  { version: "unknown" },
  { version: "0.156.1", appServerFails: true },
  { version: "0.156.1", versionFails: true },
])("downloads the latest release when the local CLI is unsupported or broken: %j", (local) =>
  Effect.gen(function* () {
    const h = yield* makeHarness({ local });
    expect((yield* h.installation.state).installedVersion).toBeNull();
    yield* h.installation.start;
    const installed = yield* terminalState(h.installation);
    expect(installed.phase).toBe("succeeded");
    const executable = yield* h.installation.resolve();
    expect(executable.source).toBe("managed");
    expect(installed.executablePath).toBe(executable.executablePath);
    expect(h.downloads()).toBe(1);
    expect(yield* h.fs.exists(h.localBinaryPath)).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

const compileNative = Effect.fn("test.compileNative")(function* (
  executablePath: string,
  source: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const compiler = yield* spawner.spawn(
    ChildProcess.make("cc", ["-x", "c", "-", "-o", executablePath], {
      stdin: Stream.make(new TextEncoder().encode(source)),
      stdout: "inherit",
      stderr: "inherit",
    }),
  );
  expect(yield* compiler.exitCode).toBe(0);
}, Effect.scoped);

it.effect.each([
  { layout: "npm bin symlink", persists: true },
  { layout: "npm shim", persists: true },
  { layout: "wrapper script", persists: false },
])(
  "re-probes a $layout Codex after a restart only when its payload can change",
  ({ layout, persists }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-install-test-" });
      const packageDirectory =
        layout === "npm shim"
          ? `${baseDir}/local/node_modules/@openai/codex`
          : `${baseDir}/npm/lib/node_modules/@openai/codex`;
      const payload =
        layout === "wrapper script" ? `${baseDir}/payload` : `${packageDirectory}/bin/codex.js`;
      const install = Effect.fn("test.installPayload")(function* (version: string) {
        yield* fs.makeDirectory(`${packageDirectory}/bin`, { recursive: true });
        if (layout !== "wrapper script")
          yield* fs.writeFileString(
            `${packageDirectory}/package.json`,
            JSON.stringify({ name: "@openai/codex", version }),
          );
        yield* fs.writeFileString(
          payload,
          `#!/bin/sh\nprintf '%s\\n' "$*" >> '${baseDir}/local-probes.txt'\ncase "$1" in --version) printf 'codex-cli ${version}\\n';; esac\n`,
          { mode: 0o755 },
        );
      });
      yield* install("0.156.1");
      yield* fs.makeDirectory(`${baseDir}/local`, { recursive: true });
      if (layout === "npm bin symlink") yield* fs.symlink(payload, `${baseDir}/local/codex`);
      else
        yield* fs.writeFileString(`${baseDir}/local/codex`, `#!/bin/sh\nexec '${payload}' "$@"\n`, {
          mode: 0o755,
        });
      const first = yield* makeHarness({ baseDir, local: { version: "0.156.1" } });
      expect((yield* first.installation.resolve()).source).toBe("local");
      const restarted = yield* makeHarness({ baseDir, local: { version: "0.156.1" } });
      expect((yield* restarted.installation.resolve()).source).toBe("local");
      expect((yield* fs.readFileString(first.probeLog)).trim().split("\n")).toHaveLength(
        persists ? 2 : 4,
      );
      yield* install("0.128.9");
      const upgraded = yield* makeHarness({ baseDir, local: { version: "0.156.1" } });
      expect((yield* upgraded.installation.state).installedVersion).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("rechecks compatibility after the local executable is replaced", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness({ local: { version: "0.156.1" } });
    expect((yield* h.installation.resolve()).source).toBe("local");
    yield* h.fs.remove(h.localBinaryPath);
    yield* h.fs.writeFileString(h.localBinaryPath, "#!/bin/sh\nprintf 'codex-cli 0.128.9\\n'\n", {
      mode: 0o755,
    });
    yield* h.installation.start;
    expect((yield* terminalState(h.installation)).phase).toBe("succeeded");
    expect((yield* h.installation.resolve()).source).toBe("managed");
    expect(h.downloads()).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("rechecks a cached local executable when the shared manifest policy changes", () =>
  Effect.gen(function* () {
    let manifest = ModelManifest.BUNDLED_MODEL_MANIFEST;
    const h = yield* makeHarness({
      local: { version: "0.156.0" },
      manifestCurrent: Effect.sync(() => manifest),
    });
    expect((yield* h.installation.resolve()).source).toBe("local");
    manifest = {
      ...manifest,
      compatibility: [
        {
          driver: "codex",
          t3CodeRange: ">=0.0.42",
          ranges: [
            { range: ">=0.156.1", status: "supported" },
            { range: "<0.156.1", status: "broken" },
          ],
        },
      ],
    };
    yield* h.installation.start;
    expect((yield* terminalState(h.installation)).phase).toBe("succeeded");
    expect((yield* h.installation.resolve()).source).toBe("managed");
    expect(h.downloads()).toBe(1);
    expect((yield* h.fs.readFileString(h.probeLog)).trim().split("\n")).toEqual([
      "--version",
      "app-server --help",
    ]);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("uses bundled Codex compatibility when the remote manifest omits its policy", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness({
      local: { version: "0.156.0" },
      manifestCurrent: Effect.succeed({
        ...ModelManifest.BUNDLED_MODEL_MANIFEST,
        compatibility: [],
      }),
    });
    expect((yield* h.installation.start).source).toBe("local");
    expect(h.downloads()).toBe(0);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.each([
  { kind: "script", name: "volta-shim" },
  { kind: "native", name: "volta-shim" },
  { kind: "native", name: "mise" },
  { kind: "native", name: "aqua-proxy" },
])("preserves the invoked name of $kind $name launcher symlinks", ({ kind, name }) =>
  Effect.gen(function* () {
    const h = yield* makeHarness({ local: { version: "0.156.1" } });
    const launcher = `${h.baseDir}/${name}`;
    if (kind === "native") {
      const payload = `${h.baseDir}/codex.js`;
      yield* h.fs.rename(h.localBinaryPath, payload);
      yield* compileNative(
        launcher,
        `#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  const char *name = strrchr(argv[0], '/');
  if (strcmp(name ? name + 1 : argv[0], "codex") != 0) return 1;
  execv(${JSON.stringify(payload)}, argv);
  return 1;
}
`,
      );
    } else {
      yield* h.fs.writeFileString(
        launcher,
        '#!/bin/sh\ncase "$0" in */codex) ;; *) exit 1;; esac\ncase "$1" in --version) printf "codex-cli 0.156.1\\n";; app-server) exit 0;; esac\n',
        { mode: 0o755 },
      );
      yield* h.fs.remove(h.localBinaryPath);
    }
    yield* h.fs.symlink(launcher, h.localBinaryPath);
    expect(yield* h.installation.start).toMatchObject({ source: "local", phase: "succeeded" });
    expect((yield* h.installation.resolve()).executablePath).toBe(h.localBinaryPath);
    expect(h.downloads()).toBe(0);
    expect(yield* h.fs.exists(`${h.baseDir}/caches/codex-local-probe.json`)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "installs the complete verified package in tools/codex/version and survives a restart",
  () =>
    Effect.gen(function* () {
      const { installation, fs, baseDir, requests } = yield* makeHarness();
      yield* installation.start;
      expect(yield* terminalState(installation)).toMatchObject({
        phase: "succeeded",
        version: "0.156.1",
        totalBytes: archive.length,
      });
      expect(requests().at(-1)).toBe(downloadUrl);
      const executable = yield* installation.resolve();
      expect(executable.executablePath).toBe(`${baseDir}/tools/codex/0.156.1/bin/codex`);
      if (symlinksSupported) {
        expect(yield* fs.readLink(`${installation.managedDirectory}/current`)).toBe("0.156.1");
      }
      expect(
        yield* fs.readFileString(`${executable.managedVersionDirectory}/bin/codex-code-mode-host`),
      ).toBe("host");
      expect(yield* fs.readFileString(`${executable.managedVersionDirectory}/codex-path/rg`)).toBe(
        "rg",
      );
      if (symlinksSupported) {
        yield* fs.remove(`${installation.managedDirectory}/current`, { force: true });
      }
      const restarted = yield* makeHarness({ baseDir });
      expect((yield* restarted.installation.resolve()).version).toBe("0.156.1");
      if (symlinksSupported) {
        expect(yield* fs.readLink(`${restarted.installation.managedDirectory}/current`)).toBe(
          "0.156.1",
        );
      }
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("requires an update before running an older activated managed installation", () =>
  Effect.gen(function* () {
    const first = yield* makeHarness();
    yield* first.installation.start;
    yield* terminalState(first.installation);
    const executable = yield* first.installation.resolve();
    const oldDirectory = `${first.installation.managedDirectory}/0.155.1`;
    yield* first.fs.rename(executable.managedVersionDirectory!, oldDirectory);
    for (const name of ["codex-package.json", ".install-complete.json"]) {
      const file = `${oldDirectory}/${name}`;
      yield* first.fs.writeFileString(
        file,
        (yield* first.fs.readFileString(file)).replaceAll("0.156.1", "0.155.1"),
      );
    }
    yield* first.fs.writeFileString(
      `${first.installation.managedDirectory}/active.json`,
      '{"version":"0.155.1"}',
    );
    const failed = yield* makeHarness({ baseDir: first.baseDir, downloadStatus: 404 });
    yield* failed.installation.start;
    expect(yield* terminalState(failed.installation)).toMatchObject({
      phase: "failed",
      source: "managed",
      installedVersion: "0.155.1",
      executablePath: `${oldDirectory}/bin/codex`,
    });
    const restarted = yield* makeHarness({ baseDir: first.baseDir });
    expect((yield* Effect.flip(restarted.installation.resolve())).detail).toContain(
      "outside the supported range",
    );
    yield* restarted.installation.start;
    expect((yield* terminalState(restarted.installation)).phase).toBe("succeeded");
    expect((yield* restarted.installation.resolve()).version).toBe("0.156.1");
    expect(restarted.downloads()).toBe(1);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("rejects corrupted downloads without falling back or publishing a runtime", () =>
  Effect.gen(function* () {
    const { installation, fs, requests } = yield* makeHarness({
      releases: () => [
        githubRelease("0.156.1", [packageAsset("aarch64-apple-darwin", "0".repeat(64))]),
      ],
    });
    yield* installation.start;
    const state = yield* terminalState(installation);
    expect(state.phase).toBe("failed");
    expect(state.message).toContain("SHA-256");
    expect(requests()).toHaveLength(2);
    expect(yield* fs.exists(`${installation.managedDirectory}/active.json`)).toBe(false);
    expect(yield* fs.exists(`${installation.managedDirectory}/0.156.1`)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect.each(["interrupted body", "HTTP 404"] as const)(
  "reports a download failure for %s without blaming disk access",
  (failure) =>
    Effect.gen(function* () {
      const request = HttpClientRequest.get(downloadUrl);
      const response = HttpClientResponse.fromWeb(request, new Response(null));
      const h = yield* makeHarness(
        failure === "HTTP 404"
          ? { downloadStatus: 404 }
          : {
              body: Stream.concat(
                Stream.succeed(archive.subarray(0, 10)),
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
            },
      );
      yield* h.installation.start;
      expect(yield* terminalState(h.installation)).toMatchObject({
        phase: "failed",
        message:
          failure === "HTTP 404"
            ? expect.stringMatching(/download server returned HTTP 404.*npm Registry/)
            : expect.stringMatching(/download was interrupted.*npm Registry/),
      });
      expect(h.downloads()).toBe(1);
      expect(yield* h.fs.readDirectory(h.installation.managedDirectory)).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect(
  "preserves the filesystem failure message when installation cannot create its directory",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-install-test-" });
      const baseDir = `${directory}/not-a-directory`;
      yield* fs.writeFileString(baseDir, "existing file");
      const h = yield* makeHarness({ baseDir });
      yield* h.installation.start;
      expect(yield* terminalState(h.installation)).toMatchObject({
        phase: "failed",
        message: "Could not install Codex. Check disk space and directory access, then try again.",
      });
      expect(h.downloads()).toBe(0);
      expect(yield* fs.readFileString(baseDir)).toBe("existing file");
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("reports a download timeout and cleans the staging directory", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const stall = Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never));
    const h = yield* makeHarness({
      body: Stream.concat(Stream.succeed(archive.subarray(0, 10)), Stream.fromEffect(stall)),
    });
    yield* h.installation.start;
    yield* Deferred.await(started);
    yield* TestClock.adjust("45 minutes");
    expect(yield* terminalState(h.installation)).toMatchObject({
      phase: "failed",
      message: expect.stringMatching(/download timed out.*npm Registry/),
    });
    expect(h.downloads()).toBe(1);
    expect(yield* h.fs.readDirectory(h.installation.managedDirectory)).toEqual([]);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("cancels an in-flight download and cleans the staging directory", () =>
  Effect.gen(function* () {
    const downloading = yield* Deferred.make<void>();
    const body = Stream.fromEffect(
      Deferred.succeed(downloading, undefined).pipe(Effect.andThen(Effect.never)),
    );
    const { installation, fs } = yield* makeHarness({ body });
    const started = yield* installation.start;
    yield* Deferred.await(downloading);
    expect((yield* installation.cancel(started.operationId!)).phase).toBe("cancelled");
    expect(
      (yield* fs.readDirectory(installation.managedDirectory)).filter((name) =>
        name.startsWith(".install-"),
      ),
    ).toEqual([]);
    expect(yield* fs.exists(`${installation.managedDirectory}/active.json`)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("protects active process leases and removes the runtime after release", () =>
  Effect.gen(function* () {
    const { installation, fs } = yield* makeHarness();
    yield* installation.start;
    yield* terminalState(installation);
    const leaseScope = yield* Scope.make();
    yield* installation.acquire().pipe(Effect.provideService(Scope.Scope, leaseScope));
    expect((yield* Effect.flip(installation.remove())).detail).toContain("Stop Codex sessions");
    yield* Scope.close(leaseScope, Exit.void);
    yield* installation.remove();
    expect(yield* fs.exists(installation.managedDirectory)).toBe(false);
    expect((yield* installation.state).installedVersion).toBeNull();
    expect((yield* installation.state).executablePath).toBeNull();
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("keeps an activated runtime when a later update fails verification", () =>
  Effect.gen(function* () {
    const first = yield* makeHarness();
    yield* first.installation.start;
    yield* terminalState(first.installation);
    const update = yield* makeHarness({
      baseDir: first.baseDir,
      releases: () => [
        githubRelease("0.156.2", [packageAsset("aarch64-apple-darwin", "0".repeat(64))]),
      ],
    });
    expect((yield* update.installation.state).executablePath).toBe(
      (yield* first.installation.resolve()).executablePath,
    );
    yield* update.installation.start;
    expect((yield* terminalState(update.installation)).phase).toBe("failed");
    expect((yield* update.installation.resolve()).version).toBe("0.156.1");
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

it.effect("keeps the previous runtime active when the updated Codex cannot start", () =>
  Effect.gen(function* () {
    const first = yield* makeHarness();
    yield* first.installation.start;
    yield* terminalState(first.installation);
    const executable = yield* first.installation.resolve();
    const oldDirectory = `${first.installation.managedDirectory}/0.156.0`;
    yield* first.fs.rename(executable.managedVersionDirectory!, oldDirectory);
    for (const name of ["codex-package.json", ".install-complete.json"]) {
      const file = `${oldDirectory}/${name}`;
      yield* first.fs.writeFileString(
        file,
        (yield* first.fs.readFileString(file)).replaceAll("0.156.1", "0.156.0"),
      );
    }
    const activePath = `${first.installation.managedDirectory}/active.json`;
    yield* first.fs.writeFileString(activePath, '{"version":"0.156.0"}');
    const update = yield* makeHarness({
      baseDir: first.baseDir,
      options: {
        validate: () =>
          Effect.fail(
            new CodexInstallation.CodexInstallationError({
              operation: "verify",
              detail: "The downloaded Codex runtime could not start.",
            }),
          ),
      },
    });
    expect((yield* update.installation.state).installedVersion).toBe("0.156.0");
    yield* update.installation.start;
    expect(yield* terminalState(update.installation)).toMatchObject({
      phase: "failed",
      installedVersion: "0.156.0",
      executablePath: `${oldDirectory}/bin/codex`,
      message: "The downloaded Codex runtime could not start.",
    });
    expect(update.downloads()).toBe(1);
    expect((yield* update.installation.resolve()).version).toBe("0.156.0");
    expect(yield* update.fs.readFileString(activePath)).toBe('{"version":"0.156.0"}');
    expect(yield* update.fs.exists(`${update.installation.managedDirectory}/0.156.1`)).toBe(false);
  }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);

// Stands in for Windows' bsdtar: CRLF listings, and extraction writes the Windows layout.
