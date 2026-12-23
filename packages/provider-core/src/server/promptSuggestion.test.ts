import { assert, describe, it } from "@effect/vitest";
import { MessageId } from "@t3tools/contracts";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";

import type * as ProviderAdapter from "./ProviderAdapter.ts";
import {
  canSuggestPrompt,
  makeLatestPromptSampler,
  promptSuggestionSource,
  repeatsAttachmentPrompt,
} from "./promptSuggestion.ts";

describe("repeatsAttachmentPrompt", () => {
  it("rejects the attachment-only placeholder after a text-only turn", () => {
    const turn = {
      message: {
        messageId: MessageId.make("message:follow-up"),
        text: "Thanks, now fix the bug.",
        attachments: [],
        createdBy: "user",
        creationSource: "server",
      },
    } as const;
    assert.isTrue(repeatsAttachmentPrompt(turn, ATTACHMENT_ONLY_BOOTSTRAP_PROMPT));
    assert.isTrue(
      repeatsAttachmentPrompt(turn, `Ultrathink:\n${ATTACHMENT_ONLY_BOOTSTRAP_PROMPT}`),
    );
    assert.isTrue(
      repeatsAttachmentPrompt(turn, "[User attached one or more files without additional text.]"),
    );
    assert.isFalse(repeatsAttachmentPrompt(turn, "Run the tests."));
  });
});

const appThread = {
  lineage: { relationshipToParent: null },
  delegatedFrom: null,
} as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["appThread"];

const message = {
  createdBy: "user",
  creationSource: "web",
  text: "Fix the tests",
  attachments: [],
} as const;

it("suggests prompts only for a fresh human prompt from a client", () => {
  assert.isTrue(canSuggestPrompt({ appThread, message }));
  assert.isTrue(canSuggestPrompt({ appThread, message: { ...message, creationSource: "mobile" } }));
  assert.isFalse(canSuggestPrompt({ appThread, message: { ...message, createdBy: "agent" } }));
  assert.isFalse(
    canSuggestPrompt({ appThread, message: { ...message, creationSource: "server" } }),
  );
  assert.isFalse(
    canSuggestPrompt({
      appThread,
      message: { ...message, scheduledTaskId: "task" as never },
    }),
  );
  assert.isFalse(canSuggestPrompt({ appThread, message, resume: true }));
  assert.isFalse(
    canSuggestPrompt({
      appThread,
      message,
      restartContinuationOfRunId: "run" as never,
    }),
  );
  assert.isFalse(canSuggestPrompt({ appThread, message: { ...message, text: "/compact" } }));
  assert.isFalse(
    canSuggestPrompt({
      appThread: { ...appThread, delegatedFrom: { threadId: "parent" } } as never,
      message,
    }),
  );
});

it("checks a delivered steer instead of the opening prompt", () => {
  const turn = {
    appThread,
    threadId: "thread:1",
    runId: "run:1",
    message: { ...message, messageId: "message:1" },
  } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput;
  const steer = {
    ...message,
    messageId: "message:2",
    createdBy: "agent",
    creationSource: "mcp",
    attachments: [],
  } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["message"];
  assert.strictEqual(promptSuggestionSource(turn, undefined), turn);
  const source = promptSuggestionSource(turn, steer);
  assert.strictEqual(source.message, steer);
  assert.strictEqual(source.threadId, turn.threadId);
  assert.strictEqual(source.runId, turn.runId);
});

describe("makeLatestPromptSampler", () => {
  it.live("cancels the previous prediction when the next turn needs none", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const sampler = makeLatestPromptSampler(scope, "test");
      const started = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();
      yield* sampler(
        "thread",
        Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid)),
        ),
      );
      yield* Deferred.await(started);
      yield* sampler("thread", null);
      yield* Deferred.await(interrupted).pipe(Effect.timeout("1 second"));
      yield* Scope.close(scope, Exit.void);
    }),
  );
});
