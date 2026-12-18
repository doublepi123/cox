import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";

function harness(input: {
  readonly appToken?: string;
  readonly saved?: boolean;
  readonly personal: (
    host: string,
    repository: string | null,
  ) => Effect.Effect<
    GitHubCredentials.GitHubCredential,
    GitHubCredentials.GitHubCredentialUnavailableError
  >;
}) {
  const calls: Array<{ host: string; repository: string | null }> = [];
  const layer = GitHubRequestPolicy.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(
          GitHubCredentials.GitHubCredentials,
          GitHubCredentials.GitHubCredentials.of({
            get: (host, repository) =>
              Effect.suspend(() => {
                calls.push({ host, repository: repository ?? null });
                return input.personal(host, repository ?? null);
              }),
            saved: (host) =>
              Effect.succeed(
                input.saved === true
                  ? Option.some({
                      host,
                      token: Redacted.make("settings-token"),
                      source: "settings" as const,
                      fingerprint: "settings-fingerprint",
                    })
                  : Option.none(),
              ),
            fingerprint: (host, token) => Effect.succeed(`${host}:${token}`),
            invalidate: () => Effect.void,
          }),
        ),
        Layer.succeed(
          GitHubAppSignIn.GitHubAppSignIn,
          GitHubAppSignIn.GitHubAppSignIn.of({
            enabled: input.appToken !== undefined,
            token: () =>
              Effect.succeed(
                input.appToken === undefined ? Option.none() : Option.some(input.appToken),
              ),
            invalidate: () => Effect.void,
            start: () => Effect.die("unused"),
            wait: () => Effect.die("unused"),
            cancel: () => Effect.die("unused"),
          }),
        ),
        Layer.succeed(
          GitHubQuota.GitHubQuota,
          GitHubQuota.GitHubQuota.of({
            admit: () => Effect.void,
            observe: () => Effect.sync(() => undefined as string | undefined),
          }),
        ),
        SourceControlRateLimit.layer,
      ),
    ),
  );
  return { layer, calls };
}

const personal = () => ({
  host: "github.com",
  token: Redacted.make("personal-token"),
  source: "gh" as const,
  account: "alice",
  fingerprint: "personal-fingerprint",
});

describe("GitHubRequestPolicy credential selection", () => {
  it.effect(
    "does not look up personal credentials when no repository context and an app token exists",
    () => {
      const fixture = harness({
        appToken: "app-token",
        personal: () => Effect.succeed(personal()),
      });
      return Effect.gen(function* () {
        const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
        const held = yield* policy.credential("github.com");
        expect(Redacted.value(held.token)).toBe("app-token");
        expect(fixture.calls).toEqual([]);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect("uses a saved settings credential before personal or app lookups", () => {
    const fixture = harness({
      appToken: "app-token",
      saved: true,
      personal: () => Effect.succeed(personal()),
    });
    return Effect.gen(function* () {
      const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
      const held = yield* policy.credential("github.com", { repository: "acme/repo" });
      expect(Redacted.value(held.token)).toBe("settings-token");
      expect(fixture.calls).toEqual([]);
    }).pipe(Effect.provide(fixture.layer));
  });

  it.effect(
    "lets an owner/repository rule choose the personal account and reuses the lookup",
    () => {
      const fixture = harness({
        appToken: "app-token",
        personal: () =>
          Effect.succeed({
            ...personal(),
            ruled: true,
          }),
      });
      return Effect.gen(function* () {
        const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
        const held = yield* policy.credential("github.com", { repository: "acme/repo" });
        expect(Redacted.value(held.token)).toBe("personal-token");
        expect(fixture.calls).toEqual([{ host: "github.com", repository: "acme/repo" }]);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect(
    "reuses the personal lookup when a repository has no rule and the app token wins",
    () => {
      const fixture = harness({
        appToken: "app-token",
        personal: () => Effect.succeed(personal()),
      });
      return Effect.gen(function* () {
        const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
        const held = yield* policy.credential("github.com", { repository: "acme/repo" });
        expect(Redacted.value(held.token)).toBe("app-token");
        expect(fixture.calls).toEqual([{ host: "github.com", repository: "acme/repo" }]);
      }).pipe(Effect.provide(fixture.layer));
    },
  );

  it.effect("uses one personal lookup when personal access is forced for a repository", () => {
    const fixture = harness({
      appToken: "app-token",
      personal: () => Effect.succeed(personal()),
    });
    return Effect.gen(function* () {
      const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
      const held = yield* policy.credential("github.com", {
        repository: "acme/repo",
        personal: true,
      });
      expect(Redacted.value(held.token)).toBe("personal-token");
      expect(fixture.calls).toEqual([{ host: "github.com", repository: "acme/repo" }]);
    }).pipe(Effect.provide(fixture.layer));
  });
});
