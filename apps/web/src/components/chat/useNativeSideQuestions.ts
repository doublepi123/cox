import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  OrchestrationV2NativeSideQuestionRecord,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  isNativeSideQuestionTerminalPollError,
  nativeSideQuestionIsRunning,
  nativeSideQuestionPollDelay,
} from "./nativeSideQuestions.logic";

const COMMAND_OPTIONS = { reportFailure: false, reportDefect: false };

interface NativeSideQuestionsState {
  readonly threadId: ThreadId | null;
  readonly open: boolean;
  readonly records: ReadonlyArray<OrchestrationV2NativeSideQuestionRecord>;
  readonly selectedRecordId: string | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly pollError: string | null;
}

const EMPTY_STATE: NativeSideQuestionsState = {
  threadId: null,
  open: false,
  records: [],
  selectedRecordId: null,
  busy: false,
  error: null,
  pollError: null,
};

type RefreshOutcome =
  | { readonly kind: "ok" }
  | { readonly kind: "skipped" }
  | { readonly kind: "error"; readonly message: string; readonly terminal: boolean };

function stateForThread(
  state: NativeSideQuestionsState,
  threadId: ThreadId,
): NativeSideQuestionsState {
  return state.threadId === threadId ? state : { ...EMPTY_STATE, threadId };
}

function upsertRecord(
  records: ReadonlyArray<OrchestrationV2NativeSideQuestionRecord>,
  record: OrchestrationV2NativeSideQuestionRecord,
): ReadonlyArray<OrchestrationV2NativeSideQuestionRecord> {
  const existing = records.some((candidate) => candidate.id === record.id);
  return existing
    ? records.map((candidate) => (candidate.id === record.id ? record : candidate))
    : [record, ...records];
}

function errorMessage(
  result: Extract<AtomCommandResult<unknown, unknown>, { readonly _tag: "Failure" }>,
  fallback: string,
): string {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : fallback;
}

