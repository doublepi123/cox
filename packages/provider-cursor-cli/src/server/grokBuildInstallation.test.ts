// @effect-diagnostics nodeBuiltinImport:off - Effect has no incremental digest.
import { createHash } from "node:crypto";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import {
  GROK_BUILD_STABLE_FEEDS,
  compareGrokBuildVersions,
  grokBuildArtifactNames,
  parseGrokBuildSha256,
  parseGrokBuildStableVersion,
  parseGrokBuildVersion,
  windowsGrokBuildSignatureAccepted,
} from "./grokBuildArtifacts.ts";
import { makeCursorCliInstallation } from "./installation.ts";
import { leaseGrokRuntime } from "./grokRuntimeLifecycle.ts";

it("selects only official Grok Build 2.x artifacts, using the native target first", () => {
  expect(parseGrokBuildStableVersion("2.0.9\r\n")).toBe("2.0.9");
  for (const version of ["1.9.9", "2.0.9-alpha", "./2.0.9", "02.0.9", "2.0.9 extra"]) {
    expect(parseGrokBuildStableVersion(version)).toBeUndefined();
    expect(grokBuildArtifactNames(version, "darwin", "x64")).toEqual([]);
  }
  expect(grokBuildArtifactNames("2.0.9", "darwin", "arm64")).toEqual([
    "agent-host-2.0.9-macos-aarch64",
  ]);
  expect(grokBuildArtifactNames("2.0.9", "darwin", "x64")).toEqual([
    "agent-host-2.0.9-macos-x86_64",
  ]);
  expect(grokBuildArtifactNames("2.0.9", "linux", "x64")).toEqual([
    "agent-host-2.0.9-linux-x86_64",
  ]);
  expect(grokBuildArtifactNames("2.0.9", "linux", "arm64")).toEqual([
    "agent-host-2.0.9-linux-aarch64",
  ]);
  expect(grokBuildArtifactNames("2.0.9", "win32", "arm64")).toEqual([
    "agent-host-2.0.9-windows-aarch64.exe",
    "agent-host-2.0.9-windows-x86_64.exe",
  ]);
  expect(grokBuildArtifactNames("2.0.9", "win32", "x64")).toEqual([
    "agent-host-2.0.9-windows-x86_64.exe",
  ]);
  expect(grokBuildArtifactNames("2.0.9", "freebsd", "x64")).toEqual([]);
  expect(grokBuildArtifactNames("2.0.9", "darwin", "ia32")).toEqual([]);
  expect(parseGrokBuildVersion("grok 2.0.9 (abc, public 2.0.8)")).toBe("2.0.9");
  expect(parseGrokBuildVersion("agent-host 2.0.9")).toBe("2.0.9");
  expect(parseGrokBuildVersion("grok 2.0.9-alpha")).toBeUndefined();
  expect(parseGrokBuildVersion("cursor-agent 2.0.9")).toBeUndefined();
  expect(parseGrokBuildVersion("grok 1.0.9")).toBeUndefined();
  expect(compareGrokBuildVersions("2.0.9", "2.0.10")).toBe(-1);
  expect(compareGrokBuildVersions("2.10.9", "2.9.10")).toBe(1);
  expect(parseGrokBuildSha256(`${"F".repeat(64)}  agent-host\n`)).toBe("f".repeat(64));
  expect(parseGrokBuildSha256("F".repeat(65))).toBeUndefined();
});

it("requires a valid timestamped Windows signature from the official publisher", () => {
  const signer = "CN=X Corp., O=X Corp., L=Bastrop, S=Texas, C=US";
  expect(windowsGrokBuildSignatureAccepted(`Valid\r\nTrue\r\n${signer}\r\n`)).toBe(true);
  expect(windowsGrokBuildSignatureAccepted(`Valid\nFalse\n${signer}`)).toBe(false);
  expect(windowsGrokBuildSignatureAccepted(`NotSigned\nTrue\n${signer}`)).toBe(false);
  expect(
    windowsGrokBuildSignatureAccepted(`Valid\nTrue\n${signer.replace("Bastrop", "Austin")}`),
  ).toBe(false);
});

const fixtureLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const nativeFixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const root = yield* fs.realPath(
    yield* fs.makeTempDirectoryScoped({ prefix: "cox-grok-build-test-" }),
  );
  const userBin = path.join(root, "user-bin");
  const userExecutable = path.join(userBin, "grok");
  yield* fs.makeDirectory(userBin);
  const stub = (version: string) => `#!/bin/sh\nprintf 'grok ${version} (fixture)\\n'\n`;
  yield* fs.writeFileString(userExecutable, stub("2.0.1"));
  yield* fs.chmod(userExecutable, 0o700);
  let latest = "2.0.9";
  let validDigest = true;
  let versionOutput: string | undefined;
  let downloadingEffect: Effect.Effect<void> = Effect.void;
  const urls: string[] = [];
  const feed = GROK_BUILD_STABLE_FEEDS[1];
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      urls.push(request.url);
      const requested = request.url;
      const artifact = grokBuildArtifactNames(latest, platform, arch)[0];
      const binary = stub(versionOutput ?? latest);
      const digest = validDigest
        ? createHash("sha256").update(binary).digest("hex")
        : "0".repeat(64);
      const body =
        requested === `${feed}/latest`
          ? latest
          : requested === `${feed}/${artifact}.sha256`
            ? digest
            : requested === `${feed}/${artifact}`
              ? binary
              : null;
      if (body === binary) yield* downloadingEffect;
      return HttpClientResponse.fromWeb(
        request,
        new Response(body, {
          status: body === null ? 404 : 200,
          headers: body === null ? {} : { "content-length": String(Buffer.byteLength(body)) },
        }),
      );
    }),
  );
  const make = (id: string) =>
    makeCursorCliInstallation({
      instanceId: ProviderInstanceId.make(id),
      baseDir: root,
      environment: { ...process.env, PATH: `${userBin}:/usr/bin:/bin` },
      onChanged: Effect.void,
    }).pipe(Effect.provideService(HttpClient.HttpClient, http));
  return {
    fs,
    userExecutable,
    stub,
    urls,
    feed,
    make,
    setLatest: (value: string) => {
      latest = value;
    },
    setValidDigest: (value: boolean) => {
      validDigest = value;
    },
    setVersionOutput: (value: string) => {
      versionOutput = value;
    },
    setDownloadingEffect: (effect: Effect.Effect<void>) => {
      downloadingEffect = effect;
    },
  };
});

