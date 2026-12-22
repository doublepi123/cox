import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientRequest } from "effect/http";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

const PACKAGE_NAME = "@openai/codex";
const DEFAULT_REGISTRY = "https://registry.npmjs.org/";
const MAX_PACKUMENT_BYTES = 32 * 1024 * 1024;
const PACKUMENT_TIMEOUT = "30 seconds";
const STABLE_VERSION = /^\d+\.\d+\.\d+$/u;
const REQUESTED_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;
const SHA512_INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/u;
const UNSAFE_URL_CHARACTERS = /[\u0000-\u0020\u007f\\]/u;
const URL_CREDENTIALS = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*@/u;
const NPM_SUFFIXES: Readonly<Record<string, string>> = {
  "darwin-arm64": "darwin-arm64",
  "darwin-x64": "darwin-x64",
  "linux-arm64": "linux-arm64",
  "linux-x64": "linux-x64",
  "win32-arm64": "win32-arm64",
  "win32-x64": "win32-x64",
};

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export class CodexNpmReleaseError extends Error {
  readonly _tag = "CodexNpmReleaseError";
}

const releaseError = (detail: string) => new CodexNpmReleaseError(detail);
const failWith = (detail: string): Effect.Effect<never, CodexNpmReleaseError> =>
  Effect.fail(releaseError(detail));

export interface CodexNpmRelease {
  readonly source: "npm";
  readonly version: string;
  readonly target: string;
  readonly url: string;
  readonly integrity: string;
  readonly archiveBytes: null;
}

export interface FindCodexNpmReleaseInput {
  readonly http: HttpClient.HttpClient;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly platform: string;
  readonly arch: string;
  readonly target: string;
  readonly version?: string | undefined;
  readonly supported: (version: string) => Effect.Effect<boolean>;
}

