import {
  ProjectId,
  SourceControlProviderKind,
  ThreadId,
  type PullRequestCheck,
  type PullRequestDetail,
} from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as PullRequestWatchReactor from "./PullRequestWatchReactor.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";

const at = "2026-10-01T00:00:00.000Z";
const threadId = ThreadId.make("watch-checks-thread");
const projectId = ProjectId.make("watch-checks-project");

it.effect("polls pending checks and wakes the watch when they finish", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const commands: Array<Record<string, unknown>> = [];
      let status: PullRequestCheck["status"] = "pending";
      const checks = () => [{ name: "ci", status, description: null, url: null }];
      const detail: PullRequestDetail = {
        provider: SourceControlProviderKind.make("forgejo"),
        capabilities: {
          diff: true,
          comment: true,
          actions: [],
          mergeMethods: [],
          search: false,
          checksAlwaysReport: true,
          review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
          reviewers: { request: false, listCandidates: false },
        },
        viewerPermissions: {
          actions: [],
          comment: true,
          resolve: true,
          verdicts: [],
          requestReviewers: false,
        },
        projectId,
        projectTitle: "Watch checks",
        workspaceRoot: "/workspace/watch",
        repository: "team/repo",
        number: 470,
        title: "Watched pull request",
        body: "",
        url: "https://forge.example/team/repo/pulls/470",
        author: null,
        state: "open",
        isDraft: false,
        mergeability: "mergeable",
        additions: 1,
        deletions: 0,
        changedFiles: 1,
        headBranch: "feature",
        headSha: "abc1234def",
        baseBranch: "main",
        createdAt: at,
        updatedAt: at,
        mergedAt: null,
        closedAt: null,
        reviewers: [],
        labels: [],
        checks: checks(),
        mergeCapabilities: { merge: true, squash: true, rebase: true },
      };
      const thread: ProjectionStore.ProjectionThreadPullRequests = {
        id: threadId,
        projectId,
        lineage: {
          rootThreadId: threadId,
          parentThreadId: null,
          relationshipToParent: null,
        },
        settledOverride: null,
        settledAt: null,
        pullRequests: [
          {
            host: "forge.example",
            repository: "team/repo",
            number: 470,
            url: "https://forge.example/team/repo/pulls/470",
            source: "agent",
            linkedAt: at,
            snapshot: null,
            stack: null,
            watch: {
              startedAt: at,
              headSha: "abc1234def",
              failedChecks: [],
              passed: false,
              passedChecks: [],
              remarksThrough: at,
              remarkIds: [],
              conflicting: false,
              wakes: 0,
            },
          },
        ],
      };
      const host = Layer.mergeAll(
        Layer.succeed(Orchestrator.OrchestratorV2, {
          dispatch: (command: unknown) =>
            Effect.sync(() => {
              commands.push(command as unknown as Record<string, unknown>);
              return command as never;
            }),
          streamReactorEvents: () => Stream.empty,
        } as unknown as Orchestrator.OrchestratorV2["Service"]),
        Layer.succeed(ProjectionStore.ProjectionStoreV2, {
          getThreadsWithPullRequests: () => Effect.succeed([thread]),
        } as unknown as ProjectionStore.ProjectionStoreV2["Service"]),
        Layer.succeed(PullRequestService.PullRequestService, {
          withSharedProjectReads: (effect: unknown) => effect,
          detail: () => Effect.succeed({ ...detail, checks: checks() }),
          activity: () =>
            Effect.succeed({
              comments: [],
              commentCount: 0,
              commentsTruncated: false,
              reviewThreads: [],
              commits: [],
            }),
          watchFingerprint: () => Effect.succeed(null),
          checks: () => Effect.succeed({ state: "open", checks: checks() }),
          invalidate: () => Effect.void,
        } as unknown as PullRequestService.PullRequestService["Service"]),
        Layer.succeed(
          SecureRandom.SecureRandom,
          SecureRandom.make((size) => new Uint8Array(size).fill(1)),
        ),
      );
      const reactor = yield* PullRequestWatchReactor.make.pipe(Effect.provide(host));
      yield* reactor.start();
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(commands.some((command) => command.type === "thread.pull-request-watch.sync")).toBe(
        true,
      );
      const before = commands.length;
      status = "success";
      yield* TestClock.adjust("30 seconds");
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;
      expect(commands.slice(before).some((command) => "wake" in command)).toBe(true);
    }),
  ),
);