export function useNativeSideQuestions(input: { readonly threadRef: ScopedThreadRef | null }) {
  const askCommand = useAtomCommand(threadEnvironment.nativeSideQuestionAsk, COMMAND_OPTIONS);
  const cancelCommand = useAtomCommand(threadEnvironment.nativeSideQuestionCancel, COMMAND_OPTIONS);
  const historyCommand = useAtomCommand(
    threadEnvironment.nativeSideQuestionHistory,
    COMMAND_OPTIONS,
  );
  const [state, setState] = useState<NativeSideQuestionsState>(EMPTY_STATE);
  const refreshInFlight = useRef(false);
  const askInFlight = useRef(false);
  const pollFailures = useRef(0);
  const threadId = input.threadRef?.threadId ?? null;
  const current = threadId !== null && state.threadId === threadId ? state : EMPTY_STATE;

  const refresh = useStableCallback(async (targetThreadId: ThreadId): Promise<RefreshOutcome> => {
    const threadRef = input.threadRef;
    if (threadRef === null || threadRef.threadId !== targetThreadId) return { kind: "skipped" };
    if (refreshInFlight.current) return { kind: "skipped" };
    refreshInFlight.current = true;
    const result = await historyCommand({
      environmentId: threadRef.environmentId,
      input: { threadId: targetThreadId },
    });
    refreshInFlight.current = false;
    if (result._tag !== "Success") {
      if (isAtomCommandInterrupted(result)) return { kind: "skipped" };
      const message = errorMessage(result, "Could not load side question history.");
      return {
        kind: "error",
        message,
        terminal: isNativeSideQuestionTerminalPollError(message),
      };
    }
    const records = result.value.records;
    pollFailures.current = 0;
    setState((previous) => {
      if (previous.threadId !== targetThreadId) return previous;
      const selectedRecordId =
        previous.selectedRecordId !== null &&
        records.some((record) => record.id === previous.selectedRecordId)
          ? previous.selectedRecordId
          : (records[0]?.id ?? null);
      return { ...previous, records, selectedRecordId, pollError: null };
    });
    return { kind: "ok" };
  });

  const ask = useStableCallback(async (question: string, recordId?: string): Promise<boolean> => {
    const threadRef = input.threadRef;
    const trimmed = question.trim();
    if (threadRef === null || trimmed.length === 0 || askInFlight.current) return false;
    const targetThreadId = threadRef.threadId;
    askInFlight.current = true;
    setState((previous) => ({
      ...stateForThread(previous, targetThreadId),
      open: true,
      busy: true,
      error: null,
    }));
    const result = await askCommand({
      environmentId: threadRef.environmentId,
      input: {
        threadId: targetThreadId,
        question: trimmed,
        ...(recordId === undefined ? {} : { recordId }),
        inject: true,
      },
    });
    askInFlight.current = false;
    if (result._tag === "Success") {
      const record = result.value.record;
      pollFailures.current = 0;
      setState((previous) => {
        const base = stateForThread(previous, targetThreadId);
        return {
          ...base,
          open: true,
          busy: false,
          selectedRecordId: record.id,
          records: upsertRecord(base.records, record),
          error: null,
          pollError: null,
        };
      });
      void refresh(targetThreadId);
      return true;
    }
    if (isAtomCommandInterrupted(result)) {
      setState((previous) =>
        previous.threadId === targetThreadId ? { ...previous, busy: false } : previous,
      );
      return false;
    }
    const message = errorMessage(result, "Could not ask the side question.");
    setState((previous) => {
      const base = stateForThread(previous, targetThreadId);
      return { ...base, open: true, busy: false, error: message };
    });
    return false;
  });

  const cancel = useStableCallback(async (recordId?: string): Promise<void> => {
    const threadRef = input.threadRef;
    if (threadRef === null) return;
    const targetThreadId = threadRef.threadId;
    setState((previous) => ({
      ...stateForThread(previous, targetThreadId),
      busy: true,
      error: null,
    }));
    const result = await cancelCommand({
      environmentId: threadRef.environmentId,
      input: {
        threadId: targetThreadId,
        ...(recordId === undefined ? {} : { recordId }),
      },
    });
    if (result._tag === "Success") {
      setState((previous) =>
        previous.threadId === targetThreadId ? { ...previous, busy: false } : previous,
      );
      await refresh(targetThreadId);
      return;
    }
    if (isAtomCommandInterrupted(result)) {
      setState((previous) =>
        previous.threadId === targetThreadId ? { ...previous, busy: false } : previous,
      );
      return;
    }
    const message = errorMessage(result, "Could not cancel the side question.");
    setState((previous) =>
      previous.threadId === targetThreadId
        ? { ...previous, busy: false, error: message }
        : previous,
    );
  });

  const close = useStableCallback(() => {
    const threadRef = input.threadRef;
    if (threadRef === null) return;
    const targetThreadId = threadRef.threadId;
    setState((previous) =>
      previous.threadId === targetThreadId ? { ...previous, open: false } : previous,
    );
  });

  const select = useStableCallback((recordId: string) => {
    const threadRef = input.threadRef;
    if (threadRef === null) return;
    const targetThreadId = threadRef.threadId;
    setState((previous) =>
      previous.threadId === targetThreadId ? { ...previous, selectedRecordId: recordId } : previous,
    );
  });

  const retry = useStableCallback(() => {
    const threadRef = input.threadRef;
    if (threadRef === null) return;
    const targetThreadId = threadRef.threadId;
    pollFailures.current = 0;
    setState((previous) =>
      previous.threadId === targetThreadId && previous.pollError !== null
        ? { ...previous, pollError: null }
        : previous,
    );
  });

  const pollingActive =
    current.open && current.pollError === null && current.records.some(nativeSideQuestionIsRunning);
  useEffect(() => {
    if (!pollingActive || threadId === null) return;
    let cancelled = false;
    let timer: number | null = null;
    const setPollFailure = (message: string) => {
      setState((previous) =>
        previous.threadId === threadId ? { ...previous, pollError: message } : previous,
      );
    };
    const schedule = () => {
      if (cancelled) return;
      const delay = nativeSideQuestionPollDelay(pollFailures.current);
      if (delay === null) {
        setPollFailure("Could not refresh the side question.");
        return;
      }
      timer = window.setTimeout(() => {
        timer = null;
        void refresh(threadId).then((outcome) => {
          if (cancelled) return;
          if (outcome.kind === "ok") {
            pollFailures.current = 0;
            schedule();
            return;
          }
          if (outcome.kind === "skipped") {
            schedule();
            return;
          }
          pollFailures.current += 1;
          if (outcome.terminal || nativeSideQuestionPollDelay(pollFailures.current) === null) {
            setPollFailure(outcome.message);
            return;
          }
          schedule();
        });
      }, delay);
    };
    schedule();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [pollingActive, refresh, threadId]);

  return {
    open: current.open,
    records: current.records,
    selectedRecordId: current.selectedRecordId,
    busy: current.busy,
    error: current.error,
    pollError: current.pollError,
    ask,
    cancel,
    close,
    select,
    retry,
  };
}