interface Registry {
  readonly baseUrl: string;
  readonly origin: string;
  readonly pathname: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseRegistry = (environment: FindCodexNpmReleaseInput["environment"]): Registry => {
  const configured = [
    ["COX_CODEX_NPM_REGISTRY", environment.COX_CODEX_NPM_REGISTRY],
    ["npm_config_registry", environment.npm_config_registry],
    ["NPM_CONFIG_REGISTRY", environment.NPM_CONFIG_REGISTRY],
  ].find(([, value]) => typeof value === "string" && value.trim() !== "");
  if (configured === undefined) {
    const url = new URL(DEFAULT_REGISTRY);
    return { baseUrl: url.href, origin: url.origin, pathname: url.pathname };
  }
  const [source, value] = configured;
  const raw = value!.trim();
  if (URL_CREDENTIALS.test(raw)) {
    throw releaseError(`The ${source} registry URL must not contain credentials.`);
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw releaseError(`The ${source} value is not a valid HTTPS registry URL.`);
  }
  if (UNSAFE_URL_CHARACTERS.test(raw)) {
    throw releaseError(
      `The ${source} registry URL must not contain credentials or unsafe characters.`,
    );
  }
  if (url.protocol !== "https:") {
    throw releaseError(
      `The ${source} registry must use HTTPS. Refusing to trust an insecure npm registry.`,
    );
  }
  if (url.username !== "" || url.password !== "") {
    throw releaseError(`The ${source} registry URL must not contain credentials.`);
  }
  if (url.search !== "" || url.hash !== "") {
    throw releaseError(`The ${source} registry URL must not contain a query or fragment.`);
  }
  url.pathname = `${url.pathname.replace(/\/+$/u, "")}/`;
  return { baseUrl: url.href, origin: url.origin, pathname: url.pathname };
};

const validateTarballUrl = (raw: string, registry: Registry, platformVersion: string) => {
  const expectedPath = `${registry.pathname}@openai/codex/-/codex-${platformVersion}.tgz`;
  let tarball: URL;
  try {
    if (UNSAFE_URL_CHARACTERS.test(raw) || URL_CREDENTIALS.test(raw)) throw new Error("unsafe");
    tarball = new URL(raw);
  } catch {
    throw releaseError(
      "The npm registry returned an untrusted Codex tarball URL. It must stay on the configured HTTPS registry.",
    );
  }
  if (
    tarball.protocol !== "https:" ||
    tarball.username !== "" ||
    tarball.password !== "" ||
    tarball.origin !== registry.origin ||
    tarball.search !== "" ||
    tarball.hash !== "" ||
    tarball.pathname !== expectedPath
  ) {
    throw releaseError(
      "The npm registry returned an untrusted Codex tarball URL. It must stay on the configured HTTPS registry at the official @openai/codex package path.",
    );
  }
};

const httpErrorMessage = (cause: {
  readonly reason?: { readonly _tag?: string; readonly cause?: unknown };
}) => {
  const detail =
    cause.reason?._tag === "TransportError" && cause.reason.cause instanceof Error
      ? cause.reason.cause.message
      : "";
  return /redirect/iu.test(detail)
    ? "The npm registry redirected the Codex package request to an untrusted source. Only the configured HTTPS registry is trusted."
    : "Could not reach the npm registry while checking Codex packages. Check the trusted HTTPS registry and network connection.";
};

const readPackument = Effect.fn("CodexNpmRelease.readPackument")(
  function* (http: HttpClient.HttpClient, url: string) {
    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeaders({
        accept: "application/vnd.npm.install-v1+json",
        "cache-control": "no-cache",
        "user-agent": "cox",
      }),
    );
    const response = yield* http
      .execute(request)
      .pipe(Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }));
    if (response.status >= 300 && response.status < 400) {
      return yield* failWith(
        "The npm registry redirected the Codex package request to an untrusted source. Only the configured HTTPS registry is trusted.",
      );
    }
    if (response.status < 200 || response.status >= 300) {
      return yield* failWith(
        `The npm registry returned HTTP ${response.status} while checking Codex packages.`,
      );
    }
    const chunks: Array<Uint8Array> = [];
    let totalBytes = 0;
    yield* response.stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.gen(function* () {
          totalBytes += chunk.byteLength;
          if (totalBytes > MAX_PACKUMENT_BYTES) {
            return yield* failWith(
              "The npm registry response was too large to check Codex packages safely.",
            );
          }
          chunks.push(chunk);
        }),
      ),
    );
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = yield* Effect.try({
      try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      catch: () =>
        releaseError("The npm registry returned malformed UTF-8 Codex package metadata."),
    });
    return yield* decodeJson(text).pipe(
      Effect.mapError(() =>
        releaseError("The npm registry returned malformed Codex package metadata."),
      ),
    );
  },
  Effect.timeoutOrElse({
    duration: PACKUMENT_TIMEOUT,
    orElse: () =>
      Effect.fail(
        releaseError("The npm registry request timed out while checking Codex packages."),
      ),
  }),
  Effect.catchTags({
    HttpClientError: (cause) => Effect.fail(releaseError(httpErrorMessage(cause))),
  }),
);

