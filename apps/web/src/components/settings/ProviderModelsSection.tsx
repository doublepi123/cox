import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { translateCurrent, useTranslation } from "../../i18n";
import { ArrowDownIcon, ArrowUpIcon, MoreVertical, PlusIcon, StarIcon } from "lucide-react";
import { memo, useEffect, useId, useRef, useState } from "react";
import {
  ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { REASONING_SELECT_DESCRIPTOR_IDS } from "@t3tools/client-runtime/model-traits";
import { supportsCustomModels } from "@t3tools/client-runtime/custom-model-editor";
import {
  bulkHideModels,
  foldProviderModels,
  type ListedModel,
  listProviderModels,
  moveProviderModel,
} from "@t3tools/client-runtime/provider-models";
import { type CustomModelDefinition, normalizeCustomModelSlug } from "@t3tools/shared/model";

import { useStableCallback } from "../../hooks/useStableCallback";
import { cn } from "../../lib/utils";
import { ensureLocalApi } from "../../localApi";
import { MAX_CUSTOM_MODEL_LENGTH } from "../../modelSelection";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";

import { CustomModelEditor } from "./CustomModelEditor";
import { SettingsSection } from "./settingsLayout";

const CUSTOM_MODEL_PLACEHOLDER_BY_KIND: Partial<Record<ProviderDriverKind, string>> = {
  [ProviderDriverKind.make("codex")]: "gpt-6.7-codex-ultra-preview",
  [ProviderDriverKind.make("claudeAgent")]: "claude-sonnet-5",
  [ProviderDriverKind.make("cursor")]: "claude-sonnet-4-6",
  [ProviderDriverKind.make("cursorCli")]: "claude-opus-5-5",
  [ProviderDriverKind.make("dsh")]: "deepseek-official/deepseek-v4-pro",
  [ProviderDriverKind.make("opencode")]: "openai/gpt-5",
  [ProviderDriverKind.make("pi")]: "anthropic/claude-sonnet-5",
  [ProviderDriverKind.make("omo")]: "anthropic/claude-sonnet-5",
  [ProviderDriverKind.make("omp")]: "anthropic/claude-sonnet-5",
};

const UNDO_TOAST_MS = 10_000;

const PROVIDER_ALIAS_SLUGS = new Set(["default", "auto"]);

type Translate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

function customModelSlugProblem(
  input: string,
  models: ReadonlyArray<Pick<ServerProviderModel, "slug" | "isCustom">>,
  customModels: ReadonlyArray<CustomModelDefinition>,
  t: Translate,
): string | null {
  const slug = normalizeCustomModelSlug(input);
  if (!slug) return t("Enter a model ID.");
  if (models.some((model) => !model.isCustom && model.slug === slug)) {
    return t("That model is already built in.");
  }
  if (slug.length > MAX_CUSTOM_MODEL_LENGTH) {
    return t("Model IDs must be {max} characters or fewer.", { max: MAX_CUSTOM_MODEL_LENGTH });
  }
  return customModels.some((entry) => entry.slug === slug)
    ? t("That custom model is already saved.")
    : null;
}

function hasReasoningControl(model: ServerProviderModel): boolean {
  return (model.capabilities?.optionDescriptors ?? []).some((descriptor) =>
    REASONING_SELECT_DESCRIPTOR_IDS.has(descriptor.id),
  );
}

// Reasoning is the norm, so only its absence is labeled, and only when other models have it.
// Custom and null capabilities are fallbacks or user-written, not discovered, so they prove nothing.
// Alias slugs ("default", Cursor's "auto") defer to the provider's own model choice, so reasoning is unknown.
function describeModelCapabilities(
  model: ServerProviderModel,
  flagMissingReasoning: boolean,
): string[] {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  const labels: string[] = [];
  const hasFastMode = descriptors.some(
    (descriptor) =>
      descriptor.id === "fastMode" ||
      (descriptor.id === "serviceTier" &&
        descriptor.type === "select" &&
        descriptor.options.some((option) => option.id === "fast" || option.label === "Fast")),
  );
  if (hasFastMode) labels.push(translateCurrent("Fast mode"));
  if (
    flagMissingReasoning &&
    !model.isCustom &&
    model.capabilities &&
    !PROVIDER_ALIAS_SLUGS.has(model.slug) &&
    !hasReasoningControl(model)
  ) {
    labels.push(translateCurrent("No reasoning"));
  }
  return labels;
}

interface ProviderModelsSectionProps {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind | null;
  readonly models: ReadonlyArray<ServerProviderModel>;
  readonly customModels: ReadonlyArray<CustomModelDefinition>;
  readonly canManageCustomModels: boolean;
  readonly canWritePreferences?: boolean;
  readonly hiddenModels: ReadonlyArray<string>;
  readonly favoriteModels: ReadonlyArray<string>;
  readonly modelOrder: ReadonlyArray<string>;
  /** Resolves true once the custom models are saved. */
  readonly onChange: (next: ReadonlyArray<CustomModelDefinition>) => Promise<boolean>;
  /** May resolve false when the change was not saved, so no success is announced. */
  readonly onHiddenModelsChange: (
    next: ReadonlyArray<string>,
    affectedModels: ReadonlyArray<string>,
  ) => void | Promise<boolean>;
  readonly onFavoriteModelsChange: (next: ReadonlyArray<string>) => void;
  readonly onToggleFavorite: (model: string) => void;
  readonly onModelOrderChange: (next: ReadonlyArray<string>) => void;
}

export function ProviderModelsSection({
  instanceId,
  driverKind,
  models,
  customModels,
  canManageCustomModels,
  canWritePreferences = true,
  hiddenModels,
  favoriteModels,
  modelOrder,
  onChange,
  onHiddenModelsChange,
  onFavoriteModelsChange,
  onToggleFavorite,
  onModelOrderChange,
}: ProviderModelsSectionProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const addAttemptRef = useRef(0);
  const [filter, setFilter] = useState("");
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  const inputId = useId();
  const [editingSlug, setEditingSlug] = useState<string | null>(null);
  const editAttemptRef = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  const scrollToSlugRef = useRef<string | null>(null);
  const addFormRef = useRef<HTMLDivElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const [showAll, setShowAll] = useState(false);
  // A row that was just moved or unstarred stays on screen even if it lands below the fold.
  const [keptSlugs, setKeptSlugs] = useState<ReadonlySet<string>>(() => new Set());
  // A row toggled on its own keeps its placement until a bulk toggle or remount regroups the list.
  const [heldPlacements, setHeldPlacements] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const listing = listProviderModels(
    { models, hiddenModels, favoriteModels, modelOrder },
    heldPlacements,
    filter,
  );
  const {
    rows,
    shown,
    favoriteCount,
    hiddenCount,
    flagMissingReasoning,
    filterable: showFilter,
    filtering: isFiltering,
  } = listing;
  const bulk = bulkHideModels(listing);
  const folded = foldProviderModels(shown, keptSlugs);
  const canFold = folded.length < shown.length;
  const visibleRows = showAll ? shown : folded;
  const positions = new Map(rows.map((row, index) => [row, index]));

  // An added model lands in a later commit, so each commit looks for the pending row.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls the pending model's DOM row into view once a later commit renders it
  useEffect(() => {
    const slug = scrollToSlugRef.current;
    if (slug === null) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-model-slug="${CSS.escape(slug)}"]`,
    );
    if (!row) return;
    scrollToSlugRef.current = null;
    row.scrollIntoView({ block: "nearest" });
  });

  // Not from the listing: the editor's option-array cache needs it derived after the effect.
  const builtInModels = models.filter((model) => !model.isCustom);
  const canAddModels = canManageCustomModels && supportsCustomModels(driverKind);

  const keepOnScreen = (slug: string) =>
    setKeptSlugs((current) => (current.has(slug) ? current : new Set(current).add(slug)));

  const closeAdd = () => {
    if (addFormRef.current?.contains(document.activeElement)) {
      addButtonRef.current?.focus({ preventScroll: true });
    }
    setInput("");
    setError(null);
    setIsAdding(false);
  };

  const handleAdd = async () => {
    if (!canAddModels || isSaving) return;
    const normalized = input.trim();
    const problem = customModelSlugProblem(normalized, models, customModels, t);
    if (problem !== null) {
      setError(problem);
      return;
    }

    addAttemptRef.current += 1;
    const attempt = addAttemptRef.current;
    setIsSaving(true);
    const saved = await onChange([
      ...customModels,
      { slug: normalized, name: normalized, capabilities: null },
    ]);
    setIsSaving(false);
    // Cancel bumps the attempt, so a late save cannot close the draft opened after it.
    if (!saved || attempt !== addAttemptRef.current) return;
    scrollToSlugRef.current = normalized;
    setFilter("");
    closeAdd();
  };

  const cancelAdd = () => {
    addAttemptRef.current += 1;
    closeAdd();
  };

  // Stable because both run after an await and must act on the lists as they are by then.
  const forgetModel = useStableCallback((slug: string) => {
    if (!canWritePreferences) return;
    if (modelOrder.includes(slug)) {
      onModelOrderChange(modelOrder.filter((model) => model !== slug));
    }
    if (favoriteModels.includes(slug)) {
      onFavoriteModelsChange(favoriteModels.filter((model) => model !== slug));
    }
  });
  const removeModel = useStableCallback(async (slug: string) => {
    if (!canManageCustomModels) return;
    if (editingSlug === slug) {
      editAttemptRef.current += 1;
      setEditingSlug(null);
    }
    if (await onChange(customModels.filter((entry) => entry.slug !== slug))) forgetModel(slug);
  });

  const handleRemove = async (slug: string) => {
    const name = customModels.find((entry) => entry.slug === slug)?.name ?? slug;
    const question = t("Remove {name}?", { name });
    const consequence = t("This also removes its options, favorite and place in the list.");
    const confirmed = await ensureLocalApi().dialogs.confirm(`${question}\n${consequence}`, {
      variant: "destructive",
    });
    if (confirmed) await removeModel(slug);
  };

  const handleBulk = async () => {
    const { hidden, slugs } = bulk;
    const changed = new Set(slugs);
    const count = slugs.length;
    setHeldPlacements(new Map());
    setIsBulkSaving(true);
    const saved = await onHiddenModelsChange(
      hidden ? [...hiddenModels, ...slugs] : hiddenModels.filter((model) => !changed.has(model)),
      slugs,
    );
    setIsBulkSaving(false);
    if (saved === false) return;
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "success",
        title: hidden
          ? t(
              count === 1
                ? "{count} model hidden from the model picker"
                : "{count} models hidden from the model picker",
              { count },
            )
          : t(
              count === 1
                ? "{count} model shown in the model picker"
                : "{count} models shown in the model picker",
              { count },
            ),
        timeout: UNDO_TOAST_MS,
        actionProps: {
          children: t("Undo"),
          onClick: () => {
            toastManager.close(toastId);
            void onHiddenModelsChange(hiddenModels, slugs);
          },
        },
      }),
    );
  };

  const handleSaveEdit = async (next: CustomModelDefinition) => {
    if (!canManageCustomModels) return;
    const attempt = ++editAttemptRef.current;
    const saved = await onChange(
      customModels.some((entry) => entry.slug === next.slug)
        ? customModels.map((entry) => (entry.slug === next.slug ? next : entry))
        : [...customModels, next],
    );
    if (saved && attempt === editAttemptRef.current) setEditingSlug(null);
  };

  const setHidden = (slug: string, hidden: boolean) => {
    const wasHidden = hiddenModels.includes(slug);
    if (!canWritePreferences || hidden === wasHidden) return;
    setHeldPlacements((current) =>
      current.has(slug) ? current : new Map(current).set(slug, wasHidden),
    );
    onHiddenModelsChange(
      hidden ? [...hiddenModels, slug] : hiddenModels.filter((model) => model !== slug),
      [slug],
    );
  };

  const handleToggleFavorite = (slug: string) => {
    if (!canWritePreferences) return;
    keepOnScreen(slug);
    onToggleFavorite(slug);
  };

  const handleMove = (slug: string, direction: -1 | 1) => {
    if (!canWritePreferences) return;
    const next = moveProviderModel(rows, slug, direction === -1 ? "up" : "down");
    if (next === null) return;
    keepOnScreen(slug);
    onModelOrderChange(next);
  };

  const handleToggleEdit = useStableCallback((slug: string) => {
    if (!canManageCustomModels) return;
    editAttemptRef.current += 1;
    setEditingSlug((current) => (current === slug ? null : slug));
  });
  const rowHandlers = {
    onToggleFavorite: useStableCallback(handleToggleFavorite),
    onMove: useStableCallback(handleMove),
    onSetHidden: useStableCallback(setHidden),
    onToggleEdit: handleToggleEdit,
    onRemove: useStableCallback(handleRemove),
  };

  const count = bulk.slugs.length;
  const bulkLabel = isFiltering
    ? bulk.hidden
      ? t(count === 1 ? "Hide {count} match" : "Hide {count} matches", { count })
      : t(count === 1 ? "Show {count} match" : "Show {count} matches", { count })
    : bulk.hidden
      ? t("Hide all")
      : t("Show all");

  const groupLabel = (group: ListedModel["group"] | undefined) =>
    group === "hidden"
      ? t("Hidden from picker")
      : favoriteCount === 0
        ? null
        : group === "favorite"
          ? t("Favorites")
          : t("All");

  const bulkButton =
    canWritePreferences && builtInModels.length > 1 && count > 0 ? (
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={isBulkSaving}
        onClick={() => void handleBulk()}
      >
        {isBulkSaving ? <Spinner aria-hidden /> : null}
        {bulkLabel}
      </Button>
    ) : null;

  const hasMenuColumn =
    canManageCustomModels &&
    (customModels.length > 0 || driverKind === "codex" || driverKind === "claudeAgent");

  const countsLabel = [
    t(models.length === 1 ? "{name} model" : "{name} models", { name: models.length }),
    favoriteCount > 0
      ? t(favoriteCount === 1 ? " · {count} favorite" : " · {count} favorites", {
          count: favoriteCount,
        })
      : "",
    hiddenCount > 0 ? t(" · {count} hidden", { count: hiddenCount }) : "",
  ].join("");

  return (
    <SettingsSection
      title={t("Models")}
      description={
        rows.length === 0
          ? t("No models yet. They appear here once this provider is set up.")
          : !canWritePreferences
            ? t("This connection lacks permission to change settings on the selected environment.")
            : builtInModels.length > 0
              ? t("Turn a model off to hide it from the model picker.")
              : null
      }
      headerAction={
        <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
          {showFilter ? null : bulkButton}
          {canAddModels ? (
            <span className="max-w-full">
              <Button
                ref={addButtonRef}
                type="button"
                size="xs-multiline"
                variant="outline"
                aria-expanded={isAdding}
                onClick={() => {
                  if (isAdding) addFormRef.current?.querySelector("input")?.focus();
                  else setIsAdding(true);
                }}
              >
                <PlusIcon />
                {t("Add custom model")}
              </Button>
            </span>
          ) : null}
        </div>
      }
    >
      <div className="@container/models flex flex-col gap-2 px-3 pb-3 sm:px-4">
        {canAddModels && isAdding ? (
          <div
            ref={addFormRef}
            className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-3"
          >
            <div className="flex flex-col gap-1">
              <label htmlFor={inputId} className="text-xs text-muted-foreground">
                {t("Model ID")}
              </label>
              <div className="@min-[32rem]/models:w-96">
                <Input
                  id={inputId}
                  aria-invalid={error !== null}
                  aria-describedby={error ? errorId : undefined}
                  size="sm"
                  autoFocus
                  readOnly={isSaving}
                  value={input}
                  onChange={(event) => {
                    setInput(event.target.value);
                    if (error) setError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      cancelAdd();
                      return;
                    }
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    void handleAdd();
                  }}
                  placeholder={
                    driverKind ? CUSTOM_MODEL_PLACEHOLDER_BY_KIND[driverKind] : "model-slug"
                  }
                  spellCheck={false}
                />
              </div>
              {error ? (
                <p id={errorId} role="alert" className="text-xs text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={isSaving} onClick={() => void handleAdd()}>
                {isSaving ? <Spinner aria-hidden /> : null}
                {t("Add")}
              </Button>
              <Button size="sm" variant="ghost" onClick={cancelAdd}>
                {t("Cancel")}
              </Button>
            </div>
          </div>
        ) : null}

        {showFilter ? (
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full @min-[28rem]/models:w-56">
              <Input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key !== "Escape" ||
                    event.nativeEvent.isComposing ||
                    event.keyCode === 229
                  )
                    return;
                  if (!filter && !event.repeat) return;
                  event.stopPropagation();
                  setFilter("");
                }}
                placeholder={t("Filter models")}
                size="sm"
                spellCheck={false}
                aria-label={t("Filter models")}
              />
            </div>
            <span className="text-xs text-muted-foreground">{countsLabel}</span>
            {bulkButton ? <div className="ms-auto flex">{bulkButton}</div> : null}
          </div>
        ) : null}

        {isFiltering && shown.length === 0 ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-sm text-muted-foreground">{t("No models match.")}</p>
            <Button size="sm" variant="outline" onClick={() => setFilter("")}>
              {t("Clear filter")}
            </Button>
          </div>
        ) : null}

        <div ref={listRef} className="-mx-2">
          {visibleRows.map((row, index) => {
            const { model, group } = row;
            const position = positions.get(row) ?? -1;
            const label =
              index === 0 || visibleRows[index - 1]?.group !== group ? groupLabel(group) : null;
            const stored = customModels.find((entry) => entry.slug === model.slug);
            const editingEntry =
              canManageCustomModels && editingSlug === model.slug
                ? (stored ?? {
                    slug: model.slug,
                    name: model.name,
                    capabilities: model.capabilities,
                  })
                : undefined;
            const canEditModel =
              canManageCustomModels &&
              (model.isCustom || driverKind === "codex" || driverKind === "claudeAgent");
            return (
              <div key={`${instanceId}:${model.slug}`}>
                {label === null ? null : (
                  <div
                    className={cn(
                      "px-2 pb-1 text-xs text-muted-foreground",
                      index === 0 ? "pt-1" : "pt-4",
                    )}
                  >
                    {label}
                  </div>
                )}
                <ProviderModelRow
                  model={model}
                  isHidden={row.hidden}
                  isFavorite={group === "favorite"}
                  canMoveUp={rows[position - 1]?.group === group}
                  canMoveDown={rows[position + 1]?.group === group}
                  canReorder={canWritePreferences && !isFiltering}
                  hasMenuColumn={hasMenuColumn}
                  flagMissingReasoning={flagMissingReasoning}
                  canWritePreferences={canWritePreferences}
                  canManageCustomModels={canEditModel}
                  {...rowHandlers}
                />
                {editingEntry ? (
                  <CustomModelEditor
                    key={`${instanceId}:${model.slug}:editor`}
                    instanceId={instanceId}
                    driverKind={driverKind}
                    entry={editingEntry}
                    builtInModels={builtInModels}
                    onSave={handleSaveEdit}
                    onCancel={() => {
                      editAttemptRef.current += 1;
                      setEditingSlug(null);
                    }}
                  />
                ) : null}
              </div>
            );
          })}
        </div>

        {canFold ? (
          <div className="w-full">
            <Button
              size="sm"
              variant="outline"
              aria-expanded={showAll}
              onClick={() => setShowAll(!showAll)}
            >
              {showAll
                ? t("Show less")
                : isFiltering
                  ? t("Show all {count} matches", { count: shown.length })
                  : t("Show all {count} models", { count: shown.length })}
            </Button>
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}

/** Whether the ID only repeats the name: "Claude Opus 5.6" and "claude-opus-5-6". */
function slugRepeatsName({ name, slug }: ServerProviderModel) {
  const fold = (text: string) => text.toLowerCase().replaceAll(/[\s._-]+/g, "-");
  return fold(name) === fold(slug);
}

const REVEALED_ON_ROW =
  "opacity-0 group-hover/model:opacity-100 group-has-[:focus-visible]/model:opacity-100 pointer-coarse:opacity-100";

const ProviderModelRow = memo(function ProviderModelRow({
  model,
  isHidden,
  isFavorite,
  canMoveUp,
  canMoveDown,
  canReorder,
  hasMenuColumn,
  flagMissingReasoning,
  canWritePreferences,
  canManageCustomModels,
  onToggleFavorite,
  onMove,
  onSetHidden,
  onToggleEdit,
  onRemove,
}: {
  readonly model: ServerProviderModel;
  readonly isHidden: boolean;
  readonly isFavorite: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly canReorder: boolean;
  /** Another row has a menu, so this one keeps the space and the columns line up. */
  readonly hasMenuColumn: boolean;
  readonly flagMissingReasoning: boolean;
  readonly canWritePreferences: boolean;
  readonly canManageCustomModels: boolean;
  readonly onToggleFavorite: (slug: string) => void;
  readonly onMove: (slug: string, direction: -1 | 1) => void;
  readonly onSetHidden: (slug: string, hidden: boolean) => void;
  readonly onToggleEdit: (slug: string) => void;
  readonly onRemove: (slug: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const capLabels = describeModelCapabilities(model, flagMissingReasoning);
  const pickerTooltip = model.isCustom
    ? t("Custom models are always shown in the picker")
    : isHidden
      ? t("Hidden from picker")
      : t("Shown in picker");

  return (
    <div
      data-model-slug={model.slug}
      className="group/model flex min-h-8 items-center gap-1 rounded-md px-2 py-0.5 transition-colors hover:bg-muted/30 pointer-coarse:min-h-11 @min-[28rem]/models:gap-2"
    >
      <SharedTooltipTrigger
        render={
          <span
            tabIndex={0}
            className="flex min-w-0 flex-1 flex-col rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[28rem]/models:flex-row @min-[28rem]/models:items-baseline @min-[28rem]/models:gap-2"
          />
        }
        label={<span className="select-all">{model.slug}</span>}
        variant="code"
        align="start"
        selectable
      >
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            dir="auto"
            className={cn(
              "text-sm [overflow-wrap:anywhere] @min-[28rem]/models:truncate",
              isHidden ? "text-muted-foreground" : "text-foreground/90",
            )}
          >
            {model.name}
          </span>
          {model.isCustom ? (
            <span className="shrink-0 text-xs text-muted-foreground">{t("custom")}</span>
          ) : null}
        </span>
        {/* A narrow row wraps the slug. A wide one cuts it before the name: the tooltip has it. */}
        {slugRepeatsName(model) ? null : (
          <code className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere] @min-[28rem]/models:shrink-99 @min-[28rem]/models:truncate">
            {model.slug}
          </code>
        )}
        {capLabels.length > 0 ? (
          <span className="hidden shrink-0 text-xs text-muted-foreground @min-[28rem]/models:inline">
            {capLabels.join(" · ")}
          </span>
        ) : null}
      </SharedTooltipTrigger>
      {canReorder ? (
        <span className={cn("flex shrink-0", isHidden ? "invisible" : REVEALED_ON_ROW)}>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={!canMoveUp}
                onClick={() => onMove(model.slug, -1)}
                aria-label={t("Move {name} up", { name: model.name })}
              />
            }
            label={t("Move up")}
          >
            <ArrowUpIcon />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost-muted"
                disabled={!canMoveDown}
                onClick={() => onMove(model.slug, 1)}
                aria-label={t("Move {name} down", { name: model.name })}
              />
            }
            label={t("Move down")}
          >
            <ArrowDownIcon />
          </SharedTooltipTrigger>
        </span>
      ) : null}
      {canManageCustomModels ? (
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    aria-label={t("More actions for {name}", { name: model.name })}
                  />
                }
              />
            }
            label={t("More actions")}
          >
            <MoreVertical />
          </SharedTooltipTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => onToggleEdit(model.slug)}>
              {t("Edit name and options")}
            </MenuItem>
            {model.isCustom ? (
              <MenuItem variant="destructive" onClick={() => void onRemove(model.slug)}>
                {t("Remove")}
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      ) : hasMenuColumn ? (
        <span aria-hidden className="hidden size-8 shrink-0 sm:size-7 @min-[28rem]/models:block" />
      ) : null}
      <span
        className={cn(
          "flex shrink-0",
          !isFavorite && (canWritePreferences ? REVEALED_ON_ROW : "invisible"),
        )}
      >
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              disabled={!canWritePreferences}
              onClick={() => onToggleFavorite(model.slug)}
              aria-label={
                isFavorite
                  ? t("Remove {name} from favorites", { name: model.name })
                  : t("Add {name} to favorites", { name: model.name })
              }
            />
          }
          label={isFavorite ? t("Remove from favorites") : t("Add to favorites")}
        >
          <StarIcon className={cn(isFavorite && "fill-current text-warning")} />
        </SharedTooltipTrigger>
      </span>
      {/* Disabled switches receive no pointer events; wrap the tooltip trigger. */}
      <SharedTooltipTrigger
        render={<span className="flex shrink-0 items-center" />}
        label={pickerTooltip}
      >
        <Switch
          size="sm"
          checked={!isHidden}
          disabled={!canWritePreferences || model.isCustom}
          onCheckedChange={(checked) => onSetHidden(model.slug, !checked)}
          aria-label={t("Show {name} in the model picker", { name: model.name })}
        />
      </SharedTooltipTrigger>
    </div>
  );
});
