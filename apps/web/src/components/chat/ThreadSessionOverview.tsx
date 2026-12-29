import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { summarizeThreadUsage } from "@t3tools/client-runtime/state/thread-usage";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "../../lib/contextWindow";
import {
  ChevronDownIcon,
  DatabaseIcon,
  FolderIcon,
  GaugeIcon,
  MessageSquareIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { formatContextWindowCompactionMessage } from "./ContextWindowMeter.logic";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { useQuietThreadProjection, useThreadHistory } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { hasThreadUsageAmount, ThreadUsageAmountView } from "./ThreadUsageAmount";

export function ThreadSessionOverview({
  environmentId,
  threadId,
  projectTitle,
  showProject,
  contextWindow,
  settingsControl,
  workspaceControls,
  draft = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectTitle: string | undefined;
  readonly showProject: boolean;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly settingsControl: ReactNode;
  readonly workspaceControls: ReactNode;
  readonly draft?: boolean | undefined;
}) {
  const { t, language } = useTranslation();
  const ref = scopeThreadRef(environmentId, threadId);
  const thread = useQuietThreadProjection(ref);
  const history = useThreadHistory(ref);
  const settings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  const usage = !draft && thread ? summarizeThreadUsage(thread.projection, settings) : null;
  const hasUsage = hasThreadUsageAmount(usage?.total);
  const partialHistory = history.hasMoreHistory || (history.gaps?.length ?? 0) > 0;
  const total = usage && partialHistory ? { ...usage.total, partial: true } : usage?.total;
  const contextUsed =
    contextWindow?.usedPercentage === null || contextWindow?.usedPercentage === undefined
      ? null
      : Math.round(Math.max(0, Math.min(100, contextWindow.usedPercentage)));
  const contextMax =
    contextWindow?.maxTokens != null && contextWindow.maxTokens > 0
      ? contextWindow.maxTokens
      : null;
  const cachePercent = contextWindow && usage ? usage.cacheReadPercent : null;
  const contextTone =
    contextUsed === null
      ? null
      : contextUsed >= 90
        ? "error"
        : contextUsed >= 80
          ? "warning"
          : null;
  const compactionMessage =
    contextWindow && contextMax !== null
      ? formatContextWindowCompactionMessage(null, contextWindow.autoCompactThreshold, language)
      : null;
  return (
    <section aria-label={t("Session")} className="space-y-2 px-2 pt-2 pb-2.5" data-session-overview>
      <div className="flex min-h-8 items-center gap-2 px-2.5">
        <MessageSquareIcon
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground light:text-primary/75"
        />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold text-foreground">
          {t("Session")}
        </h3>
        {settingsControl}
      </div>
      {contextWindow && (contextUsed !== null || contextWindow.usedTokens >= 0) ? (
        <div className="space-y-1 px-2.5" data-session-context>
          <div
            className="flex items-center justify-between gap-3 text-xs text-muted-foreground"
            title={`${contextWindow.usedTokens.toLocaleString()}${contextMax === null ? "" : ` / ${contextMax.toLocaleString()}`} ${t("Tokens")}${compactionMessage ? ` · ${compactionMessage}` : ""}`}
          >
            <span className="inline-flex items-center gap-1.5">
              <GaugeIcon aria-hidden className="size-3.5 shrink-0" />
              {t("Context")}
            </span>
            <span className="shrink-0 tabular-nums light:font-medium light:text-foreground/85">
              {formatContextWindowTokens(contextWindow.usedTokens)}
              {contextMax === null ? null : ` / ${formatContextWindowTokens(contextMax)}`}
              {contextUsed === null ? null : ` · ${contextUsed}%`}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label={t("Context used")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={contextUsed ?? undefined}
            title={compactionMessage ?? undefined}
            className="h-1 overflow-hidden rounded-full bg-muted light:bg-primary/15"
          >
            <div
              className={cn(
                "h-full rounded-full",
                contextTone === "error"
                  ? "bg-destructive"
                  : contextTone === "warning"
                    ? "bg-warning"
                    : "bg-info/70 light:bg-info",
              )}
              style={{ width: `${contextUsed ?? 0}%` }}
            />
          </div>
        </div>
      ) : null}
      {cachePercent !== null ? (
        <div
          className="flex items-center gap-1.5 px-2.5 text-xs text-muted-foreground"
          data-session-cache
        >
          <DatabaseIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{t("Prompt cache")}</span>
          <span className="ms-auto tabular-nums light:font-medium light:text-foreground/85">
            {cachePercent.toFixed(1)}%
          </span>
        </div>
      ) : null}
      {usage && total && hasUsage ? (
        <details className="group mx-2.5" data-thread-session-usage>
          <summary className="flex min-h-6 cursor-pointer list-none flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span className="inline-flex items-center gap-1.5">
              <ChevronDownIcon
                aria-hidden
                className="size-3 transition-transform group-open:rotate-180"
              />
              {t("Usage")}
            </span>
            <ThreadUsageAmountView
              amount={total}
              showTokenUnit
              className="light:font-medium light:text-foreground/85"
            />
          </summary>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 ps-4 text-2xs text-muted-foreground">
            {(["main", "subagents"] as const).map((part) => (
              <span key={part} className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
                <span>{part === "main" ? t("Main session") : t("Subagents")}:</span>
                {hasThreadUsageAmount(usage[part]) ? (
                  <ThreadUsageAmountView
                    amount={usage[part]}
                    className="light:font-medium light:text-foreground/75"
                  />
                ) : (
                  <span>—</span>
                )}
              </span>
            ))}
            <Link
              to="/usage"
              search={{ environmentId }}
              className="inline-flex items-center text-foreground underline-offset-4 hover:underline max-sm:min-h-11"
            >
              {t("View environment usage")}
            </Link>
          </div>
        </details>
      ) : null}
      {workspaceControls ? (
        <details className="group mx-2.5 pt-1" data-workspace-controls>
          <summary className="flex min-h-7 cursor-pointer list-none items-center gap-2 rounded text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="shrink-0 text-muted-foreground">
              {showProject && projectTitle ? t("Project") : t("Workspace")}
            </span>
            {showProject && projectTitle ? (
              <span
                className="min-w-0 flex-1 truncate text-right font-medium text-foreground"
                title={projectTitle}
              >
                {projectTitle}
              </span>
            ) : null}
            <ChevronDownIcon
              aria-hidden
              className="ms-auto size-3 shrink-0 transition-transform group-open:rotate-180"
            />
          </summary>
          <div className="pt-2">{workspaceControls}</div>
        </details>
      ) : showProject && projectTitle ? (
        <div className="mx-2.5 flex min-h-7 items-center gap-2 pt-1 text-xs" data-project-summary>
          <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="shrink-0 text-muted-foreground">{t("Project")}</span>
          <span
            className="min-w-0 flex-1 truncate text-right font-medium text-foreground"
            title={projectTitle}
          >
            {projectTitle}
          </span>
        </div>
      ) : null}
    </section>
  );
}
