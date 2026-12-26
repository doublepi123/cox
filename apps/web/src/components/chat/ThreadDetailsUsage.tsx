import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { ChevronDownIcon } from "lucide-react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useFormattingLocale, useTranslation } from "../../i18n";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  formatDuration,
  limitsNotice,
  type LimitPace,
  type LimitPoolWindow,
  paceOf,
  remainingPercent,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { useState, type ReactNode } from "react";

import {
  useClientSettings,
  useEnvironmentSettings,
  usePrimarySettings,
} from "../../hooks/useSettings";
import { useNowMinute } from "../../hooks/useNowMinute";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { type ContextWindowSnapshot, formatContextWindowTokens } from "../../lib/contextWindow";
import { resolveProviderModelsForCwd } from "@t3tools/client-runtime/providerSkills";
import { cn } from "../../lib/utils";
import { formatUpcomingTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { UsageAccessDialog } from "../usage/UsageAccessDialog";
import { limitTone, type UsageTone } from "../usage/usageLimitTone";
import { formatContextWindowCompactionMessage } from "./ContextWindowMeter.logic";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import {
  nextPoolReset,
  poolSources,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "./ThreadDetailsUsage.logic";

const PACE_LABEL: Record<LimitPace, string> = {
  ahead: "Ahead of pace",
  on: "On pace",
  under: "Under pace",
};

export interface ThreadDetailsUsageInput {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly sources: UsageLimitSourceSnapshots;
  readonly contextWindow: ContextWindowSnapshot | null;
}

function resolveProvidersForCwd(
  providers: readonly ServerProvider[],
  cwd: string | null | undefined,
): readonly ServerProvider[] {
  const resolved = providers.map((provider) => {
    const models = resolveProviderModelsForCwd(provider, cwd);
    return models === provider.models ? provider : { ...provider, models };
  });
  return resolved.every((provider, index) => provider === providers[index]) ? providers : resolved;
}

export type { UsageTone };

/** The selected provider's limit windows. Each row reads as room left and opens the usage page. */
export function ThreadDetailsUsage({
  environmentId,
  providerInstanceId,
  model,
  sources,
  cwd,
}: Omit<ThreadDetailsUsageInput, "contextWindow"> & {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
}) {
  const { t } = useTranslation();
  const providers = resolveProvidersForCwd(
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS,
    cwd,
  );
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const binding = useEnvironmentSettings(environmentId, (settings) =>
    providerInstanceId === null
      ? undefined
      : settings.providerInstances[providerInstanceId]?.modelService,
  );
  const quotas = resolveThreadHttpQuotas(providerInstanceId, sources, binding);
  const [collapsed, setCollapsed] = useLocalStorage(
    `cox:thread-details:collapsed-limits:${JSON.stringify([environmentId, providerInstanceId])}`,
    false,
    Schema.Boolean,
  );
  if (!resolved && quotas.length === 0) return null;
  const provider = providers.find((entry) => entry.instanceId === providerInstanceId);
  const windows = resolved?.kind === "pool" ? resolved.windows : (resolved?.limits.windows ?? []);
  const weekly = windows.find((window) => window.kind === "weekly");
  const count = windows.length + quotas.length;
  const summary = collapsed && count > 1;

  return (
    <ThreadDetailsSection
      headingId="thread-details-usage-heading"
      title={t("Usage limits")}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        {count > 1 ? (
          <button
            type="button"
            className="col-span-3 flex min-h-8 min-w-0 cursor-pointer items-center gap-2 rounded-md px-2.5 text-start hover:bg-accent"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((value) => !value)}
          >
            <span className="min-w-0 flex-1 truncate">
              {provider?.displayName ?? provider?.driver ?? t("Usage limits")}
            </span>
            {collapsed ? <span className="text-muted-foreground">+{count - 1}</span> : null}
            <ChevronDownIcon aria-hidden className={cn("size-3.5", collapsed && "-rotate-90")} />
          </button>
        ) : null}
        {summary && weekly ? (
          "members" in weekly ? (
            <PoolRow window={weekly} now={now} />
          ) : (
            <LimitRow window={weekly} now={now} />
          )
        ) : resolved?.kind === "pool" ? (
          (summary ? resolved.windows.slice(0, 1) : resolved.windows).map((window) => (
            <PoolRow key={window.id} window={window} now={now} />
          ))
        ) : resolved?.limits.needsUsageAccess && providerInstanceId !== null ? (
          <UsageAccessRow
            environmentId={environmentId}
            instanceId={providerInstanceId}
            providers={providers}
          />
        ) : (
          resolved &&
          (quotas.length === 0 || limitsNotice(resolved.limits) === null) && (
            <InstanceRows
              limits={
                summary
                  ? { ...resolved.limits, windows: resolved.limits.windows.slice(0, 1) }
                  : resolved.limits
              }
              now={now}
            />
          )
        )}
        {(summary ? quotas.slice(0, windows.length ? 0 : 1) : quotas).map(
          ({ key, accountLabel, sourceLabel, window }) => (
            <LimitRow
              key={key}
              window={window}
              now={now}
              details={[accountLabel, sourceLabel, window.badge, window.status, window.detail]}
            />
          ),
        )}
      </div>
    </ThreadDetailsSection>
  );
}

/** Limits that need Cox to read the agent's sign-in, which the user has not allowed yet. */
function UsageAccessRow({
  environmentId,
  instanceId,
  providers,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly providers: readonly ServerProvider[];
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const canAnswer = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  if (provider === undefined) return null;
  return (
    <>
      <div className="col-span-3 grid h-6 grid-cols-subgrid items-center px-2.5">
        <span className="text-muted-foreground">{t("Limits")}</span>
        <span className="col-span-2 text-end">
          {canAnswer ? (
            <Button size="compact" variant="outline" onClick={() => setOpen(true)}>
              {t("Set up")}
            </Button>
          ) : (
            <span className="text-muted-foreground">{t("Unavailable")}</span>
          )}
        </span>
      </div>
      {open ? (
        <UsageAccessDialog
          prompts={[
            {
              environmentId,
              environmentLabel: "",
              instanceId,
              driver: provider.driver,
            },
          ]}
          onOpenChange={setOpen}
        />
      ) : null}
    </>
  );
}

function InstanceRows({
  limits,
  now,
}: {
  readonly limits: ServerProviderUsageLimits;
  readonly now: number;
}) {
  const { t: gt } = useTranslation();
  const notice = limitsNotice(limits);
  const noticeText = notice === null ? null : gt(notice);
  if (noticeText !== null) {
    return (
      <UsageRow
        label={gt("Limits")}
        fill={null}
        tone={null}
        value={gt("Unavailable")}
        description={[noticeText]}
        tooltip={<span className="text-foreground">{noticeText}</span>}
      />
    );
  }
  return limits.windows.map((window) => <LimitRow key={window.id} window={window} now={now} />);
}

/** The thread's context window. The bar fills as context is used; the tick marks auto-compaction. */
export function ThreadDetailsContext({ usage }: { readonly usage: ContextWindowSnapshot }) {
  const { language, t: translateUi } = useTranslation();
  const locale = useFormattingLocale();
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const used =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.round(Math.max(0, Math.min(100, usage.usedPercentage)))
      : null;
  const threshold = usage.autoCompactThreshold ?? null;
  const { inputTokens = null, cachedInputTokens = null, outputTokens = null } = usage;
  const tick =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;
  const usedTokens = formatContextWindowTokens(usage.usedTokens, locale);
  // NVDA splits browse mode lines at 100 characters, so the spoken details stay shorter than the tooltip.
  const description = [
    maxTokens !== null
      ? translateUi("{used} of {max} tokens", {
          used: usedTokens,
          max: formatContextWindowTokens(maxTokens, locale),
        })
      : null,
    inputTokens !== null
      ? translateUi("Input: {tokens}", { tokens: formatContextWindowTokens(inputTokens, locale) })
      : null,
    inputTokens !== null && cachedInputTokens !== null && cachedInputTokens > 0
      ? translateUi("Cached: {tokens}", {
          tokens: formatContextWindowTokens(cachedInputTokens, locale),
        })
      : null,
    outputTokens !== null
      ? translateUi("Output: {tokens}", { tokens: formatContextWindowTokens(outputTokens, locale) })
      : null,
    threshold !== null && threshold > 0
      ? translateUi("Compacts at {tokens}", {
          tokens: formatContextWindowTokens(threshold, locale),
        })
      : null,
  ].filter((detail) => detail !== null);
  return (
    <ThreadDetailsSection
      headingId="thread-details-context-heading"
      title={translateUi("Context window")}
      showHeading={false}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
        <UsageRow
          label={translateUi("Context")}
          fill={used}
          tone={used === null ? null : used >= 90 ? "error" : used >= 80 ? "warning" : null}
          tick={tick}
          muted
          value={
            maxTokens !== null
              ? `${usedTokens} / ${formatContextWindowTokens(maxTokens, locale)}`
              : usedTokens
          }
          ariaValue={
            used !== null
              ? translateUi("{count}% used", { count: used })
              : translateUi("{tokens} tokens used", { tokens: usedTokens })
          }
          description={description}
          tooltip={
            <>
              <span className="text-foreground">
                {used !== null
                  ? translateUi("Context: {count}% used", { count: used })
                  : translateUi("Context: {tokens} tokens used", { tokens: usedTokens })}
              </span>
              {maxTokens !== null ? (
                <span className="text-muted-foreground">
                  {translateUi("{used} of {max} tokens", {
                    used: usage.usedTokens.toLocaleString("en-US"),
                    max: maxTokens.toLocaleString("en-US"),
                  })}
                </span>
              ) : null}
              {threshold !== null && threshold > 0 ? (
                <span className="text-muted-foreground">
                  {formatContextWindowCompactionMessage(null, threshold, language)}
                </span>
              ) : null}
            </>
          }
        />
      </div>
    </ThreadDetailsSection>
  );
}

function LimitRow({
  window,
  now,
  details = [],
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
  readonly details?: readonly (string | undefined)[];
}) {
  const { t } = useTranslation();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const left = remainingPercent(window);
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const pace = paceOf(window, now);
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const parts = [
    window.resetsAt && resetsAt > now
      ? t("Resets in {duration} · {time}", {
          duration: formatDuration(resetsAt - now),
          time: formatUpcomingTimestamp(window.resetsAt, timestampFormat, now),
        })
      : null,
    ...details,
    pace ? t(PACE_LABEL[pace]) : null,
  ].filter((detail) => detail != null);
  const description = [...new Set(parts)];
  return (
    <UsageRow
      label={window.label}
      fill={displayed}
      tone={limitTone(left)}
      value={`${displayed}%`}
      ariaValue={t(showUsed ? "{count}% used" : "{count}% left", { count: displayed })}
      description={description}
      tooltip={
        <>
          <span className="text-foreground">
            {t(showUsed ? "{label}: {count}% used" : "{label}: {count}% left", {
              label: window.label,
              count: displayed,
            })}
          </span>
          {description.map((detail) => (
            <span key={detail} className="wrap-anywhere text-muted-foreground">
              {detail}
            </span>
          ))}
        </>
      }
    />
  );
}

function PoolRow({ window, now }: { readonly window: LimitPoolWindow; readonly now: number }) {
  const { t: gt } = useTranslation();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const weeklyMembers =
    window.kind === "weekly" && window.columns.length > 1
      ? window.columns.filter((column) => column.window !== null)
      : [];
  const left = weeklyMembers.length
    ? Math.round(
        100 -
          weeklyMembers.reduce((sum, member) => sum + member.window.usedPercent, 0) /
            weeklyMembers.length,
      )
    : window.remainingPercent;
  const displayed = usageLimitDisplayPercent(left, showUsed);
  const accounts = window.members.length;
  const from = poolSources(window);
  const sourceLabels = [...from.hubs, ...(from.signedIn ? [gt("Signed-in accounts")] : [])];
  const next = nextPoolReset(window, now);
  const resetsAt = next?.member.window.resetsAt;
  const reset =
    next && resetsAt
      ? {
          duration: formatDuration(next.at - now),
          time: formatUpcomingTimestamp(resetsAt, timestampFormat, now),
        }
      : null;
  const description = [
    window.pace ? gt(PACE_LABEL[window.pace]) : null,
    next && reset
      ? accounts > 1
        ? gt("+{percent}% in {duration} · {time}", { percent: next.restoresPercent, ...reset })
        : gt("Resets in {duration} · {time}", reset)
      : null,
    sourceLabels.length > 0 ? gt("From {sources}", { sources: sourceLabels.join(", ") }) : null,
  ].filter((detail) => detail !== null);
  return (
    <UsageRow
      label={window.label}
      fill={displayed}
      tone={limitTone(left)}
      tick={
        window.paceRemainingPercent === null
          ? null
          : usageLimitDisplayPercent(window.paceRemainingPercent, showUsed)
      }
      value={`${displayed}%`}
      ariaValue={gt(showUsed ? "{count}% used" : "{count}% left", { count: displayed })}
      description={description}
      tooltip={
        <>
          <span className="text-foreground">
            {accounts > 1
              ? gt(
                  showUsed
                    ? "{label}: {count}% used across {accounts} accounts"
                    : "{label}: {count}% left across {accounts} accounts",
                  {
                    label: window.label,
                    count: displayed,
                    accounts,
                  },
                )
              : gt(showUsed ? "{label}: {count}% used" : "{label}: {count}% left", {
                  label: window.label,
                  count: displayed,
                })}
          </span>
          {description.map((detail) => (
            <span key={detail} className="text-muted-foreground">
              {detail}
            </span>
          ))}
        </>
      }
    />
  );
}

/** One label, hairline, and value row; the whole row opens the details tooltip. */
export function UsageRow({
  label,
  fill,
  tone,
  tick = null,
  value,
  ariaValue = value,
  description = [],
  tooltip,
  muted = false,
}: {
  readonly label: string;
  /** Bar fill from 0 to 100. Null hides the bar. */
  readonly fill: number | null;
  readonly tone: UsageTone;
  /** A marker on the bar, from 0 to 100. */
  readonly tick?: number | null;
  readonly value: string;
  readonly ariaValue?: string;
  /** Tooltip details a screen reader reads after the value, as part of the row's name. */
  readonly description?: readonly string[];
  readonly tooltip: ReactNode;
  readonly muted?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          // Without a role, NVDA browse mode ignores the label and reads the visible text.
          <div
            role="img"
            tabIndex={0}
            aria-label={[`${label}: ${ariaValue}`, ...description].join(". ")}
            className="col-span-3 grid h-6 cursor-default grid-cols-subgrid items-center rounded-lg px-2.5 outline-none hover:bg-black/[0.035] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-black/[0.035] dark:hover:bg-white/[0.08] dark:data-popup-open:bg-white/[0.08]"
          />
        }
      >
        <span className="max-w-28 truncate text-muted-foreground">{label}</span>
        {fill !== null ? (
          <span className="relative h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20 forced-colors:outline">
            {fill > 0 ? (
              <span
                className={cn(
                  "absolute inset-y-0 left-0 rounded-full",
                  "forced-colors:bg-[Highlight]",
                  tone === "error"
                    ? "bg-error"
                    : tone === "warning"
                      ? "bg-warning"
                      : muted
                        ? "bg-muted-foreground"
                        : "bg-foreground/80",
                )}
                style={{ width: `max(${fill}%, 6px)` }}
              />
            ) : null}
            {tick !== null ? (
              <span
                aria-hidden
                className="absolute -top-[3px] h-[9px] w-px -translate-x-1/2 bg-foreground/60"
                style={{ left: `${tick}%` }}
              />
            ) : null}
          </span>
        ) : null}
        <span
          className={cn(
            // Text-only rows span the bar column so they never widen the shared value column.
            "text-end font-medium whitespace-nowrap tabular-nums",
            fill === null && "col-span-2",
            tone === "error"
              ? "text-error-foreground"
              : tone === "warning"
                ? "text-warning-foreground"
                : fill === null
                  ? "text-muted-foreground"
                  : "text-foreground/80",
          )}
        >
          {value}
        </span>
      </TooltipTrigger>
      {/* Rows sit 8px inside the card; clear its edge instead of overlapping it. */}
      <TooltipPopup side="left" sideOffset={16} describesTrigger={description.length === 0}>
        <div className="flex flex-col gap-0.5">{tooltip}</div>
      </TooltipPopup>
    </Tooltip>
  );
}
