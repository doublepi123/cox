import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";
import { resolveActiveThreadRun } from "@t3tools/client-runtime/state/thread-workflows";
import {
  AuthOrchestrationOperateScope,
  isProviderNativeSubagentThread,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { createContext, useContext, useRef, useState } from "react";

import { newMessageId } from "~/lib/utils";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useTranslation } from "../../i18n";
import { useQuietThreadProjection } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

export interface ThreadActionTurn {
  readonly start: (text: string) => Promise<boolean>;
  readonly busy: boolean;
  readonly canStart: boolean;
  readonly error: string | null;
  readonly fullAccess: boolean;
}

export const ThreadActionTurnContext = createContext<ThreadActionTurn | null>(null);

type TurnState = Pick<ThreadActionTurn, "busy" | "error">;

const IDLE_TURN: TurnState = { busy: false, error: null };

function failureMessage(
  result: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
  fallback: string,
): string | null {
  if (isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : fallback;
}

function useThreadActionTurnCommand() {
  return useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
}

export type ThreadActionTurnCommand = ReturnType<typeof useThreadActionTurnCommand>;

export function useThreadActionTurn(
  environmentId: EnvironmentId | null | undefined,
  threadId: ThreadId | null | undefined,
  providedCommand?: ThreadActionTurnCommand,
): ThreadActionTurn {
  const provided = useContext(ThreadActionTurnContext);
  const { t } = useTranslation();
  const threadRef: ScopedThreadRef | null =
    environmentId != null && threadId != null ? scopeThreadRef(environmentId, threadId) : null;
  const targetKey = threadRef === null ? null : `${threadRef.environmentId}:${threadRef.threadId}`;
  const detail = useQuietThreadProjection(threadRef);
  const projection =
    detail !== null &&
    threadRef !== null &&
    detail.environmentId === threadRef.environmentId &&
    detail.projection.thread.id === threadRef.threadId
      ? detail.projection
      : null;
  const thread = projection?.thread ?? null;
  const canOperate = useEnvironmentScope(
    threadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  const defaultCommand = useThreadActionTurnCommand();
  const startThreadTurn = providedCommand ?? defaultCommand;
  const [turns, setTurns] = useState<ReadonlyMap<string, TurnState>>(() => new Map());
  const inFlightKeys = useRef<Set<string>>(new Set());

  const current = targetKey === null ? IDLE_TURN : (turns.get(targetKey) ?? IDLE_TURN);
  const runtime = projection === null ? null : deriveThreadStructureRuntime(projection);
  const activeRun = projection === null ? null : resolveActiveThreadRun(projection);
  const editable =
    thread !== null &&
    canOperate &&
    !isProviderNativeSubagentThread(thread) &&
    thread.deletedAt === null;
  const nonArchived = thread !== null && thread.archivedAt === null;
  const idle = !threadRuntimeIsActive(runtime) && activeRun === null;
  const fullAccess =
    thread !== null && thread.runtimeMode === "full-access" && thread.interactionMode === "default";
  const busy = current.busy;
  const canStart = targetKey !== null && editable && nonArchived && idle && !busy;

  const setTurn = (key: string, next: TurnState) => {
    setTurns((previous) => {
      const updated = new Map(previous);
      if (next.busy || next.error !== null) updated.set(key, next);
      else updated.delete(key);
      return updated;
    });
  };

  const start = async (text: string): Promise<boolean> => {
    if (
      targetKey === null ||
      threadRef === null ||
      thread === null ||
      !canStart ||
      !editable ||
      !nonArchived ||
      !idle ||
      inFlightKeys.current.has(targetKey) ||
      text.trim().length === 0
    ) {
      return false;
    }
    const key = targetKey;
    const messageId = newMessageId();
    inFlightKeys.current.add(key);
    setTurn(key, { busy: true, error: null });
    const result = await startThreadTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: { messageId, role: "user", text, attachments: [] },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        dispatchMode: "start",
        createdAt: new Date().toISOString(),
        resendAfterSocketLoss: false,
      },
    });
    inFlightKeys.current.delete(key);
    if (result._tag === "Success") {
      setTurn(key, { busy: false, error: null });
      return true;
    }
    setTurn(key, { busy: false, error: failureMessage(result, t("Could not start this turn.")) });
    return false;
  };
  const startStable = useStableCallback(start);
  const turn: ThreadActionTurn = {
    start: startStable,
    busy,
    canStart,
    error: current.error,
    fullAccess,
  };
  return provided ?? turn;
}
