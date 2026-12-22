import {
  OMO_REASONING_LEVELS,
  type OmoReasoningLevel,
  type OmoModelRoutingRow,
} from "@t3tools/contracts";
import {
  omoFallbackModelSlug,
  omoFallbackReasoning,
  normalizeOmoFallbackEntry,
  type OmoRoleFallbackEntry,
} from "@t3tools/provider-omo/settings";
import type { OmoRoleInfo } from "@t3tools/shared/omoRoles";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

export type OmoRoleModel = {
  readonly slug: string;
  readonly name: string;
  readonly modelId?: string;
  readonly reasoningLevels?: ReadonlyArray<OmoReasoningLevel>;
};

export type OmoAutomaticModel = {
  readonly slug: string | undefined;
  readonly name: string | undefined;
  readonly reasoning: string;
};

export type OmoLegacyRole = {
  readonly name: string;
  readonly summary: string;
  readonly error: string | undefined;
};

const selectClassName =
  "min-h-11 w-full min-w-0 max-w-full truncate rounded-md border border-input bg-background px-2";

export function OmoRoleRow({
  id,
  role,
  info,
  routing,
  slug,
  fallbacks,
  onFallbackChange,
  level,
  levels,
  models,
  managed,
  readOnly,
  automatic,
  onModelChange,
  onReasoningChange,
  onReset,
}: {
  readonly id: string;
  readonly role: string;
  readonly info: OmoRoleInfo | undefined;
  readonly routing: OmoModelRoutingRow | undefined;
  readonly slug: string;
  readonly fallbacks: ReadonlyArray<OmoRoleFallbackEntry>;
  readonly onFallbackChange: (selected: ReadonlyArray<OmoRoleFallbackEntry>) => void;
  readonly level: string;
  readonly levels: ReadonlyArray<OmoReasoningLevel>;
  readonly models: readonly OmoRoleModel[];
  readonly managed: boolean;
  readonly readOnly: boolean;
  readonly automatic: OmoAutomaticModel;
  readonly onModelChange: (selected: string) => void;
  readonly onReasoningChange: (selected: string) => void;
  readonly onReset: () => void;
}) {
  const { t } = useTranslation();
  const [customFallback, setCustomFallback] = useState("");
  const unavailable = managed && Boolean(slug) && !models.some((model) => model.slug === slug);
  const unsupported = Boolean(level) && !levels.some((candidate) => candidate === level);
  const fallbackSlugs = fallbacks.map(omoFallbackModelSlug);
  const fallbackReasoningLevels = (fallbackSlug: string): ReadonlyArray<OmoReasoningLevel> =>
    managed
      ? (models.find((model) => model.slug === fallbackSlug)?.reasoningLevels ?? [])
      : OMO_REASONING_LEVELS;
  const invalidFallbacks = fallbacks.filter((entry) => {
    const fallbackSlug = omoFallbackModelSlug(entry);
    const fallbackLevel = omoFallbackReasoning(entry);
    return (
      (managed && !models.some((model) => model.slug === fallbackSlug)) ||
      Boolean(
        fallbackLevel &&
        !fallbackReasoningLevels(fallbackSlug).some((candidate) => candidate === fallbackLevel),
      )
    );
  }).length;
  const effectiveSlug = slug || automatic.slug;
  const effectiveModel = models.find((model) => model.slug === effectiveSlug);
  const effectiveName = slug ? (effectiveModel?.name ?? slug) : automatic.name;
  const effectiveLevel = level || (slug ? "" : automatic.reasoning);
  const customized = Boolean(slug || level || fallbacks.length > 0);
  const triggerLabel = slug
    ? effectiveName
    : effectiveName
      ? t("{model} (Auto)", { model: effectiveName })
      : t("Automatic");
  const readout = [role, effectiveModel?.modelId ?? effectiveSlug ?? effectiveName, effectiveLevel]
    .filter(Boolean)
    .join(" · ");
  const routingNote =
    routing === undefined
      ? undefined
      : routing.effective === null
        ? t("OMO has not resolved a model for this role yet.")
        : routing.effective !== effectiveSlug
          ? t("OMO currently uses {model}", {
              model: [
                models.find((model) => model.slug === routing.effective)?.modelId ??
                  routing.effective,
                routing.variant,
              ]
                .filter(Boolean)
                .join(" · "),
            })
          : undefined;
  const titleId = `${id}-title`;
  return (
    <div
      role="group"
      aria-labelledby={titleId}
      data-omo-role={role}
      className="grid min-w-0 gap-2 py-3 @min-[36rem]:grid-cols-[minmax(0,1fr)_auto] @min-[36rem]:items-center @min-[36rem]:gap-4"
    >
      <div className="grid min-w-0 gap-0.5">
        <span id={titleId} className="text-sm font-medium text-foreground [overflow-wrap:anywhere]">
          {info ? t(info.title) : role}
        </span>
        {info ? <span className="text-xs text-muted-foreground">{t(info.summary)}</span> : null}
        <span className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {readout}
        </span>
        {fallbacks.length > 0 ? (
          <span className="text-xs text-muted-foreground">
            {t("Fallback models: {count}", { count: fallbacks.length })}
          </span>
        ) : null}
        {routingNote ? (
          <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {routingNote}
          </span>
        ) : null}
        {unavailable ? (
          <span className="text-xs text-destructive [overflow-wrap:anywhere]">
            {t("Unavailable model: {model}", { model: slug })}
          </span>
        ) : null}
        {unsupported ? (
          <span className="text-xs text-destructive [overflow-wrap:anywhere]">
            {t("This thinking strength is not supported by the selected model.")}
          </span>
        ) : null}
        {invalidFallbacks > 0 ? (
          <span className="text-xs text-destructive">{t("Fallback models need attention")}</span>
        ) : null}
      </div>
      <div className="flex min-w-0 items-center gap-1 @min-[36rem]:justify-end">
        {customized && !readOnly ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label={t("Use Automatic for {role}", { role })}
            onClick={onReset}
          >
            {t("Automatic")}
          </Button>
        ) : null}
        <Popover>
          <span className="flex min-w-0 flex-1 @min-[36rem]:w-64 @min-[36rem]:flex-none">
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  fill
                  align="between"
                  aria-label={t("Model for {role}: {model}", { role, model: triggerLabel ?? "" })}
                  data-omo-routing-value={customized ? "custom" : "automatic"}
                >
                  <span className="min-w-0 truncate">{triggerLabel}</span>
                  <ChevronDownIcon aria-hidden />
                </Button>
              }
            />
          </span>
          <PopoverPopup align="end" width="lg" aria-label={info ? t(info.title) : role}>
            <fieldset className="grid min-w-0 gap-3" disabled={readOnly}>
              <legend className="grid min-w-0 gap-0.5 pb-1">
                <span className="text-sm font-semibold text-foreground">
                  {info ? t(info.title) : role}
                </span>
                <span className="font-mono text-xs text-muted-foreground">{role}</span>
              </legend>
              <div className="grid min-w-0 gap-1.5">
                <label htmlFor={id} className="text-xs text-muted-foreground">
                  {t("Model")}
                </label>
                {managed ? (
                  <select
                    id={id}
                    aria-label={role}
                    className={selectClassName}
                    aria-invalid={unavailable || undefined}
                    value={slug}
                    onChange={(event) => onModelChange(event.target.value)}
                  >
                    <option value="">
                      {automatic.name
                        ? t("Automatic ({model})", { model: automatic.name })
                        : t("Automatic")}
                    </option>
                    {unavailable ? (
                      <option value={slug} disabled>
                        {t("Unavailable model: {model}", { model: slug })}
                      </option>
                    ) : null}
                    {models.map((model) => (
                      <option key={model.slug} value={model.slug}>
                        {model.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <label htmlFor={id} className="flex min-h-11 min-w-0 items-center">
                    <Input
                      size="lg"
                      id={id}
                      aria-label={role}
                      value={slug}
                      placeholder={
                        automatic.name
                          ? t("Automatic ({model})", { model: automatic.name })
                          : t("Automatic")
                      }
                      onChange={(event) => onModelChange(event.target.value)}
                    />
                  </label>
                )}
              </div>
              <div className="grid min-w-0 gap-1.5">
                <label htmlFor={`${id}-reasoning`} className="text-xs text-muted-foreground">
                  {t("Thinking strength")}
                </label>
                <select
                  id={`${id}-reasoning`}
                  aria-label={t("{role} thinking strength", { role })}
                  className={selectClassName}
                  aria-invalid={unsupported || undefined}
                  value={level}
                  disabled={levels.length === 0 && !level}
                  onChange={(event) => onReasoningChange(event.target.value)}
                >
                  <option value="">
                    {!slug && automatic.reasoning
                      ? t("Automatic ({level})", { level: automatic.reasoning })
                      : t("Default thinking strength")}
                  </option>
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
              <div className="grid min-w-0 gap-1.5">
                <span className="text-xs text-muted-foreground">{t("Fallback models")}</span>
                {fallbacks.length > 0 ? (
                  <ul className="grid min-w-0 gap-1.5">
                    {fallbacks.map((fallbackEntry) => {
                      const fallbackSlug = omoFallbackModelSlug(fallbackEntry);
                      const fallbackLevel = omoFallbackReasoning(fallbackEntry) ?? "";
                      const fallbackName =
                        models.find((model) => model.slug === fallbackSlug)?.name ?? fallbackSlug;
                      const entryLevels = fallbackReasoningLevels(fallbackSlug);
                      const fallbackUnavailable =
                        managed && !models.some((model) => model.slug === fallbackSlug);
                      const fallbackUnsupported =
                        Boolean(fallbackLevel) &&
                        !entryLevels.some((candidate) => candidate === fallbackLevel);
                      return (
                        <li
                          key={fallbackSlug}
                          className="grid min-w-0 gap-1.5 rounded-md border border-border/60 p-2"
                        >
                          <span
                            className={`min-w-0 truncate text-xs font-medium ${fallbackUnavailable ? "text-destructive" : "text-foreground"}`}
                          >
                            {fallbackUnavailable
                              ? t("Unavailable model: {model}", { model: fallbackSlug })
                              : fallbackName}
                          </span>
                          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                            <select
                              aria-label={t("{role} fallback {model} thinking strength", {
                                role,
                                model: fallbackName,
                              })}
                              className={selectClassName}
                              aria-invalid={fallbackUnsupported || undefined}
                              value={fallbackLevel}
                              disabled={entryLevels.length === 0 && !fallbackLevel}
                              onChange={(event) => {
                                const selectedLevel = event.target.value as OmoReasoningLevel | "";
                                onFallbackChange(
                                  fallbacks.map((item) =>
                                    omoFallbackModelSlug(item) === fallbackSlug
                                      ? normalizeOmoFallbackEntry(fallbackSlug, selectedLevel)
                                      : item,
                                  ),
                                );
                              }}
                            >
                              <option value="">{t("Default thinking strength")}</option>
                              {fallbackUnsupported ? (
                                <option value={fallbackLevel} disabled>
                                  {t("Unavailable thinking strength: {level}", {
                                    level: fallbackLevel,
                                  })}
                                </option>
                              ) : null}
                              {entryLevels.map((option) => (
                                <option key={option} value={option}>
                                  {option}
                                </option>
                              ))}
                            </select>
                            {!readOnly ? (
                              <Button
                                type="button"
                                size="xl"
                                variant="ghost"
                                aria-label={t("Remove fallback model {model}", {
                                  model: fallbackSlug,
                                })}
                                onClick={() =>
                                  onFallbackChange(
                                    fallbacks.filter(
                                      (item) => omoFallbackModelSlug(item) !== fallbackSlug,
                                    ),
                                  )
                                }
                              >
                                {t("Remove")}
                              </Button>
                            ) : null}
                          </div>
                          {fallbackUnsupported ? (
                            <span className="text-xs text-destructive [overflow-wrap:anywhere]">
                              {t("This thinking strength is not supported by the selected model.")}
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">{t("No fallback models")}</p>
                )}
                {!readOnly && fallbacks.length < 4 ? (
                  managed ? (
                    <select
                      aria-label={t("Add fallback model")}
                      className={selectClassName}
                      value=""
                      onChange={(event) => {
                        if (event.target.value)
                          onFallbackChange([...fallbacks, event.target.value]);
                      }}
                    >
                      <option value="">{t("Add fallback model")}</option>
                      {models
                        .filter(
                          (model) => model.slug !== slug && !fallbackSlugs.includes(model.slug),
                        )
                        .map((model) => (
                          <option key={model.slug} value={model.slug}>
                            {model.name}
                          </option>
                        ))}
                    </select>
                  ) : (
                    <div className="flex min-w-0 gap-2">
                      <label className="flex min-h-11 min-w-0 flex-1 items-center">
                        <Input
                          size="lg"
                          aria-label={t("Add fallback model")}
                          value={customFallback}
                          placeholder={t("provider/model")}
                          onChange={(event) => setCustomFallback(event.target.value)}
                        />
                      </label>
                      <Button
                        type="button"
                        size="xl"
                        variant="outline"
                        disabled={
                          !customFallback.trim() ||
                          customFallback.trim() === slug ||
                          fallbackSlugs.includes(customFallback.trim())
                        }
                        onClick={() => {
                          const trimmed = customFallback.trim();
                          if (!trimmed) return;
                          onFallbackChange([...fallbacks, trimmed]);
                          setCustomFallback("");
                        }}
                      >
                        {t("Add")}
                      </Button>
                    </div>
                  )
                ) : null}
              </div>
            </fieldset>
          </PopoverPopup>
        </Popover>
      </div>
    </div>
  );
}

export function OmoLegacyRoles({
  roles,
  readOnly,
  onRemove,
}: {
  readonly roles: readonly OmoLegacyRole[];
  readonly readOnly: boolean;
  readonly onRemove: (name: string) => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <div role="group" aria-labelledby={headingId} className="min-w-0 space-y-2 pt-3">
      <p id={headingId} className="text-sm font-medium text-muted-foreground">
        {t("Not used by OMO Native")}
      </p>
      <p className="text-xs text-muted-foreground">
        {t(
          "OMO Native has no agents with these names, so these settings have no effect. Remove them when you no longer need them.",
        )}
      </p>
      <ul className="grid min-w-0 gap-2">
        {roles.map((role) => (
          <li
            key={role.name}
            className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1 text-sm"
          >
            <div className="grid min-w-0 flex-1 gap-0.5">
              <span className="font-mono text-muted-foreground [overflow-wrap:anywhere]">
                {role.name}
              </span>
              <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {role.summary}
              </span>
              {role.error ? (
                <span className="text-xs text-destructive [overflow-wrap:anywhere]">
                  {role.error}
                </span>
              ) : null}
            </div>
            {!readOnly ? (
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label={t("Remove {name}", { name: role.name })}
                onClick={() => onRemove(role.name)}
              >
                {t("Remove")}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
