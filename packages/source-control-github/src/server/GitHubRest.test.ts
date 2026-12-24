import { describe, expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";
import { ChildProcessSpawner } from "effect/process";
import { VcsProcessTimeoutError } from "@t3tools/contracts";
import { HttpClient, HttpClientResponse, type HttpClientRequest } from "effect/http";

import * as GitHubAppAccess from "./GitHubAppAccess.ts";
import * as GitHubPullRequestApi from "./GitHubPullRequestApi.ts";
import * as GitHubRest from "./GitHubRest.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import * as GitHubCredentials from "./GitHubCredentials.ts";
import * as GitHubQuota from "./GitHubQuota.ts";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import type * as SourceControlHost from "@t3tools/source-control-core/server/SourceControlHost";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as GitHubAppSignIn from "./GitHubAppSignIn.ts";

const appSignedOut = Layer.mock(GitHubAppSignIn.GitHubAppSignIn)({
  enabled: false,
  token: () => Effect.succeedNone,
  invalidate: () => Effect.void,
});

const NOW = Date.parse("2026-10-05T12:00:00.000Z");

function harness(respond: (request: HttpClientRequest.HttpClientRequest) => Response) {
  const requests: Array<HttpClientRequest.HttpClientRequest> = [];
  let tokens = ["first", "second"];
  let invalidations = 0;
  let credentialReads = 0;
  const credentials = Layer.succeed(
    GitHubCredentials.GitHubCredentials,
    GitHubCredentials.GitHubCredentials.of({
      get: (host) =>
        Effect.sync(() => {
          credentialReads++;
          return {
            host,
            token: Redacted.make(tokens[0]!),
            source: "gh" as const,
            fingerprint: `${host}:${tokens[0]}`,
          };
        }),
      saved: () => Effect.succeedNone,
      fingerprint: (host, token) => Effect.succeed(`${host}:${token}`),
      invalidate: () =>
        Effect.sync(() => {
          invalidations++;
          tokens = tokens.slice(1);
        }),
    }),
  );
  const http = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) => {
      requests.push(request);
      return Effect.succeed(HttpClientResponse.fromWeb(request, respond(request)));
    }),
  );
  const layer = GitHubRest.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(credentials, http, appSignedOut)),
    Layer.provideMerge(GitHubQuota.layer),
    Layer.provideMerge(SourceControlRateLimit.layer),
  );
  return {
    layer,
    requests,
    invalidations: () => invalidations,
    credentialReads: () => credentialReads,
  };
}

const json = (body: unknown, init?: ResponseInit) =>
  new Response(JSON.stringify(body), {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
  });

describe("environmentToken", () => {
  it("follows gh's precedence per kind of host", () => {
    const env = { GH_TOKEN: "gh", GITHUB_TOKEN: "github", GH_ENTERPRISE_TOKEN: "ghe" };
    expect(GitHubCredentials.environmentToken("github.com", env)).toBe("gh");
    expect(GitHubCredentials.environmentToken("acme.ghe.com", { GITHUB_TOKEN: "github" })).toBe(
      "github",
    );
    expect(GitHubCredentials.environmentToken("git.acme.internal", env)).toBeNull();
    expect(
      GitHubCredentials.environmentToken("git.acme.internal", {
        ...env,
        GH_HOST: "git.acme.internal",
      }),
    ).toBe("ghe");
    expect(GitHubCredentials.environmentToken("git.acme.internal", { GH_TOKEN: "gh" })).toBeNull();
  });
});

