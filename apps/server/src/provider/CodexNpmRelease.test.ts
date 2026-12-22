import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { findCodexNpmRelease, type FindCodexNpmReleaseInput } from "./CodexNpmRelease.ts";

const PACKAGE = "@openai/codex";
const INTEGRITY = `sha512-${"A".repeat(86)}==`;
const TARGET = "x86_64-unknown-linux-musl";

const makeClient = (respond: (request: HttpClientRequest.HttpClientRequest) => Response) => {
  const requests: Array<HttpClientRequest.HttpClientRequest> = [];
  const http = HttpClient.make((request) =>
    Effect.suspend(() => {
      requests.push(request);
      return Effect.succeed(HttpClientResponse.fromWeb(request, respond(request)));
    }),
  );
  return { http, requests };
};

const packumentFor = (
  options: {
    readonly version?: string;
    readonly platform?: string;
    readonly arch?: string;
    readonly packumentName?: string;
    readonly rootName?: string;
    readonly rootVersion?: string;
    readonly alias?: string;
    readonly packageName?: string;
    readonly packageVersion?: string;
    readonly os?: unknown;
    readonly cpu?: unknown;
    readonly tarball?: string;
    readonly integrity?: string;
    readonly omitOptionalDependencies?: boolean;
  } = {},
) => {
  const platform = options.platform ?? "linux";
  const arch = options.arch ?? "x64";
  const suffix = `${platform}-${arch}`;
  const version = options.version ?? "0.179.0";
  const platformVersion = `${version}-${suffix}`;
  const alias = options.alias ?? `npm:${PACKAGE}@${platformVersion}`;
  const tarball =
    options.tarball ?? `https://registry.npmjs.org/@openai/codex/-/codex-${platformVersion}.tgz`;
  return {
    name: options.packumentName ?? PACKAGE,
    "dist-tags": { latest: version },
    versions: {
      [version]: {
        name: options.rootName ?? PACKAGE,
        version: options.rootVersion ?? version,
        ...(options.omitOptionalDependencies
          ? {}
          : { optionalDependencies: { [`${PACKAGE}-${suffix}`]: alias } }),
      },
      [platformVersion]: {
        name: options.packageName ?? PACKAGE,
        version: options.packageVersion ?? platformVersion,
        os: options.os ?? [platform],
        cpu: options.cpu ?? [arch],
        dist: {
          tarball,
          integrity: options.integrity ?? INTEGRITY,
        },
      },
    },
  };
};

const find = (input: Partial<FindCodexNpmReleaseInput> & Pick<FindCodexNpmReleaseInput, "http">) =>
  findCodexNpmRelease({
    environment: {},
    platform: "linux",
    arch: "x64",
    target: TARGET,
    supported: () => Effect.succeed(true),
    ...input,
  });