const terminal = (installation: Effect.Success<ReturnType<typeof makeCursorCliInstallation>>) =>
  installation.changes.pipe(
    Stream.filter(
      (state) =>
        state.phase === "succeeded" || state.phase === "failed" || state.phase === "cancelled",
    ),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.timeout("15 seconds"),
  );

it.effect.skipIf(process.platform === "win32")(
  "installs from the official fallback feed, updates, and leaves the existing global CLI alone",
  () =>
    Effect.gen(function* () {
      const fixture = yield* nativeFixture;
      const installation = yield* fixture.make("installation");
      expect(yield* installation.resolveExecutable).toBe(fixture.userExecutable);
      expect(yield* installation.canAutoUpdate).toBe(false);
      expect(yield* installation.latestVersion).toBe("2.0.9");
      const first = yield* installation.start;
      expect(first.phase).toBe("downloading");
      expect(yield* terminal(installation)).toMatchObject({
        phase: "succeeded",
        installedVersion: "2.0.9",
        source: "managed",
      });
      expect(yield* installation.resolveExecutable).toBe(installation.executablePath);
      expect(yield* installation.managedVersion).toBe("2.0.9");
      expect(yield* installation.canAutoUpdate).toBe(true);
      expect(yield* fixture.fs.readFileString(fixture.userExecutable)).toBe(fixture.stub("2.0.1"));
      const old = yield* fixture.fs.realPath(installation.executablePath);
      fixture.setLatest("2.0.10");
      yield* installation.start;
      expect(yield* terminal(installation)).toMatchObject({
        phase: "succeeded",
        installedVersion: "2.0.10",
      });
      expect(yield* fixture.fs.exists(old)).toBe(true);
      expect(yield* installation.managedVersion).toBe("2.0.10");
      expect(fixture.urls).toContain(`${GROK_BUILD_STABLE_FEEDS[0]}/latest`);
      expect(fixture.urls).toContain(`${fixture.feed}/latest`);
    }).pipe(Effect.scoped, Effect.provide(fixtureLayer)),
);

it.effect.skipIf(process.platform === "win32")(
  "preserves the previous runtime after a bad checksum, version mismatch, or active runtime",
  () =>
    Effect.gen(function* () {
      const fixture = yield* nativeFixture;
      const installation = yield* fixture.make("failure");
      yield* installation.start;
      expect((yield* terminal(installation)).phase).toBe("succeeded");
      fixture.setLatest("2.0.10");
      fixture.setValidDigest(false);
      yield* installation.start;
      expect(yield* terminal(installation)).toMatchObject({
        phase: "failed",
        message: expect.stringContaining("checksum"),
      });
      expect(yield* installation.managedVersion).toBe("2.0.9");
      fixture.setValidDigest(true);
      fixture.setVersionOutput("2.0.8");
      yield* installation.start;
      expect(yield* terminal(installation)).toMatchObject({
        phase: "failed",
        message: expect.stringContaining("unexpected version"),
      });
      expect(yield* installation.managedVersion).toBe("2.0.9");
      fixture.setVersionOutput("2.0.10");
      yield* Effect.gen(function* () {
        yield* leaseGrokRuntime;
        yield* installation.start;
        expect(yield* terminal(installation)).toMatchObject({
          phase: "failed",
          message: expect.stringContaining("sessions to stop"),
        });
      }).pipe(Effect.scoped);
      expect(yield* installation.managedVersion).toBe("2.0.9");
      yield* installation.start;
      expect((yield* terminal(installation)).phase).toBe("succeeded");
    }).pipe(Effect.scoped, Effect.provide(fixtureLayer)),
);

it.effect.skipIf(process.platform === "win32")(
  "deduplicates installs across instances and releases the lock after cancellation",
  () =>
    Effect.gen(function* () {
      const fixture = yield* nativeFixture;
      const first = yield* fixture.make("first");
      const second = yield* fixture.make("second");
      fixture.setDownloadingEffect(Effect.never);
      const started = yield* first.start;
      const duplicate = yield* second.start.pipe(Effect.flip);
      expect(duplicate.detail).toContain("already running");
      expect(yield* second.isInstalling).toBe(true);
      if (!started.operationId) return yield* Effect.die("missing operationId");
      const cancelled = yield* first.cancel(started.operationId);
      expect(cancelled.phase).toBe("cancelled");
      expect(yield* second.isInstalling).toBe(false);
      fixture.setDownloadingEffect(Effect.void);
      yield* second.start;
      expect((yield* terminal(second)).phase).toBe("succeeded");
    }).pipe(Effect.scoped, Effect.provide(fixtureLayer)),
);
