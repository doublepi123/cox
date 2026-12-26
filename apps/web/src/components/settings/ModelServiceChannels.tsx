import { secondTick } from "@t3tools/client-runtime/clock";
import { formatDuration } from "@t3tools/shared/usageLimits";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  GripVerticalIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useState, useSyncExternalStore } from "react";
import { useNowAfterDeadlines } from "../../hooks/useDeadline";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useTranslation } from "../../i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { SecretInput } from "./SecretInput";
import {
  adjacentModelServiceChannelTier,
  applyModelServiceChannelTier,
  createModelServiceChannelId,
  DEFAULT_MODEL_SERVICE_CHANNEL_PRIORITY,
  DEFAULT_MODEL_SERVICE_STICKY_TTL_MS,
  MODEL_SERVICE_CHANNEL_MASK,
  removeModelServiceChannelOverride,
  reorderModelServiceChannels,
  updateModelServiceChannelOverride,
  type ModelServiceChannelHealth,
  type ModelServiceChannelQuota,
  type ModelServiceChannelsValue,
  type ModelServiceChannelSummary,
  type ModelServicePluginChannel,
  type ModelServiceStaticChannel,
} from "./ModelServiceChannels.logic";

export type {
  ModelServiceChannelHealth,
  ModelServiceChannelOverride,
  ModelServiceChannelQuota,
  ModelServiceChannelsValue,
  ModelServiceChannelSummary,
  ModelServicePluginChannel,
  ModelServiceSchedulingPolicy,
  ModelServiceStaticChannel,
} from "./ModelServiceChannels.logic";

export interface ModelServiceChannelsProps {
  readonly serviceKind: "static" | "plugin";
  readonly value: ModelServiceChannelsValue;
  readonly channels?: readonly ModelServicePluginChannel[];
  readonly channelHealth?: Readonly<Record<string, ModelServiceChannelHealth>>;
  readonly summary?: ModelServiceChannelSummary;
  readonly readOnly?: boolean;
  readonly savedAndEnabled?: boolean;
  readonly now?: number;
  readonly onChange: (value: ModelServiceChannelsValue) => void;
  readonly onRefresh?: () => Promise<void>;
}

const selectClass =
  "min-h-11 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm sm:min-h-9";
const dragType = "application/x-cox-model-service-channel";

type ChannelRow = {
  readonly key: string;
  readonly kind: "static" | "plugin";
  readonly id: string;
  readonly name: string;
  readonly group?: string | undefined;
  readonly order: number;
  readonly models: ModelServicePluginChannel["models"];
  readonly health?: ModelServiceChannelHealth | undefined;
  readonly defaultEnabled: boolean;
  readonly defaultPriority?: number | undefined;
  readonly staticChannel?: ModelServiceStaticChannel | undefined;
  readonly baseUrl?: string | undefined;
};

type ResolvedChannelRow = ChannelRow & {
  readonly enabled: boolean;
  readonly priority: number;
};

const noClockSubscription = () => () => {};
const shortCooldownMs = 60_000;

function formatCooldownDuration(remainingMs: number): string {
  if (remainingMs > shortCooldownMs) return formatDuration(remainingMs);
  return `${Math.max(1, Math.ceil(remainingMs / 1000))}s`;
}

function useModelServiceChannelNow(
  cooldowns: readonly number[],
  suppliedNow: number | undefined,
): number {
  const nowMinute = useNowMinute();
  const clockNow =
    suppliedNow ?? Math.max(Date.parse(`${nowMinute}:00Z`), secondTick.getSnapshot());
  const deadlineNow = useNowAfterDeadlines(
    suppliedNow === undefined
      ? cooldowns.flatMap((cooldown) => [cooldown - shortCooldownMs, cooldown])
      : [],
  );
  const observedNow = suppliedNow ?? Math.max(clockNow, deadlineNow);
  const secondsActive =
    suppliedNow === undefined &&
    cooldowns.some(
      (cooldown) => cooldown > observedNow && cooldown - observedNow <= shortCooldownMs,
    );
  const inactiveNow = observedNow;
  const secondNow = useSyncExternalStore(
    secondsActive ? secondTick.subscribe : noClockSubscription,
    secondsActive ? secondTick.getSnapshot : () => inactiveNow,
    secondsActive ? secondTick.getSnapshot : () => inactiveNow,
  );
  return secondsActive ? secondNow : inactiveNow;
}

