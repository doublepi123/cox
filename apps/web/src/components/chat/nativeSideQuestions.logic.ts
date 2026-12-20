import type {
  OrchestrationV2NativeSideQuestionRecord,
  OrchestrationV2NativeSideQuestionTurn,
} from "@t3tools/contracts";

export const NATIVE_SIDE_QUESTION_POLL_INITIAL_DELAY_MS = 500;
export const NATIVE_SIDE_QUESTION_POLL_MAX_DELAY_MS = 5_000;
export const NATIVE_SIDE_QUESTION_POLL_MAX_FAILURES = 5;

export function nativeSideQuestionLatestTurn(
  record: OrchestrationV2NativeSideQuestionRecord,
): OrchestrationV2NativeSideQuestionTurn {
  return record.followUps?.at(-1) ?? record;
}

export function nativeSideQuestionTurns(
  record: OrchestrationV2NativeSideQuestionRecord,
): ReadonlyArray<OrchestrationV2NativeSideQuestionTurn> {
  return [record, ...(record.followUps ?? [])];
}

export function nativeSideQuestionIsRunning(
  record: OrchestrationV2NativeSideQuestionRecord,
): boolean {
  return nativeSideQuestionLatestTurn(record).status === "running";
}

export function nativeSideQuestionInject(
  record: OrchestrationV2NativeSideQuestionRecord,
): string | undefined {
  return nativeSideQuestionLatestTurn(record).status === "complete" ? record.inject : undefined;
}

export function nativeSideQuestionPollDelay(consecutiveFailures: number): number | null {
  const failures = Math.max(0, Math.trunc(consecutiveFailures));
  if (failures >= NATIVE_SIDE_QUESTION_POLL_MAX_FAILURES) return null;
  return Math.min(
    NATIVE_SIDE_QUESTION_POLL_INITIAL_DELAY_MS * 2 ** failures,
    NATIVE_SIDE_QUESTION_POLL_MAX_DELAY_MS,
  );
}

export function isNativeSideQuestionTerminalPollError(message: string): boolean {
  return /\b(?:no live session|session is not live)\b/i.test(message);
}
