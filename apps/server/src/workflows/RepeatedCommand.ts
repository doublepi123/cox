import type { OrchestrationV2TurnItem, RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type Command = Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;

const noOp = /^(?:(?:\/(?:usr\/)?bin\/)?(?:bash|sh|zsh) -l?c )?(?:true|:|''|"")$/;

export function repeatedCommand(runId: RunId) {
  let last: Command | undefined;
  let first = 0;
  let count = 0;
  return (item: OrchestrationV2TurnItem) => {
    if (item.runId !== runId || item.parentItemId || item.completedAt === null) return false;
    if (item.type === "assistant_message" || item.type === "reasoning") return false;
    if (
      item.type !== "command_execution" ||
      item.monitor ||
      item.completionWake ||
      item.status !== "completed" ||
      item.exitCode !== 0 ||
      (!item.output?.trim() && !noOp.test(item.input.trim())) ||
      item.savedOutputPath ||
      item.outputOmitted
    ) {
      last = undefined;
      return false;
    }
    if (last && item.ordinal <= last.ordinal) return false;
    const now = DateTime.toEpochMillis(item.completedAt);
    if (!last || last.input !== item.input || last.output !== item.output || now - first > 60000) {
      count = 0;
      first = now;
    }
    last = item;
    return ++count >= 5;
  };
}
