import type {
  MemoryAgent,
  MemoryCaptureSettings,
  MemoryCaptureState,
  MemoryMaintenanceAction,
} from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  Clock3Icon,
  CopyIcon,
  HistoryIcon,
  MessageSquareTextIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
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
import { Switch } from "../ui/switch";
import type { MemoryAgentStatus } from "./MemoryAgentPicker";

export type MemoryCaptureProps = {
  readonly capture: MemoryCaptureState | undefined;
  readonly busy: boolean;
  readonly agent: MemoryAgent | null;
  readonly agentStatus: MemoryAgentStatus;
  readonly agentLabel: string | null;
  readonly revision: string;
  readonly send: (action: MemoryMaintenanceAction) => Promise<boolean>;
};

const defaultSettings: MemoryCaptureSettings = {
  enabled: false,
  history: false,
  dailyLimit: 3,
};

type Translate = (key: string, values?: Readonly<Record<string, string | number>>) => string;

export type MemoryFailureOperation = "capture" | "maintenance";

type MemoryFailure =
  | { readonly kind: "legacy" }
  | { readonly kind: "interrupted" }
  | { readonly kind: "refresh" }
  | { readonly kind: "code"; readonly code: string; readonly detail: string | undefined }
  | { readonly kind: "other" };

function parseMemoryFailure(error: string): MemoryFailure {
  if (
    error === "Memory capture interrupted." ||
    error === "Memory analysis interrupted. Try again."
  )
    return { kind: "interrupted" };
  if (
    error === "Project knowledge changed. Refresh before saving." ||
    error === "Memory maintenance changed. Refresh before saving." ||
    error === "Memory maintenance is unavailable. Refresh and try again."
  )
    return { kind: "refresh" };
  const match = /^Memory (?:capture|maintenance) failed: ([a-z_]+)(?: \(([^()]{1,64})\))?$/.exec(
    error,
  );
  if (match) return { kind: "code", code: match[1]!, detail: match[2] };
  if (
    error === "Memory analysis failed. Check the selected model and try again." ||
    error === "Memory capture failed. Check the selected model." ||
    error === "Memory capture failed. Check the selected model and try again."
  )
    return { kind: "legacy" };
  return { kind: "other" };
}

function failureReason(
  code: string,
  detail: string | undefined,
  operation: MemoryFailureOperation,
  t: Translate,
): string {
  switch (code) {
    case "http_status": {
      const status = /^HTTP ([1-5]\d\d)$/.exec(detail ?? "")?.[1];
      return status
        ? t(
            "the model service returned HTTP {status}. Check the service, model, and credentials.",
            { status },
          )
        : t("the model service returned an HTTP error. Check the service, model, and credentials.");
    }
    case "incomplete_output":
      return detail === "max_output_tokens"
        ? t(
            "the model hit its output limit before finishing. Try again or choose a model with a larger output limit.",
          )
        : detail === "content_filter"
          ? t(
              "the provider blocked the model output. Check the provider's safety settings or choose another model.",
            )
          : t("the model returned an incomplete response. Try again or choose another model.");
    case "empty_output":
      return t("the model returned empty output. Check the selected memory agent and try again.");
    case "json_parse_error":
      return t("the model returned malformed JSON. Try again or choose another model.");
    case "validation_rejected":
      return t("the model output did not pass validation. Try again or choose another model.");
    case "timeout":
      return t("the model request timed out. Try again later or choose a faster model.");
    case "source_changed":
      return operation === "capture"
        ? t(
            "the selected agent or conversation source changed before capture. The batch stays queued; refresh and try again.",
          )
        : t(
            "the selected agent or project changed before maintenance finished. Refresh and try again.",
          );
    case "input_limit":
      return t("the input is over the size limit. Remove unneeded project memories and try again.");
    case "response_limit":
      return t("the model response is over the size limit. Try again or choose another model.");
    case "model_unavailable":
      return t("the selected model is unavailable. Choose an enabled model and Cox-bound agent.");
    case "request_failed":
      return t(
        "could not reach the model service. Check the service URL and network, then try again.",
      );
    case "upstream_error":
      return t("the provider returned an upstream error. Try again later or choose another model.");
    case "agent_unavailable":
      return t(
        "the selected memory agent is unavailable. Choose an enabled Cox-bound agent or use local duplicate checks.",
      );
    case "tool_denied":
      return operation === "capture"
        ? t("the agent used a tool that memory capture does not allow. Try again.")
        : t(
            "the agent tried to use a tool that memory maintenance does not allow. Try again; nothing was changed.",
          );
    case "tool_limit":
      return operation === "capture"
        ? t("the agent reached the tool limit before finishing. Try again.")
        : t("the agent reached the tool limit before finishing. Try again or narrow the review.");
    case "proposal_required":
      return operation === "capture"
        ? t(
            "the model response did not include usable memories. Try again or choose another model.",
          )
        : t("the agent ended without submitting suggestions. Try again.");
    default:
      return t("check the selected memory agent and try again.");
  }
}

