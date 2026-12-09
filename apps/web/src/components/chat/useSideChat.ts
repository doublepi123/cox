import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { useComposerDraftStore } from "../../composerDraftStore";
import { CommandId, type ScopedThreadRef, type ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { deriveThreadTitleSeed } from "@t3tools/client-runtime/operations";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  makeUnconfirmedSideChatForks,
  sideChatHasStarted,
} from "@t3tools/client-runtime/unconfirmed-side-chat-fork";
import { useRef } from "react";

import { newMessageId, newThreadId, randomUUID } from "~/lib/utils";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell, waitForThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

export type SideChatMessage = Pick<
  StartThreadTurnInput["message"],
  "text" | "attachments" | "context"
> & { readonly titleSeed: string };

type SideChatStart = { readonly message?: SideChatMessage; readonly draft?: string };

/**
 * Starts side chats from `threadRef`, or offers none when it is null. `open` sends a message
 * in the fork; `openDraft` leaves a prompt unsent in its composer.
 */
const unconfirmedForks = makeUnconfirmedSideChatForks(() => window.sessionStorage);

export function useSideChat(input: {
  readonly threadRef: ScopedThreadRef | null;
  readonly onError: (message: string) => void;
}) {
  const pendingRef = useRef(false);
  const unconfirmedFork = useRef<{
    threadRef: ScopedThreadRef;
    targetThreadId: ThreadId;
    commandId: CommandId;
    isolated: boolean;
  } | null>(null);
  const forkSideChat = useAtomCommand(threadEnvironment.forkSideChat, { reportFailure: false });
  const deleteThread = useAtomCommand(threadEnvironment.delete, { reportFailure: false });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const reportFailure = (
    failure: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
    fallback: string,
  ) => {
    if (isAtomCommandInterrupted(failure)) return;
    const error = squashAtomCommandFailure(failure);
    input.onError(error instanceof Error ? error.message : fallback);
  };
  const start = async (
    threadRef: ScopedThreadRef,
    prompt: string | undefined,
    isolated: boolean,
    reuseUnconfirmed = true,
    leaveUnsent = false,
  ): Promise<boolean> => {
    const previous = unconfirmedFork.current;
    const inMemory =
      reuseUnconfirmed &&
      previous?.threadRef.environmentId === threadRef.environmentId &&
      previous.threadRef.threadId === threadRef.threadId &&
      previous.isolated === isolated
        ? previous
        : null;
    const persisted =
      reuseUnconfirmed && !isolated && inMemory === null
        ? unconfirmedForks.readReusable(threadRef, (targetThreadId) =>
            readThreadShell(scopeThreadRef(threadRef.environmentId, targetThreadId)),
          )
        : null;
    const reused = inMemory ?? persisted;
    const { targetThreadId, commandId } = reused ?? {
      targetThreadId: newThreadId(),
      commandId: CommandId.make(randomUUID()),
    };
    if (!isolated) unconfirmedForks.write(threadRef, { targetThreadId, commandId });
    const fork = await forkSideChat({
      environmentId: threadRef.environmentId,
      input: {
        sourceThreadId: threadRef.threadId,
        targetThreadId,
        commandId,
        title: isolated ? "Computer task" : "Side chat",
        ...(isolated ? { isolated } : {}),
      },
    });
    const outcomeUnknown =
      fork._tag === "Failure" &&
      (isAtomCommandOutcomeUnknown(fork) || isAtomCommandInterrupted(fork));
    if (!outcomeUnknown && !isolated) unconfirmedForks.write(threadRef, null);
    unconfirmedFork.current = outcomeUnknown
      ? { threadRef, targetThreadId, commandId, isolated }
      : null;
    if (fork._tag === "Failure") {
      const existing =
        reused && !isolated
          ? readThreadShell(scopeThreadRef(threadRef.environmentId, targetThreadId))
          : null;
      if (existing !== null && sideChatHasStarted(existing)) {
        return start(threadRef, prompt, isolated, false, leaveUnsent);
      }
      reportFailure(fork, "Could not start a side chat.");
      return false;
    }
    // Drops the empty side chat a failed start leaves behind; one that got its message stays.
    const discard = () =>
      void deleteThread({
        environmentId: threadRef.environmentId,
        input: { threadId: targetThreadId, onlyIfUnused: true },
      });
    if (!(await waitForThreadShell(scopeThreadRef(threadRef.environmentId, targetThreadId)))) {
      input.onError("The side chat was created, but it did not reach this client.");
      discard();
      return false;
    }
    const text = prompt?.trim();
    // Send before showing the tab: closing a tab whose side chat has no run deletes it.
    if (text && !leaveUnsent) {
      // The server asks before edits on a side chat's first turn whatever mode is sent.
      const turn = await startThreadTurn({
        environmentId: threadRef.environmentId,
        input: {
          threadId: targetThreadId,
          message: { messageId: newMessageId(), role: "user", text, attachments: [] },
          titleSeed: deriveThreadTitleSeed({ text, attachments: [] }),
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdAt: new Date().toISOString(),
        },
      });
      if (turn._tag === "Failure") {
        reportFailure(turn, "Could not send the side chat message.");
        discard();
        return false;
      }
    }
    if (leaveUnsent && text)
      useComposerDraftStore
        .getState()
        .setPrompt(scopeThreadRef(threadRef.environmentId, targetThreadId), text);
    useRightPanelStore.getState().openSideChat(threadRef, targetThreadId);
    return true;
  };
  const open = async (prompt?: string, isolated = false) => {
    const { threadRef } = input;
    if (!threadRef || pendingRef.current) return false;
    pendingRef.current = true;
    return start(threadRef, prompt, isolated).finally(() => {
      pendingRef.current = false;
    });
  };
  const begin = async (content: SideChatStart) => {
    const { threadRef } = input;
    if (!threadRef || pendingRef.current) return false;
    pendingRef.current = true;
    return start(
      threadRef,
      content.message?.text ?? content.draft,
      false,
      true,
      content.draft !== undefined,
    ).finally(() => {
      pendingRef.current = false;
    });
  };
  return {
    available: input.threadRef !== null,
    open: useStableCallback(
      (messageOrPrompt?: SideChatMessage | string, isolated: boolean = false) =>
        typeof messageOrPrompt === "string"
          ? open(messageOrPrompt, isolated)
          : begin(messageOrPrompt ? { message: messageOrPrompt } : {}),
    ),
    openDraft: useStableCallback((draft: string) => {
      if (!input.threadRef || pendingRef.current) return false;
      void begin({ draft });
      return true;
    }),
  };
}
