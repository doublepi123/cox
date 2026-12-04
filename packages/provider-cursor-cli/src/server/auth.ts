import { ProviderSetupError, type ProviderInstanceId } from "@t3tools/contracts";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import type { CursorCliSettings } from "../settings.ts";
import { cursorCliCommand, grokBuildEnvironment, probeGrokBuildVersion } from "./acpSupport.ts";
import { parseGrokBuildWhoami } from "./status.ts";

const LOGIN_METHOD_ID = "grok-build-device-code";
// Official sign-in hosts, including transition and legacy Cursor accounts.
// https://docs.grok.com/x-subscription/sign-in-domains
const DEVICE_LOGIN_HOSTS = new Set([
  "accounts.spacexsi.com",
  "accounts.x.ai",
  "authenticator.cursor.sh",
  "grok.com",
  "auth.grok.com",
  "cursor.com",
]);
const DEVICE_USER_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/u;

export function parseGrokBuildLogin(output: string) {
  const text = output.replace(/\x1b\[[0-9;]*[A-Za-z]/gu, "");
  for (const [, candidate, separator] of text.matchAll(/(https:\/\/[^\s<>"']+)(\s)?/gu)) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate.replace(/[.,);]+$/u, ""));
      if (url.username || url.password || url.port || !DEVICE_LOGIN_HOSTS.has(url.hostname))
        continue;
      if (separator && url.hostname === "cursor.com" && url.pathname === "/api/auth/login")
        return { type: "browser" as const, url: url.href, requiresConsent: false };
      if (!/(?:^|\/)(?:device|device-auth|activate)(?:\/|$)/iu.test(url.pathname)) continue;
      const userCode =
        url.searchParams.get("user_code") ?? text.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/u)?.[0];
      if (userCode && DEVICE_USER_CODE.test(userCode))
        return { type: "deviceCode" as const, url: url.href, userCode };
    } catch {
      continue;
    }
  }
  return undefined;
}

export const makeCursorCliAuth = Effect.fn("makeCursorCliAuth")(function* (options: {
  readonly instanceId: ProviderInstanceId;
  readonly settings: Pick<CursorCliSettings, "binaryPath" | "apiEndpoint">;
  readonly enabled: boolean;
  readonly environment: NodeJS.ProcessEnv;
  readonly canStart: Effect.Effect<boolean>;
  readonly onChanged: Effect.Effect<void>;
}) {
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const environment: NodeJS.ProcessEnv = {
    ...grokBuildEnvironment(options.environment),
    BROWSER: "false",
  };
  const usesApiKey = Boolean(environment.XAI_API_KEY?.trim());
  const grokHome =
    environment.GROK_HOME?.trim() ||
    path.join(
      environment.HOME || environment.USERPROFILE || (yield* HostProcess.HomeDirectory),
      ".grok",
    );
  const failure = (operation: string, detail: string) =>
    new ProviderSetupError({ instanceId: options.instanceId, operation, detail });
  const command = Effect.fn("CursorCliAuth.command")(
    function* (args: ReadonlyArray<string>, onOutput?: (text: string) => Effect.Effect<void>) {
      const resolved = yield* resolveSpawnCommand(cursorCliCommand(options.settings), [...args], {
        env: environment,
      });
      const child = yield* spawner.spawn(
        ChildProcess.make(resolved.command, resolved.args, {
          env: environment,
          shell: resolved.shell,
          stdin: "ignore",
        }),
      );
      let output = "";
      const collect = (stream: typeof child.stdout) =>
        stream.pipe(
          Stream.decodeText(),
          Stream.runForEach((chunk) => {
            output = (output + chunk).slice(-16_384);
            return onOutput?.(output) ?? Effect.void;
          }),
        );
      const [, , code] = yield* Effect.all(
        [collect(child.stdout), collect(child.stderr), child.exitCode],
        { concurrency: "unbounded" },
      );
      if (code !== 0)
        return yield* failure(
          "auth",
          "Grok Build sign-in command failed. Check the CLI installation and try again.",
        );
      return output;
    },
    Effect.scoped,
    Effect.mapError(() =>
      failure(
        "auth",
        "Grok Build sign-in command failed. Check the CLI installation and try again.",
      ),
    ),
  );
  const requireAvailable = Effect.gen(function* () {
    if (usesApiKey)
      return yield* failure(
        "auth",
        "This instance uses XAI_API_KEY. Remove it from the provider environment to use browser sign-in.",
      );
    if (!options.enabled) return yield* failure("auth", "Enable Grok Build before signing in.");
    if (!(yield* options.canStart))
      return yield* failure("auth", "Finish Grok Build installation before signing in.");
    const version = yield* probeGrokBuildVersion(
      cursorCliCommand(options.settings),
      environment,
    ).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.timeoutOption("10 seconds"),
      Effect.orElseSucceed(() => Option.none()),
    );
    if (Option.isNone(version) || !version.value)
      return yield* failure("auth", "Install Grok Build 2.x before signing in.");
  });
  return yield* ProviderAuthFlow.make({
    instanceId: options.instanceId,
    credentialBinding: {
      owner: "provider",
      key: `grok-build:${path.resolve(environment.GROK_AUTH_PATH?.trim() || path.join(grokHome, "auth.json"))}`,
    },
    methods: Effect.succeed(
      usesApiKey
        ? []
        : [
            {
              id: LOGIN_METHOD_ID,
              name: "Grok Build account",
              description: null,
              type: "agent" as const,
            },
          ],
    ),
    defaultMethodId: LOGIN_METHOD_ID,
    authenticate: Effect.fn("CursorCliAuth.authenticate")(function* (_method, context) {
      yield* requireAvailable;
      let previous: string | undefined;
      yield* command(["login", "--device-auth"], (output) => {
        const login = parseGrokBuildLogin(output);
        if (login === undefined) return Effect.void;
        const challenge = login.type === "deviceCode" ? login.userCode : login.url;
        if (challenge === previous) return Effect.void;
        previous = challenge;
        return context.setInteraction({ id: LOGIN_METHOD_ID, ...login });
      });
      yield* context.verifying;
      const status = yield* command(["whoami", "--format", "json"]).pipe(
        Effect.timeout("20 seconds"),
        Effect.mapError(() => failure("auth", "Could not verify Grok Build sign-in. Try again.")),
      );
      if (parseGrokBuildWhoami(status) !== true)
        return yield* failure("auth", "Grok Build did not confirm sign-in. Start sign-in again.");
      yield* options.onChanged;
    }),
    logout: Effect.gen(function* () {
      yield* requireAvailable;
      yield* command(["logout"]).pipe(
        Effect.timeout("20 seconds"),
        Effect.mapError(() => failure("logout", "Could not sign out of Grok Build. Try again.")),
      );
      yield* options.onChanged;
    }),
  });
});
