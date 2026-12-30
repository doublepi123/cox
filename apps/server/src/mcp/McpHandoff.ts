import { OrchestratorMcpFailure, TASK_TEAM_WORKFLOW } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import type { Caller } from "./threadAccess.ts";

const handoffTools: ReadonlySet<string> = new Set([
  "delegate_task",
  "create_threads",
  "cox_thread_launch",
  "cox_thread_send",
  "cox_thread_send_attachments",
  "schedule_task",
  "run_scheduled_task_now",
]);

const actionOf = (args: unknown) =>
  Predicate.hasProperty(args, "action") ? args.action : undefined;

export const isInputTargetHandoff = (tool: string, args: unknown) => {
  const action = actionOf(args);
  return (
    (tool === "cox_queue" && (action === "edit" || action === "promote_to_steer")) ||
    (tool === "cox_pending_request" && action === "respond")
  );
};

export const isHandoff = (tool: string, args: unknown) =>
  handoffTools.has(tool) ||
  isInputTargetHandoff(tool, args) ||
  (tool === "cox_thread_transfer" &&
    (actionOf(args) === "fork" || actionOf(args) === "merge_back"));

const dispatch = Context.Reference<boolean>("cox/mcp/dispatch", { defaultValue: () => false });
const workflowDispatchActions: ReadonlySet<unknown> = new Set([
  "hooks",
  "start",
  "resume",
  "signal",
  "withdraw",
]);

export const withDispatchPolicy = (tool: string, args: unknown) =>
  Effect.provideService(
    dispatch,
    isHandoff(tool, args) ||
      tool === "cox_thread_move" ||
      (tool === "cox_workflow" && workflowDispatchActions.has(actionOf(args))),
  );

export const assertDispatchAllowed = ({ caller }: Caller) =>
  caller?.workflowRun?.workflow === TASK_TEAM_WORKFLOW
    ? Effect.flatMap(dispatch, (dispatching) =>
        dispatching
          ? Effect.fail(
              new OrchestratorMcpFailure({
                code: "capability_denied",
                message:
                  "Task team agents cannot dispatch more work. Return your result to the team.",
              }),
            )
          : Effect.void,
      )
    : Effect.void;
