import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { useComposerDraftStore } from "../../composerDraftStore";
import { CommandId, MessageId, type ScopedThreadRef, type ThreadId } from "@t3tools/contracts";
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
  sideChatTurnKey,
} from "@t3tools/client-runtime/unconfirmed-side-chat-fork";
import { useRef } from "react";

import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import { requestConfirmDialog } from "../../confirmDialog";
import { translateCurrent } from "../../i18n";
import { newMessageId, newThreadId, randomUUID } from "~/lib/utils";
import { useStableCallback } from "../../hooks/useStableCallback";
import { startPanelOpen, useRightPanelStore } from "../../rightPanelStore";
import { readThreadShell, waitForThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

type SideChatAttachment = StartThreadTurnInput["message"]["attachments"][number];
type SideChatContext = NonNullable<StartThreadTurnInput["message"]["context"]>;

export type SideChatMessage = Pick<
  StartThreadTurnInput["message"],
  "text" | "attachments" | "context"
> & { readonly titleSeed?: string };

type SideChatContent = {
  readonly text?: string;
  readonly attachments?: ReadonlyArray<SideChatAttachment>;
  readonly context?: SideChatContext;
  readonly titleSeed?: string;
};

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
  const isolatedForks = useRef(
    new Map<
      string,
      {
        targetThreadId: ThreadId;
        commandId: CommandId;
        messageId?: MessageId;
      }
    >(),
  );
  const confirmSideChatTurn = useAtomCommand(threadEnvironment.confirmSideChatTurn, {
    reportFailure: false,
  });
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
    content: SideChatContent,
    isolated: boolean,
    reuseUnconfirmed = true,
    leaveUnsent = false,
    openPanel = startPanelOpen(),
  ): Promise<boolean> => {
    const readShell = (targetThreadId: ThreadId) =>
      readThreadShell(scopeThreadRef(threadRef.environmentId, targetThreadId));
    const isolatedKey = (key: string | undefined) =>
      `${threadRef.environmentId}:${threadRef.threadId}:${key === undefined ? "" : `turn:${key}`}`;
    const readIsolated = (key: string | undefined) => {
      if (key !== undefined) {
        const turn = isolatedForks.current.get(isolatedKey(key));
        if (turn?.messageId !== undefined) return turn;
      }
      const forkKey = isolatedKey(undefined);
      const stored = isolatedForks.current.get(forkKey);
      if (stored === undefined) return null;
      const shell = readShell(stored.targetThreadId);
      if (shell === null || !sideChatHasStarted(shell)) return stored;
      isolatedForks.current.delete(forkKey);
      return null;
    };
    const writeIsolated = (
      record: { targetThreadId: ThreadId; commandId: CommandId; messageId?: MessageId } | null,
      key: string | undefined,
    ) => {
      const mapKey = isolatedKey(key);
      if (record === null) isolatedForks.current.delete(mapKey);
      else isolatedForks.current.set(mapKey, record);
    };
    const clearIsolated = (recordCommandId: CommandId, key: string | undefined) => {
      const mapKey = isolatedKey(key);
      if (isolatedForks.current.get(mapKey)?.commandId === recordCommandId)
        isolatedForks.current.delete(mapKey);
    };
    const attachments = content.attachments ?? [];
    const trimmedText = content.text?.trim();
    const promptText = trimmedText
      ? trimmedText
      : attachments.length > 0
        ? ATTACHMENT_ONLY_BOOTSTRAP_PROMPT
        : undefined;
    const context = content.context;
    const turnKey =
      promptText === undefined
        ? undefined
        : sideChatTurnKey({
            text: promptText,
            attachments,
            draftAttachments: [],
            ...(context === undefined ? {} : { context }),
          });
    const reused = !reuseUnconfirmed
      ? null
      : isolated
        ? readIsolated(turnKey)
        : unconfirmedForks.readReusable(threadRef, readShell, turnKey);
    const { targetThreadId, commandId } = reused ?? {
      targetThreadId: newThreadId(),
      commandId: CommandId.make(randomUUID()),
    };
    const targetRef = scopeThreadRef(threadRef.environmentId, targetThreadId);
    const clearRecord = (recordCommandId: CommandId, key: string | undefined) => {
      if (!isolated) unconfirmedForks.clear(threadRef, recordCommandId, key);
      else clearIsolated(recordCommandId, key);
    };
    if (reused?.messageId !== undefined) {
      const confirmed = await confirmSideChatTurn({
        environmentId: threadRef.environmentId,
        input: { threadId: targetThreadId, messageId: reused.messageId },
      });
      if (isAtomCommandInterrupted(confirmed)) return false;
      if (confirmed._tag === "Failure" || !confirmed.value) {
        const failure =
          confirmed._tag === "Failure" ? squashAtomCommandFailure(confirmed) : undefined;
        const warning = [
          translateCurrent("Delivery is unconfirmed. The original message may still arrive."),
          translateCurrent(
            "Your draft will stay here. If you forget this attempt, sending again starts a separate side chat.",
          ),
          failure instanceof Error ? failure.message : undefined,
        ]
          .filter(Boolean)
          .join("\n\n");
        const question = `${translateCurrent("Forget this send attempt?")}\n${warning}`;
        const confirmation = requestConfirmDialog(question, { variant: "destructive" });
        if (!confirmation) input.onError(warning);
        void confirmation?.then((forget) => {
          if (forget) clearRecord(commandId, turnKey);
        });
        return false;
      }
      clearRecord(commandId, turnKey);
      openPanel(() => useRightPanelStore.getState().openSideChat(threadRef, targetThreadId));
      return true;
    }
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
    if (fork._tag === "Failure") {
      if (!isAtomCommandOutcomeUnknown(fork)) {
        clearRecord(commandId, undefined);
      } else if (isolated) {
        writeIsolated({ targetThreadId, commandId }, undefined);
      }
      reportFailure(fork, translateCurrent("Could not start a side chat."));
      return false;
    }
    if (!(await waitForThreadShell(targetRef))) {
      if (reused !== null) clearRecord(commandId, undefined);
      input.onError(
        translateCurrent("The side chat was created, but it did not reach this client."),
      );
      return false;
    }
    clearRecord(commandId, undefined);
    const sideChat = readShell(targetThreadId);
    if (sideChat === null || sideChat.archivedAt !== null) {
      input.onError(translateCurrent("The side chat is no longer available."));
      return false;
    }
    if (reused !== null && sideChatHasStarted(sideChat)) {
      return start(threadRef, content, isolated, false, leaveUnsent, openPanel);
    }
    const discard = () => {
      if (reused !== null || readShell(targetThreadId)?.archivedAt !== null) return;
      void deleteThread({
        environmentId: threadRef.environmentId,
        input: { threadId: targetThreadId, onlyIfUnused: true },
      });
    };
    // Send before showing the tab: closing a tab whose side chat has no run deletes it.
    if (promptText !== undefined && !leaveUnsent) {
      const turnId = CommandId.make(randomUUID());
      const messageId = newMessageId();
      if (!isolated) {
        unconfirmedForks.write(
          threadRef,
          { targetThreadId, commandId: turnId, messageId },
          turnKey,
        );
      } else {
        writeIsolated({ targetThreadId, commandId: turnId, messageId }, turnKey);
      }
      const turn = await startThreadTurn({
        environmentId: threadRef.environmentId,
        input: {
          commandId: turnId,
          threadId: targetThreadId,
          message: {
            messageId,
            role: "user",
            text: promptText,
            attachments,
            ...(context === undefined ? {} : { context }),
          },
          titleSeed: content.titleSeed ?? deriveThreadTitleSeed({ text: promptText, attachments }),
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdAt: new Date().toISOString(),
          resendAfterSocketLoss: false,
        },
      });
      if (turn._tag === "Failure") {
        if (!isAtomCommandOutcomeUnknown(turn)) {
          clearRecord(turnId, turnKey);
          discard();
        }
        reportFailure(turn, translateCurrent("Could not send the side chat message."));
        return false;
      }
      clearRecord(turnId, turnKey);
    } else if (leaveUnsent && promptText !== undefined) {
      useComposerDraftStore.getState().setPrompt(targetRef, promptText);
    }
    openPanel(() => useRightPanelStore.getState().openSideChat(threadRef, targetThreadId));
    return true;
  };
  const open = async (prompt?: string, isolated = false) => {
    const { threadRef } = input;
    if (!threadRef || pendingRef.current) return false;
    pendingRef.current = true;
    return start(threadRef, prompt === undefined ? {} : { text: prompt }, isolated).finally(() => {
      pendingRef.current = false;
    });
  };
  const begin = async (content: SideChatStart, isolated = false) => {
    const { threadRef } = input;
    if (!threadRef || pendingRef.current) return false;
    pendingRef.current = true;
    const message = content.message;
    const text = message?.text ?? content.draft;
    return start(
      threadRef,
      {
        ...(text === undefined ? {} : { text }),
        ...(message?.attachments === undefined ? {} : { attachments: message.attachments }),
        ...(message?.context === undefined ? {} : { context: message.context }),
        ...(message?.titleSeed === undefined ? {} : { titleSeed: message.titleSeed }),
      },
      isolated,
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
          : begin(messageOrPrompt ? { message: messageOrPrompt } : {}, isolated),
    ),
    openDraft: useStableCallback((draft: string) => {
      if (!input.threadRef || pendingRef.current) return false;
      void begin({ draft });
      return true;
    }),
  };
}