describe("GitHubRest", () => {
  it.effect(
    "uses the REST reserve for explicit Enterprise branch updates in background context",
    () => {
      const reset = Math.floor(NOW / 1000) + 600;
      const updates: Array<Readonly<Record<string, unknown>>> = [];
      const { layer, requests } = harness((request) => {
        if (request.url.endsWith("/meta")) return json({ installed_version: "3.9.0" });
        if (request.url.endsWith("/api/graphql")) {
          const sent =
            request.body._tag === "Uint8Array"
              ? (JSON.parse(new TextDecoder().decode(request.body.body)) as {
                  operationName: string;
                  variables: Readonly<Record<string, unknown>>;
                })
              : { operationName: "", variables: {} };
          if (sent.operationName === "UpdatePullRequestBranchLegacy") updates.push(sent.variables);
          return json({
            data:
              sent.operationName === "PullRequestActionStateLegacy"
                ? {
                    repository: {
                      autoMergeAllowed: true,
                      mergeCommitAllowed: true,
                      squashMergeAllowed: true,
                      rebaseMergeAllowed: true,
                      pullRequest: {
                        id: "PR_7",
                        headRefOid: "abc123",
                        baseRefName: "main",
                        baseRef: { target: { __typename: "Commit", oid: "live789" } },
                      },
                    },
                  }
                : { updatePullRequestBranch: null },
          });
        }
        return json(
          { behind_by: 2 },
          {
            headers: {
              "x-ratelimit-resource": "core",
              "x-ratelimit-limit": "5000",
              "x-ratelimit-remaining": "499",
              "x-ratelimit-reset": String(reset),
            },
          },
        );
      });
      return Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        const rest = yield* GitHubRest.GitHubRest;
        const read = { host: "ghe.reserve.test", operation: "sweep", path: "repos/acme/web/pulls" };
        yield* rest.rest(read);
        expect((yield* Effect.flip(rest.rest(read)))._tag).toBe(
          "SourceControlRateLimitPausedError",
        );
        const api = yield* GitHubPullRequestApi.make.pipe(Effect.provide(GitHubAppAccess.layer));
        yield* api
          .runPullRequestAction({
            cwd: "/w",
            repository: "acme/web",
            host: read.host,
            number: 7,
            action: "update-branch",
          })
          .pipe(Effect.provideService(SourceControlRateLimit.Interactive, false));
        expect(updates).toEqual([{ pullRequestId: "PR_7", expectedHeadOid: "abc123" }]);
        expect(requests.map(({ url }) => new URL(url).pathname)).toEqual([
          "/api/v3/repos/acme/web/pulls",
          "/api/v3/meta",
          "/api/graphql",
          "/api/v3/repos/acme/web/compare/live789...abc123",
          "/api/graphql",
        ]);
        expect((yield* Effect.flip(rest.rest(read)))._tag).toBe(
          "SourceControlRateLimitPausedError",
        );
      }).pipe(
        Effect.provide(Layer.mergeAll(layer, TestSourceControlHost.layer(), NodeServices.layer)),
      );
    },
  );

  it.effect("acknowledges workflow approval without waiting for an unused body", () => {
    const { layer } = harness(
      () =>
        new Response(
          new ReadableStream({
            start: (controller) => controller.error(new Error("Response body interrupted")),
          }),
          { status: 201 },
        ),
    );
    return Effect.gen(function* () {
      const api = yield* GitHubRest.GitHubRest;
      const response = yield* api.rest({
        host: "github.com",
        operation: "approveWorkflowRun",
        method: "POST",
        path: "repos/acme/web/actions/runs/10/approve",
        discardSuccessBody: true,
      });
      expect(response).toMatchObject({ status: 201, body: "" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("traces the operation, path and quota, never the query string or the token", () => {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const { layer } = harness(() =>
      json({ ok: true }, { headers: { "x-ratelimit-remaining": "4800" } }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const api = yield* GitHubRest.GitHubRest;
      yield* api.rest({
        host: "github.com",
        operation: "listWorkflowRuns",
        path: "repos/acme/web/actions/runs?head_sha=abc123&branch=feat%2Fx",
      });
      const send = spans.find((span) => span.name === "GitHubRest.send")!;
      expect(Object.fromEntries(send.attributes)).toMatchObject({
        "github.operation": "listWorkflowRuns",
        "github.kind": "rest",
        "url.path": "/repos/acme/web/actions/runs",
        "http.response.status_code": 200,
        "github.ratelimit.remaining": 4800,
      });
      const everything = spans
        .flatMap((span) => [...span.attributes].map(([key, value]) => `${key}=${String(value)}`))
        .join("\n");
      expect(everything).not.toContain("head_sha");
      expect(everything).not.toContain("first");
      expect(spans.some((span) => span.attributes.has("url.full"))).toBe(false);
    }).pipe(Effect.provide(layer), Effect.withTracer(tracer));
  });

  it.effect("lets an interactive request through a pause a background read recorded", () => {
    const reset = Math.floor(NOW / 1000) + 600;
    let call = 0;
    const { layer, requests } = harness(() =>
      ++call === 1
        ? json(
            { message: "API rate limit exceeded" },
            {
              status: 403,
              headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) },
            },
          )
        : json({ ok: true }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const api = yield* GitHubRest.GitHubRest;
      const policy = yield* GitHubRequestPolicy.GitHubRequestPolicy;
      const quota = yield* GitHubQuota.GitHubQuota;
      const read = { host: "github.com", operation: "sweep", path: "repos/acme/web/pulls" };
      const admitsRead = policy.admitsRead("github.com", "acme/web");
      expect(yield* admitsRead).toBe(true);
      yield* Effect.flip(api.rest(read));
      expect((yield* Effect.flip(api.rest(read)))._tag).toBe("SourceControlRateLimitPausedError");
      expect(yield* admitsRead).toBe(false);
      for (const resource of ["core", "graphql"]) {
        const reserve = {
          "x-ratelimit-resource": resource,
          "x-ratelimit-limit": "5000",
          "x-ratelimit-remaining": "499",
          "x-ratelimit-reset": String(reset),
        };
        const [before, , after] = yield* Effect.all([
          admitsRead,
          quota.observe("github.com", reserve),
          admitsRead,
        ]).pipe(
          Effect.provideService(SourceControlRateLimit.CredentialScope, `${resource} account`),
        );
        expect({ resource, before, after }).toEqual({ resource, before: true, after: false });
      }
      const merged = yield* api
        .rest({
          host: "github.com",
          operation: "merge",
          method: "PUT",
          path: "repos/acme/web/pulls/7/merge",
        })
        .pipe(Effect.provideService(SourceControlRateLimit.Interactive, true));
      expect(merged.status).toBe(200);
      expect(requests).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("maps REST 403 with an exhausted quota to a rate limit, and 304 to an answer", () => {
    let call = 0;
    const { layer } = harness(() =>
      ++call === 1
        ? new Response(null, { status: 304 })
        : json(
            { message: "API rate limit exceeded" },
            {
              status: 403,
              headers: { "retry-after": "60" },
            },
          ),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(NOW);
      const api = yield* GitHubRest.GitHubRest;
      const notModified = yield* api.rest({
        host: "github.com",
        operation: "checks",
        path: "repos/acme/web/pulls/7",
        ifNoneMatch: '"abc"',
      });
      expect(notModified.status).toBe(304);
      const error = yield* Effect.flip(
        api.rest({ host: "github.com", operation: "checks", path: "repos/acme/web/pulls/7" }),
      );
      expect(error).toMatchObject({ _tag: "GitHubApiRateLimitError", retryAt: NOW + 60_000 });
    }).pipe(Effect.provide(layer));
  });

  it.effect("drops a refused token so the next request asks the source again", () => {
    const { layer, requests, invalidations } = harness((request) =>
      request.headers.authorization === "Bearer first"
        ? new Response(null, { status: 401 })
        : json({ ok: true }),
    );
    return Effect.gen(function* () {
      const api = yield* GitHubRest.GitHubRest;
      const refused = yield* Effect.flip(
        api.rest({ host: "github.com", operation: "user", path: "user" }),
      );
      expect(refused._tag).toBe("GitHubApiAuthenticationError");
      expect(invalidations()).toBe(1);
      const answered = yield* api.rest({ host: "github.com", operation: "user", path: "user" });
      expect(answered.status).toBe(200);
      expect(requests.map((request) => request.headers.authorization)).toEqual([
        "Bearer first",
        "Bearer second",
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("refuses to send a pinned credential to another host", () => {
    const { layer, requests } = harness(() => json({}));
    return Effect.gen(function* () {
      const api = yield* GitHubRest.GitHubRest;
      const error = yield* Effect.flip(
        api.rest({ host: "git.acme.internal", operation: "user", path: "user" }),
      ).pipe(
        Effect.provideService(GitHubRequestPolicy.PinnedGitHubCredential, {
          host: "github.com",
          token: Redacted.make("pinned"),
          credentialFingerprint: "github.com:pinned",
        }),
      );
      expect(error._tag).toBe("GitHubApiAuthenticationError");
      expect(requests).toHaveLength(0);
    }).pipe(Effect.provide(layer));
  });
});

describe("GitHubCredentials", () => {
  const unexpectedHttp = HttpClient.make((request) =>
    Effect.die(`Unexpected request to ${request.url}`),
  );
  const credentialsWith = (run: SourceControlHost.SourceControlHost["Service"]["process"]["run"]) =>
    GitHubCredentials.layer.pipe(
      Layer.provide(TestSourceControlHost.layer({ process: { run } })),
      Layer.provide(NodeCrypto.layer),
      Layer.provide(Layer.succeed(HttpClient.HttpClient, unexpectedHttp)),
    );

  it.effect("reports a gh timeout and retries once its ten-second cache expires", () => {
    let calls = 0;
    return Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const first = yield* Effect.flip(credentials.get("github.com"));
      expect(first._tag).toBe("GitHubCliTimeoutError");
      expect(first.message).not.toContain("gh auth status");
      expect((yield* Effect.flip(credentials.get("github.com")))._tag).toBe(
        "GitHubCliTimeoutError",
      );
      expect(calls).toBe(1);
      yield* TestClock.adjust("10 seconds");
      expect((yield* credentials.get("github.com")).source).toBe("gh");
      expect(calls).toBe(2);
    }).pipe(
      Effect.provide(
        credentialsWith((input) =>
          input.args[0] === "config"
            ? Effect.succeed({
                exitCode: ChildProcessSpawner.ExitCode(0),
                stdout: "bilal\n",
                stderr: "",
                stdoutTruncated: false,
                stderrTruncated: false,
              })
            : ++calls === 1
              ? Effect.fail(
                  new VcsProcessTimeoutError({
                    operation: "GitHubCredentials.get",
                    command: "gh",
                    cwd: "/",
                    timeoutMs: 10_000,
                  }),
                )
              : Effect.succeed({
                  exitCode: ChildProcessSpawner.ExitCode(0),
                  stdout: "token\n",
                  stderr: "",
                  stdoutTruncated: false,
                  stderrTruncated: false,
                }),
        ),
      ),
    );
  });

  it.effect("fails with GitHubNotSignedInError when gh prints no token", () =>
    Effect.gen(function* () {
      const credentials = yield* GitHubCredentials.GitHubCredentials;
      const error = yield* Effect.flip(credentials.get("git.acme.internal"));
      expect(error._tag).toBe("GitHubNotSignedInError");
    }).pipe(
      Effect.provide(
        credentialsWith(() =>
          Effect.succeed({
            exitCode: ChildProcessSpawner.ExitCode(0),
            stdout: "\n",
            stderr: "",
            stdoutTruncated: false,
            stderrTruncated: false,
          }),
        ),
      ),
    ),
  );
});
