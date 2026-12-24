import type {
  OrchestrationV2NativeSideQuestionRecord,
  OrchestrationV2NativeSideQuestionTurn,
} from "@t3tools/contracts";
import { ArrowUpIcon, ArrowUpRightIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useTranslation } from "../../i18n";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import {
  nativeSideQuestionInject,
  nativeSideQuestionIsRunning,
  nativeSideQuestionLatestTurn,
  nativeSideQuestionTurns,
} from "./nativeSideQuestions.logic";

type NativeSideQuestionStatus = OrchestrationV2NativeSideQuestionRecord["status"];

const STATUS_LABELS: Record<NativeSideQuestionStatus, string> = {
  running: "Running",
  complete: "Complete",
  cancelled: "Cancelled",
  error: "Error",
  interrupted: "Interrupted",
};

const STATUS_VARIANTS = {
  running: "info",
  complete: "success",
  cancelled: "secondary",
  error: "error",
  interrupted: "warning",
} as const;

function turnKey(recordId: string, turn: OrchestrationV2NativeSideQuestionTurn): string {
  return `${recordId}:${turn.createdAt}:${turn.question}`;
}

function StatusBadge({ status }: { readonly status: NativeSideQuestionStatus }) {
  const { t } = useTranslation();
  return (
    <Badge size="sm" variant={STATUS_VARIANTS[status]}>
      {status === "running" ? <Spinner size="xs" aria-hidden /> : null}
      {t(STATUS_LABELS[status])}
    </Badge>
  );
}

