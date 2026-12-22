import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { prepareCodexNpmLayout } from "./CodexNpmLayout.ts";

interface FixtureFile {
  readonly path: string;
  readonly content: string;
  readonly mode?: number;
}

interface FixtureInput {
  readonly platform?: string;
  readonly arch?: string;
  readonly target?: string;
  readonly version?: string;
  readonly packageJson?: unknown;
  readonly skipPackageJson?: boolean;
  readonly skipVendor?: boolean;
  readonly files?: ReadonlyArray<FixtureFile>;
  readonly runtimeEntries?: ReadonlyArray<string>;
}

const defaultFiles = (input: {
  readonly platform: string;
  readonly target: string;
  readonly version: string;
}): ReadonlyArray<FixtureFile> => {
  const suffix = input.platform === "win32" ? ".exe" : "";
  return [
    {
      path: "codex-package.json",
      content: JSON.stringify({
        layoutVersion: 1,
        version: input.version,
        target: input.target,
        variant: "codex",
        entrypoint: `bin/codex${suffix}`,
        resourcesDir: "codex-resources",
        pathDir: "codex-path",
      }),
    },
    { path: `bin/codex${suffix}`, content: "codex" },
    { path: `bin/codex-code-mode-host${suffix}`, content: "host" },
    { path: `codex-path/rg${suffix}`, content: "rg" },
  ];
};

const makeFixture = Effect.fn("test.makeCodexNpmFixture")(function* (input: FixtureInput = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-npm-layout-" });
  const extracted = path.join(root, "npm");
  const runtime = path.join(root, "runtime");
  yield* fs.makeDirectory(extracted, { recursive: true });
  yield* fs.makeDirectory(runtime);
  const platform = input.platform ?? "linux";
  const arch = input.arch ?? "x64";
  const target = input.target ?? "x86_64-unknown-linux-musl";
  const version = input.version ?? "0.166.0";
  const packageDirectory = path.join(extracted, "package");
  yield* fs.makeDirectory(packageDirectory, { recursive: true });
  if (!input.skipPackageJson) {
    const packageJson = input.packageJson ?? {
      name: "@openai/codex",
      version: `${version}-${platform}-${arch}`,
      os: [platform],
      cpu: [arch],
    };
    yield* fs.writeFileString(
      path.join(packageDirectory, "package.json"),
      typeof packageJson === "string" ? packageJson : JSON.stringify(packageJson),
    );
  }
  const vendorRoot = path.join(packageDirectory, "vendor", target);
  if (!input.skipVendor) {
    yield* fs.makeDirectory(vendorRoot, { recursive: true });
    const files = input.files ?? defaultFiles({ platform, target, version });
    for (const file of files) {
      const filePath = path.join(vendorRoot, file.path);
      yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
      if (file.mode === undefined) yield* fs.writeFileString(filePath, file.content);
      else yield* fs.writeFileString(filePath, file.content, { mode: file.mode });
    }
  }
  for (const entry of input.runtimeEntries ?? []) {
    yield* fs.writeFileString(path.join(runtime, entry), "existing");
  }
  return { root, extracted, runtime, vendorRoot, platform, arch, target, version };
});

