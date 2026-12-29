// @effect-diagnostics nodeBuiltinImport:off
// oxlint-disable effecttsgo/node-builtin-import -- the startup directory test builds paths with node builtins
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it, vi } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as NetService from "@t3tools/shared/Net";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveBaseDir } from "../os-jank.ts";
import { DEFAULT_PORT } from "../config.ts";
import { resolveLocalOrigin } from "../startupAccess.ts";
import {
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "../serverRuntimeState.ts";
import {
  resolveServerConfig,
  resolveCliAuthConfig,
  validateListenHost,
  validateLocalHost,
  TtlFromString,
  type CliServerFlags,
} from "./config.ts";

const flags = (baseDir: string): CliServerFlags => ({
  port: Option.some(0),
  host: Option.none(),
  baseDir: Option.some(baseDir),
  cwd: Option.none(),
  devUrl: Option.none(),
  noBrowser: Option.some(true),
  autoBootstrapProjectFromCwd: Option.some(false),
  logWebSocketEvents: Option.none(),
});

const resolveWithEnv = (env: Record<string, string>, overrides: Partial<CliServerFlags> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-config-" });
    return yield* resolveServerConfig({ ...flags(baseDir), ...overrides }, Option.none()).pipe(
      Effect.provide(
        Layer.merge(ConfigProvider.layer(ConfigProvider.fromEnv({ env })), NetService.layer),
      ),
    );
  });