export function NativeSideQuestionPanel(props: {
  readonly records: ReadonlyArray<OrchestrationV2NativeSideQuestionRecord>;
  readonly selectedRecordId: string | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly pollError: string | null;
  readonly onSelect: (recordId: string) => void;
  readonly onAsk: (question: string, recordId?: string) => Promise<boolean>;
  readonly onCancel: (recordId?: string) => Promise<void>;
  readonly onRetry: () => void;
  readonly onSendToMain: (text: string) => Promise<boolean>;
  readonly onClose: () => void;
  readonly reserveTitlebarControls: boolean;
}) {
  const { t } = useTranslation();
  const [followUp, setFollowUp] = useState("");
  const [sending, setSending] = useState(false);
  const [feedback, setFeedback] = useState<{ readonly text: string; readonly error?: boolean }>();
  const active =
    props.records.find((record) => record.id === props.selectedRecordId) ??
    props.records[0] ??
    null;
  const activeLatest = active === null ? null : nativeSideQuestionLatestTurn(active);
  const running = props.records.some(nativeSideQuestionIsRunning);
  const inject = active === null ? undefined : nativeSideQuestionInject(active);

  const submitFollowUp = async () => {
    const text = followUp.trim();
    if (text.length === 0 || props.busy || running) return;
    const started = await props.onAsk(text, active?.id);
    if (started) {
      setFollowUp("");
      setFeedback(undefined);
    }
  };

  const sendToMain = async () => {
    if (inject === undefined || sending) return;
    setSending(true);
    setFeedback(undefined);
    const sent = await props.onSendToMain(inject).catch(() => false);
    setFeedback(
      sent
        ? { text: t("Sent to the main task.") }
        : { text: t("Could not send this prompt to the main task."), error: true },
    );
    setSending(false);
  };

  return (
    <aside
      data-side-question-pane
      aria-label={t("Side questions")}
      className="flex h-full min-h-0 w-[min(24rem,100vw)] max-w-full shrink-0 flex-col border-l border-border bg-background"
    >
      <div
        data-side-question-header
        className={cn(
          "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center gap-1 border-b border-border pl-3",
          props.reserveTitlebarControls
            ? "pr-[calc(var(--workspace-controls-right)_+_3_*_var(--workspace-titlebar-control-size)_+_1rem)] in-data-compact-phone:pr-[calc(var(--workspace-controls-right)_+_var(--workspace-titlebar-control-size)_+_0.5rem)] in-data-compact-phone:pl-[var(--workspace-titlebar-content-left,calc(var(--workspace-controls-left)_+_var(--workspace-titlebar-control-size)_+_var(--workspace-titlebar-control-gap)))]"
            : "pr-1",
        )}
      >
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{t("Side questions")}</span>
        {activeLatest !== null ? <StatusBadge status={activeLatest.status} /> : null}
        <Button
          variant="ghost"
          size="sidebar-trigger"
          aria-label={t("Close side questions")}
          onClick={props.onClose}
        >
          <XIcon />
        </Button>
      </div>
      {props.pollError !== null || props.error !== null ? (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 border-b border-destructive/20 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          <p className="min-w-0 flex-1">{props.pollError ?? props.error}</p>
          {props.pollError !== null ? (
            <Button variant="outline" size="xs" onClick={props.onRetry}>
              {t("Retry")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {active !== null && activeLatest !== null ? (
          <section
            aria-label={t("Current side question")}
            aria-busy={activeLatest.status === "running"}
            className="space-y-4 px-3 py-4"
          >
            <div className="flex min-h-7 items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-xs font-medium text-foreground">
                  {activeLatest.status === "running" ? t("Answering…") : t("Side question")}
                </h2>
                <p className="text-2xs text-muted-foreground">
                  {t("Follow-ups: {count}", { count: active.followUps?.length ?? 0 })}
                </p>
              </div>
              {activeLatest.status === "running" ? (
                <Button
                  variant="outline"
                  size="xs"
                  disabled={props.busy}
                  onClick={() => void props.onCancel(active.id)}
                >
                  {t("Cancel")}
                </Button>
              ) : null}
            </div>
            <ol className="space-y-5">
              {nativeSideQuestionTurns(active).map((turn) => (
                <li
                  key={turnKey(active.id, turn)}
                  className="space-y-3 border-b border-border/60 pb-5 last:border-b-0 last:pb-0"
                >
                  <div className="rounded-lg bg-muted/45 px-3 py-2">
                    <p className="pb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                      {t("Question")}
                    </p>
                    <p className="text-xs leading-relaxed whitespace-pre-wrap break-words text-foreground">
                      {turn.question}
                    </p>
                  </div>
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                        {t("Oh My Pi")}
                      </span>
                      {turn.status !== "running" ? <StatusBadge status={turn.status} /> : null}
                    </div>
                    {turn.answer.length > 0 ? (
                      <ChatMarkdown
                        text={turn.answer}
                        cwd={undefined}
                        isStreaming={turn.status === "running"}
                        streamingId={turnKey(active.id, turn)}
                        previewMarkdownFences
                      />
                    ) : turn.status === "running" ? (
                      <p
                        role="status"
                        className="flex items-center gap-2 text-xs text-muted-foreground"
                      >
                        <Spinner size="xs" tone="muted" />
                        {t("Waiting for an answer…")}
                      </p>
                    ) : null}
                    {turn.error !== undefined ? (
                      <p role="alert" className="text-xs text-destructive">
                        {turn.error}
                      </p>
                    ) : null}
                  </div>
                </li>
              ))}
            </ol>
            {inject !== undefined ? (
              <div className="space-y-2 rounded-lg border border-primary/20 bg-primary/[0.035] p-3">
                <p className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
                  {t("Steering prompt")}
                </p>
                <p className="text-xs leading-relaxed whitespace-pre-wrap break-words">{inject}</p>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={sending}
                  onClick={() => void sendToMain()}
                >
                  <ArrowUpRightIcon aria-hidden />
                  {sending ? t("Sending…") : t("Send to main task")}
                </Button>
              </div>
            ) : null}
          </section>
        ) : (
          <div className="px-3 py-6 text-center">
            <p className="text-sm font-medium text-foreground">
              {t("Ask without interrupting the main task")}
            </p>
            <p className="pt-1 text-xs leading-relaxed text-muted-foreground">
              {t("Use /btw followed by a question.")}
            </p>
          </div>
        )}
        <section
          aria-label={t("Side question history")}
          className="space-y-2 border-t border-border/60 px-3 py-3"
        >
          <h3 className="text-2xs font-medium tracking-wide text-muted-foreground uppercase">
            {t("History")}
          </h3>
          {props.records.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("No side questions yet.")}</p>
          ) : (
            <ul className="space-y-1.5">
              {props.records.map((record) => {
                const latest = nativeSideQuestionLatestTurn(record);
                const selected = record.id === active?.id;
                return (
                  <li key={record.id}>
                    <button
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      onClick={() => props.onSelect(record.id)}
                      className={cn(
                        "flex w-full items-start justify-between gap-2 rounded-md border px-2.5 py-2 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selected
                          ? "border-primary/50 bg-accent/70"
                          : "border-border/60 hover:bg-accent/50",
                      )}
                    >
                      <span className="line-clamp-2 min-w-0 flex-1 break-words leading-relaxed">
                        {latest.question}
                      </span>
                      <StatusBadge status={latest.status} />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
      {active !== null ? (
        <div className="shrink-0 space-y-2 border-t border-border bg-background p-3">
          {feedback !== undefined ? (
            <p
              role={feedback.error === true ? "alert" : "status"}
              className={cn(
                "text-xs",
                feedback.error === true ? "text-destructive" : "text-muted-foreground",
              )}
            >
              {feedback.text}
            </p>
          ) : null}
          <label className="block">
            <span className="sr-only">{t("Ask a follow-up")}</span>
            <Textarea
              size="sm"
              value={followUp}
              onChange={(event) => setFollowUp(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  void submitFollowUp();
                }
              }}
              disabled={props.busy || running}
              rows={2}
              placeholder={t("Ask a follow-up")}
              aria-label={t("Ask a follow-up")}
            />
          </label>
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs text-muted-foreground">
              {running ? t("Wait for this answer to finish") : t("Ctrl/Cmd+Enter to send")}
            </span>
            <Button
              size="sm"
              disabled={props.busy || running || followUp.trim().length === 0}
              onClick={() => void submitFollowUp()}
            >
              <ArrowUpIcon aria-hidden />
              {t("Ask follow-up")}
            </Button>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
