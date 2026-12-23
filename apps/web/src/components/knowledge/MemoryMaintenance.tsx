import type {
  EnvironmentId,
  KnowledgeEntry,
  MemoryMaintenanceAction,
  MemoryMaintenanceSettings,
  MemoryMaintenanceState,
  MemorySuggestion,
  ProjectId,
} from "@t3tools/contracts";
import {
  ArchiveIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  CircleAlertIcon,
  Clock3Icon,
  GitMergeIcon,
  ListFilterIcon,
  LoaderCircleIcon,
  PlayIcon,
  ShieldCheckIcon,
  SparklesIcon,
  TriangleAlertIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { useFormattingLocale, useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { MemoryCapture } from "./MemoryCapture";
import { useMemoryMaintenance } from "./useMemoryMaintenance";

type MaintenanceModel = {
  readonly serviceId: string;
  readonly modelId: string;
  readonly label: string;
};

export type MemoryMaintenanceViewProps = {
  readonly state: MemoryMaintenanceState | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly models: readonly MaintenanceModel[];
  readonly send: (action: MemoryMaintenanceAction) => Promise<boolean>;
  readonly refresh: () => void;
  readonly onClose: () => void;
};

const emptySelection: ReadonlySet<number> = new Set();
const suggestionIcons = {
  merge: GitMergeIcon,
  conflict: TriangleAlertIcon,
  distill: ListFilterIcon,
  archive: ArchiveIcon,
};

function modelKey(model: MemoryMaintenanceSettings["model"]): string {
  return model ? JSON.stringify([model.serviceId, model.modelId]) : "";
}

function MemoryText({ title, body }: { readonly title: string; readonly body: string }) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0 select-text rounded-lg border border-border/60 bg-background/80 p-3">
      <p dir="auto" className="text-xs font-medium wrap-anywhere text-foreground">
        {title}
      </p>
      <div className="mt-1.5 max-h-44 overflow-y-auto overscroll-contain">
        <p
          dir="auto"
          className="text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-muted-foreground"
        >
          {body || t("No memory body")}
        </p>
      </div>
    </div>
  );
}

function SuggestionCard({
  suggestion,
  index,
  originals,
  selected,
  disabled,
  onSelected,
}: {
  readonly suggestion: MemorySuggestion;
  readonly index: number;
  readonly originals: readonly KnowledgeEntry[];
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onSelected: (selected: boolean) => void;
}) {
  const { t } = useTranslation();
  const [reviewOpen, setReviewOpen] = useState(index === 0);
  const Icon = suggestionIcons[suggestion.kind];
  const labels = {
    merge: t("Merge"),
    conflict: t("Conflict"),
    distill: t("Distill"),
    archive: t("Archive"),
  };
  const available = originals.length === suggestion.ids.length;
  return (
    <li
      className={cn(
        "min-w-0 rounded-xl border bg-card/60 shadow-xs/5 transition-colors",
        selected ? "border-primary/40 bg-primary/[0.035]" : "border-border/70",
        !available && "opacity-75",
      )}
    >
      <div className="flex items-start gap-2.5 p-3 pb-2">
        <div className="mt-0.5 shrink-0">
          <Checkbox
            aria-label={t("Select suggestion: {title}", { title: suggestion.title })}
            checked={selected}
            disabled={disabled || !available}
            onCheckedChange={(checked) => onSelected(checked === true)}
          />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={suggestion.kind === "conflict" ? "warning" : "secondary"} size="sm">
              <Icon aria-hidden />
              {labels[suggestion.kind]}
            </Badge>
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {t("{count} source memories", { count: originals.length })}
            </span>
          </div>
          <h4 dir="auto" className="mt-2 text-sm font-medium wrap-anywhere">
            {suggestion.title}
          </h4>
          <p
            dir="auto"
            className="mt-1 text-xs leading-relaxed wrap-anywhere text-muted-foreground"
          >
            {suggestion.reason}
          </p>
        </div>
      </div>
      {available ? (
        <details
          className="group/details mx-3 border-t border-border/60"
          open={reviewOpen}
          onToggle={(event) => setReviewOpen(event.currentTarget.open)}
        >
          <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-sm text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon
              aria-hidden
              className="size-3.5 transition-transform group-open/details:rotate-90 motion-reduce:transition-none"
            />
            {t("Review before and after")}
          </summary>
          <div className="grid min-w-0 gap-2 pb-3 @lg/maintenance:grid-cols-2 @lg/maintenance:items-start">
            <section className="min-w-0 space-y-1.5" aria-label={t("Before")}>
              <h5 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                {t("Before")}
              </h5>
              <div className="space-y-1.5">
                {originals.map((entry) => (
                  <MemoryText key={entry.id} title={entry.title} body={entry.body} />
                ))}
              </div>
            </section>
            <section className="min-w-0 space-y-1.5" aria-label={t("After")}>
              <h5 className="flex items-center gap-1 text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                <ArrowRightIcon aria-hidden className="size-3 @lg/maintenance:hidden" />
                {t("After")}
              </h5>
              {suggestion.kind === "archive" ? (
                <div className="flex min-h-24 select-text flex-col items-center justify-center rounded-lg border border-dashed bg-muted/30 p-4 text-center">
                  <ArchiveIcon aria-hidden className="size-4 text-muted-foreground" />
                  <p className="mt-2 text-xs font-medium">{t("Archive")}</p>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    {t(
                      "The original memory will be removed from active project memories. Undo latest batch can restore it.",
                    )}
                  </p>
                </div>
              ) : (
                <MemoryText title={suggestion.title} body={suggestion.body} />
              )}
            </section>
          </div>
        </details>
      ) : (
        <p
          role="alert"
          className="border-t border-border/60 px-3 py-2 text-xs text-warning-foreground"
        >
          {t(
            "Original memories are unavailable. Run maintenance again before applying this suggestion.",
          )}
        </p>
      )}
    </li>
  );
}

