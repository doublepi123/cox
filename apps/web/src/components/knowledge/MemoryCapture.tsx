import type {
  MemoryCaptureSettings,
  MemoryCaptureState,
  MemoryMaintenanceAction,
} from "@t3tools/contracts";
import {
  ChevronRightIcon,
  CircleAlertIcon,
  Clock3Icon,
  HistoryIcon,
  MessageSquareTextIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { useFormattingLocale, useTranslation } from "~/i18n";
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
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

export type MemoryCaptureModel = {
  readonly serviceId: string;
  readonly modelId: string;
  readonly label: string;
  readonly serviceRevision?: number;
};

export type MemoryCaptureProps = {
  readonly capture: MemoryCaptureState | undefined;
  readonly busy: boolean;
  readonly models: readonly MemoryCaptureModel[];
  readonly send: (action: MemoryMaintenanceAction) => Promise<boolean>;
};

const defaultSettings: MemoryCaptureSettings = {
  enabled: false,
  history: false,
  model: null,
  dailyLimit: 3,
};

function modelKey(model: MemoryCaptureSettings["model"]): string {
  return model ? JSON.stringify([model.serviceId, model.modelId]) : "";
}

type Translate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

type CaptureFailure =
  | { readonly kind: "legacy" }
  | { readonly kind: "interrupted" }
  | { readonly kind: "code"; readonly code: string; readonly detail: string | undefined };

function parseCaptureFailure(error: string): CaptureFailure {
  if (error === "Memory capture interrupted.") return { kind: "interrupted" };
  const prefix = "Memory capture failed: ";
  if (!error.startsWith(prefix)) return { kind: "legacy" };
  const match = /^([a-z_]+)(?: \(([^()]*)\))?$/.exec(error.slice(prefix.length));
  if (!match) return { kind: "legacy" };
  return { kind: "code", code: match[1]!, detail: match[2] };
}

function captureErrorMessage(error: string | null | undefined, t: Translate): string | null {
  if (!error) return null;
  const failure = parseCaptureFailure(error);
  if (failure.kind === "interrupted") return t("Memory capture interrupted.");
  if (failure.kind === "code") {
    switch (failure.code) {
      case "http_status": {
        const status = /^HTTP ([1-5]\d\d)$/.exec(failure.detail ?? "")?.[1];
        return status
          ? t(
              "Capture failed: the model service returned HTTP {status}. Check the service, model, and credentials.",
              { status },
            )
          : t(
              "Capture failed: the model service returned an HTTP error. Check the service, model, and credentials.",
            );
      }
      case "incomplete_output":
        return failure.detail === "max_output_tokens"
          ? t(
              "Capture failed: the model hit its output limit before finishing. Try again or choose a model with a larger output limit.",
            )
          : failure.detail === "content_filter"
            ? t(
                "Capture failed: the provider blocked the model output. Check the provider's safety settings or choose another model.",
              )
            : t(
                "Capture failed: the model returned an incomplete response. Try again or choose another model.",
              );
      case "empty_output":
        return t(
          "Capture failed: the model returned empty output. Check the selected model and try again.",
        );
      case "json_parse_error":
        return t(
          "Capture failed: the model returned malformed JSON. Try again or choose another model.",
        );
      case "validation_rejected":
        return t(
          "Capture failed: the model output did not pass validation. Try again or choose another model.",
        );
      case "timeout":
        return t(
          "Capture failed: the model request timed out. Try again later or choose a faster model.",
        );
      case "source_changed":
        return t(
          "Capture failed: the selected service or conversation source changed before capture. The batch stays queued; try again.",
        );
      case "input_limit":
        return t(
          "Capture failed: the input is over the size limit. Remove unneeded project memories and try again.",
        );
      case "response_limit":
        return t(
          "Capture failed: the model response is over the size limit. Try again or choose another model.",
        );
      case "model_unavailable":
        return t(
          "Capture failed: the selected model is unavailable. Choose an enabled service and available model.",
        );
      case "request_failed":
        return t(
          "Capture failed: could not reach the model service. Check the service URL and network, then try again.",
        );
      case "upstream_error":
        return t(
          "Capture failed: the provider returned an upstream error. Try again later or choose another model.",
        );
    }
  }
  return t("Memory capture failed. Check the selected model and try again.");
}

export function MemoryCapture({ capture, busy, models, send }: MemoryCaptureProps) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const settings = capture?.settings ?? defaultSettings;
  const active = settings.enabled || settings.history;
  const [pending, setPending] = useState<{
    readonly settings: MemoryCaptureSettings;
    readonly enabling: boolean;
    readonly serviceRevision: number | undefined;
  } | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);
  const [limitInput, setLimitInput] = useState({
    base: settings.dailyLimit,
    value: String(settings.dailyLimit),
  });
  const limitDraft =
    limitInput.base === settings.dailyLimit ? limitInput.value : String(settings.dailyLimit);
  const configuredModel = settings.model;
  const modelOptions: readonly MemoryCaptureModel[] =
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
  const pendingModelLabel = pending?.settings.model
    ? (modelOptions.find((model) => modelKey(model) === modelKey(pending.settings.model))?.label ??
      pending.settings.model.modelId)
    : null;
  const lastRun = capture?.lastRunAt
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(capture.lastRunAt),
      )
    : t("Not run yet");
  const captureError = captureErrorMessage(capture?.error, t);

  function serviceRevisionFor(next: MemoryCaptureSettings): number | undefined {
    const reducing = next.dailyLimit < settings.dailyLimit;
    const disabling = (settings.enabled && !next.enabled) || (settings.history && !next.history);
    if (reducing || disabling || !next.model) return undefined;
    return modelOptions.find((model) => modelKey(model) === modelKey(next.model))?.serviceRevision;
  }

  function requestSettings(next: MemoryCaptureSettings) {
    if (busy) return;
    if ((next.enabled || next.history) && !next.model) {
      setModelError(
        active
          ? t("Turn off both capture sources before removing the capture model.")
          : t("Choose a capture model before turning on a source."),
      );
      return;
    }
    setModelError(null);
    const enabling = (next.enabled && !settings.enabled) || (next.history && !settings.history);
    const activeConfigurationChanged =
      active &&
      (modelKey(next.model) !== modelKey(settings.model) ||
        next.dailyLimit !== settings.dailyLimit);
    const serviceRevision = serviceRevisionFor(next);
    if (enabling || activeConfigurationChanged) {
      setPending({ settings: next, enabling, serviceRevision });
      return;
    }
    void send({
      type: "capture",
      settings: next,
      ...(serviceRevision === undefined ? {} : { serviceRevision }),
    });
  }

  function changeLimit(value: string) {
    setLimitInput({ base: settings.dailyLimit, value });
    setLimitError(null);
  }

  function resetLimit() {
    setLimitInput({ base: settings.dailyLimit, value: String(settings.dailyLimit) });
    setLimitError(null);
  }

  function saveLimit() {
    const dailyLimit = Number(limitDraft);
    if (!limitDraft.trim() || !Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 20) {
      setLimitError(t("Enter a whole number from 1 to 20."));
      return;
    }
    setLimitError(null);
    if (dailyLimit === settings.dailyLimit) {
      resetLimit();
      return;
    }
    requestSettings({ ...settings, dailyLimit });
  }

  function dismissConfirmation() {
    setPending(null);
    resetLimit();
  }

  return (
    <>
      <details
        aria-labelledby="memory-capture-title"
        className="group/capture overflow-hidden rounded-xl border border-border/70 bg-card/30"
      >
        <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-3.5 py-3 outline-none transition-colors hover:bg-muted/35 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-muted/70 text-muted-foreground">
            <MessageSquareTextIcon aria-hidden className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span id="memory-capture-title" className="block text-sm font-medium">
              {t("Automatic memory capture")}
            </span>
            <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
              {t("Save useful project details from conversations.")}
            </span>
          </span>
          <Badge variant={active ? "success" : "secondary"} size="sm">
            {active ? t("On") : t("Off")}
          </Badge>
          <ChevronRightIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform group-open/capture:rotate-90 motion-reduce:transition-none"
          />
        </summary>

        <div className="border-t border-border/60">
          <div className="flex items-start gap-4 px-3.5 py-3">
            <div className="min-w-0 flex-1">
              <label htmlFor="memory-capture-enabled" className="text-xs font-medium">
                {t("Capture finished replies")}
              </label>
              <p
                id="memory-capture-enabled-description"
                className="mt-1 text-xs leading-relaxed text-muted-foreground"
              >
                {t(
                  "Check for new batches every 5 minutes after final assistant replies, not immediately when you send.",
                )}
              </p>
            </div>
            <Switch
              id="memory-capture-enabled"
              aria-label={t("Capture finished replies")}
              aria-describedby="memory-capture-enabled-description"
              checked={settings.enabled}
              disabled={busy}
              onCheckedChange={(enabled) => requestSettings({ ...settings, enabled })}
            />
          </div>

          <div className="flex items-start gap-4 border-t border-border/60 px-3.5 py-3">
            <div className="min-w-0 flex-1">
              <label htmlFor="memory-capture-history" className="text-xs font-medium">
                {t("Review older conversations weekly")}
              </label>
              <p
                id="memory-capture-history-description"
                className="mt-1 text-xs leading-relaxed text-muted-foreground"
              >
                {t(
                  "Separately include older conversations in a weekly review. This source is off by default.",
                )}
              </p>
            </div>
            <HistoryIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <Switch
              id="memory-capture-history"
              aria-label={t("Review older conversations weekly")}
              aria-describedby="memory-capture-history-description"
              checked={settings.history}
              disabled={busy}
              onCheckedChange={(history) => requestSettings({ ...settings, history })}
            />
          </div>

          <div className="grid gap-3 border-t border-border/60 p-3.5 @lg/maintenance:grid-cols-[minmax(0,1fr)_minmax(12rem,0.8fr)]">
            <label className="grid min-w-0 content-start gap-1.5 text-xs font-medium">
              {t("Capture model")}
              <Select<string>
                items={[
                  {
                    value: "",
                    label:
                      modelOptions.length === 0 ? t("No models available") : t("Choose a model"),
                  },
                  ...modelOptions.map((model) => ({ value: modelKey(model), label: model.label })),
                ]}
                value={modelKey(configuredModel)}
                disabled={busy}
                onValueChange={(value) => {
                  if (value === null) return;
                  const model =
                    modelOptions.find((candidate) => modelKey(candidate) === value) ?? null;
                  requestSettings({
                    ...settings,
                    model: model ? { serviceId: model.serviceId, modelId: model.modelId } : null,
                  });
                }}
              >
                <SelectTrigger
                  aria-label={t("Capture model")}
                  aria-describedby={modelError ? "memory-capture-model-error" : undefined}
                  aria-invalid={Boolean(modelError)}
                  fill
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup width="details" limit="compact">
                  <SelectItem value="" disabled={active}>
                    {modelOptions.length === 0 ? t("No models available") : t("Choose a model")}
                  </SelectItem>
                  {modelOptions.map((model) => (
                    <SelectItem key={modelKey(model)} value={modelKey(model)}>
                      <span className="truncate">{model.label}</span>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <span className="text-xs font-normal leading-relaxed text-muted-foreground">
                {t("Used only for memory capture, not for chats or maintenance.")}
              </span>
              {modelError && (
                <span
                  id="memory-capture-model-error"
                  role="alert"
                  className="text-xs font-normal leading-relaxed text-destructive-foreground"
                >
                  {modelError}
                </span>
              )}
            </label>

            <div className="grid min-w-0 content-start gap-1.5">
              <label htmlFor="memory-capture-daily-limit" className="text-xs font-medium">
                {t("Daily capture limit")}
              </label>
              <div className="flex min-w-0 items-start gap-2">
                <Input
                  id="memory-capture-daily-limit"
                  type="number"
                  nativeInput
                  min={1}
                  max={20}
                  step={1}
                  inputMode="numeric"
                  value={limitDraft}
                  disabled={busy}
                  aria-describedby={
                    limitError
                      ? "memory-capture-limit-description memory-capture-limit-error"
                      : "memory-capture-limit-description"
                  }
                  aria-invalid={Boolean(limitError)}
                  onChange={(event) => changeLimit(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    saveLimit();
                  }}
                />
                <span className="shrink-0">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy || limitDraft === String(settings.dailyLimit)}
                    onClick={saveLimit}
                  >
                    {t("Save limit")}
                  </Button>
                </span>
              </div>
              <p
                id="memory-capture-limit-description"
                className="text-xs leading-relaxed text-muted-foreground"
              >
                {t(
                  "Set a limit of 1–20 completed batches per project per UTC day. Failed requests may still incur provider charges.",
                )}
              </p>
              {limitError && (
                <p
                  id="memory-capture-limit-error"
                  role="alert"
                  className="text-xs leading-relaxed text-destructive-foreground"
                >
                  {limitError}
                </p>
              )}
            </div>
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
            <div className="min-w-0 space-y-1.5">
              <p>
                {configuredModel
                  ? t(
                      "{model} receives regular user text and final assistant text for up to 5 target turns per request. Each target includes the previous turn for context, plus existing project memories. Weekly history also includes older conversations when enabled. Model charges and the provider's privacy terms apply.",
                      { model: selectedModelLabel ?? configuredModel.modelId },
                    )
                  : t(
                      "Choose a separate model before enabling either source. Nothing is sent while both sources are off.",
                    )}
              </p>
              <p>
                {t(
                  "Cox automatically saves only new project memories. Personal memories are not included, and no personal entries are created.",
                )}
              </p>
            </div>
          </div>

          <div className="border-t border-border/60 px-3.5 py-3">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Clock3Icon aria-hidden className="size-3" />
                {t("Last capture")}:{" "}
                <time dateTime={capture?.lastRunAt ?? undefined}>{lastRun}</time>
              </span>
              <span className="tabular-nums">
                {t("Completed batches today (UTC): {used} / {limit}", {
                  used: capture?.usedToday ?? 0,
                  limit: settings.dailyLimit,
                })}
              </span>
              <span className="tabular-nums">
                {t("Project memories saved: {count}", { count: capture?.saved ?? 0 })}
              </span>
            </div>
            {captureError && (
              <div
                role="alert"
                className="mt-2.5 flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2 text-xs wrap-anywhere text-destructive-foreground"
              >
                <CircleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
                <div className="min-w-0 space-y-1">
                  <p className="select-text">{captureError}</p>
                  {capture?.error?.startsWith("Memory capture failed: ") && (
                    <p className="text-muted-foreground">
                      {t(
                        "This batch did not count toward the daily limit. Cox will retry after an hour unless you change settings first.",
                      )}
                    </p>
                  )}
                </div>
              </div>
            )}
            {capture && capture.lastTitles.length > 0 && (
              <div className="mt-2.5">
                <h4 className="text-[11px] font-medium tracking-wide text-muted-foreground uppercase">
                  {t("Latest saved titles")}
                </h4>
                <ul className="mt-1.5 max-h-32 space-y-1 overflow-y-auto overscroll-contain">
                  {capture.lastTitles.map((title) => (
                    <li
                      key={title}
                      dir="auto"
                      className="select-text text-xs wrap-anywhere text-foreground/85"
                    >
                      {title}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </details>

      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) dismissConfirmation();
        }}
      >
        <AlertDialogPopup layer="application">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending?.enabling
                ? t("Allow automatic memory capture?")
                : t("Change memory capture settings?")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              <span className="block space-y-2.5">
                {pending?.settings.model && (
                  <span className="block">
                    {t(
                      "{model} will receive regular user text and final assistant text for up to 5 target turns per request. Each target includes the previous turn for context, plus existing project memories.",
                      { model: pendingModelLabel ?? pending.settings.model.modelId },
                    )}
                  </span>
                )}
                {pending && (
                  <>
                    <span className="block">
                      {pending.settings.history
                        ? t("Weekly history is on, so older conversations are also included.")
                        : t("Weekly history is off, so older conversations are not included.")}
                    </span>
                    <span className="block">
                      {t(
                        "Up to {count} completed batches per UTC day. The provider's privacy terms apply and it may charge for failed requests too.",
                        { count: pending.settings.dailyLimit },
                      )}
                    </span>
                    <span className="block">
                      {t(
                        "Only new project memories are saved automatically. Personal memories are not included, and no personal entries are created.",
                      )}
                    </span>
                  </>
                )}
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={dismissConfirmation}>
              {t("Cancel")}
            </Button>
            <Button
              onClick={() => {
                if (!pending) return;
                const next = pending.settings;
                const serviceRevision = pending.serviceRevision;
                setPending(null);
                void send({
                  type: "capture",
                  settings: next,
                  ...(serviceRevision === undefined ? {} : { serviceRevision }),
                });
              }}
            >
              {pending?.enabling ? t("Allow and turn on") : t("Allow and save changes")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
