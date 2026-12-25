import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, WorkflowRunDetail } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useEffect } from "react";

import { useTranslation } from "../../i18n";
import { type EnvironmentQueryView, formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";

const EMPTY_DETAIL_ATOM = Atom.make(AsyncResult.initial<never, never>(false));

// An atom is shared by every reader of the same run, so one automatic retry serves them all; a
// success clears it for a later interruption.
const autoRefreshed = new WeakSet<object>();

export function useWorkflowRunDetail(
  environmentId: EnvironmentId,
  runId: string | null,
): Pick<
  EnvironmentQueryView<WorkflowRunDetail>,
  "data" | "error" | "failure" | "isPending" | "refresh"
> {
  const { t: gt } = useTranslation();
  const query =
    runId === null ? null : serverEnvironment.workflowRun({ environmentId, input: { runId } });
  const selectedAtom = query ?? EMPTY_DETAIL_ATOM;
  const result = useAtomValue(selectedAtom);
  const refresh = useAtomRefresh(selectedAtom);
  const interrupted = result._tag === "Failure" && Cause.hasInterruptsOnly(result.cause);
  const previous = result._tag === "Failure" ? Option.getOrNull(result.previousSuccess) : null;
  const data = result._tag === "Success" ? result.value : (previous?.value ?? null);

  useEffect(() => {
    if (query === null) return;
    if (result._tag === "Success") {
      autoRefreshed.delete(selectedAtom);
      return;
    }
    if (result._tag !== "Failure" || result.waiting || !Cause.hasInterruptsOnly(result.cause)) {
      return;
    }
    const kept = Option.getOrNull(result.previousSuccess);
    if (kept !== null && kept.value.run.endedAt !== null) return;
    if (autoRefreshed.has(selectedAtom)) return;
    autoRefreshed.add(selectedAtom);
    refresh();
  }, [query, refresh, result, selectedAtom]);

  const failure =
    result._tag === "Failure" ? Option.getOrNull(Cause.findErrorOption(result.cause)) : null;
  const error =
    result._tag !== "Failure"
      ? null
      : interrupted
        ? result.waiting
          ? null
          : gt("Run details were interrupted.")
        : formatEnvironmentQueryError(result.cause);
  return {
    data,
    error,
    failure,
    isPending: query !== null && result.waiting,
    refresh,
  };
}
