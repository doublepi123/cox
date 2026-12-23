import { useAtomValue } from "@effect/atom-react";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import type {
  EnvironmentId,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  turnItemDetailRevision,
  turnItemHasDetail,
  turnItemNeedsDetailFetch,
} from "@t3tools/client-runtime/work-log/item-detail";
import {
  isTerminalSubagentStatus,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { subagentTaskObjective } from "@t3tools/shared/subagentTask";
import * as DateTime from "effect/DateTime";
import { ArrowUpRightIcon } from "lucide-react";
import { use, type ReactNode } from "react";

import { useFormattingLocale, useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { useTurnItemDetail } from "../../state/queries";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { formatFullTimestamp } from "../../timestampFormat";
import { InlineButton } from "../ui/button";
import { AgentElapsed } from "./AgentElapsed";
import { formatContextWindowCost } from "./ContextWindowMeter.logic";
import { formatSubagentActivityEntry } from "./subagentActivity";
import { TimelineRowCtx } from "./timelineRowContext";
import { TurnItemDetailStatus } from "./V2ItemInspector";
import { WorkLogDetails } from "./WorkLog";

type SubagentTurnItem = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;

function DetailSection({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="min-w-0">
      <h4 className="mb-1 text-2xs font-medium text-muted-foreground">{label}</h4>
      <div className="min-w-0 text-xs text-foreground/85">{children}</div>
    </section>
  );
}

function DetailTimestamp({ value }: { readonly value: string | null }) {
  const ctx = use(TimelineRowCtx);
  const { t } = useTranslation();
  if (value === null) return <>{t("Not reported")}</>;
  return (
    <time dateTime={value}>{formatFullTimestamp(value, ctx?.timestampFormat ?? "locale")}</time>
  );
}

export function SubagentTaskDetails(props: {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly agent: RuntimeSubagent | null;
  readonly title: string;
  readonly statusLabel: string;
  readonly onOpenFullRecord: (() => void) | null;
}) {
  if (props.projectedItem.item.type !== "subagent") return null;
  return <SubagentTaskDetailContent {...props} wireItem={props.projectedItem.item} />;
}

function SubagentTaskDetailContent({
  projectedItem,
  environmentId,
  agent,
  title,
  statusLabel,
  onOpenFullRecord,
  wireItem,
}: {
  readonly projectedItem: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly agent: RuntimeSubagent | null;
  readonly title: string;
  readonly statusLabel: string;
  readonly onOpenFullRecord: (() => void) | null;
  readonly wireItem: SubagentTurnItem;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const ctx = use(TimelineRowCtx);
  const fetches = turnItemHasDetail(wireItem) && turnItemNeedsDetailFetch(wireItem);
  const detail = useTurnItemDetail(
    fetches
      ? {
          environmentId,
          threadId: projectedItem.sourceThreadId,
          itemId: projectedItem.sourceItemId,
          revision: turnItemDetailRevision(wireItem),
        }
      : null,
    ctx?.turnItemSource?.detail,
  );
  const fetchedItem = detail.data?.item;
  const fetched = fetchedItem?.type === "subagent";
  const item: SubagentTurnItem = fetched ? fetchedItem : wireItem;
  const providers = useAtomValue(
    providersIgnoringCheckedAtAtom(item.remoteChild?.environmentId ?? environmentId),
  );
  const { modelLabel, modelSlug } = resolveSubagentMetadata({
    model: agent?.model ?? null,
    modelSelection: agent?.modelSelection,
    provider: providers.find((provider) => provider.instanceId === item.providerInstanceId),
  });
  const status = agent?.status ?? item.status;
  const prompt = item.prompt;
  const parsedObjective = subagentTaskObjective(prompt);
  const objective = fetched
    ? (parsedObjective ?? agent?.objective?.trim() ?? null)
    : agent?.objective?.trim() || parsedObjective;
  const progress = isTerminalSubagentStatus(status)
    ? null
    : (agent?.progress ?? item.progress ?? null);
  const result = item.result ?? agent?.result ?? null;
  const error = status === "failed" ? (agent?.error ?? result) : null;
  const output = error ?? result;
  const startedAt =
    agent?.startedAt ?? (item.startedAt ? DateTime.formatIso(item.startedAt) : null);
  const completedAt =
    agent?.completedAt ?? (item.completedAt ? DateTime.formatIso(item.completedAt) : null);
  const activity = agent?.recentActivity ?? [];
  const timing = {
    status,
    startedAt,
    completedAt,
  };
  const activityOccurrences = new Map<string, number>();

  return (
    <WorkLogDetails kind="text">
      <TurnItemDetailStatus
        pending={fetches && !fetched && detail.isPending}
        error={fetches && !fetched ? detail.error : null}
        unavailable={fetches && detail.data?.item === null}
      />
      <DetailSection label={t("Objective")}>
        <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
          {objective ?? t("Not reported")}
        </p>
      </DetailSection>
      {objective !== null && prompt.trim() && prompt !== objective ? (
        <details className="min-w-0 max-w-full">
          <summary className="min-h-6 cursor-pointer rounded text-2xs font-medium text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {t("Full prompt")}
          </summary>
          <pre className="mt-1 min-w-0 max-w-full whitespace-pre-wrap break-words font-sans text-xs [overflow-wrap:anywhere]">
            {prompt}
          </pre>
        </details>
      ) : null}
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-x-4 gap-y-2 text-xs">
        {agent?.role ? (
          <div className="min-w-0">
            <dt className="text-2xs font-medium text-muted-foreground">{t("Role")}</dt>
            <dd className="mt-0.5 break-words">{agent.role}</dd>
          </div>
        ) : null}
        {modelSlug ? (
          <div className="min-w-0">
            <dt className="text-2xs font-medium text-muted-foreground">{t("Model")}</dt>
            <dd className="mt-0.5 break-words">{modelLabel}</dd>
          </div>
        ) : null}
        <div className="min-w-0">
          <dt className="text-2xs font-medium text-muted-foreground">{t("Status")}</dt>
          <dd className="mt-0.5">{statusLabel}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-2xs font-medium text-muted-foreground">{t("Started")}</dt>
          <dd className="mt-0.5">
            <DetailTimestamp value={startedAt} />
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-2xs font-medium text-muted-foreground">{t("Duration")}</dt>
          <dd className="mt-0.5 tabular-nums">
            <AgentElapsed agent={timing} />
          </dd>
        </div>
      </dl>
      {agent?.usage &&
      (agent.usage.toolUses !== undefined ||
        agent.usage.totalTokens !== undefined ||
        agent.usage.workTokens !== undefined ||
        agent.usage.outputTokens !== undefined ||
        agent.usage.costUsd !== undefined) ? (
        <DetailSection label={t("Usage")}>
          <div className="flex flex-wrap gap-x-3 gap-y-1 tabular-nums">
            {agent.usage.toolUses === undefined ? null : (
              <span>
                {t("Tool calls")}: {agent.usage.toolUses.toLocaleString(locale)}
              </span>
            )}
            {agent.usage.totalTokens === undefined ? null : (
              <span>
                {t("Total tokens")}: {agent.usage.totalTokens.toLocaleString(locale)}
              </span>
            )}
            {agent.usage.workTokens === undefined ? null : (
              <span>
                {t("Tokens excluding cache reads")}: {agent.usage.workTokens.toLocaleString(locale)}
              </span>
            )}
            {agent.usage.outputTokens === undefined ? null : (
              <span>
                {t("Output tokens")}: {agent.usage.outputTokens.toLocaleString(locale)}
              </span>
            )}
            {agent.usage.costUsd === undefined ? null : (
              <span>
                {t("Cost")}:{" "}
                {formatContextWindowCost({ amount: agent.usage.costUsd, currency: "USD" })}
              </span>
            )}
          </div>
        </DetailSection>
      ) : null}
      <DetailSection label={t("Activity")}>
        {progress ? <p className="mb-1.5 whitespace-pre-wrap break-words">{progress}</p> : null}
        {activity.length > 0 ? (
          <ol className="space-y-1">
            {activity.map((entry) => {
              const key = `${entry.at ?? ""}:${entry.summary}:${entry.isError === true}`;
              const occurrence = activityOccurrences.get(key) ?? 0;
              activityOccurrences.set(key, occurrence + 1);
              return (
                <li
                  key={`${key}:${occurrence}`}
                  className={cn("flex flex-wrap gap-x-1.5", entry.isError && "text-destructive")}
                >
                  {entry.at ? (
                    <time
                      dateTime={entry.at}
                      className="shrink-0 text-muted-foreground tabular-nums"
                    >
                      {formatFullTimestamp(entry.at, ctx?.timestampFormat ?? "locale")}
                    </time>
                  ) : null}
                  <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                    {formatSubagentActivityEntry(entry, t)}
                  </span>
                  {entry.isError ? <span>{t("Failed")}</span> : null}
                </li>
              );
            })}
          </ol>
        ) : !progress ? (
          <p className="text-muted-foreground">{t("Not reported")}</p>
        ) : null}
      </DetailSection>
      <DetailSection label={error ? t("Error") : t("Output")}>
        <pre
          className={cn(
            "min-w-0 max-w-full whitespace-pre-wrap break-words font-sans [overflow-wrap:anywhere]",
            error && "text-destructive",
          )}
        >
          {output ?? t("Not reported")}
        </pre>
      </DetailSection>
      {onOpenFullRecord ? (
        <div className="self-start">
          <InlineButton
            aria-label={t("Open full record for {title}", { title })}
            onClick={onOpenFullRecord}
          >
            <ArrowUpRightIcon aria-hidden className="size-3.5" />
            {t("Open full record")}
          </InlineButton>
        </div>
      ) : null}
    </WorkLogDetails>
  );
}
