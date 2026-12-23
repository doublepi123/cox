import {
  sideThreadOpenIntentOf,
  type SideThreadOpenIntent,
} from "@t3tools/client-runtime/side-thread";
import { isMacPlatform } from "~/lib/utils";
import {
  type EnvironmentId,
  type OrchestrationV2PendingBackgroundTask,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import { useState } from "react";
import type { CommandOutputView } from "@t3tools/client-runtime/state/command-output";

import { useTranslation } from "../../i18n";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { InlineButton } from "../ui/button";
import { CommandOutputPanel, useCommandOutputStreaming } from "./CommandOutputPanel";
import { ShellCommandBlock } from "./ShellCommandBlock";
import { useThreadNowDisclosure } from "./ThreadNow";

interface BackgroundWorkCommonProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly turnItems: ThreadStructure["turnItems"];
  /** The single task's text as the line shows it; without it, Details is always offered. */
  readonly lineLabel: string | undefined;
}

export interface BackgroundWorkDetailsProps extends BackgroundWorkCommonProps {
  readonly onOpenThread: (
    threadId: ThreadId,
    environmentId?: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
}

function buildBackgroundSections(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  turnItems: ThreadStructure["turnItems"],
  streamsOutput: boolean,
  lineLabel: string | undefined,
  t: ReturnType<typeof useTranslation>["t"],
) {
  const kindLabel = (kind: string) => {
    switch (kind) {
      case "subagent":
        return t("subagent");
      case "command":
        return t("command");
      case "monitor":
        return t("monitor");
      case "background_task":
        return t("background task");
      default:
        return kind.replaceAll("_", " ");
    }
  };
  return tasks.map((task) => {
    const item = turnItems.findLast((candidate) =>
      task.itemId === undefined
        ? (candidate.nativeItemRef?.nativeId || candidate.id) === task.taskId
        : candidate.id === task.itemId,
    );
    const command = task.command ?? (item?.type === "command_execution" ? item.input : undefined);
    const description = task.description?.trim();
    const describedApart = !!description && description !== command?.trim();
    const title = describedApart ? description : command ? t("Command") : kindLabel(task.kind);
    const itemId = task.itemId ?? (item?.type === "command_execution" ? item.id : undefined);
    const outputItemId = itemId && streamsOutput && item?.status === "running" ? itemId : undefined;
    const childThreadId = task.kind === "subagent" ? task.childThreadId : undefined;
    const remoteChild =
      task.kind === "subagent" && item?.type === "subagent" ? item.remoteChild : undefined;
    const addsToLine =
      (describedApart && description !== lineLabel) ||
      (!!command && command.trim() !== lineLabel) ||
      !!childThreadId ||
      !!remoteChild;
    return { task, item, command, title, outputItemId, childThreadId, remoteChild, addsToLine };
  });
}

export function BackgroundWorkDetailsTrigger(props: BackgroundWorkCommonProps) {
  const { t } = useTranslation();
  const { open, setOpen, panelId } = useThreadNowDisclosure();
  const streamsOutput = useCommandOutputStreaming(props.environmentId);
  const sections = buildBackgroundSections(
    props.tasks,
    props.turnItems,
    streamsOutput,
    props.lineLabel,
    t,
  );
  const [only] = sections.length === 1 ? sections : [];
  const [outputSeenFor, setOutputSeenFor] = useState<TurnItemId | null>(null);
  const probedItemId =
    !open && only && !only.addsToLine && only.outputItemId !== outputSeenFor
      ? only.outputItemId
      : undefined;
  const probe = useEnvironmentQuery<CommandOutputView, unknown>(
    only && probedItemId
      ? orchestrationEnvironment.v2.commandOutput({
          environmentId: props.environmentId,
          input: {
            threadId: only.task.sourceThreadId ?? only.item?.threadId ?? props.threadId,
            itemId: probedItemId,
          },
        })
      : null,
  );
  if (probedItemId && probe.data && probe.data.output.text.length > 0) {
    setOutputSeenFor(probedItemId);
  }
  const repeatsLine =
    !!only && !only.addsToLine && (!only.outputItemId || only.outputItemId !== outputSeenFor);
  return (
    // Expanding details that only repeat the line is noise, unless the line is cut off or already open.
    <span className={!open && repeatsLine ? "hidden in-data-text-cut-off:inline-flex" : undefined}>
      <InlineButton aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
        {open ? t("Hide") : t("Details")}
      </InlineButton>
    </span>
  );
}

function BackgroundWorkDetailsContent(
  props: BackgroundWorkDetailsProps & { readonly panelId: string },
) {
  const { t } = useTranslation();
  const streamsOutput = useCommandOutputStreaming(props.environmentId);
  const sections = buildBackgroundSections(
    props.tasks,
    props.turnItems,
    streamsOutput,
    props.lineLabel,
    t,
  );
  return (
    <div
      id={props.panelId}
      role="region"
      aria-label={t("Background work")}
      className="grid grid-rows-[1fr] opacity-100 transition-[grid-template-rows,opacity] duration-200 ease-out starting:grid-rows-[0fr] starting:opacity-0 motion-reduce:transition-none"
    >
      <div className="min-h-0 overflow-hidden">
        <div className="relative mb-1.5 max-h-96 space-y-3 overflow-y-auto ps-6 pe-0.5">
          {sections.map(
            ({ task, item, command, title, outputItemId, childThreadId, remoteChild }) => {
              const openThreadId = childThreadId ?? remoteChild?.threadId;
              return (
                <section key={task.taskId} className="space-y-1 text-xs">
                  <div className="flex items-baseline gap-2">
                    <h3 className="font-medium text-muted-foreground wrap-anywhere">{title}</h3>
                    <span className="shrink-0 text-muted-foreground/70">
                      {t(
                        item?.status === "waiting" || backgroundWorkHoldsCompletion([task])
                          ? "Waiting"
                          : "Running",
                      )}
                    </span>
                    {openThreadId ? (
                      <InlineButton
                        tone="muted"
                        onClick={(event) =>
                          props.onOpenThread(
                            openThreadId,
                            childThreadId ? undefined : remoteChild?.environmentId,
                            sideThreadOpenIntentOf(event, isMacPlatform(navigator.platform)),
                          )
                        }
                      >
                        {t("Open subagent")}
                      </InlineButton>
                    ) : null}
                  </div>
                  {command || outputItemId ? (
                    <ShellCommandBlock command={command}>
                      {outputItemId ? (
                        <CommandOutputPanel
                          environmentId={props.environmentId}
                          threadId={task.sourceThreadId ?? item?.threadId ?? props.threadId}
                          itemId={outputItemId}
                        />
                      ) : null}
                    </ShellCommandBlock>
                  ) : null}
                </section>
              );
            },
          )}
        </div>
      </div>
    </div>
  );
}

export function BackgroundWorkDetailsPanel(props: BackgroundWorkDetailsProps) {
  const { open, panelId } = useThreadNowDisclosure();
  if (!open) return null;
  return <BackgroundWorkDetailsContent {...props} panelId={panelId} />;
}