const prepare = Effect.fn("test.prepareCodexNpmLayout")(function* (fixture: {
  readonly extracted: string;
  readonly runtime: string;
  readonly platform: string;
  readonly arch: string;
  readonly target: string;
  readonly version: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* prepareCodexNpmLayout({
    fs,
    path,
    extracted: fixture.extracted,
    runtime: fixture.runtime,
    version: fixture.version,
    target: fixture.target,
    platform: fixture.platform,
    arch: fixture.arch,
  });
});

const expectFailure = Effect.fn("test.expectCodexNpmFailure")(function* (
  input: FixtureInput & { readonly message: string },
) {
  const fs = yield* FileSystem.FileSystem;
  const fixture = yield* makeFixture(input);
  const failure = yield* prepare(fixture).pipe(Effect.flip);
  expect(failure).toBeInstanceOf(Error);
  expect(failure.message).toContain(input.message);
  const entries = yield* fs.readDirectory(fixture.runtime);
  expect(entries.toSorted()).toEqual((input.runtimeEntries ?? []).toSorted());
});

it.effect("normalizes the Linux npm vendor layout into the managed Codex runtime", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const codexPackage = JSON.stringify({
      layoutVersion: 1,
      version: "0.166.0",
      target: "x86_64-unknown-linux-musl",
      variant: "codex",
      entrypoint: "bin/codex",
      resourcesDir: "codex-resources",
      pathDir: "codex-path",
    });
    const fixture = yield* makeFixture({
      packageJson: {
        name: "@openai/codex",
        version: "0.166.0-linux-x64",
        os: ["linux"],
        cpu: ["x64"],
        license: "Apache-2.0",
        files: ["vendor"],
      },
      files: [
        { path: "codex-package.json", content: codexPackage },
        { path: "bin/codex", content: "codex" },
        { path: "bin/codex-code-mode-host", content: "host" },
        { path: "codex-path/rg", content: "rg" },
        { path: "codex-resources/bwrap", content: "bwrap", mode: 0o755 },
        {
          path: "codex-resources/voice/bin/codex-voice-host",
          content: "voice",
          mode: 0o755,
        },
        {
          path: "codex-resources/voice/manifest.json",
          content: "manifest",
          mode: 0o644,
        },
      ],
    });
    const otherVendor = path.join(
      fixture.extracted,
      "package",
      "vendor",
      "aarch64-unknown-linux-musl",
    );
    yield* fs.makeDirectory(otherVendor, { recursive: true });
    yield* fs.writeFileString(path.join(otherVendor, "unrelated"), "keep");
    const windows = yield* HostProcess.isWindows;
    if (!windows) {
      yield* fs.chmod(path.join(fixture.vendorRoot, "bin"), 0o777);
      yield* fs.chmod(path.join(fixture.vendorRoot, "bin", "codex"), 0o600);
      yield* fs.chmod(path.join(fixture.vendorRoot, "bin", "codex-code-mode-host"), 0o600);
      yield* fs.chmod(path.join(fixture.vendorRoot, "codex-path", "rg"), 0o600);
      yield* fs.chmod(path.join(fixture.vendorRoot, "codex-resources", "bwrap"), 0o777);
      yield* fs.chmod(
        path.join(fixture.vendorRoot, "codex-resources", "voice", "manifest.json"),
        0o666,
      );
    }

    yield* prepare(fixture);

    expect((yield* fs.readDirectory(fixture.runtime)).toSorted()).toEqual([
      "bin",
      "codex-package.json",
      "codex-path",
      "codex-resources",
    ]);
    expect(yield* fs.readFileString(path.join(fixture.runtime, "codex-package.json"))).toBe(
      codexPackage,
    );
    expect(yield* fs.readFileString(path.join(fixture.runtime, "bin", "codex"))).toBe("codex");
    expect(
      yield* fs.readFileString(path.join(fixture.runtime, "bin", "codex-code-mode-host")),
    ).toBe("host");
    expect(yield* fs.readFileString(path.join(fixture.runtime, "codex-path", "rg"))).toBe("rg");
    expect(yield* fs.readFileString(path.join(fixture.runtime, "codex-resources", "bwrap"))).toBe(
      "bwrap",
    );
    expect(
      yield* fs.readFileString(
        path.join(fixture.runtime, "codex-resources", "voice", "bin", "codex-voice-host"),
      ),
    ).toBe("voice");
    expect(
      yield* fs.readFileString(
        path.join(fixture.runtime, "codex-resources", "voice", "manifest.json"),
      ),
    ).toBe("manifest");
    expect(yield* fs.readFileString(path.join(otherVendor, "unrelated"))).toBe("keep");
    expect(yield* fs.exists(path.join(fixture.runtime, "unrelated"))).toBe(false);
    expect(yield* fs.exists(path.join(fixture.extracted, "package", "package.json"))).toBe(true);

    if (!windows) {
      const mode = (target: string) => Effect.map(fs.stat(target), (info) => info.mode & 0o777);
      expect(yield* mode(fixture.runtime)).toBe(0o755);
      expect(yield* mode(path.join(fixture.runtime, "bin"))).toBe(0o755);
      expect(yield* mode(path.join(fixture.runtime, "bin", "codex"))).toBe(0o755);
      expect(yield* mode(path.join(fixture.runtime, "bin", "codex-code-mode-host"))).toBe(0o755);
      expect(yield* mode(path.join(fixture.runtime, "codex-path", "rg"))).toBe(0o755);
      expect(yield* mode(path.join(fixture.runtime, "codex-resources", "bwrap"))).toBe(0o755);
      expect(
        yield* mode(
          path.join(fixture.runtime, "codex-resources", "voice", "bin", "codex-voice-host"),
        ),
      ).toBe(0o755);
      expect(
        yield* mode(path.join(fixture.runtime, "codex-resources", "voice", "manifest.json")),
      ).toBe(0o644);
    }
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  { platform: "linux", arch: "x64", target: "x86_64-unknown-linux-musl", suffix: "" },
  { platform: "darwin", arch: "arm64", target: "aarch64-apple-darwin", suffix: "" },
  { platform: "win32", arch: "x64", target: "x86_64-pc-windows-msvc", suffix: ".exe" },
] as const)("normalizes the $platform-$arch npm package layout", (row) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const fixture = yield* makeFixture({
      platform: row.platform,
      arch: row.arch,
      target: row.target,
    });
    yield* prepare(fixture);
    for (const relative of [
      "codex-package.json",
      `bin/codex${row.suffix}`,
      `bin/codex-code-mode-host${row.suffix}`,
      `codex-path/rg${row.suffix}`,
    ])
      expect(yield* fs.exists(path.join(fixture.runtime, relative))).toBe(true);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.each([
  {
    name: "wrong package name",
    packageJson: {
      name: "@openai/codex-cli",
      version: "0.166.0-linux-x64",
      os: ["linux"],
      cpu: ["x64"],
    },
    message: "does not match",
  },
  {
    name: "wrong package version",
    packageJson: {
      name: "@openai/codex",
      version: "0.165.0-linux-x64",
      os: ["linux"],
      cpu: ["x64"],
    },
    message: "does not match",
  },
  {
    name: "wrong package os",
    packageJson: {
      name: "@openai/codex",
      version: "0.166.0-linux-x64",
      os: ["darwin"],
      cpu: ["x64"],
    },
    message: "does not match",
  },
  {
    name: "wrong package cpu",
    packageJson: {
      name: "@openai/codex",
      version: "0.166.0-linux-x64",
      os: ["linux"],
      cpu: ["arm64"],
    },
    message: "does not match",
  },
  {
    name: "extra package os",
    packageJson: {
      name: "@openai/codex",
      version: "0.166.0-linux-x64",
      os: ["linux", "darwin"],
      cpu: ["x64"],
    },
    message: "does not match",
  },
  { name: "malformed package.json", packageJson: "{", message: "invalid package.json" },
  { name: "missing package.json", skipPackageJson: true, message: "package/package.json" },
  {
    name: "missing vendor target",
    skipVendor: true,
    message: "vendor/x86_64-unknown-linux-musl",
  },
  { name: "empty vendor target", files: [], message: "is empty" },
  {
    name: "unsafe target",
    skipVendor: true,
    target: "../escape",
    message: "target is invalid",
  },
  {
    name: "non-empty runtime",
    runtimeEntries: ["existing.txt"],
    message: "must be empty",
  },
] as const)("rejects $name", (row) =>
  expectFailure(row).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect.skipIf(!symlinksSupported)(
  "rejects symlinks in the npm vendor layout without changing their targets",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeFixture({
        files: [
          ...defaultFiles({
            platform: "linux",
            target: "x86_64-unknown-linux-musl",
            version: "0.166.0",
          }),
          { path: "codex-resources/placeholder", content: "placeholder" },
        ],
      });
      const outside = path.join(fixture.root, "outside.txt");
      yield* fs.writeFileString(outside, "outside");
      const windows = yield* HostProcess.isWindows;
      if (!windows) yield* fs.chmod(outside, 0o600);
      yield* fs.symlink(outside, path.join(fixture.vendorRoot, "codex-resources", "linked.txt"));
      const failure = yield* prepare(fixture).pipe(Effect.flip);
      expect(failure.message).toContain("unsupported entry");
      expect(yield* fs.readFileString(outside)).toBe("outside");
      if (!windows) expect((yield* fs.stat(outside)).mode & 0o777).toBe(0o600);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
