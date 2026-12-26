import {
  ModelServiceId,
  type ModelServiceBinding,
  type ModelServiceConfig,
  type ModelServiceSource,
} from "@t3tools/contracts";
import { useId, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon, GripVerticalIcon } from "lucide-react";
import {
  isModelServiceTargetAvailable,
  modelServiceAgentProtocol,
  modelServiceDefaultRef,
  modelServiceDefaultRuntimeId,
  modelServiceEffectiveDefaultTarget,
  modelServicePhysicalTargets,
  modelServiceProtocols,
  modelServiceReasoningDescriptor,
  modelServiceSourceLabels,
  modelServiceSources,
  modelServiceTargetName,
  modelServiceTargets,
  modelServiceUpstreamProtocol,
  multiSourceModelServiceBinding,
} from "@t3tools/shared/modelServices";
import { useTranslation } from "../../i18n";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { pruneModelServiceAliases } from "./ModelServicesSettingsPanel.logic";

const selectClass =
  "min-h-11 min-w-0 w-full truncate rounded-md border border-input bg-background px-2";
const defaultStickyTtlMs = 1_800_000;
const defaultSourcePriority = 100;

function sourcePriorityTiers(
  sources: ReadonlyArray<ModelServiceSource>,
  policy: ModelServiceBinding["schedulingPolicy"] = "ordered",
) {
  const hasPriorities = sources.some((source) => source.priority !== undefined);
  const entries = sources
    .map((source, index) => ({ source, index, priority: source.priority ?? defaultSourcePriority }))
    .sort((left, right) => left.priority - right.priority || left.index - right.index);
  if (!hasPriorities && policy === "ordered")
    return entries.map((entry) => ({ priority: entry.index, entries: [entry] }));
  const tiers: { priority: number; entries: typeof entries }[] = [];
  for (const entry of entries) {
    const tier = tiers.at(-1);
    if (tier?.priority === entry.priority) tier.entries.push(entry);
    else tiers.push({ priority: entry.priority, entries: [entry] });
  }
  return tiers;
}

function hasPriorityGroup(sources: ReadonlyArray<ModelServiceSource>): boolean {
  return sourcePriorityTiers(sources).some((tier) => tier.entries.length > 1);
}