export const findCodexNpmRelease = (
  input: FindCodexNpmReleaseInput,
): Effect.Effect<CodexNpmRelease | null, Error> =>
  Effect.gen(function* () {
    const registry = yield* Effect.try({
      try: () => parseRegistry(input.environment),
      catch: (cause) =>
        cause instanceof CodexNpmReleaseError
          ? cause
          : releaseError("The npm registry configuration is invalid."),
    });
    const suffix = NPM_SUFFIXES[`${input.platform}-${input.arch}`];
    if (suffix === undefined) return null;
    if (input.version !== undefined && !REQUESTED_VERSION.test(input.version)) {
      return yield* failWith("The requested Codex version is invalid for the npm registry.");
    }
    const packument = yield* readPackument(input.http, `${registry.baseUrl}@openai%2fcodex`);
    if (!isRecord(packument)) {
      return yield* failWith("The npm registry returned malformed Codex package metadata.");
    }
    if (packument.name !== PACKAGE_NAME) {
      return yield* failWith("The npm registry returned an untrusted Codex package name.");
    }
    const versions = packument.versions;
    if (!isRecord(versions)) {
      return yield* failWith("The npm registry returned malformed Codex package metadata.");
    }
    const candidates =
      input.version !== undefined
        ? Object.hasOwn(versions, input.version)
          ? [input.version]
          : []
        : Object.keys(versions)
            .filter((version) => STABLE_VERSION.test(version))
            .sort((left, right) => compareSemverVersions(right, left));
    for (const version of candidates) {
      if (!(yield* input.supported(version))) continue;
      const root = versions[version];
      if (!isRecord(root)) {
        return yield* failWith(
          `The npm registry returned malformed metadata for Codex ${version}.`,
        );
      }
      if (root.name !== PACKAGE_NAME) {
        return yield* failWith("The npm registry returned an untrusted Codex package name.");
      }
      if (root.version !== version) {
        return yield* failWith(
          `The npm registry returned an untrusted Codex package version for ${version}.`,
        );
      }
      const optionalDependencies = root.optionalDependencies;
      if (optionalDependencies === undefined) continue;
      if (!isRecord(optionalDependencies)) {
        return yield* failWith(
          `The npm registry returned malformed platform metadata for Codex ${version}.`,
        );
      }
      const dependencyName = `${PACKAGE_NAME}-${suffix}`;
      if (!Object.hasOwn(optionalDependencies, dependencyName)) continue;
      const platformVersion = `${version}-${suffix}`;
      const alias = optionalDependencies[dependencyName];
      if (alias !== `npm:${PACKAGE_NAME}@${platformVersion}`) {
        return yield* failWith(
          `The npm registry returned an untrusted Codex platform alias for ${dependencyName}.`,
        );
      }
      if (!Object.hasOwn(versions, platformVersion)) {
        return yield* failWith(
          `The npm registry returned incomplete platform metadata for Codex ${platformVersion}.`,
        );
      }
      const metadata = versions[platformVersion];
      if (!isRecord(metadata)) {
        return yield* failWith(
          `The npm registry returned malformed metadata for Codex ${platformVersion}.`,
        );
      }
      if (metadata.name !== PACKAGE_NAME) {
        return yield* failWith("The npm registry returned an untrusted Codex package name.");
      }
      if (metadata.version !== platformVersion) {
        return yield* failWith(
          "The npm registry returned an untrusted Codex package version for this platform.",
        );
      }
      const os = metadata.os;
      if (!Array.isArray(os) || os.length !== 1 || os[0] !== input.platform) {
        return yield* failWith(
          `The npm registry returned Codex package metadata with an unexpected os value for ${input.platform}-${input.arch}.`,
        );
      }
      const cpu = metadata.cpu;
      if (!Array.isArray(cpu) || cpu.length !== 1 || cpu[0] !== input.arch) {
        return yield* failWith(
          `The npm registry returned Codex package metadata with an unexpected cpu value for ${input.platform}-${input.arch}.`,
        );
      }
      const dist = metadata.dist;
      if (!isRecord(dist)) {
        return yield* failWith("The npm registry returned malformed Codex package dist metadata.");
      }
      const tarball = dist.tarball;
      if (typeof tarball !== "string") {
        return yield* failWith(
          "The npm registry returned a Codex package without an official tarball URL.",
        );
      }
      yield* Effect.try({
        try: () => {
          validateTarballUrl(tarball, registry, platformVersion);
          return undefined;
        },
        catch: (cause) =>
          cause instanceof CodexNpmReleaseError
            ? cause
            : releaseError("The npm registry returned an untrusted Codex tarball URL."),
      });
      const integrity = dist.integrity;
      if (typeof integrity !== "string" || !SHA512_INTEGRITY.test(integrity)) {
        return yield* failWith(
          "The npm registry returned a Codex package without a valid sha512 integrity.",
        );
      }
      return {
        source: "npm",
        version,
        target: input.target,
        url: tarball,
        integrity,
        archiveBytes: null,
      } satisfies CodexNpmRelease;
    }
    return null;
  });