export function MemoryMaintenanceView({
  state,
  busy,
  error,
  models,
  send,
  refresh,
  onClose,
}: MemoryMaintenanceViewProps) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const [confirmAutoApply, setConfirmAutoApply] = useState(false);
  const [scheduledSettings, setScheduledSettings] = useState<MemoryMaintenanceSettings | null>(
    null,
  );
  const [selection, setSelection] = useState<{
    readonly source: readonly MemorySuggestion[];
    readonly indexes: ReadonlySet<number>;
  } | null>(null);
  const originalMemories =
    state?.originals.filter((entry) => entry.kind === "memory" && !entry.personal) ?? [];
  const selected =
    state && selection?.source === state.suggestions ? selection.indexes : emptySelection;
  const working = busy || Boolean(state?.running);
  const settings = state?.settings;
  const configuredModel = settings?.model;
  const modelOptions: readonly MaintenanceModel[] =
    configuredModel && !models.some((model) => modelKey(model) === modelKey(configuredModel))
      ? [
          {
            ...configuredModel,
            label: `${configuredModel.modelId} · ${configuredModel.serviceId}`,
          },
          ...models,
        ]
      : models;
  const selectedModelLabel = configuredModel
    ? (modelOptions.find((model) => modelKey(model) === modelKey(configuredModel))?.label ??
      configuredModel.modelId)
    : null;
  const pendingSuggestions = Boolean(state?.suggestions.length);
  const displayedError =
    error ??
    (state?.error === "Memory analysis failed. Check the selected model and try again."
      ? t("Memory analysis failed. Check the selected model and try again.")
      : state?.error === "Memory analysis interrupted. Try again."
        ? t("Memory analysis interrupted. Try again.")
        : state?.error);
  const availableIndexes = state
    ? state.suggestions.flatMap((suggestion, index) => {
        const originals = originalMemories.filter((entry) => suggestion.ids.includes(entry.id));
        return originals.length === suggestion.ids.length ? [index] : [];
      })
    : [];
  const lastRun = state?.lastRunAt
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(state.lastRunAt),
      )
    : t("Not run yet");

  async function perform(action: MemoryMaintenanceAction) {
    const succeeded = await send(action);
    if (!succeeded) return false;
    if (action.type === "apply" || action.type === "dismiss" || action.type === "undo") {
      setSelection(null);
    }
    return true;
  }

  function updateSettings(change: Partial<MemoryMaintenanceSettings>) {
    if (!settings || working) return;
    void perform({ type: "settings", settings: { ...settings, ...change } });
  }

  function updateModelOrSchedule(change: Partial<MemoryMaintenanceSettings>) {
    if (!settings || working) return;
    const next = { ...settings, ...change };
    const modelChanged = modelKey(next.model) !== modelKey(settings.model);
    if (next.schedule !== "off" && next.model && (modelChanged || settings.schedule === "off")) {
      setScheduledSettings(next);
      return;
    }
    void perform({ type: "settings", settings: next });
  }

  function choose(index: number, checked: boolean) {
    if (!state) return;
    const indexes = new Set(selected);
    if (checked) indexes.add(index);
    else indexes.delete(index);
    setSelection({ source: state.suggestions, indexes });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup width="2xl">
        <div className="@container/maintenance flex max-h-[92dvh] min-h-0 flex-1 flex-col">
          <div className="shrink-0">
            <DialogHeader>
              <div className="flex items-center gap-2.5">
                <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                  <SparklesIcon aria-hidden className="size-4.5" />
                </span>
                <div className="min-w-0">
                  <DialogTitle>{t("Memory maintenance")}</DialogTitle>
                  <div className="mt-1">
                    <Badge variant="outline" size="sm">
                      <ShieldCheckIcon aria-hidden />
                      {t("Project memories only")}
                    </Badge>
                  </div>
                </div>
              </div>
              <DialogDescription>
                {t(
                  "Review and tidy this project's memories. Personal memories are never included.",
                )}
              </DialogDescription>
            </DialogHeader>
          </div>
          <div className="min-h-0 flex-1">
            <DialogPanel>
              {!state ? (
                <div className="flex min-h-52 flex-col items-center justify-center gap-3 text-center">
                  {error ? (
                    <>
                      <CircleAlertIcon aria-hidden className="size-6 text-destructive-foreground" />
                      <div>
                        <h3 className="text-sm font-medium">
                          {t("Could not load memory maintenance")}
                        </h3>
                        <p
                          role="alert"
                          className="mt-1 max-w-md text-xs wrap-anywhere text-muted-foreground"
                        >
                          {error}
                        </p>
                      </div>
                      <Button size="sm" variant="outline" disabled={busy} onClick={refresh}>
                        {t("Retry")}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Spinner size="lg" />
                      <p role="status" className="text-sm text-muted-foreground">
                        {t("Loading maintenance settings…")}
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <>
                  {displayedError && (
                    <div
                      role="alert"
                      className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2.5 text-xs wrap-anywhere text-destructive-foreground"
                    >
                      <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 select-text">{displayedError}</span>
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={t("Refresh")}
                        onClick={refresh}
                      >
                        <LoaderCircleIcon aria-hidden className={cn(working && "animate-spin")} />
                      </Button>
                    </div>
                  )}
                  {state.running && (
                    <div
                      role="status"
                      className="flex items-start gap-2.5 rounded-xl bg-info/8 p-3 text-info-foreground"
                    >
                      <span className="mt-0.5 inline-flex shrink-0">
                        <Spinner />
                      </span>
                      <div>
                        <h3 className="text-xs font-medium">{t("Maintenance in progress")}</h3>
                        <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                          {t(
                            "Cox is reviewing project memories. You can close this panel and come back later.",
                          )}
                        </p>
                      </div>
                    </div>
                  )}
                  <section className="overflow-hidden rounded-xl border border-primary/15 bg-linear-to-br from-primary/[0.065] to-transparent">
                    <div className="flex flex-col gap-3 p-3.5 @lg/maintenance:flex-row @lg/maintenance:items-center">
                      <div className="min-w-0 flex-1">
                        <h3 className="text-sm font-medium">{t("Review project memories")}</h3>
                        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                          {t("Find duplicates, conflicts, and memories to distill or archive.")}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                          <span className="inline-flex items-center gap-1">
                            <Clock3Icon aria-hidden className="size-3" />
                            {t("Last run")}:{" "}
                            <time dateTime={state.lastRunAt ?? undefined}>{lastRun}</time>
                          </span>
                          {state.added > 0 && (
                            <span className="font-medium text-foreground/80 tabular-nums">
                              {t("{count} new since the last review", { count: state.added })}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="w-full shrink-0 @lg/maintenance:w-auto">
                        <Button
                          size="touch"
                          fill
                          disabled={working || pendingSuggestions}
                          aria-describedby={
                            pendingSuggestions ? "memory-maintenance-pending" : undefined
                          }
                          title={
                            pendingSuggestions
                              ? t(
                                  "Apply or dismiss all pending suggestions before running maintenance again.",
                                )
                              : undefined
                          }
                          onClick={() => void perform({ type: "run" })}
                        >
                          {working ? <Spinner /> : <PlayIcon aria-hidden />}
                          {state.running ? t("Running…") : t("Run now")}
                        </Button>
                      </div>
                    </div>
                    {pendingSuggestions && (
                      <p
                        id="memory-maintenance-pending"
                        className="border-t border-warning/15 bg-warning/5 px-3.5 py-2 text-xs leading-relaxed text-warning-foreground"
                      >
                        {t(
                          "Apply or dismiss all pending suggestions before running maintenance again.",
                        )}
                      </p>
                    )}
                  </section>

                  <section
                    aria-labelledby="memory-maintenance-automation"
                    className="rounded-xl border border-border/70"
                  >
                    <div className="border-b border-border/60 px-3.5 py-3">
                      <h3 id="memory-maintenance-automation" className="text-sm font-medium">
                        {t("Automatic maintenance")}
                      </h3>
                      <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                        {t(
                          "Choose when Cox prepares suggestions. Automatic apply is a separate opt-in.",
                        )}
                      </p>
                    </div>
                    <div className="grid gap-3 p-3.5 @lg/maintenance:grid-cols-2">
                      <label className="grid min-w-0 gap-1.5 text-xs font-medium">
                        {t("Maintenance schedule")}
                        <Select<MemoryMaintenanceSettings["schedule"]>
                          items={[
                            { value: "off", label: t("Manual only") },
                            { value: "daily", label: t("Daily") },
                            { value: "weekly", label: t("Weekly") },
                            { value: "threshold", label: t("After 20 new memories") },
                          ]}
                          value={settings?.schedule ?? "off"}
                          disabled={working}
                          onValueChange={(schedule) => {
                            if (schedule) updateModelOrSchedule({ schedule });
                          }}
                        >
                          <SelectTrigger aria-label={t("Maintenance schedule")} fill>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectPopup>
                            <SelectItem value="off">{t("Manual only")}</SelectItem>
                            <SelectItem value="daily">{t("Daily")}</SelectItem>
                            <SelectItem value="weekly">{t("Weekly")}</SelectItem>
                            <SelectItem value="threshold">{t("After 20 new memories")}</SelectItem>
                          </SelectPopup>
                        </Select>
                      </label>
                      <label className="grid min-w-0 gap-1.5 text-xs font-medium">
                        {t("Maintenance model")}
                        <Select<string>
                          items={[
                            { value: "", label: t("Local exact duplicates only") },
                            ...modelOptions.map((model) => ({
                              value: modelKey(model),
                              label: model.label,
                            })),
                          ]}
                          value={modelKey(configuredModel ?? null)}
                          disabled={working}
                          onValueChange={(value) => {
                            if (value === null) return;
                            const model =
                              modelOptions.find((candidate) => modelKey(candidate) === value) ??
                              null;
                            updateModelOrSchedule({
                              model: model
                                ? { serviceId: model.serviceId, modelId: model.modelId }
                                : null,
                            });
                          }}
                        >
                          <SelectTrigger aria-label={t("Maintenance model")} fill>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectPopup width="details" limit="compact">
                            <SelectItem value="">{t("Local exact duplicates only")}</SelectItem>
                            {modelOptions.map((model) => (
                              <SelectItem key={modelKey(model)} value={modelKey(model)}>
                                <span className="truncate">{model.label}</span>
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </label>
                    </div>
                    <div className="mx-3.5 mb-3.5 flex items-start gap-2 rounded-lg bg-muted/55 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                      {configuredModel ? (
                        <TriangleAlertIcon
                          aria-hidden
                          className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                        />
                      ) : (
                        <ShieldCheckIcon
                          aria-hidden
                          className="mt-0.5 size-3.5 shrink-0 text-success-foreground"
                        />
                      )}
                      <p className="min-w-0">
                        {configuredModel
                          ? t(
                              "{model} receives this project's memory titles and text when maintenance runs. Model charges and the provider's privacy terms apply. Personal memories are never included.",
                              { model: selectedModelLabel ?? configuredModel.modelId },
                            )
                          : t(
                              "Cox compares project memories locally and only suggests exact duplicates. No memory text is sent to a model.",
                            )}
                      </p>
                    </div>
                    <div className="flex items-start gap-4 border-t border-border/60 px-3.5 py-3">
                      <div className="min-w-0 flex-1">
                        <label htmlFor="memory-auto-apply" className="text-xs font-medium">
                          {t("Automatically apply suggestions")}
                        </label>
                        <p
                          id="memory-auto-apply-description"
                          className="mt-1 text-xs leading-relaxed text-muted-foreground"
                        >
                          {t(
                            "Only exact duplicates and eligible low-priority memories older than 90 days can be applied automatically. Semantic merges, distillation, and conflicts always require your approval.",
                          )}
                        </p>
                      </div>
                      <Switch
                        id="memory-auto-apply"
                        aria-label={t("Automatically apply suggestions")}
                        aria-describedby="memory-auto-apply-description"
                        checked={settings?.autoApply ?? false}
                        disabled={working}
                        onCheckedChange={(checked) => {
                          if (checked) setConfirmAutoApply(true);
                          else updateSettings({ autoApply: false });
                        }}
                      />
                    </div>
                  </section>

                  <MemoryCapture
                    capture={state.capture}
                    busy={working}
                    models={models}
                    send={perform}
                  />

                  <section aria-labelledby="memory-maintenance-suggestions" className="min-w-0">
                    <div className="mb-2.5 flex flex-wrap items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <h3 id="memory-maintenance-suggestions" className="text-sm font-medium">
                          {t("Suggestions")}
                          {state.suggestions.length > 0 && (
                            <span className="ml-1.5 text-xs font-normal text-muted-foreground tabular-nums">
                              {state.suggestions.length}
                            </span>
                          )}
                        </h3>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          {t("Preview each change and choose what to apply.")}
                        </p>
                      </div>
                      {state.suggestions.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1">
                          <Button
                            size="compact"
                            variant="ghost-muted"
                            disabled={working || availableIndexes.length === 0}
                            onClick={() =>
                              setSelection({
                                source: state.suggestions,
                                indexes:
                                  selected.size === availableIndexes.length
                                    ? new Set()
                                    : new Set(availableIndexes),
                              })
                            }
                          >
                            {selected.size === availableIndexes.length &&
                            availableIndexes.length > 0
                              ? t("Clear selection")
                              : t("Select all")}
                          </Button>
                          <Button
                            size="compact"
                            variant="ghost-muted"
                            disabled={working}
                            onClick={() => void perform({ type: "dismiss" })}
                          >
                            <XIcon aria-hidden />
                            {t("Dismiss suggestions")}
                          </Button>
                        </div>
                      )}
                    </div>
                    {state.suggestions.length === 0 ? (
                      <div className="flex flex-col items-center rounded-xl border border-dashed px-5 py-8 text-center">
                        <span className="grid size-10 place-items-center rounded-full bg-success/8 text-success-foreground">
                          <CheckCircle2Icon aria-hidden className="size-5" />
                        </span>
                        <h4 className="mt-3 text-sm font-medium">{t("No changes suggested")}</h4>
                        <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">
                          {t(
                            "Run maintenance to review new project memories. Suggestions stay here until you apply or dismiss them.",
                          )}
                        </p>
                      </div>
                    ) : (
                      <ul className="space-y-2.5">
                        {state.suggestions.map((suggestion, index) => (
                          <SuggestionCard
                            key={`${suggestion.kind}:${suggestion.ids.join(",")}`}
                            suggestion={suggestion}
                            index={index}
                            originals={originalMemories.filter((entry) =>
                              suggestion.ids.includes(entry.id),
                            )}
                            selected={selected.has(index)}
                            disabled={working}
                            onSelected={(checked) => choose(index, checked)}
                          />
                        ))}
                      </ul>
                    )}
                  </section>
                </>
              )}
            </DialogPanel>
          </div>
          {state && (
            <div className="shrink-0">
              <DialogFooter layout="between">
                <div className="w-full @lg/maintenance:w-auto">
                  <Button
                    size="sm"
                    variant="ghost-muted"
                    fill
                    disabled={working || !state.canUndo}
                    onClick={() => void perform({ type: "undo" })}
                  >
                    <Undo2Icon aria-hidden />
                    {t("Undo latest batch")}
                  </Button>
                </div>
                {state.suggestions.length > 0 && (
                  <div className="w-full @lg/maintenance:ms-auto @lg/maintenance:w-auto">
                    <Button
                      size="sm"
                      fill
                      disabled={working || selected.size === 0}
                      onClick={() =>
                        void perform({
                          type: "apply",
                          indexes: [...selected].sort((a, b) => a - b),
                        })
                      }
                    >
                      <CheckCircle2Icon aria-hidden />
                      {t("Apply selected ({count})", { count: selected.size })}
                    </Button>
                  </div>
                )}
              </DialogFooter>
            </div>
          )}
        </div>
        <AlertDialog open={confirmAutoApply} onOpenChange={setConfirmAutoApply}>
          <AlertDialogPopup layer="application">
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Apply suggestions automatically?")}</AlertDialogTitle>
              <AlertDialogDescription>
                {t(
                  "Cox will automatically merge exact duplicates and archive eligible low-priority memories older than 90 days. Semantic merges, distillation, and conflicts always require manual review. You can turn this off at any time.",
                )}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button variant="outline" onClick={() => setConfirmAutoApply(false)}>
                {t("Cancel")}
              </Button>
              <Button
                onClick={() => {
                  setConfirmAutoApply(false);
                  updateSettings({ autoApply: true });
                }}
              >
                {t("Turn on automatic apply")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
        <AlertDialog
          open={scheduledSettings !== null}
          onOpenChange={(open) => {
            if (!open) setScheduledSettings(null);
          }}
        >
          <AlertDialogPopup layer="application">
            <AlertDialogHeader>
              <AlertDialogTitle>{t("Allow scheduled model reviews?")}</AlertDialogTitle>
              <AlertDialogDescription>
                {scheduledSettings?.model
                  ? t(
                      "Before the schedule starts, {model} will receive this project's memory titles and text on each scheduled run. Model charges and the provider's privacy terms apply. Personal memories are never included.",
                      {
                        model:
                          modelOptions.find(
                            (model) => modelKey(model) === modelKey(scheduledSettings.model),
                          )?.label ?? scheduledSettings.model.modelId,
                      },
                    )
                  : null}
                {scheduledSettings?.schedule === "threshold"
                  ? ` ${t("If 20 eligible memories already exist, the first review may run immediately.")}`
                  : null}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <Button variant="outline" onClick={() => setScheduledSettings(null)}>
                {t("Cancel")}
              </Button>
              <Button
                onClick={() => {
                  if (!scheduledSettings) return;
                  const next = scheduledSettings;
                  setScheduledSettings(null);
                  void perform({ type: "settings", settings: next });
                }}
              >
                {t("Allow model and enable schedule")}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      </DialogPopup>
    </Dialog>
  );
}

export function MemoryMaintenance({
  environmentId,
  projectId,
  onClose,
}: Pick<MemoryMaintenanceViewProps, "onClose"> & {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}) {
  const maintenance = useMemoryMaintenance(environmentId, projectId);
  return <MemoryMaintenanceView {...maintenance} onClose={onClose} />;
}