it.layer(NodeServices.layer)("local CLI configuration", (it) => {
  it.effect.each([undefined, "stale-owner"])(
    "only permits a reused PID from a lock-aware runtime record (%s)",
    (ownerId) =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cox-stale-runtime-" });
        const state = yield* makePersistedServerRuntimeState({
          config: { host: "127.0.0.1", devUrl: undefined },
          port: 4773,
        });
        yield* persistServerRuntimeState({
          path: path.join(baseDir, "userdata", "server-runtime.json"),
          state: { ...state, pid: process.ppid, ...(ownerId === undefined ? {} : { ownerId }) },
        });
        const result = yield* resolveServerConfig(flags(baseDir), Option.none(), {
          rejectRunningServer: true,
        }).pipe(
          Effect.provide(
            Layer.merge(
              ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
              NetService.layer,
            ),
          ),
          Effect.result,
        );
        if (ownerId === undefined) {
          expect(result._tag).toBe("Failure");
          if (result._tag === "Failure")
            expect(result.failure.message).toContain("A Cox server is already running");
        } else {
          expect(result._tag).toBe("Success");
          expect(
            yield* fileSystem.exists(path.join(baseDir, "userdata", "server-owner.sqlite")),
          ).toBe(false);
        }
      }),
  );

  it.effect("keeps leading spaces only in a relative startup directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-cli-cwd-spaces-" });
      const resolveCwd = (cwd: string) =>
        resolveServerConfig({ ...flags(baseDir), cwd: Option.some(cwd) }, Option.none(), {
          prepareDirectories: false,
        }).pipe(
          Effect.provide(
            Layer.merge(
              NetService.layer,
              ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
            ),
          ),
          Effect.map((config) => config.cwd),
        );
      expect(yield* resolveCwd(" project ")).toBe(path.resolve(" project"));
      const absolute = path.join(baseDir, "project");
      expect(yield* resolveCwd(`  ${absolute}  `)).toBe(absolute);
    }),
  );

  it.effect("uses the Cox port without sharing the upstream default", () =>
    Effect.sync(() => {
      expect(DEFAULT_PORT).toBe(4773);
    }),
  );
  for (const host of ["127.0.0.1", "::1", "localhost"]) {
    it.effect("accepts loopback " + host, () =>
      validateLocalHost(host).pipe(
        Effect.map((actual) => {
          expect(actual).toBe(host);
        }),
      ),
    );
  }
  for (const host of ["0.0.0.0", "::", "192.168.1.2", "example.com", "127.0.0.1.example.com"]) {
    it.effect("rejects external host " + host, () =>
      Effect.flip(validateLocalHost(host)).pipe(
        Effect.map((error) => {
          expect(error.message).toContain("loopback");
        }),
      ),
    );
  }
  it.effect("defaults to loopback and isolated Cox state", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-config-" });
      const config = yield* resolveServerConfig(flags(baseDir), Option.none()).pipe(
        Effect.provide(
          Layer.merge(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })), NetService.layer),
        ),
      );
      expect(config.host).toBe("127.0.0.1");
      expect(config.baseDir).toBe(baseDir);
      expect(config.stateDir).toBe(path.join(baseDir, "userdata"));
      expect(config.mode).toBe("web");
      expect(config.authPolicyReadOnly).toBeUndefined();
    }),
  );
  it.effect("refuses live T3 state, including symlink aliases", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "cox-state-boundary-" });
      yield* fs.makeDirectory(path.join(home, ".t3"));
      yield* fs.symlink(path.join(home, ".t3"), path.join(home, "alias"));
      for (const candidate of [
        path.join(home, ".t3"),
        path.join(home, ".t3", "new-state"),
        path.join(home, "alias", "new-state"),
      ]) {
        const error = yield* Effect.flip(resolveBaseDir(candidate)).pipe(
          Effect.provideService(HostProcess.HomeDirectory, home),
        );
        expect(error.message).toContain("refuses");
      }
    }),
  );
  it.effect.each(["0.0.0.0", "192.168.1.2", "remote.example"])(
    "rejects inherited non-loopback binding: %s",
    (host) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-config-" });
        const error = yield* Effect.flip(resolveServerConfig(flags(baseDir), Option.none())).pipe(
          Effect.provide(
            Layer.merge(
              ConfigProvider.layer(ConfigProvider.fromEnv({ env: { T3CODE_HOST: host } })),
              NetService.layer,
            ),
          ),
        );
        expect(error.message).toMatch(/loopback|explicit IPv4/);
      }),
  );
  it.effect.each([
    { source: "COX_AUTH_PASSWORD", env: { COX_AUTH_PASSWORD: " cox-password " } },
    { source: "the legacy name", env: { T3CODE_AUTH_PASSWORD: "cox-password" } },
    {
      source: "COX_AUTH_PASSWORD before the legacy name",
      env: { COX_AUTH_PASSWORD: "cox-password", T3CODE_AUTH_PASSWORD: "legacy-password" },
    },
  ])("reads the sign-in password from $source", ({ env }) =>
    resolveWithEnv(env).pipe(
      Effect.map((config) => {
        expect(config.authPassword && Redacted.value(config.authPassword)).toBe("cox-password");
        expect(config.host).toBe("127.0.0.1");
      }),
    ),
  );
  it.effect("validates the final CLI host rather than the environment host", () =>
    Effect.flip(
      resolveWithEnv({ T3CODE_HOST: "127.0.0.1" }, { host: Option.some("0.0.0.0") }),
    ).pipe(Effect.map((error) => expect(error.message).toContain("COX_AUTH_PASSWORD"))),
  );
  it.effect("allows a CLI loopback override without inheriting an external binding", () =>
    resolveWithEnv({ T3CODE_HOST: "0.0.0.0" }, { host: Option.some("127.0.0.1") }).pipe(
      Effect.map((config) => expect(config.host).toBe("127.0.0.1")),
    ),
  );
  it.effect("leaves password sign-in off without a password", () =>
    resolveWithEnv({}).pipe(
      Effect.map((config) => {
        expect(config.authPassword).toBeUndefined();
      }),
    ),
  );
  it.effect("rejects a sign-in password shorter than 8 characters", () =>
    Effect.flip(resolveWithEnv({ COX_AUTH_PASSWORD: "short" })).pipe(
      Effect.map((error) => {
        expect(String(error)).toContain("COX_AUTH_PASSWORD must contain at least 8 characters");
      }),
    ),
  );
  for (const host of ["0.0.0.0", "::", "192.168.1.2", "2001:db8::1"]) {
    it.effect("accepts numeric password-protected binding " + host, () =>
      resolveWithEnv({ T3CODE_HOST: host, COX_AUTH_PASSWORD: "cox-password" }).pipe(
        Effect.map((config) => expect(config.host).toBe(host)),
      ),
    );
    it.effect("rejects an unprotected binding " + host, () =>
      Effect.flip(validateListenHost(host)).pipe(
        Effect.map((error) => expect(error.message).toContain("COX_AUTH_PASSWORD")),
      ),
    );
  }
  it.effect("uses the same unbracketed IPv6 wildcard for port selection and startup", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-config-ipv6-host-" });
      const config = yield* resolveServerConfig(
        { ...flags(baseDir), port: Option.none() },
        Option.none(),
      ).pipe(
        Effect.provide(
          Layer.merge(
            Layer.succeed(NetService.NetService, {
              ...NetService.make(),
              findAvailablePort: (_preferred, host) =>
                Effect.sync(() => (host === "::" ? 50_123 : 50_124)),
            }),
            ConfigProvider.layer(
              ConfigProvider.fromEnv({
                env: { T3CODE_HOST: "[::]", COX_AUTH_PASSWORD: "cox-password" },
              }),
            ),
          ),
        ),
      );

      expect(config.host).toBe("::");
      expect(config.port).toBe(50_123);
    }),
  );
  it.effect("binds, selects a port for and announces an unwrapped bracketed IPv6 host", () =>
    Effect.gen(function* () {
      const baseDir = yield* FileSystem.FileSystem.pipe(
        Effect.flatMap((fs) => fs.makeTempDirectoryScoped({ prefix: "cox-cli-ipv6-host-" })),
      );
      const cases: ReadonlyArray<readonly [string, string]> = [
        ["[::1]", "::1"],
        ["[::]", "::"],
      ];
      for (const [input, expected] of cases) {
        const selected: Array<string | undefined> = [];
        const config = yield* resolveServerConfig(
          { ...flags(baseDir), port: Option.none(), host: Option.some(input) },
          Option.none(),
        ).pipe(
          Effect.provide(
            Layer.merge(
              Layer.succeed(NetService.NetService, {
                ...NetService.make(),
                findAvailablePort: (_preferred, host) =>
                  Effect.sync(() => {
                    selected.push(host);
                    return 50_123;
                  }),
              }),
              ConfigProvider.layer(
                ConfigProvider.fromEnv({ env: { COX_AUTH_PASSWORD: "cox-password" } }),
              ),
            ),
          ),
        );
        expect(config.host).toBe(expected);
        expect(selected).toEqual([expected]);
      }
      expect(resolveLocalOrigin("::1", 50_123)).toBe("http://[::1]:50123");
    }),
  );
  it.effect("rejects an invalid injected password even on loopback", () =>
    Effect.flip(validateListenHost("127.0.0.1", Redacted.make("short"))).pipe(
      Effect.map((error) => expect(error.message).toContain("at least 8 characters")),
    ),
  );
  it.effect("rejects DNS bind names even with a password", () =>
    Effect.flip(validateListenHost("example.com", Redacted.make("cox-password"))).pipe(
      Effect.map((error) => expect(error.message).toContain("explicit IPv4/IPv6")),
    ),
  );
  for (const devUrl of [
    "http://192.168.1.2:5173",
    "http://user:secret@localhost:5173",
    "ftp://localhost:5173",
  ]) {
    it.effect("rejects unsafe development URL " + devUrl, () =>
      Effect.flip(
        resolveWithEnv({ VITE_DEV_SERVER_URL: devUrl, COX_AUTH_PASSWORD: "cox-password" }),
      ).pipe(Effect.map((error) => expect(error.message).toContain("loopback"))),
    );
  }
  it.effect("ignores the removed reusable development bypass", () =>
    resolveWithEnv({
      VITE_DEV_SERVER_URL: "http://localhost:5173",
      T3CODE_DEV_AUTH_TOKEN: "short",
    }).pipe(Effect.map((config) => expect(config).not.toHaveProperty("devAuthToken"))),
  );
  it.effect.each([{ COX_AUTH_PASSWORD: "cox-password" }, { T3CODE_AUTH_PASSWORD: "cox-password" }])(
    "resolves the same password policy for CLI session management: %j",
    (env) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-cli-auth-" });
        const config = yield* resolveCliAuthConfig(
          { baseDir: Option.some(baseDir) },
          Option.none(),
        ).pipe(
          Effect.provide(
            Layer.merge(ConfigProvider.layer(ConfigProvider.fromEnv({ env })), NetService.layer),
          ),
        );
        expect(config.authPassword && Redacted.value(config.authPassword)).toBe("cox-password");
        expect(config.authPolicyReadOnly).toBe(true);
      }),
  );
  it.effect("marks CLI auth policy read-only without an inherited service password", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "cox-cli-auth-readonly-" });
      const config = yield* resolveCliAuthConfig(
        { baseDir: Option.some(baseDir) },
        Option.none(),
      ).pipe(
        Effect.provide(
          Layer.merge(ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })), NetService.layer),
        ),
      );
      expect(config.authPolicyReadOnly).toBe(true);
      expect(config.authPassword).toBeUndefined();
    }),
  );
  it.effect("reads env log levels in the spellings --log-level accepts", () =>
    Effect.gen(function* () {
      for (const [value, level] of [
        ["debug", "Debug"],
        ["Debug", "Debug"],
        ["WARN", "Warn"],
        ["warning", "Warn"],
        [" trace ", "Trace"],
      ] as const) {
        const config = yield* resolveWithEnv({
          T3CODE_LOG_LEVEL: value,
          T3CODE_TRACE_MIN_LEVEL: value,
        });
        expect([config.logLevel, config.traceMinLevel]).toEqual([level, level]);
      }

      const error = yield* resolveWithEnv({ T3CODE_LOG_LEVEL: "bogus" }).pipe(Effect.flip);
      expect(String(error)).toContain("Invalid log level. Use one of:");
    }),
  );
  it.effect("rejects TTLs whose expiry cannot be represented", () =>
    Effect.gen(function* () {
      const decode = Schema.decodeUnknownEffect(TtlFromString);
      expect(yield* decode("5m")).toEqual(yield* decode("5m"));
      for (const value of ["Infinity", "9999999999999999ms"]) {
        const failure = yield* decode(value).pipe(Effect.flip);
        expect(String(failure)).toContain("Invalid TTL");
      }
    }),
  );
  it.effect("keeps trailing whitespace in the startup directory", () =>
    Effect.gen(function* () {
      const startupDir = NodePath.join(NodeOS.tmpdir(), "cox-cli-config-trailing-space ");
      const cwdSpy = vi.spyOn(process, "cwd").mockReturnValue(startupDir);
      yield* Effect.addFinalizer(() => Effect.sync(() => cwdSpy.mockRestore()));
      const config = yield* resolveWithEnv({});
      expect(config.cwd).toBe(startupDir);
    }).pipe(Effect.scoped),
  );
});