describe("Codex npm release resolution", () => {
  it.effect("selects the highest stable compatible official platform package", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const current = packumentFor();
      const packument = {
        ...current,
        versions: {
          ...current.versions,
          "0.190.0-beta.1": { name: PACKAGE, version: "0.190.0-beta.1" },
          "0.182.0": {},
        },
      };
      const { http, requests } = makeClient(() => Response.json(packument));
      const release = yield* find({
        http,
        supported: (version) => {
          calls.push(version);
          return Effect.succeed(version !== "0.182.0");
        },
      });
      expect(release).toEqual({
        source: "npm",
        version: "0.179.0",
        target: TARGET,
        url: "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-linux-x64.tgz",
        integrity: INTEGRITY,
        archiveBytes: null,
      });
      expect(calls).toEqual(["0.182.0", "0.179.0"]);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url).toBe("https://registry.npmjs.org/@openai%2fcodex");
      expect(requests[0]?.headers.accept).toBe("application/vnd.npm.install-v1+json");
    }),
  );

  it.effect("uses only the explicitly requested version", () =>
    Effect.gen(function* () {
      const older = packumentFor({ version: "0.179.0" });
      const newer = packumentFor({ version: "0.180.0" });
      const packument = {
        ...newer,
        versions: { ...older.versions, ...newer.versions },
      };
      const { http } = makeClient(() => Response.json(packument));
      const release = yield* find({ http, version: "0.179.0" });
      expect(release?.version).toBe("0.179.0");
      expect(release?.url).toBe(
        "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-linux-x64.tgz",
      );

      const missing = yield* find({ http, version: "0.170.0" });
      expect(missing).toBeNull();

      const unsupported = yield* find({
        http,
        version: "0.179.0",
        supported: () => Effect.succeed(false),
      });
      expect(unsupported).toBeNull();
    }),
  );

  it.effect("uses the trusted registry priority and keeps mirror path prefixes", () =>
    Effect.gen(function* () {
      const mirror = "https://mirror.example/npm";
      const packument = packumentFor({
        tarball: `${mirror}/@openai/codex/-/codex-0.179.0-linux-x64.tgz`,
      });
      const first = makeClient(() => Response.json(packument));
      const release = yield* find({
        http: first.http,
        environment: {
          COX_CODEX_NPM_REGISTRY: `${mirror}/`,
          npm_config_registry: "https://ignored.example/",
          NPM_CONFIG_REGISTRY: "https://ignored-too.example/",
        },
      });
      expect(release?.url).toBe(`${mirror}/@openai/codex/-/codex-0.179.0-linux-x64.tgz`);
      expect(first.requests[0]?.url).toBe(`${mirror}/@openai%2fcodex`);

      const second = makeClient(() =>
        Response.json(
          packumentFor({
            tarball: "https://npm-config.example/@openai/codex/-/codex-0.179.0-linux-x64.tgz",
          }),
        ),
      );
      yield* find({
        http: second.http,
        environment: {
          npm_config_registry: "https://npm-config.example/",
          NPM_CONFIG_REGISTRY: "https://ignored-too.example/",
        },
      });
      expect(second.requests[0]?.url).toBe("https://npm-config.example/@openai%2fcodex");

      const third = makeClient(() =>
        Response.json(
          packumentFor({
            tarball: "https://upper-config.example/@openai/codex/-/codex-0.179.0-linux-x64.tgz",
          }),
        ),
      );
      yield* find({
        http: third.http,
        environment: { NPM_CONFIG_REGISTRY: "https://upper-config.example/" },
      });
      expect(third.requests[0]?.url).toBe("https://upper-config.example/@openai%2fcodex");
    }),
  );

  it.effect("returns null when no compatible platform package exists", () =>
    Effect.gen(function* () {
      const missingPlatform = makeClient(() =>
        Response.json(packumentFor({ omitOptionalDependencies: true })),
      );
      expect(yield* find({ http: missingPlatform.http })).toBeNull();

      const unsupported = makeClient(() =>
        Response.json(
          packumentFor({
            alias: "npm:@openai/codex@0.179.0-darwin-arm64",
          }),
        ),
      );
      const aliasError = yield* Effect.flip(find({ http: unsupported.http }));
      expect(aliasError.message).toMatch(/alias/i);

      const noRequest = makeClient(() => Response.json(packumentFor()));
      expect(
        yield* find({
          http: noRequest.http,
          platform: "freebsd",
          arch: "x64",
        }),
      ).toBeNull();
      expect(noRequest.requests).toHaveLength(0);
    }),
  );

  it.effect.each([
    {
      environment: { COX_CODEX_NPM_REGISTRY: "http://registry.npmjs.org/" },
      message: /HTTPS/i,
    },
    {
      environment: { COX_CODEX_NPM_REGISTRY: "https://user:secret@registry.npmjs.org/" },
      message: /credentials/i,
      hidden: "secret",
    },
    {
      environment: { COX_CODEX_NPM_REGISTRY: "https://@registry.npmjs.org/" },
      message: /credentials/i,
    },
    {
      environment: { COX_CODEX_NPM_REGISTRY: "https://registry.npmjs.org/?token=secret" },
      message: /query or fragment/i,
      hidden: "secret",
    },
    {
      environment: { COX_CODEX_NPM_REGISTRY: "https://registry.npmjs.org/#fragment" },
      message: /query or fragment/i,
    },
    {
      environment: { COX_CODEX_NPM_REGISTRY: "not a registry url" },
      message: /valid HTTPS registry URL/i,
    },
    {
      environment: {
        COX_CODEX_NPM_REGISTRY: "http://bad.example/",
        npm_config_registry: "https://registry.npmjs.org/",
      },
      message: /HTTPS/i,
    },
    {
      environment: { npm_config_registry: "http://mirror.example/npm" },
      message: /HTTPS/i,
    },
  ])("rejects untrusted registry configuration: %j", ({ environment, message, hidden }) =>
    Effect.gen(function* () {
      const client = makeClient(() => Response.json(packumentFor()));
      const error = yield* Effect.flip(find({ http: client.http, environment }));
      expect(error.message).toMatch(message);
      if (hidden !== undefined) expect(error.message).not.toContain(hidden);
      expect(client.requests).toHaveLength(0);
    }),
  );

  it.effect("rejects redirects and non-success responses with clear errors", () =>
    Effect.gen(function* () {
      const redirect = makeClient(
        () =>
          new Response(null, {
            status: 302,
            headers: { location: "https://evil.invalid/@openai%2fcodex" },
          }),
      );
      const redirectError = yield* Effect.flip(find({ http: redirect.http }));
      expect(redirectError.message).toMatch(/redirected.*untrusted/i);
      expect(redirect.requests).toHaveLength(1);

      const unavailable = makeClient(() => new Response(null, { status: 503 }));
      const statusError = yield* Effect.flip(find({ http: unavailable.http }));
      expect(statusError.message).toMatch(/HTTP 503/);

      const malformed = makeClient(() => new Response("{not json"));
      const malformedError = yield* Effect.flip(find({ http: malformed.http }));
      expect(malformedError.message).toMatch(/malformed/i);
    }),
  );

  it.effect("rejects tampered package metadata and untrusted tarballs", () =>
    Effect.gen(function* () {
      const cases: ReadonlyArray<{
        readonly options: NonNullable<Parameters<typeof packumentFor>[0]>;
        readonly message: RegExp;
        readonly environment?: Readonly<Record<string, string>>;
      }> = [
        { options: { packumentName: "evil/codex" }, message: /package name/i },
        { options: { rootName: "evil/codex" }, message: /package name/i },
        { options: { rootVersion: "9.9.9" }, message: /package version/i },
        {
          options: { alias: `npm:evil/codex@0.179.0-linux-x64` },
          message: /alias/i,
        },
        { options: { packageName: "evil/codex" }, message: /package name/i },
        { options: { packageVersion: "0.179.0" }, message: /package version/i },
        { options: { os: ["darwin"] }, message: /os/i },
        { options: { cpu: ["arm64"] }, message: /cpu/i },
        {
          options: {
            tarball: "https://evil.invalid/@openai/codex/-/codex-0.179.0-linux-x64.tgz",
          },
          message: /tarball URL/i,
        },
        {
          options: {
            tarball: "http://registry.npmjs.org/@openai/codex/-/codex-0.179.0-linux-x64.tgz",
          },
          message: /tarball URL/i,
        },
        {
          options: {
            tarball: "https://registry.npmjs.org/other/-/codex-0.179.0-linux-x64.tgz",
          },
          message: /tarball URL/i,
        },
        {
          options: {
            tarball:
              "https://registry.npmjs.org/@openai/codex/-/codex-0.179.0-linux-x64.tgz?download=1",
          },
          message: /tarball URL/i,
        },
        {
          options: {
            tarball: "https://mirror.example/@openai/codex/-/codex-0.179.0-linux-x64.tgz",
          },
          message: /tarball URL/i,
          environment: { COX_CODEX_NPM_REGISTRY: "https://mirror.example/npm" },
        },
        {
          options: { integrity: `sha256-${"A".repeat(86)}==` },
          message: /sha512 integrity/i,
        },
        { options: { integrity: "sha512-short" }, message: /sha512 integrity/i },
      ];
      for (const testCase of cases) {
        const client = makeClient(() => Response.json(packumentFor(testCase.options)));
        const error = yield* Effect.flip(
          find({
            http: client.http,
            ...(testCase.environment === undefined ? {} : { environment: testCase.environment }),
          }),
        );
        expect(error.message).toMatch(testCase.message);
      }
    }),
  );

  it.effect("accepts a multi-megabyte official packument response", () =>
    Effect.gen(function* () {
      const packument = {
        ...packumentFor(),
        readme: "x".repeat(2 * 1024 * 1024),
      };
      const { http } = makeClient(() => Response.json(packument));
      const release = yield* find({ http });
      expect(release?.version).toBe("0.179.0");
    }),
  );
});