export function memoryErrorMessage(
  error: string | null | undefined,
  operation: MemoryFailureOperation,
  t: Translate,
  trustedTransport = false,
): string | null {
  if (!error) return null;
  const failure = parseMemoryFailure(error);
  if (failure.kind === "interrupted")
    return operation === "capture"
      ? t("Memory capture interrupted.")
      : t("Memory maintenance interrupted. Try again.");
  if (failure.kind === "refresh")
    return t(
      "Memory settings changed. Refresh and review the latest settings before trying again.",
    );
  if (failure.kind === "code") {
    const reason = failureReason(failure.code, failure.detail, operation, t);
    return operation === "capture"
      ? t("Capture failed: {reason}", { reason })
      : t("Maintenance failed: {reason}", { reason });
  }
  if (failure.kind === "other" && trustedTransport) return error;
  return operation === "capture"
    ? t("Memory capture failed. Check the selected memory agent and try again.")
    : t("Memory maintenance failed. Check the selected memory agent and try again.");
}

function MemoryRunIdValue({ runId }: { readonly runId: string }) {
  const { t } = useTranslation();
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>();
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      <span>{t("Run ID")}:</span>
      <code dir="ltr" className="max-w-48 truncate font-mono select-text text-foreground/80">
        {runId}
      </code>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        aria-label={isCopied ? t("Copied") : t("Copy run ID")}
        title={isCopied ? t("Copied") : t("Copy run ID")}
        onClick={() => copyToClipboard(runId, undefined)}
      >
        {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
      </Button>
    </span>
  );
}

export function MemoryRunId({ runId }: { readonly runId: string | undefined }) {
  return runId ? <MemoryRunIdValue key={runId} runId={runId} /> : null;
}