function StickyTtlMinutesInput({
  label,
  value,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly disabled: boolean;
  readonly onChange: (minutes: number) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      type="number"
      inputMode="numeric"
      size="compact"
      font="mono"
      aria-label={label}
      min={0}
      max={525_600}
      step={1}
      required
      disabled={disabled}
      value={draft ?? value}
      onChange={(event) => {
        const next = event.target.value;
        setDraft(next);
        if (next === "" || !event.target.validity.valid) return;
        const minutes = Number(next);
        if (Number.isSafeInteger(minutes)) onChange(minutes);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

export function ModelServiceBindingFields({
  driver,
  services,
  binding,
  readOnly = false,
  onChange,
}: {
  readonly driver: string;
  readonly services: Readonly<Record<ModelServiceId, ModelServiceConfig>>;
  readonly binding: ModelServiceBinding | undefined;
  readonly readOnly?: boolean;
  readonly onChange: (binding: ModelServiceBinding | undefined) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const sources = binding ? modelServiceSources(binding) : [];
  const sourceTiers = sourcePriorityTiers(sources, binding?.schedulingPolicy);
  const sourceTierByService = new Map(
    sourceTiers.flatMap((tier, tierIndex) =>
      tier.entries.map((entry) => [entry.source.serviceId, tierIndex + 1] as const),
    ),
  );
  const sourceOrderByService = new Map(
    sources.map((source, index) => [source.serviceId, index] as const),
  );
  const targets = binding ? modelServiceTargets(services, binding) : [];
  const defaultId = binding ? modelServiceDefaultRuntimeId(binding) : undefined;
  const effectiveDefaultTarget = binding
    ? modelServiceEffectiveDefaultTarget(services, binding)
    : undefined;
  const reasoningDescriptor = effectiveDefaultTarget
    ? modelServiceReasoningDescriptor(driver, effectiveDefaultTarget.model.capabilities)
    : undefined;
  const reasoningOptions = reasoningDescriptor?.options ?? [];
  const unsupportedDefaultReasoning =
    Boolean(binding?.defaultReasoning) &&
    effectiveDefaultTarget !== undefined &&
    effectiveDefaultTarget.model.capabilities !== null &&
    !reasoningOptions.some((option) => option.id === binding?.defaultReasoning);
  const sanitizeDefaultReasoning = (next: ModelServiceBinding): ModelServiceBinding => {
    if (!next.defaultReasoning) return next;
    const nextTarget = modelServiceEffectiveDefaultTarget(services, next);
    if (!nextTarget || nextTarget.model.capabilities === null) return next;
    const nextOptions =
      modelServiceReasoningDescriptor(driver, nextTarget.model.capabilities)?.options ?? [];
    if (nextOptions.some((option) => option.id === next.defaultReasoning)) return next;
    const { defaultReasoning: _removedReasoning, ...withoutReasoning } = next;
    return withoutReasoning;
  };
  const sourceLabels = modelServiceSourceLabels(services);
  const logical = binding?.routingMode === "model";
  const routes = new Map<string, (typeof targets)[number][]>();
  if (logical) {
    for (const target of modelServicePhysicalTargets(services, binding)) {
      const group = routes.get(target.id);
      if (group) group.push(target);
      else routes.set(target.id, [target]);
    }
  }
  const showSource = !logical && sources.length > 1;
  const setSources = (nextSources: ReadonlyArray<ModelServiceSource>) => {
    const [first, ...rest] = nextSources;
    if (!first) {
      onChange(undefined);
      return;
    }
    const withSources: ModelServiceBinding =
      !logical && binding?.serviceId === first.serviceId && nextSources.length === 1
        ? { ...binding, modelIds: first.modelIds }
        : pruneModelServiceAliases({
            ...(binding
              ? multiSourceModelServiceBinding(binding, services)
              : { routingMode: "model" }),
            modelIds: [],
            sources: [first, ...rest] as const,
          });
    const next =
      binding?.schedulingPolicy === undefined &&
      !hasPriorityGroup(sources) &&
      hasPriorityGroup(nextSources)
        ? { ...withSources, schedulingPolicy: "sticky" as const }
        : withSources;
    const defaultRef = modelServiceDefaultRef(next);
    const defaultRetained =
      defaultRef &&
      nextSources.some(
        (source) =>
          source.serviceId === defaultRef.serviceId &&
          (!source.modelIds.length || source.modelIds.includes(defaultRef.modelId)),
      );
    if (logical && defaultRef) {
      const nextTargets = modelServiceTargets(services, next);
      const replacement =
        nextTargets.find((target) => target.id === defaultId) ??
        (defaultRetained &&
          nextTargets.find((target) => target.id === modelServiceDefaultRuntimeId(next)));
      if (replacement) {
        onChange(sanitizeDefaultReasoning({ ...next, defaultModelRef: replacement.ref }));
        return;
      }
    }
    if (defaultRef && !defaultRetained) {
      const { defaultModel: _legacy, defaultModelRef: _removed, ...remaining } = next;
      onChange(sanitizeDefaultReasoning(remaining));
      return;
    }
    onChange(sanitizeDefaultReasoning(next));
  };
  const choices = Object.entries(services)
    .filter(([serviceId]) => !sources.some((source) => source.serviceId === serviceId))
    .map(([id, service]) => {
      const serviceId = ModelServiceId.make(id);
      const available = modelServiceTargets(services, { serviceId, modelIds: [] }).some(
        isModelServiceTargetAvailable,
      );
      const reason = !service.enabled
        ? t("Connection disabled")
        : !service.driver && new Set(modelServiceProtocols(service)).size !== 1
          ? t("Split this connection by protocol first")
          : !available
            ? t("No available models for agents")
            : undefined;
      return { serviceId, name: sourceLabels.get(serviceId) ?? service.name, reason };
    });
  const canAddSource = choices.some((choice) => !choice.reason);
  return (
    <div className="space-y-3">
      {binding && !logical ? (
        <div className="space-y-2 rounded-md bg-muted/50 p-3 text-sm">
          <p>
            {t(
              "Models are pinned to individual sources. Grouping matching IDs migrates defaults and OMO roles to the first available source. Retries may send conversation data to another provider and incur extra charges.",
            )}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={readOnly}
            onClick={() => {
              const next = {
                ...multiSourceModelServiceBinding(binding, services),
                routingMode: "model" as const,
              };
              const ref = modelServiceDefaultRef(next);
              const primary =
                ref &&
                modelServiceTargets(services, next).find(
                  (target) => target.id === modelServiceDefaultRuntimeId(next),
                );
              onChange(
                sanitizeDefaultReasoning(
                  primary ? { ...next, defaultModelRef: primary.ref } : next,
                ),
              );
            }}
          >
            {t("Group models by ID")}
          </Button>
        </div>
      ) : null}
      {sources.map((source, index) => {
        const sourceName = sourceLabels.get(source.serviceId) ?? source.serviceId;
        const reorder = logical && sources.length > 1 && !readOnly;
        const move = (from: number, to: number) => {
          if (!reorder || from < 0 || from === to || to < 0 || to >= sources.length) return;
          const next = [...sources];
          next.splice(to, 0, ...next.splice(from, 1));
          setSources(next);
        };
        const allModels = source.modelIds.length === 0;
        const sourceTargets = modelServiceTargets(services, {
          serviceId: source.serviceId,
          modelIds: [],
        }).filter(
          (target) =>
            isModelServiceTargetAvailable(target) || source.modelIds.includes(target.ref.modelId),
        );
        const updateSource = (next: ModelServiceSource) =>
          setSources(sources.map((entry) => (entry === source ? next : entry)));
        const setIds = (modelIds: ReadonlyArray<string>) => updateSource({ ...source, modelIds });
        return (
          <fieldset
            key={source.serviceId}
            disabled={readOnly}
            className="space-y-2 rounded-md border border-border px-3 pb-2"
            onDragOver={(event) => {
              if (reorder && event.dataTransfer.types.includes(id.toLowerCase())) {
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
              }
            }}
            onDrop={(event) => {
              const dragged = event.dataTransfer.getData(id);
              if (!reorder || !dragged) return;
              event.preventDefault();
              move(
                sources.findIndex((entry) => entry.serviceId === dragged),
                index,
              );
            }}
          >
            <legend className="max-w-full px-1 text-sm font-medium [overflow-wrap:anywhere]">
              {logical ? `${index + 1}. ` : null}
              {sourceName}
              {logical && sources.length > 1 ? (
                <span className="ml-1">
                  <Badge variant="outline" size="sm">
                    {t("Tier {number}", {
                      number: sourceTierByService.get(source.serviceId) ?? 1,
                    })}
                  </Badge>
                </span>
              ) : null}
            </legend>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={allModels}
                  disabled={!sourceTargets.length}
                  onChange={(event) =>
                    setIds(
                      event.target.checked ? [] : sourceTargets.map((target) => target.ref.modelId),
                    )
                  }
                />
                {t("Use all compatible models")}
              </label>
              <div className="flex items-center gap-1">
                {reorder ? (
                  <>
                    <button
                      type="button"
                      className="hidden size-8 cursor-grab items-center justify-center text-muted-foreground active:cursor-grabbing sm:flex"
                      aria-label={t("Drag {name}", { name: sourceName })}
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData(id, source.serviceId);
                      }}
                    >
                      <GripVerticalIcon className="size-4" />
                    </button>
                    {([-1, 1] as const).map((direction) => (
                      <Button
                        key={direction}
                        size="icon-lg"
                        variant="ghost-muted"
                        aria-label={t(direction < 0 ? "Move {name} up" : "Move {name} down", {
                          name: sourceName,
                        })}
                        disabled={!sources[index + direction]}
                        onClick={() => move(index, index + direction)}
                      >
                        {direction < 0 ? <ArrowUpIcon /> : <ArrowDownIcon />}
                      </Button>
                    ))}
                  </>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost-muted"
                  aria-label={t("Remove model source {name}", { name: sourceName })}
                  onClick={() => setSources(sources.filter((entry) => entry !== source))}
                >
                  {t("Remove")}
                </Button>
              </div>
            </div>
            {logical && sources.length > 1 ? (
              <label className="flex min-h-9 items-center gap-2 text-xs text-muted-foreground">
                {t("Priority")}
                <span className="w-28">
                  <Input
                    type="number"
                    size="sm"
                    min={0}
                    max={9999}
                    step={1}
                    aria-label={t("Priority for {name}", { name: sourceName })}
                    placeholder={t("Array order")}
                    value={source.priority ?? ""}
                    onChange={(event) => {
                      const value = event.target.value;
                      const priority = value === "" ? undefined : Number(value);
                      if (
                        priority !== undefined &&
                        (!Number.isSafeInteger(priority) || priority < 0 || priority > 9999)
                      )
                        return;
                      const { priority: _previous, ...rest } = source;
                      updateSource(priority === undefined ? rest : { ...rest, priority });
                    }}
                  />
                </span>
              </label>
            ) : null}
            {!allModels ? (
              <div className="max-h-64 overflow-y-auto">
                {sourceTargets.map((target) => {
                  const modelId = target.ref.modelId;
                  const checked = source.modelIds.includes(modelId);
                  const native =
                    (driver !== "codex" && driver !== "claudeAgent") ||
                    modelServiceUpstreamProtocol(target.service, target.model) ===
                      modelServiceAgentProtocol(driver, target.service);
                  return (
                    <label
                      key={modelId}
                      className="flex min-h-11 items-center justify-between gap-3 text-sm"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={checked && source.modelIds.length === 1}
                          onChange={(event) =>
                            setIds(
                              event.target.checked
                                ? [...source.modelIds, modelId]
                                : source.modelIds.filter((entry) => entry !== modelId),
                            )
                          }
                        />
                        <span className="break-all">{modelServiceTargetName(target, false)}</span>
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {t(
                          !isModelServiceTargetAvailable(target)
                            ? "Unavailable"
                            : native
                              ? "Native protocol"
                              : "Protocol conversion",
                        )}
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : null}
            {logical && sourceTargets.length > 0 ? (
              <details className="text-sm">
                <summary className="cursor-pointer py-2">{t("Model aliases")}</summary>
                <p className="pb-2 text-xs text-muted-foreground">
                  {t(
                    "Enter the same ID to group equivalent models. Leave blank to use the upstream ID.",
                  )}
                </p>
                <div className="max-h-64 space-y-2 overflow-y-auto p-1">
                  {sourceTargets
                    .filter(({ ref }) => allModels || source.modelIds.includes(ref.modelId))
                    .map(({ ref: { modelId } }) => (
                      <label key={modelId} className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
                        {modelId}
                        <Input
                          aria-label={t("Logical ID for {model}", { model: modelId })}
                          placeholder={modelId}
                          value={
                            source.modelAliases && Object.hasOwn(source.modelAliases, modelId)
                              ? source.modelAliases[modelId]
                              : ""
                          }
                          onChange={(event) => {
                            const alias = event.target.value.trim();
                            const { modelAliases, ...rest } = source;
                            const next = { ...modelAliases };
                            if (alias) next[modelId] = alias;
                            else delete next[modelId];
                            updateSource(
                              Object.keys(next).length ? { ...rest, modelAliases: next } : rest,
                            );
                          }}
                        />
                      </label>
                    ))}
                </div>
              </details>
            ) : null}
          </fieldset>
        );
      })}
      {canAddSource ? (
        <label className="grid gap-1.5 text-sm" htmlFor={`${id}-connection`}>
          {t(sources.length ? "Add model source" : "Connection")}
          <select
            id={`${id}-connection`}
            className={selectClass}
            value=""
            disabled={readOnly}
            onChange={(event) => {
              const choice = choices.find(
                (entry) => entry.serviceId === event.target.value && !entry.reason,
              );
              if (choice) setSources([...sources, { serviceId: choice.serviceId, modelIds: [] }]);
            }}
          >
            <option value="">
              {t(sources.length ? "Select a model service" : "Use independent agent configuration")}
            </option>
            {choices.map(({ serviceId, name, reason }) => (
              <option key={serviceId} value={serviceId} disabled={Boolean(reason)}>
                {reason ? `${name} · ${reason}` : name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <div className="space-y-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
          <p>
            {t(
              choices.length
                ? "No model services are available to add."
                : sources.length
                  ? "All configured model services have been added."
                  : "Add a connection in Model Services to choose a model source.",
            )}
          </p>
          {choices.length ? (
            <ul className="space-y-1">
              {choices.map(({ serviceId, name, reason }) => (
                <li key={serviceId}>
                  {name} · {reason}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )}
      {binding ? (
        <div className="@container grid min-w-0 gap-3">
          {logical ? (
            <div className="space-y-2 rounded-md border border-border p-3 text-sm">
              <h4 className="font-medium">{t("Model routes")}</h4>
              <p className="text-xs text-muted-foreground">
                {t(
                  "The scheduling policy chooses between sources in the same tier. Retries can share your conversation and tool results with another provider and may incur additional charges.",
                )}
              </p>
              <p className="text-xs text-muted-foreground">
                {t(
                  "Lower values run first. Equal values form a tier; blank values default to 100 when priorities are used.",
                )}
              </p>
              {sources.length > 1 ? (
                <div className="grid min-w-0 gap-3 @min-[32rem]:grid-cols-2">
                  <label className="grid min-w-0 gap-1.5" htmlFor={`${id}-scheduling-policy`}>
                    {t("Scheduling policy")}
                    <select
                      id={`${id}-scheduling-policy`}
                      className={selectClass}
                      value={binding.schedulingPolicy ?? "ordered"}
                      disabled={readOnly}
                      onChange={(event) => {
                        const schedulingPolicy = event.target.value;
                        if (
                          schedulingPolicy === "ordered" ||
                          schedulingPolicy === "sticky" ||
                          schedulingPolicy === "round-robin"
                        )
                          onChange({ ...binding, schedulingPolicy });
                      }}
                    >
                      <option value="ordered">{t("Ordered")}</option>
                      <option value="sticky">{t("Sticky")}</option>
                      <option value="round-robin">{t("Round robin")}</option>
                    </select>
                  </label>
                  {binding.schedulingPolicy === "sticky" ? (
                    <label className="grid min-w-0 gap-1.5">
                      {t("Sticky TTL (minutes)")}
                      <StickyTtlMinutesInput
                        label={t("Sticky TTL (minutes)")}
                        value={(binding.stickyTtlMs ?? defaultStickyTtlMs) / 60_000}
                        disabled={readOnly}
                        onChange={(minutes) =>
                          onChange({ ...binding, stickyTtlMs: minutes * 60_000 })
                        }
                      />
                    </label>
                  ) : null}
                </div>
              ) : null}
              <ul className="max-h-48 divide-y overflow-y-auto [overflow-wrap:anywhere]">
                {[...routes].map(([modelId, group]) => (
                  <li key={modelId} className="py-1.5">
                    <div className="flex flex-wrap justify-between gap-x-2">
                      <span className="font-medium">{modelId}</span>
                      <span className="text-xs text-muted-foreground">
                        {t("Sources: {count}", { count: group.length })}
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {[
                        ...group
                          .reduce((tiers, target) => {
                            const tierNumber = sourceTierByService.get(target.ref.serviceId) ?? 1;
                            const tier = tiers.get(tierNumber);
                            if (tier) tier.push(target);
                            else tiers.set(tierNumber, [target]);
                            return tiers;
                          }, new Map<number, typeof group>())
                          .entries(),
                      ]
                        .sort(([left], [right]) => left - right)
                        .map(([, tier]) => {
                          const labels = [...tier]
                            .sort(
                              (left, right) =>
                                (sourceOrderByService.get(left.ref.serviceId) ?? 0) -
                                (sourceOrderByService.get(right.ref.serviceId) ?? 0),
                            )
                            .map((target) => {
                              const { serviceId, modelId: actual } = target.ref;
                              const name = sourceLabels.get(serviceId) ?? serviceId;
                              return `${name}${actual === modelId ? "" : ` (${actual})`}${isModelServiceTargetAvailable(target) ? "" : ` · ${t("Unavailable")}`}`;
                            });
                          return labels.length > 1 ? `[${labels.join(", ")}]` : labels[0];
                        })
                        .join(" → ")}
                    </p>
                  </li>
                ))}
              </ul>
              <label className="flex min-h-9 items-center gap-2">
                <input
                  type="checkbox"
                  disabled={readOnly}
                  checked={binding.failoverEnabled !== false}
                  onChange={(event) =>
                    onChange({ ...binding, failoverEnabled: event.target.checked })
                  }
                />
                {t("Retry on the next source")}
              </label>
              <label className="flex min-h-9 items-center gap-2">
                <input
                  type="checkbox"
                  disabled={readOnly || binding.failoverEnabled === false}
                  checked={binding.allowPaidFallback === true}
                  onChange={(event) =>
                    onChange({ ...binding, allowPaidFallback: event.target.checked })
                  }
                />
                {t("Allow switching after quota exhaustion (may incur charges)")}
              </label>
              <label className="grid min-w-0 gap-1.5" htmlFor={`${id}-capabilities`}>
                {t("Model capabilities")}
                <select
                  id={`${id}-capabilities`}
                  disabled={readOnly}
                  className={selectClass}
                  value={binding.capabilityPolicy ?? "primary"}
                  onChange={(event) =>
                    onChange(
                      sanitizeDefaultReasoning({
                        ...binding,
                        capabilityPolicy: event.target.value === "common" ? "common" : "primary",
                      }),
                    )
                  }
                >
                  <option value="primary">{t("Use primary source capabilities")}</option>
                  <option value="common">{t("Shared by all sources")}</option>
                </select>
              </label>
            </div>
          ) : null}
          <div className="grid min-w-0 gap-3 @min-[32rem]:grid-cols-[minmax(0,1fr)_minmax(0,12rem)] @min-[32rem]:items-start">
            <label className="grid min-w-0 gap-1.5 text-sm" htmlFor={`${id}-default-model`}>
              {t("Default model")}
              <select
                id={`${id}-default-model`}
                className={selectClass}
                value={defaultId ?? ""}
                disabled={readOnly}
                onChange={(event) => {
                  const model = targets.find((target) => target.id === event.target.value);
                  const { defaultModel: _legacy, defaultModelRef: _previous, ...rest } = binding;
                  onChange(
                    sanitizeDefaultReasoning(
                      !model
                        ? rest
                        : binding.sources
                          ? { ...rest, defaultModelRef: model.ref }
                          : { ...rest, defaultModel: model.ref.modelId },
                    ),
                  );
                }}
              >
                <option value="">{t("First available model")}</option>
                {defaultId && !targets.some((target) => target.id === defaultId) ? (
                  <option value={defaultId} disabled>
                    {t("Unavailable")}
                  </option>
                ) : null}
                {targets
                  .filter(
                    (target) => target.id === defaultId || isModelServiceTargetAvailable(target),
                  )
                  .map((target) => {
                    const available = isModelServiceTargetAvailable(target);
                    const name = logical ? target.id : modelServiceTargetName(target, false);
                    const source = sourceLabels.get(target.ref.serviceId);
                    return (
                      <option key={target.id} value={target.id} disabled={!available}>
                        {showSource && source ? `${source} · ${name}` : name}
                        {available ? "" : ` (${t("Unavailable")})`}
                      </option>
                    );
                  })}
              </select>
            </label>
            <div className="grid min-w-0 gap-1.5 text-sm">
              <label htmlFor={`${id}-default-reasoning`}>{t("Default thinking strength")}</label>
              <select
                id={`${id}-default-reasoning`}
                aria-label={t("Default thinking strength")}
                className={selectClass}
                aria-invalid={unsupportedDefaultReasoning || undefined}
                aria-describedby={
                  unsupportedDefaultReasoning ? `${id}-default-reasoning-error` : undefined
                }
                value={binding.defaultReasoning ?? ""}
                disabled={readOnly || (reasoningOptions.length === 0 && !binding.defaultReasoning)}
                onChange={(event) => {
                  const nextReasoning = event.target.value;
                  const { defaultReasoning: _previous, ...rest } = binding;
                  onChange(nextReasoning ? { ...rest, defaultReasoning: nextReasoning } : rest);
                }}
              >
                <option value="">{t("Model default")}</option>
                {unsupportedDefaultReasoning && binding.defaultReasoning ? (
                  <option value={binding.defaultReasoning} disabled>
                    {t("Unavailable thinking strength: {level}", {
                      level: binding.defaultReasoning,
                    })}
                  </option>
                ) : null}
                {reasoningOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {driver === "omo" || driver === "pi" || driver === "omp" || driver === "dsh"
                      ? option.id
                      : option.label || option.id}
                  </option>
                ))}
              </select>
              {unsupportedDefaultReasoning ? (
                <span
                  id={`${id}-default-reasoning-error`}
                  className="text-xs text-destructive [overflow-wrap:anywhere]"
                >
                  {t("This thinking strength is not supported by the selected model.")}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