function ChannelNumberInput({
  label,
  value,
  min,
  max,
  disabled,
  allowClear = false,
  onChange,
}: {
  readonly label: string;
  readonly value: number | undefined;
  readonly min: number;
  readonly max: number;
  readonly disabled: boolean;
  readonly allowClear?: boolean;
  readonly onChange: (value: number | undefined) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      type="number"
      inputMode="numeric"
      size="compact"
      font="mono"
      aria-label={label}
      min={min}
      max={max}
      step={1}
      required={!allowClear}
      disabled={disabled}
      value={draft ?? value ?? ""}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        if (next === "") {
          if (allowClear) onChange(undefined);
          return;
        }
        if (!event.target.validity.valid) return;
        const parsed = Number(next);
        if (Number.isSafeInteger(parsed)) onChange(parsed);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

function ChannelQuota({
  name,
  quota,
  now,
  threshold,
}: {
  readonly name: string;
  readonly quota: ModelServiceChannelQuota | undefined;
  readonly now: number;
  readonly threshold: number;
}) {
  const { t } = useTranslation();
  const rawUsed = quota?.usedPercent;
  const known = typeof rawUsed === "number" && Number.isFinite(rawUsed);
  const used = known ? Math.min(100, Math.max(0, Math.round(rawUsed))) : undefined;
  const resetTime = quota?.resetsAt ? Date.parse(quota.resetsAt) : Number.NaN;
  const reset = Number.isFinite(resetTime)
    ? resetTime > now
      ? t("Resets in {duration}", { duration: formatDuration(resetTime - now) })
      : t("Reset due")
    : t("Reset time unknown");
  return (
    <div className="grid min-w-0 gap-1.5" data-channel-quota={name}>
      <div className="flex min-w-0 items-center justify-between gap-2 text-xs">
        <span className="font-medium">{t("Quota")}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {used === undefined ? t("Unknown") : t("{count}% used", { count: used })}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={t("Quota for {name}", { name })}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used}
        aria-valuetext={
          used === undefined ? t("Quota unknown") : t("{count}% used", { count: used })
        }
        className="h-1.5 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn(
            "h-full rounded-full",
            used === undefined
              ? "w-1/3 animate-pulse bg-muted-foreground/50 motion-reduce:animate-none"
              : used >= threshold || quota?.exhausted === true
                ? "bg-warning"
                : "bg-primary",
          )}
          style={used === undefined ? undefined : { width: `${used}%` }}
        />
      </div>
      <div className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {quota?.resetsAt ? (
          <time dateTime={quota.resetsAt} title={quota.resetsAt}>
            {reset}
          </time>
        ) : (
          <span>{reset}</span>
        )}
        {quota?.updatedAt ? (
          <time dateTime={quota.updatedAt} title={quota.updatedAt}>
            {t("Updated {time}", { time: quota.updatedAt })}
          </time>
        ) : null}
        {quota?.overageAllowed ? <span>{t("Overage allowed")}</span> : null}
      </div>
      {quota?.detail ? (
        <p className="text-xs break-words text-muted-foreground">{quota.detail}</p>
      ) : null}
    </div>
  );
}