export function MemoryCapture({
  capture,
  busy,
  agent,
  agentStatus,
  agentLabel,
  revision,
  send,
}: MemoryCaptureProps) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const settings = capture?.settings ?? defaultSettings;
  const sourceActive = settings.enabled || settings.history;
  const paused = sourceActive && !agent;
  const [pending, setPending] = useState<{
    readonly settings: MemoryCaptureSettings;
    readonly baseSettings: MemoryCaptureSettings;
    readonly enabling: boolean;
    readonly revision: string;
    readonly agentKey: string;
    readonly agentLabel: string;
    readonly serviceRevision: number;
  } | null>(null);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [limitError, setLimitError] = useState<string | null>(null);
  const [limitInput, setLimitInput] = useState({
    base: settings.dailyLimit,
    value: String(settings.dailyLimit),
  });
  const limitDraft =
    limitInput.base === settings.dailyLimit ? limitInput.value : String(settings.dailyLimit);
  const lastRun = capture?.lastRunAt
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(capture.lastRunAt),
      )
    : t("Not run yet");
  const captureError = memoryErrorMessage(capture?.error, "capture", t);
  const pendingStale =
    pending !== null &&
    (pending.revision !== revision ||
      JSON.stringify(settings) !== JSON.stringify(pending.baseSettings) ||
      pending.agentKey !== (agent ? JSON.stringify(agent) : "") ||
      agentStatus.kind !== "available");

  function requestSettings(next: MemoryCaptureSettings) {
    if (busy) return;
    const enabling = (next.enabled && !settings.enabled) || (next.history && !settings.history);
    const reduction = Boolean(
      capture &&
      (!next.enabled || settings.enabled) &&
      (!next.history || settings.history) &&
      next.dailyLimit <= settings.dailyLimit,
    );
    if ((next.enabled || next.history) && !reduction) {
      if (!agent) {
        setAgentError(
          sourceActive
            ? t("Choose a memory agent before changing capture settings.")
            : t("Choose a memory agent before turning on a capture source."),
        );
        return;
      }
      if (agentStatus.kind === "stale") {
        setAgentError(t("Reconfirm the selected memory agent before changing capture settings."));
        return;
      }
      if (agentStatus.kind !== "available") {
        setAgentError(t("Choose an available memory agent before changing capture settings."));
        return;
      }
      setAgentError(null);
      setPending({
        settings: next,
        baseSettings: settings,
        enabling,
        revision,
        agentKey: JSON.stringify(agent),
        agentLabel: agentLabel ?? agent.modelSelection.model,
        serviceRevision: agent.serviceRevision,
      });
      return;
    }
    setAgentError(null);
    void send({ type: "capture", settings: next });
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
          <Badge variant={paused ? "warning" : sourceActive ? "success" : "secondary"} size="sm">
            {paused ? t("Paused") : sourceActive ? t("On") : t("Off")}
          </Badge>
          <ChevronRightIcon
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground transition-transform group-open/capture:rotate-90 motion-reduce:transition-none"
          />
        </summary>

        <div className="border-t border-border/60">
          {paused && (
            <div
              role="status"
              className="flex items-start gap-2 border-b border-warning/15 bg-warning/5 px-3.5 py-2.5 text-xs leading-relaxed text-warning-foreground"
            >
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <p>
                {t(
                  "Automatic memory capture is paused because no memory agent is selected. Capture settings and quota are preserved. Choose an agent above to resume.",
                )}
              </p>
            </div>
          )}
          {sourceActive && agentStatus.kind === "stale" && (
            <div
              role="status"
              className="flex items-start gap-2 border-b border-warning/15 bg-warning/5 px-3.5 py-2.5 text-xs leading-relaxed text-warning-foreground"
            >
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <p>
                {t(
                  "The selected memory agent's service configuration changed. Reconfirm the agent or turn off capture sources.",
                )}
              </p>
            </div>
          )}
          {sourceActive && agentStatus.kind === "unavailable" && (
            <div
              role="status"
              className="flex items-start gap-2 border-b border-warning/15 bg-warning/5 px-3.5 py-2.5 text-xs leading-relaxed text-warning-foreground"
            >
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <p>
                {t(
                  "The selected memory agent is unavailable. Choose another agent or turn off capture sources.",
                )}
              </p>
            </div>
          )}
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

          {agentError && (
            <p
              role="alert"
              className="border-t border-border/60 px-3.5 py-2.5 text-xs leading-relaxed text-destructive-foreground"
            >
              {agentError}
            </p>
          )}

          <div className="grid gap-3 border-t border-border/60 p-3.5 @lg/maintenance:grid-cols-2">
            <div className="grid min-w-0 content-start gap-1.5">
              <span className="text-xs font-medium">{t("Capture agent")}</span>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {agent && agentLabel
                  ? t("Uses {agent}, selected above.", { agent: agentLabel })
                  : t("No memory agent selected. Choose one above before enabling capture.")}
              </p>
            </div>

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
            {agent ? (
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
                {agent && agentLabel
                  ? t(
                      "{agent} receives regular user text and final assistant text for up to 5 target turns per request. Each target includes the previous turn for context, plus existing project memories. Weekly history also includes older conversations when enabled. Capture runs as a single turn without tools. Model charges and the provider's privacy terms apply.",
                      { agent: agentLabel },
                    )
                  : t(
                      "Choose a memory agent above before enabling either source. Nothing is sent while no agent is selected.",
                    )}
              </p>
              <p>
                {t(
                  "During maintenance, the memory agent can also search and read project source files with read-only tools. It cannot run commands, edit files, or use external tools.",
                )}
              </p>
              <p>
                {t(
                  "Cox automatically saves only new project memories. Personal memories are excluded and no personal entries are created.",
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
              <MemoryRunId runId={capture?.lastRunId} />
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
                {pending && (
                  <>
                    <span className="block">
                      {t(
                        "{agent} will receive regular user text and final assistant text for up to 5 target turns per request. Each target includes the previous turn for context, plus existing project memories. Capture runs as a single turn without tools.",
                        { agent: pending.agentLabel },
                      )}
                    </span>
                    <span className="block">
                      {pending.settings.history
                        ? t("Weekly history is on, so older conversations are also included.")
                        : t("Weekly history is off, so older conversations are not included.")}
                    </span>
                    <span className="block">
                      {t(
                        "Up to {count} completed batches per UTC day. The provider's privacy terms apply, and it may charge for failed requests too.",
                        { count: pending.settings.dailyLimit },
                      )}
                    </span>
                    <span className="block">
                      {t(
                        "The memory agent can read project memories and source files only with read-only tools; it cannot run commands, edit files, or use external tools. Only new project memories are saved automatically. Personal memories are excluded and no personal entries are created.",
                      )}
                    </span>
                  </>
                )}
              </span>
            </AlertDialogDescription>
            {pendingStale && (
              <p role="alert" className="mt-2 text-xs text-destructive-foreground">
                {t("Memory settings changed. Close this dialog and review the latest settings.")}
              </p>
            )}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={dismissConfirmation}>
              {t("Cancel")}
            </Button>
            <Button
              disabled={pendingStale}
              onClick={() => {
                if (!pending || pendingStale) return;
                const next = pending.settings;
                const serviceRevision = pending.serviceRevision;
                setPending(null);
                void send({
                  type: "capture",
                  settings: next,
                  serviceRevision,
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
