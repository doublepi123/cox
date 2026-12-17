import { isDelegatedAppThread } from "@t3tools/contracts";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";
import { causeErrorTag } from "@t3tools/shared/observability";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type * as Scope from "effect/Scope";

import type { ProviderAdapterV2TurnInput } from "./ProviderAdapter.ts";

export const PROMPT_SUGGESTION_INSTRUCTION =
  "Predict the human user's next message in their own words, under 20 words. Never mimic automatic notifications. If there's no clear follow-up, reply with nothing. Output only the message. Do not use tools.";

const ATTACHMENT_PLACEHOLDER_OPENING = ATTACHMENT_ONLY_BOOTSTRAP_PROMPT.slice(
  0,
  ATTACHMENT_ONLY_BOOTSTRAP_PROMPT.indexOf("."),
).toLowerCase();

export function repeatsAttachmentPrompt(
  turn: Pick<ProviderAdapterV2TurnInput, "message">,
  suggestion: string,
): boolean {
  const unprefixed = suggestion.replace(/^Ultrathink:\s*/i, "").toLowerCase();
  if (unprefixed.startsWith(ATTACHMENT_PLACEHOLDER_OPENING)) return true;
  return (
    turn.message.attachments.length > 0 &&
    turn.message.text.trim().toLowerCase() === suggestion.toLowerCase()
  );
}

export function offerablePromptSuggestion(
  turn: Pick<ProviderAdapterV2TurnInput, "message"> & {
    readonly appThread: Parameters<typeof isDelegatedAppThread>[0];
  },
  suggestion: string,
): string | null {
  const text = suggestion.trim();
  // Delegated completion wakes and PR watch updates arrive as user input, so a prediction can
  // imitate one even after a human turn.
  if (
    !/[\p{L}\p{N}]/u.test(text) ||
    isDelegatedAppThread(turn.appThread) ||
    text.startsWith("Delegated task") ||
    /^Update on pull request #\d+(?: \(|[,:])/i.test(text) ||
    repeatsAttachmentPrompt(turn, text)
  ) {
    return null;
  }
  return text;
}

export const makeLatestPromptSampler = (scope: Scope.Scope, failureLog: string) => {
  const running = new Map<string, Fiber.Fiber<void>>();
  return Effect.fnUntraced(function* <E>(threadId: string, sample: Effect.Effect<void, E>) {
    const previous = running.get(threadId);
    if (previous !== undefined) yield* Fiber.interrupt(previous).pipe(Effect.forkDetach);
    const fiber: Fiber.Fiber<void> = yield* sample.pipe(
      Effect.catchCause((cause) => Effect.logDebug(failureLog, { error: causeErrorTag(cause) })),
      Effect.ensuring(
        Effect.sync(() => {
          if (running.get(threadId) === fiber) running.delete(threadId);
        }),
      ),
      Effect.interruptible,
      Effect.forkIn(scope),
    );
    running.set(threadId, fiber);
  });
};
