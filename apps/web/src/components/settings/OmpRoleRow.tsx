import type { OmpCatalogModel } from "@t3tools/shared/ompRoles";
import { ArrowDownIcon, ArrowUpIcon, ChevronDownIcon, Undo2Icon, XIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import {
  createsOmpRoleCycle,
  formatOmpSelector,
  ompRoleReferenceCycles,
  ompSelectorModel,
  ompSelectorRole,
  parseOmpSelector,
  resolveOmpRoleModel,
  withOmpThinkingLevel,
} from "./ompSettings.logic";

export interface OmpRoleModel {
  readonly slug: string;
  readonly name: string;
  readonly modelId?: string | undefined;
  readonly thinkingLevels?: readonly string[] | undefined;
  readonly recommendationName?: string | undefined;
  readonly serviceId?: string | undefined;
  readonly serviceName?: string | undefined;
  readonly kind?: OmpCatalogModel["kind"] | undefined;
}

export type OmpRoleStatus = "custom" | "automatic" | "follow" | "inherit";

const STATUS_CLASS_NAMES: Readonly<Record<OmpRoleStatus, string>> = {
  custom: "border-border/70 bg-muted/40 text-muted-foreground",
  automatic: "border-primary/20 bg-primary/6 text-primary",
  follow: "border-info/20 bg-info/6 text-info",
  inherit: "border-border/60 bg-muted/25 text-muted-foreground",
};

export const OMP_SELECT_CLASS_NAME =
  "min-h-11 w-full min-w-0 max-w-full truncate rounded-md border border-input bg-background px-2 text-sm text-foreground shadow-xs/5 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 dark:bg-input/32 sm:min-h-9";

function modelForTarget(models: readonly OmpRoleModel[], target: string | undefined) {
  return target ? models.find((model) => model.slug === target) : undefined;
}

function levelsForModel(model: OmpRoleModel | undefined): readonly string[] {
  return model?.thinkingLevels ?? [];
}

export function OmpFallbackEditor({
  id,
  role,
  value,
  primarySelector,
  models,
  readOnly,
  onChange,
}: {
  readonly id: string;
  readonly role: string;
  readonly value: readonly string[] | undefined;
  readonly primarySelector?: string | undefined;
  readonly models: readonly OmpRoleModel[];
  readonly readOnly: boolean;
  readonly onChange: (next: string[] | undefined) => void;
}) {
  const { t } = useTranslation();
  const [customDraft, setCustomDraft] = useState("");
  const [customEmpty, setCustomEmpty] = useState(false);
  const listId = `${id}-fallback-models`;
  const modelSlugs = models.map((model) => model.slug);
  const entries = value ?? [];
  const mode =
    customEmpty && value?.length === 0
      ? "custom"
      : value === undefined
        ? "inherit"
        : value.length === 0
          ? "none"
          : "custom";
  const targets = entries.map((entry) => parseOmpSelector(entry, modelSlugs)?.target ?? entry);
  const primaryModel = ompSelectorModel(primarySelector ?? "", modelSlugs);
  const trimmedDraft = customDraft.trim();
  const draftTarget = parseOmpSelector(trimmedDraft, modelSlugs)?.target ?? trimmedDraft;
  const duplicate = Boolean(draftTarget) && targets.includes(draftTarget);
  const updateEntry = (index: number, next: string) =>
    onChange(entries.map((entry, candidate) => (candidate === index ? next : entry)));
  return (
    <div className="grid min-w-0 gap-2">
      <div className="grid min-w-0 gap-1.5">
        <label htmlFor={`${id}-fallback-mode`} className="text-xs text-muted-foreground">
          {t("Fallback behavior")}
        </label>
        <select
          id={`${id}-fallback-mode`}
          aria-label={t("Fallback behavior for {role}", { role })}
          className={OMP_SELECT_CLASS_NAME}
          value={mode}
          disabled={readOnly}
          onChange={(event) => {
            const next = event.target.value;
            if (next === "inherit") {
              setCustomEmpty(false);
              onChange(undefined);
            } else if (next === "none") {
              setCustomEmpty(false);
              onChange([]);
            } else {
              setCustomEmpty(true);
              if (value === undefined) {
                const firstFallback = models.find((model) => model.slug !== primaryModel);
                onChange(firstFallback ? [firstFallback.slug] : []);
              }
            }
          }}
        >
          <option value="inherit">{t("Inherit Oh My Pi fallbacks")}</option>
          <option value="custom">{t("Use a custom fallback list")}</option>
          <option value="none">{t("No fallback")}</option>
        </select>
      </div>
      {value !== undefined ? (
        <div className="grid min-w-0 gap-2 rounded-lg border border-border/60 bg-muted/15 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">{t("Fallback order")}</span>
            <span className="text-xs text-muted-foreground">{t("Up to 8 models")}</span>
          </div>
          {entries.length > 0 ? (
            <ol className="grid min-w-0 gap-2">
              {entries.map((entry, index) => {
                const parsed = parseOmpSelector(entry, modelSlugs);
                const target = parsed?.target ?? entry;
                const level = parsed?.thinkingLevel ?? "";
                const model = modelForTarget(models, target);
                const levels = levelsForModel(model);
                const unavailable = models.length > 0 && !model;
                const unsupported = Boolean(level && model && !levels.includes(level));
                return (
                  <li
                    key={`${entry}:${entries.slice(0, index).filter((candidate) => candidate === entry).length}`}
                    className="grid min-w-0 gap-2 rounded-md border border-border/60 bg-background p-2"
                  >
                    <div className="flex min-w-0 items-center gap-1">
                      <span className="w-5 shrink-0 text-center font-mono text-xs text-muted-foreground">
                        {index + 1}
                      </span>
                      <label className="min-w-0 flex-1">
                        <span className="sr-only">
                          {t("Fallback model {position} for {role}", { role, position: index + 1 })}
                        </span>
                        <Input
                          size="sm"
                          list={listId}
                          value={target}
                          aria-label={t("Fallback model {position} for {role}", {
                            role,
                            position: index + 1,
                          })}
                          aria-invalid={unavailable || undefined}
                          disabled={readOnly}
                          placeholder="provider/model"
                          onChange={(event) =>
                            updateEntry(
                              index,
                              formatOmpSelector(event.target.value, level, modelSlugs),
                            )
                          }
                        />
                      </label>
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={t("Move fallback {position} up for {role}", {
                          role,
                          position: index + 1,
                        })}
                        disabled={readOnly || index === 0}
                        onClick={() => {
                          const next = [...entries];
                          [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
                          onChange(next);
                        }}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost-muted"
                        aria-label={t("Move fallback {position} down for {role}", {
                          role,
                          position: index + 1,
                        })}
                        disabled={readOnly || index === entries.length - 1}
                        onClick={() => {
                          const next = [...entries];
                          [next[index], next[index + 1]] = [next[index + 1]!, next[index]!];
                          onChange(next);
                        }}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Button
                        size="icon-sm"
                        variant="ghost-destructive"
                        aria-label={t("Remove fallback model {model}", { model: target })}
                        disabled={readOnly}
                        onClick={() =>
                          onChange(entries.filter((_, candidate) => candidate !== index))
                        }
                      >
                        <XIcon />
                      </Button>
                    </div>
                    <select
                      aria-label={t("Thinking strength for fallback {position} of {role}", {
                        role,
                        position: index + 1,
                      })}
                      className={OMP_SELECT_CLASS_NAME}
                      value={level}
                      disabled={readOnly || (!model && !level)}
                      onChange={(event) =>
                        updateEntry(
                          index,
                          withOmpThinkingLevel(entry, event.target.value, modelSlugs),
                        )
                      }
                    >
                      <option value="">{t("Inherit thinking strength")}</option>
                      {unsupported ? (
                        <option value={level} disabled>
                          {t("Unavailable thinking strength: {level}", { level })}
                        </option>
                      ) : null}
                      {levels.map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                    {unavailable ? (
                      <p className="text-xs text-warning [overflow-wrap:anywhere]">
                        {t("Model not in the current list: {model}", { model: target })}
                      </p>
                    ) : null}
                    {unsupported ? (
                      <p className="text-xs text-warning">
                        {t("This model does not list that thinking strength.")}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-xs text-muted-foreground">
              {mode === "none"
                ? t("Oh My Pi will stop after the primary model fails.")
                : t("No fallback models yet.")}
            </p>
          )}
          {!readOnly && entries.length < 8 ? (
            <div className="flex min-w-0 gap-2">
              <label className="min-w-0 flex-1">
                <span className="sr-only">{t("Add fallback model")}</span>
                <Input
                  size="sm"
                  list={listId}
                  value={customDraft}
                  aria-label={t("Add fallback model")}
                  placeholder="provider/model"
                  onChange={(event) => setCustomDraft(event.target.value)}
                />
              </label>
              <Button
                size="sm"
                variant="outline"
                disabled={!trimmedDraft || duplicate || draftTarget === primaryModel}
                onClick={() => {
                  if (!trimmedDraft || duplicate || draftTarget === primaryModel) return;
                  onChange([...entries, trimmedDraft]);
                  setCustomDraft("");
                  setCustomEmpty(false);
                }}
              >
                {t("Add")}
              </Button>
            </div>
          ) : null}
          {duplicate ? (
            <p role="alert" className="text-xs text-destructive">
              {t("That model is already in this fallback list.")}
            </p>
          ) : null}
          <datalist id={listId}>
            {models.map((model) => (
              <option key={model.slug} value={model.slug}>
                {model.name}
              </option>
            ))}
          </datalist>
        </div>
      ) : null}
    </div>
  );
}

export function OmpRoleRow({
  id,
  role,
  title,
  description,
  selector,
  configured = false,
  fallbacks,
  models,
  roleSelectors,
  roleNames,
  inheritedModel,
  automaticLabel,
  status,
  unsaved = false,
  roleLabel,
  managed,
  readOnly,
  onSelectorChange,
  onFallbackChange,
  onReset,
}: {
  readonly id: string;
  readonly role: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly selector: string;
  readonly configured?: boolean | undefined;
  readonly fallbacks?: readonly string[] | undefined;
  readonly models: readonly OmpRoleModel[];
  readonly roleSelectors: Record<string, string>;
  readonly roleNames: readonly string[];
  readonly inheritedModel?: string | undefined;
  readonly automaticLabel?: string | undefined;
  readonly status?: OmpRoleStatus | undefined;
  readonly unsaved?: boolean | undefined;
  readonly roleLabel?: ((role: string) => string) | undefined;
  readonly managed: boolean;
  readonly readOnly: boolean;
  readonly onSelectorChange: (next: string) => void;
  readonly onFallbackChange?: ((next: string[] | undefined) => void) | undefined;
  readonly onReset: () => void;
}) {
  const { t } = useTranslation();
  const titleId = `${id}-title`;
  const modelSlugs = models.map((model) => model.slug);
  const parsed = parseOmpSelector(selector, modelSlugs);
  const reference = ompSelectorRole(selector, modelSlugs);
  const selectedTarget = parsed?.target ?? "";
  const selectedModel = modelForTarget(models, ompSelectorModel(selector, modelSlugs));
  const mode = !parsed ? "inherit" : reference ? "role" : selectedModel ? "model" : "custom";
  const level = parsed?.thinkingLevel ?? "";
  const resolved = reference ? resolveOmpRoleModel(reference, roleSelectors, modelSlugs) : parsed;
  const resolvedModel = modelForTarget(models, resolved?.target);
  const levels = levelsForModel(resolvedModel ?? selectedModel);
  const tracksRoleCycles = onFallbackChange !== undefined;
  const cycleRoles = tracksRoleCycles ? ompRoleReferenceCycles(roleSelectors) : new Set<string>();
  const cyclic = cycleRoles.has(role);
  const unknownRole = Boolean(reference && !roleNames.includes(reference));
  const unavailable = Boolean(
    selectedTarget && !reference && !selectedModel && (managed || models.length > 0),
  );
  const resolvedUnavailable = Boolean(
    reference && resolved?.target && !resolvedModel && (managed || models.length > 0),
  );
  const unsupported = Boolean(level && resolvedModel && !levels.includes(level));
  const eligibleRoles = roleNames.filter(
    (candidate) =>
      (!tracksRoleCycles || candidate !== role) &&
      !createsOmpRoleCycle(roleSelectors, tracksRoleCycles ? role : "", candidate),
  );
  const customized = Boolean(configured || selector || fallbacks !== undefined);
  const modelName = (model: OmpRoleModel) => {
    const name = model.recommendationName ?? model.name;
    return model.serviceName
      ? t("{model} ({service})", { model: name, service: model.serviceName })
      : name;
  };
  const statusLabel = status
    ? {
        custom: t("Customized"),
        automatic: t("Automatic"),
        follow: t("Following"),
        inherit: t("Let Oh My Pi decide"),
      }[status]
    : undefined;
  const triggerLabel = !parsed
    ? (automaticLabel ??
      (inheritedModel
        ? t("Inherit ({model})", { model: inheritedModel })
        : t("Let Oh My Pi decide")))
    : reference
      ? t("Follow {role}", { role: roleLabel?.(reference) ?? reference })
      : selectedModel
        ? modelName(selectedModel)
        : selectedTarget;
  const chooseModel = (slug: string) => {
    const nextLevels = levelsForModel(modelForTarget(models, slug));
    onSelectorChange(formatOmpSelector(slug, nextLevels.includes(level) ? level : "", modelSlugs));
  };
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      data-omp-role={role}
      className="grid min-w-0 gap-2 border-b border-border/50 py-3 last:border-b-0 @min-[36rem]:grid-cols-[minmax(0,1fr)_auto] @min-[36rem]:items-center @min-[36rem]:gap-4"
    >
      <div className="grid min-w-0 gap-0.5">
        <div className="flex min-w-0 items-start gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            <span
              id={titleId}
              className="text-sm font-medium text-foreground [overflow-wrap:anywhere]"
            >
              {title}
            </span>
            {status && statusLabel ? (
              <span
                data-omp-status={status}
                className={`rounded-full border px-1.5 py-0.5 text-[11px] leading-4 font-medium ${STATUS_CLASS_NAMES[status]}`}
              >
                {statusLabel}
              </span>
            ) : null}
            {unsaved ? (
              <span
                data-omp-unsaved
                className="rounded-full border border-warning/25 bg-warning-surface/60 px-1.5 py-0.5 text-[11px] leading-4 font-medium text-warning-foreground"
              >
                {t("Unsaved")}
              </span>
            ) : null}
          </div>
          {customized && !readOnly ? (
            <Button
              size="sm-touch"
              variant="ghost-muted"
              aria-label={t("Reset to let Oh My Pi decide")}
              onClick={onReset}
            >
              <Undo2Icon aria-hidden />
              <span>{t("Reset")}</span>
            </Button>
          ) : null}
        </div>
        {description ? <span className="text-xs text-muted-foreground">{description}</span> : null}
        <span className="font-mono text-[11px] text-muted-foreground/80 [overflow-wrap:anywhere]">
          {role}
        </span>
        {fallbacks !== undefined ? (
          <span className="text-xs text-muted-foreground">
            {fallbacks.length === 0
              ? t("No fallback")
              : t("Fallback models: {count}", { count: fallbacks.length })}
          </span>
        ) : null}
        {cyclic ? (
          <span role="alert" className="text-xs text-destructive">
            {t("Role references form a cycle. Choose a different role or model.")}
          </span>
        ) : null}
        {unknownRole ? (
          <span className="text-xs text-warning [overflow-wrap:anywhere]">
            {t("Role not found in this configuration: {role}", { role: reference ?? "" })}
          </span>
        ) : null}
        {unavailable || resolvedUnavailable ? (
          <span className="text-xs text-warning [overflow-wrap:anywhere]">
            {t("Model not in the current list: {model}", {
              model: resolvedUnavailable ? (resolved?.target ?? "") : selectedTarget,
            })}
          </span>
        ) : null}
        {unsupported ? (
          <span className="text-xs text-warning">
            {t("This model does not list that thinking strength.")}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-1 @min-[36rem]:justify-end">
        <Popover>
          <span className="flex min-w-0 flex-1 @min-[36rem]:w-72 @min-[36rem]:flex-none">
            <PopoverTrigger
              render={
                <Button
                  size={!parsed && automaticLabel ? "touch" : "sm-touch"}
                  variant="ghost"
                  fill
                  align="between"
                  aria-label={t("Model for {role}: {model}", { role, model: triggerLabel })}
                  data-omp-routing-value={parsed ? "custom" : "automatic"}
                >
                  <span
                    className={
                      !parsed && automaticLabel
                        ? "min-w-0 flex-1 whitespace-normal text-left [overflow-wrap:anywhere]"
                        : "min-w-0 truncate"
                    }
                  >
                    {triggerLabel}
                  </span>
                  <ChevronDownIcon className="shrink-0" aria-hidden />
                </Button>
              }
            />
          </span>
          <PopoverPopup align="end" width="lg" aria-label={title}>
            <fieldset className="grid min-w-0 gap-3" disabled={readOnly}>
              <legend className="grid min-w-0 gap-0.5 pb-1">
                <span className="text-sm font-semibold text-foreground">{title}</span>
                <span className="font-mono text-xs text-muted-foreground">{role}</span>
              </legend>
              <div className="grid min-w-0 gap-1.5">
                <label htmlFor={`${id}-mode`} className="text-xs text-muted-foreground">
                  {t("Model mode")}
                </label>
                <select
                  id={`${id}-mode`}
                  aria-label={t("Model mode for {role}", { role })}
                  className={OMP_SELECT_CLASS_NAME}
                  value={mode}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (next === "inherit") onSelectorChange("");
                    else if (next === "role") {
                      if (eligibleRoles[0])
                        onSelectorChange(
                          formatOmpSelector(`@${eligibleRoles[0]}`, level, modelSlugs),
                        );
                    } else if (next === "model") {
                      if (models[0]) chooseModel(models[0].slug);
                    } else
                      onSelectorChange(
                        formatOmpSelector(selectedModel?.slug ?? "", level, modelSlugs),
                      );
                  }}
                >
                  <option value="inherit">{automaticLabel ?? t("Inherit / automatic")}</option>
                  <option value="model">{t("Specific model")}</option>
                  <option value="role">{t("Follow another role")}</option>
                  <option value="custom">{t("Custom selector")}</option>
                </select>
              </div>
              {mode === "model" ? (
                <div className="grid min-w-0 gap-1.5">
                  <label htmlFor={`${id}-model`} className="text-xs text-muted-foreground">
                    {t("Model")}
                  </label>
                  <select
                    id={`${id}-model`}
                    aria-label={t("Model for {role}", { role })}
                    className={OMP_SELECT_CLASS_NAME}
                    value={selectedTarget}
                    onChange={(event) => chooseModel(event.target.value)}
                  >
                    {models.map((model) => (
                      <option key={model.slug} value={model.slug}>
                        {modelName(model)}
                      </option>
                    ))}
                  </select>
                </div>
              ) : null}
              {mode === "role" ? (
                <div className="grid min-w-0 gap-1.5">
                  <label htmlFor={`${id}-role`} className="text-xs text-muted-foreground">
                    {t("Role to follow")}
                  </label>
                  <select
                    id={`${id}-role`}
                    aria-label={t("Role for {role} to follow", { role })}
                    className={OMP_SELECT_CLASS_NAME}
                    value={reference ?? ""}
                    aria-invalid={cyclic || unknownRole || undefined}
                    onChange={(event) =>
                      onSelectorChange(
                        formatOmpSelector(`@${event.target.value}`, level, modelSlugs),
                      )
                    }
                  >
                    {unknownRole && reference ? (
                      <option value={reference}>
                        {t("Unknown role: {role}", { role: reference })}
                      </option>
                    ) : null}
                    {roleNames
                      .filter((candidate) => !tracksRoleCycles || candidate !== role)
                      .map((candidate) => (
                        <option
                          key={candidate}
                          value={candidate}
                          disabled={
                            tracksRoleCycles && createsOmpRoleCycle(roleSelectors, role, candidate)
                          }
                        >
                          @{candidate}
                          {tracksRoleCycles && createsOmpRoleCycle(roleSelectors, role, candidate)
                            ? ` · ${t("would create a cycle")}`
                            : ""}
                        </option>
                      ))}
                  </select>
                </div>
              ) : null}
              {mode === "custom" ? (
                <div className="grid min-w-0 gap-1.5">
                  <label htmlFor={`${id}-custom`} className="text-xs text-muted-foreground">
                    {t("Custom selector")}
                  </label>
                  <Input
                    id={`${id}-custom`}
                    size="lg"
                    value={selectedTarget}
                    aria-label={t("Custom selector for {role}", { role })}
                    aria-invalid={cyclic || undefined}
                    placeholder="provider/model or @role"
                    onChange={(event) =>
                      onSelectorChange(formatOmpSelector(event.target.value, level, modelSlugs))
                    }
                  />
                  <p className="text-xs text-muted-foreground">
                    {t("Use provider/model or @role. Thinking strength is selected below.")}
                  </p>
                </div>
              ) : null}
              <div className="grid min-w-0 gap-1.5">
                <label htmlFor={`${id}-thinking`} className="text-xs text-muted-foreground">
                  {t("Thinking strength")}
                </label>
                <select
                  id={`${id}-thinking`}
                  aria-label={t("{role} thinking strength", { role })}
                  className={OMP_SELECT_CLASS_NAME}
                  value={level}
                  disabled={!parsed || (levels.length === 0 && !level)}
                  onChange={(event) =>
                    onSelectorChange(withOmpThinkingLevel(selector, event.target.value, modelSlugs))
                  }
                >
                  <option value="">{t("Inherit thinking strength")}</option>
                  {unsupported ? (
                    <option value={level} disabled>
                      {t("Unavailable thinking strength: {level}", { level })}
                    </option>
                  ) : null}
                  {levels.map((option) => (
                    <option key={option} value={option}>
                      {option}
                    </option>
                  ))}
                </select>
              </div>
              {onFallbackChange ? (
                <OmpFallbackEditor
                  id={`${id}-fallback`}
                  role={role}
                  value={fallbacks}
                  primarySelector={selector}
                  models={models}
                  readOnly={readOnly}
                  onChange={onFallbackChange}
                />
              ) : null}
            </fieldset>
          </PopoverPopup>
        </Popover>
      </div>
    </div>
  );
}
