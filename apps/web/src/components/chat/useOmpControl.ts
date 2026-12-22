import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OmpControlAction,
  OrchestrationV2OmpControlResult,
  ThreadId,
} from "@t3tools/contracts";
import { createContext, useContext } from "react";

import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";

export interface OmpControlRequest {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly threadId: ThreadId;
    readonly action: OmpControlAction;
  };
}

export type RunOmpControl = (
  value: OmpControlRequest,
) => Promise<AtomCommandResult<OrchestrationV2OmpControlResult, unknown>>;

export const OmpControlContext = createContext<RunOmpControl | null>(null);

const COMMAND_OPTIONS = { reportFailure: false, reportDefect: false };

export function useOmpControl(): RunOmpControl {
  const provided = useContext(OmpControlContext);
  const run = useOrchestrationCommand(threadEnvironment.ompControl, COMMAND_OPTIONS);
  return provided ?? run;
}