export function ModelServiceChannels({
  serviceKind,
  value,
  channels = [],
  channelHealth = {},
  summary,
  readOnly = false,
  savedAndEnabled = false,
  now: suppliedNow,
  onChange,
  onRefresh,
}: ModelServiceChannelsProps) {
  const { t } = useTranslation();
  const id = useId();
  const compactScheduling = useMediaQuery("max-sm");
  const staticChannels = value.staticChannels ?? [];
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [bulkSelected, setBulkSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkEditing, setBulkEditing] = useState(false);
  const [bulkTier, setBulkTier] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshState, setRefreshState] = useState<"idle" | "success" | "error">("idle");
  const rows: ChannelRow[] =
    serviceKind === "static"
      ? staticChannels.map((channel, order) => ({
          key: `static:${channel.id}`,
          kind: "static",
          id: channel.id,
          name: channel.name,
          group: channel.group,
          order,
          models: [],
          health: channelHealth[channel.id],
          defaultEnabled: true,
          staticChannel: channel,
        }))
      : channels.map((channel, order) => ({
          key: `plugin:${channel.id}`,
          kind: "plugin",
          id: channel.id,
          name: channel.name,
          group: channel.group,
          order,
          models: channel.models,
          health: channelHealth[channel.id] ?? channel,
          defaultEnabled: channel.defaultEnabled ?? true,
          defaultPriority: channel.defaultPriority,
          baseUrl: channel.baseUrl,
        }));
  const orderedRows: ResolvedChannelRow[] = rows
    .map((row) => {
      const override = value.channelOverrides?.[row.id];
      return {
        ...row,
        enabled: override?.enabled ?? row.defaultEnabled,
        priority:
          override?.priority ?? row.defaultPriority ?? DEFAULT_MODEL_SERVICE_CHANNEL_PRIORITY,
      };
    })
    .sort((left, right) => left.priority - right.priority || left.order - right.order);
  const now = useModelServiceChannelNow(
    orderedRows.flatMap((row) => {
      if (!row.enabled || (row.staticChannel && !row.staticChannel.apiKey.trim())) return [];
      return row.health?.cooldownUntil === undefined ? [] : [row.health.cooldownUntil];
    }),
    suppliedNow,
  );

  function statusFor(row: ResolvedChannelRow) {
    if (!row.enabled) return { label: t("Disabled"), tone: "muted", available: false } as const;
    if (row.staticChannel && !row.staticChannel.apiKey.trim())
      return { label: t("Key required"), tone: "warning", available: false } as const;
    const cooldown = row.health?.cooldownUntil;
    if (cooldown !== undefined && cooldown > now)
      return {
        label: t("Cooling down for {duration}", {
          duration: formatCooldownDuration(cooldown - now),
        }),
        tone: "warning",
        available: false,
      } as const;
    const quota = row.health?.quota;
    const exhausted =
      quota?.exhausted === true ||
      (quota?.usedPercent !== undefined && quota.usedPercent >= (value.quotaThreshold ?? 100));
    if (exhausted && !quota?.overageAllowed)
      return { label: t("Quota exhausted"), tone: "warning", available: false } as const;
    if (exhausted && quota?.overageAllowed)
      return { label: t("Available with overage"), tone: "warning", available: true } as const;
    return { label: t("Available"), tone: "success", available: true } as const;
  }

  const statuses = new Map(orderedRows.map((row) => [row.key, statusFor(row)]));
  const hasRows = orderedRows.length > 0;
  const available = hasRows
    ? [...statuses.values()].filter((status) => status.available).length
    : (summary?.availableChannels ?? 0);
  const total = hasRows ? orderedRows.length : (summary?.totalChannels ?? 0);
  const groups: { readonly label: string; readonly members: ResolvedChannelRow[] }[] = [];
  for (const row of orderedRows) {
    const label = row.group?.trim() || t("Ungrouped");
    const previous = groups.at(-1);
    if (previous?.label === label) previous.members.push(row);
    else groups.push({ label, members: [row] });
  }

  const updateStatic = (channelId: string, patch: Partial<ModelServiceStaticChannel>) => {
    if (!value.staticChannels) return;
    const [first, ...rest] = value.staticChannels;
    const update = (channel: ModelServiceStaticChannel) => {
      if (channel.id !== channelId) return channel;
      const next = { ...channel, ...patch };
      if (patch.group === undefined || patch.group.trim()) return next;
      const { group: _removed, ...withoutGroup } = next;
      return withoutGroup;
    };
    onChange({ ...value, staticChannels: [update(first), ...rest.map(update)] });
  };
  const removeStatic = (channelId: string) => {
    const [first, ...rest] = staticChannels.filter((channel) => channel.id !== channelId);
    const { staticChannels: _removed, ...remainingValue } = value;
    onChange(
      removeModelServiceChannelOverride(
        first ? { ...value, staticChannels: [first, ...rest] } : remainingValue,
        channelId,
      ),
    );
  };
  const bulkActive = bulkEditing && !readOnly;
  const selectedBulkIds = orderedRows
    .filter((row) => bulkSelected.has(row.id))
    .map((row) => row.id);
  const move = (row: ResolvedChannelRow, direction: -1 | 1) => {
    const from = orderedRows.findIndex((entry) => entry.key === row.key);
    onChange(reorderModelServiceChannels(value, orderedRows, from, direction));
  };
  const refresh = async () => {
    if (!onRefresh || refreshing || readOnly || !savedAndEnabled) return;
    setRefreshing(true);
    setRefreshState("idle");
    try {
      await onRefresh();
      setRefreshState("success");
    } catch {
      setRefreshState("error");
    }
    setRefreshing(false);
  };

  const schedulingPolicySelect = (
    <select
      id={`${id}-policy`}
      className={selectClass}
      value={value.schedulingPolicy ?? "ordered"}
      onChange={(event) =>
        onChange({
          ...value,
          schedulingPolicy: event.target.value as NonNullable<
            ModelServiceChannelsValue["schedulingPolicy"]
          >,
        })
      }
    >
      <option value="ordered">{t("Ordered by priority")}</option>
      <option value="sticky">{t("Sticky channel")}</option>
      <option value="round-robin">{t("Round robin")}</option>
    </select>
  );
  const quotaThresholdControl = (
    <label className="grid min-w-0 gap-1.5 text-xs">
      {t("Quota switch threshold (%)")}
      <ChannelNumberInput
        label={t("Quota switch threshold (%)")}
        value={value.quotaThreshold}
        min={1}
        max={100}
        disabled={readOnly}
        allowClear
        onChange={(quotaThreshold) => {
          if (quotaThreshold !== undefined) {
            onChange({ ...value, quotaThreshold });
            return;
          }
          const { quotaThreshold: _removed, ...remaining } = value;
          onChange(remaining);
        }}
      />
    </label>
  );
  const stickyTtlControl =
    value.schedulingPolicy === "sticky" ? (
      <label className="grid min-w-0 gap-1.5 text-sm">
        {t("Sticky TTL (minutes)")}
        <ChannelNumberInput
          label={t("Sticky TTL (minutes)")}
          value={(value.stickyTtlMs ?? DEFAULT_MODEL_SERVICE_STICKY_TTL_MS) / 60_000}
          min={0}
          max={Math.floor(Number.MAX_SAFE_INTEGER / 60_000)}
          disabled={readOnly}
          onChange={(minutes) => {
            if (minutes !== undefined) onChange({ ...value, stickyTtlMs: minutes * 60_000 });
          }}
        />
      </label>
    ) : null;
  const schedulingHelp = t(
    "Lower priorities run first. Sticky routing reuses a channel for the TTL; round robin rotates eligible channels. The quota threshold controls when routing prefers another channel.",
  );

  return (
    <section
      aria-label={t("Model service channels")}
      className="@container min-w-0 space-y-0.5 rounded-lg bg-muted/20 p-1 sm:space-y-3 sm:p-3"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h4 className="text-sm font-medium">{t("Channels")}</h4>
          <p className="text-xs text-muted-foreground">
            {t("{available} of {total} channels available", { available, total })}
          </p>
          {summary?.account || summary?.site ? (
            <p className="text-xs break-words text-muted-foreground">
              {[summary.account, summary.site].filter(Boolean).join(" · ")}
            </p>
          ) : null}
        </div>
        {serviceKind === "plugin" || onRefresh ? (
          <Button
            size="sm-touch"
            variant="outline"
            disabled={readOnly || !savedAndEnabled || !onRefresh || refreshing}
            aria-busy={refreshing}
            onClick={() => void refresh()}
          >
            <RefreshCwIcon className={cn("size-3.5", refreshing && "animate-spin")} aria-hidden />
            {refreshing ? t("Refreshing channels...") : t("Refresh channels")}
          </Button>
        ) : null}
      </div>
      {!savedAndEnabled && (serviceKind === "plugin" || onRefresh) ? (
        <p className="text-xs text-muted-foreground">
          {t("Save and enable this service to refresh channels.")}
        </p>
      ) : null}
      {refreshState !== "idle" ? (
        <p
          role={refreshState === "error" ? "alert" : "status"}
          className={cn(
            "text-xs",
            refreshState === "error" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {t(refreshState === "error" ? "Could not refresh channels." : "Channels refreshed.")}
        </p>
      ) : null}

      <fieldset
        disabled={readOnly}
        className="min-w-0 space-y-1.5 rounded-lg bg-background/60 p-1 sm:p-2"
      >
        <legend className="sr-only">{t("Channel scheduling")}</legend>
        {compactScheduling ? (
          <div className="relative grid min-w-0 gap-1">
            <label className="w-fit text-xs" htmlFor={`${id}-policy`}>
              {t("Scheduling policy")}
            </label>
            {schedulingPolicySelect}
            {stickyTtlControl}
            <details className="text-xs leading-relaxed text-muted-foreground">
              <summary className="absolute right-0 top-0 inline-flex min-h-6 cursor-pointer list-none items-center gap-1 rounded-md px-2 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
                {t("Advanced scheduling")}
                <ChevronDownIcon className="size-3.5" aria-hidden />
              </summary>
              <div className="mt-2 grid min-w-0 gap-2 rounded-md bg-muted/40 p-2">
                {quotaThresholdControl}
                <p>{schedulingHelp}</p>
              </div>
            </details>
          </div>
        ) : (
          <>
            <div className="grid min-w-0 grid-cols-2 items-end gap-2 @xl:grid-cols-3">
              <label className="grid min-w-0 gap-1.5 text-xs" htmlFor={`${id}-policy`}>
                {t("Scheduling policy")}
                {schedulingPolicySelect}
              </label>
              {quotaThresholdControl}
              {stickyTtlControl}
            </div>
            <details className="text-xs leading-relaxed text-muted-foreground">
              <summary className="cursor-pointer py-1">{t("Channel scheduling")}</summary>
              {schedulingHelp}
            </details>
          </>
        )}
      </fieldset>

      {serviceKind === "static" ? (
        <div className="grid min-w-0 gap-2 rounded-lg border border-border/60 bg-background/60 p-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <h5 className="text-sm font-medium">{t("Static secret keys")}</h5>
            <Button
              size="sm-touch"
              variant="outline"
              disabled={readOnly}
              onClick={() => {
                const name = `Key ${staticChannels.length + 1}`;
                const channelId = createModelServiceChannelId(
                  name,
                  orderedRows.map((row) => row.id),
                );
                const [first, ...rest] = staticChannels;
                const nextChannels: NonNullable<ModelServiceChannelsValue["staticChannels"]> = first
                  ? [first, ...rest, { id: channelId, name, apiKey: "" }]
                  : [{ id: channelId, name, apiKey: "" }];
                onChange({ ...value, staticChannels: nextChannels });
                setExpanded((current) => new Set(current).add(`static:${channelId}`));
              }}
            >
              <PlusIcon className="size-3.5" aria-hidden />
              {t("Add static key")}
            </Button>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t(
              staticChannels.length > 0
                ? "Static keys replace the primary API key for inference. The primary key stays saved separately and is used again when no static keys remain."
                : "The primary API key remains separate. Add a static key to replace it for inference without deleting it.",
            )}
          </p>
          {staticChannels.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("No static keys configured.")}</p>
          ) : null}
        </div>
      ) : orderedRows.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t("No channels discovered yet.")}</p>
      ) : null}

      {groups.map(({ label, members }) => (
        <section key={members[0]?.key} aria-label={label} className="min-w-0">
          <h5 className="sr-only">{label}</h5>
          <div className="grid min-w-0 divide-y divide-border/60">
            {members.map((row) => {
              const status = statuses.get(row.key)!;
              const isExpanded = expanded.has(row.key);
              const rowId = `${id}-${row.kind}-${row.id}`;
              const globalIndex = orderedRows.findIndex((entry) => entry.key === row.key);
              return (
                <article
                  key={row.key}
                  data-channel-row={row.id}
                  data-channel-kind={row.kind}
                  aria-labelledby={`${rowId}-name`}
                  className="grid min-w-0 items-center px-1 py-0 sm:py-1.5 @md:grid-cols-[minmax(0,1fr)_minmax(19rem,1.25fr)] @md:gap-x-4"
                  onDragOver={(event) => {
                    if (readOnly || !event.dataTransfer.types.includes(dragType)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                  }}
                  onDrop={(event) => {
                    if (readOnly) return;
                    const sourceId = event.dataTransfer.getData(dragType);
                    if (!sourceId || sourceId === row.id) return;
                    if (!orderedRows.some((entry) => entry.id === sourceId)) return;
                    event.preventDefault();
                    onChange(
                      updateModelServiceChannelOverride(value, sourceId, {
                        priority: row.priority,
                      }),
                    );
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2" data-channel-line="title">
                    {bulkActive ? (
                      <Checkbox
                        checked={bulkSelected.has(row.id)}
                        aria-label={t("Select {name} for bulk editing", { name: row.name })}
                        onCheckedChange={(checked) =>
                          setBulkSelected((current) => {
                            const next = new Set(current);
                            if (checked === true) next.add(row.id);
                            else next.delete(row.id);
                            return next;
                          })
                        }
                      />
                    ) : null}
                    {!readOnly && !bulkActive ? (
                      <button
                        type="button"
                        draggable
                        aria-label={t("Drag {name} to a priority tier", { name: row.name })}
                        title={t("Drag to a priority tier")}
                        className="hidden size-7 shrink-0 cursor-grab items-center justify-center rounded-md text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing sm:inline-flex"
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = "move";
                          event.dataTransfer.setData(dragType, row.id);
                        }}
                      >
                        <GripVerticalIcon className="size-4" aria-hidden />
                      </button>
                    ) : null}
                    <div className="flex min-w-0 flex-1 items-baseline gap-2">
                      <span
                        id={`${rowId}-name`}
                        dir="auto"
                        className="min-w-0 truncate text-sm font-medium"
                      >
                        {row.name}
                      </span>
                      {row.group ? (
                        <span className="min-w-0 max-w-2/5 truncate rounded-full bg-muted px-2 py-0.5 text-2xs text-muted-foreground">
                          {row.group}
                        </span>
                      ) : null}
                    </div>
                    <Switch
                      size="sm"
                      checked={row.enabled}
                      disabled={readOnly}
                      aria-label={t("Enable {name}", { name: row.name })}
                      onCheckedChange={(enabled) =>
                        onChange(updateModelServiceChannelOverride(value, row.id, { enabled }))
                      }
                    />
                  </div>
                  <div className="flex min-w-0 items-center gap-2" data-channel-line="summary">
                    <span
                      className={cn(
                        "size-1.5 shrink-0 rounded-full",
                        status.tone === "success"
                          ? "bg-success"
                          : status.tone === "warning"
                            ? "bg-warning"
                            : "bg-muted-foreground",
                      )}
                      aria-hidden
                    />
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate text-xs",
                        status.tone === "warning"
                          ? "text-warning-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      {status.label}
                      {row.models.length > 0 ? (
                        <span className="hidden sm:inline">
                          {" · "}
                          {t(row.models.length === 1 ? "{count} model" : "{count} models", {
                            count: row.models.length,
                          })}
                        </span>
                      ) : null}
                    </span>
                    {!isExpanded && row.health?.quota?.usedPercent !== undefined ? (
                      <span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
                        <span className="sr-only">
                          {t("Quota for {name}", { name: row.name })}:{" "}
                        </span>
                        <span
                          aria-hidden
                          className="hidden h-1 w-10 overflow-hidden rounded-full bg-muted @md:block"
                        >
                          <span
                            className="block h-full bg-primary"
                            style={{ width: `${row.health.quota.usedPercent}%` }}
                          />
                        </span>
                        {Math.round(row.health.quota.usedPercent)}%
                      </span>
                    ) : null}
                    <label className="flex w-16 shrink-0 items-center gap-1 text-xs text-muted-foreground">
                      <span aria-hidden>P</span>
                      <ChannelNumberInput
                        label={t("Priority for {name}", { name: row.name })}
                        value={row.priority}
                        min={0}
                        max={9999}
                        disabled={readOnly}
                        onChange={(priority) => {
                          if (priority !== undefined)
                            onChange(
                              updateModelServiceChannelOverride(value, row.id, { priority }),
                            );
                        }}
                      />
                    </label>
                    <Button
                      size="icon-xl"
                      variant="ghost-muted"
                      aria-label={t(
                        isExpanded ? "Hide details for {name}" : "Show details for {name}",
                        {
                          name: row.name,
                        },
                      )}
                      aria-expanded={isExpanded}
                      aria-controls={`${rowId}-details`}
                      onClick={() =>
                        setExpanded((current) => {
                          const next = new Set(current);
                          if (next.has(row.key)) next.delete(row.key);
                          else next.add(row.key);
                          return next;
                        })
                      }
                    >
                      <ChevronDownIcon
                        className={cn("size-4 transition-transform", isExpanded && "rotate-180")}
                        aria-hidden
                      />
                    </Button>
                  </div>
                  {isExpanded ? (
                    <div
                      id={`${rowId}-details`}
                      className="col-span-full mt-3 grid min-w-0 gap-4 border-t border-border/50 pt-3"
                    >
                      <ChannelQuota
                        name={row.name}
                        quota={row.health?.quota}
                        now={now}
                        threshold={value.quotaThreshold ?? 100}
                      />
                      {row.staticChannel ? (
                        <div className="grid min-w-0 gap-3">
                          <label className="grid min-w-0 gap-1.5 text-sm">
                            {t("Channel name")}
                            <Input
                              aria-label={t("Name for {name}", { name: row.name })}
                              value={row.staticChannel.name}
                              required
                              autoComplete="off"
                              disabled={readOnly}
                              onChange={(event) =>
                                updateStatic(row.id, { name: event.target.value })
                              }
                            />
                          </label>
                          <label className="grid min-w-0 gap-1.5 text-sm">
                            {t("Group label")}
                            <Input
                              aria-label={t("Group for {name}", { name: row.name })}
                              value={row.staticChannel.group ?? ""}
                              autoComplete="off"
                              disabled={readOnly}
                              onChange={(event) =>
                                updateStatic(row.id, { group: event.target.value })
                              }
                            />
                          </label>
                          <div className="grid min-w-0 gap-1.5 text-sm">
                            <label htmlFor={`${rowId}-secret`}>{t("API key")}</label>
                            <SecretInput
                              id={`${rowId}-secret`}
                              aria-label={t("Replacement API key for {name}", { name: row.name })}
                              value=""
                              configured={Boolean(row.staticChannel.apiKey)}
                              required={!row.staticChannel.apiKey}
                              disabled={readOnly}
                              onCommit={(next) => updateStatic(row.id, { apiKey: next.trim() })}
                            />
                            {row.staticChannel.apiKey ? (
                              <p className="font-mono text-xs text-muted-foreground">
                                {t("Saved key")}: {MODEL_SERVICE_CHANNEL_MASK}
                              </p>
                            ) : null}
                          </div>
                          <p className="text-xs text-muted-foreground">
                            {t("Stable channel ID")}: <code>{row.id}</code>
                          </p>
                        </div>
                      ) : null}
                      {row.baseUrl ? (
                        <p className="font-mono text-xs break-all text-muted-foreground">
                          {row.baseUrl}
                        </p>
                      ) : null}
                      {row.models.length > 0 ? (
                        <details className="min-w-0 rounded-md bg-muted/25 px-3 open:pb-3">
                          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">
                            {t("Models for {name} ({count})", {
                              name: row.name,
                              count: row.models.length,
                            })}
                          </summary>
                          <ul
                            className="grid min-w-0 gap-1"
                            aria-label={t("Models for {name}", { name: row.name })}
                          >
                            {row.models.map((model) => (
                              <li key={model.id} className="min-w-0 text-xs break-all">
                                <span>{model.name ?? model.id}</span>
                                {model.name ? (
                                  <span className="text-muted-foreground"> ({model.id})</span>
                                ) : null}
                                {model.available === false ? (
                                  <span className="text-warning-foreground">
                                    {" "}
                                    · {t("Unavailable")}
                                  </span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        </details>
                      ) : null}
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                        {!readOnly ? (
                          <div
                            className="flex items-center gap-1"
                            role="group"
                            aria-label={t("Reorder {name}", { name: row.name })}
                          >
                            <Button
                              size="icon-xl"
                              variant="ghost-muted"
                              disabled={
                                adjacentModelServiceChannelTier(orderedRows, globalIndex, -1) ===
                                undefined
                              }
                              aria-label={t("Move {name} up", { name: row.name })}
                              onClick={() => move(row, -1)}
                            >
                              <ArrowUpIcon className="size-4" aria-hidden />
                            </Button>
                            <Button
                              size="icon-xl"
                              variant="ghost-muted"
                              disabled={
                                adjacentModelServiceChannelTier(orderedRows, globalIndex, 1) ===
                                undefined
                              }
                              aria-label={t("Move {name} down", { name: row.name })}
                              onClick={() => move(row, 1)}
                            >
                              <ArrowDownIcon className="size-4" aria-hidden />
                            </Button>
                          </div>
                        ) : (
                          <span />
                        )}
                        {row.staticChannel && !readOnly ? (
                          <Button
                            size="sm-touch"
                            variant="ghost-destructive"
                            aria-label={t("Remove static key {name}", { name: row.name })}
                            onClick={() => removeStatic(row.id)}
                          >
                            <Trash2Icon className="size-3.5" aria-hidden />
                            {t("Remove key")}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        </section>
      ))}

      {orderedRows.length > 0 ? (
        <div className="min-w-0 sm:rounded-lg sm:bg-background/60 sm:p-2">
          <div className="flex min-w-0 items-center gap-3">
            <Button
              size="sm-touch"
              variant="ghost-muted"
              disabled={readOnly}
              aria-expanded={bulkActive}
              aria-controls={`${id}-bulk-controls`}
              onClick={() => {
                if (bulkEditing) setBulkSelected(new Set());
                setBulkEditing(!bulkEditing);
              }}
            >
              {t("Bulk priority tiers")}
            </Button>
            {bulkActive ? (
              <span role="status" className="text-xs text-muted-foreground tabular-nums">
                {t("{count} selected", { count: selectedBulkIds.length })}
              </span>
            ) : null}
          </div>
          {bulkActive ? (
            <div id={`${id}-bulk-controls`} className="mt-2 flex min-w-0 flex-wrap items-end gap-2">
              <label className="grid w-32 min-w-0 gap-1.5 text-sm">
                {t("Priority tier")}
                <Input
                  type="number"
                  inputMode="numeric"
                  size="sm"
                  min={0}
                  max={9999}
                  step={1}
                  value={bulkTier}
                  aria-label={t("Bulk priority tier")}
                  onChange={(event) => setBulkTier(event.target.value)}
                />
              </label>
              <Button
                size="sm-touch"
                variant="outline"
                disabled={
                  selectedBulkIds.length === 0 || !/^\d+$/.test(bulkTier) || Number(bulkTier) > 9999
                }
                onClick={() => {
                  onChange(applyModelServiceChannelTier(value, selectedBulkIds, Number(bulkTier)));
                  setBulkSelected(new Set());
                }}
              >
                {t("Apply tier")}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
