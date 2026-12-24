import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, WorkflowStudioInput, WorkflowStudioResult } from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

export interface WorkflowStudio {
  readonly allowed: boolean;
  readonly call: (input: WorkflowStudioInput) => Promise<WorkflowStudioResult>;
}

export function useWorkflowStudio(environmentId: EnvironmentId): WorkflowStudio {
  const allowed = useAtomValue(serverEnvironment.workflowStudio.permissionAtom(environmentId));
  const run = useAtomCommand(serverEnvironment.workflowStudio, { reportFailure: false });
  const runner = useRef(run);
  useEffect(() => {
    runner.current = run;
  }, [run]);
  const call = useCallback(
    async (input: WorkflowStudioInput): Promise<WorkflowStudioResult> => {
      const result = await runner.current({ environmentId, input });
      if (result._tag === "Success") return result.value;
      if (isAtomCommandInterrupted(result)) throw new Error("The workflow request was cancelled.");
      const message = atomCommandFailureMessage(result).trim();
      throw new Error(message === "" ? "The workflow request failed." : message);
    },
    [environmentId],
  );
  return useMemo(() => ({ allowed, call }), [allowed, call]);
}
