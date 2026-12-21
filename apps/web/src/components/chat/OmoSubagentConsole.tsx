import { isAtomCommandOutcomeUnknown } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  NodeId,
  OrchestrationV2OmoSubagentConsoleResult,
  ThreadId,
} from "@t3tools/contracts";
import { useEffect, useId, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useFormattingLocale, useTranslation } from "../../i18n";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

const COMMAND_OPTIONS = { reportFailure: false, reportDefect: false };

export function OmoSubagentConsole({
  environmentId,
  threadId,
  subagentId,
  inactive = false,
  reportedUsage,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly subagentId: NodeId;
  readonly inactive?: boolean;
  readonly reportedUsage?:
    | Pick<OrchestrationV2OmoSubagentConsoleResult, "totalTokens" | "outputTokens">
    | null
    | undefined;
}) {
  const { t } = useTranslation();
  const locale = useFormattingLocale();
  const runConsole = useAtomCommand(threadEnvironment.omoSubagentConsole, COMMAND_OPTIONS);
  const interrupt = useAtomCommand(threadEnvironment.interruptTurn, COMMAND_OPTIONS);
  const [snapshot, setSnapshot] = useState<OrchestrationV2OmoSubagentConsoleResult | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(true);
  const [feedback, setFeedback] = useState<{ readonly text: string; readonly error?: boolean }>();
  const lock = useRef(false);
  const generation = useRef(0);
  const messageId = useId();
  const inspect = useStableCallback(
    async (
      targetEnvironmentId: EnvironmentId,
      targetThreadId: ThreadId,
      targetSubagentId: NodeId,
    ) => {
      if (lock.current) return;
      const current = ++generation.current;
      lock.current = true;
      setBusy(true);
      setFeedback(undefined);
      const result = await runConsole({
        environmentId: targetEnvironmentId,
        input: { threadId: targetThreadId, subagentId: targetSubagentId, action: "inspect" },
      });
      if (current !== generation.current) return;
      lock.current = false;
      setBusy(false);
      if (result._tag === "Success") {
        setSnapshot(result.value);
      } else {
        setSnapshot(null);
        setFeedback({ text: t("Subagent details are unavailable."), error: true });
      }
    },
  );
  useEffect(() => {
    void inspect(environmentId, threadId, subagentId);
    return () => {
      generation.current++;
      lock.current = false;
    };
  }, [inspect, environmentId, threadId, subagentId]);

  const loadMore = async () => {
    if (lock.current || snapshot?.transcriptNextByte === undefined) return;
    const current = ++generation.current;
    lock.current = true;
    setBusy(true);
    setFeedback(undefined);
    const result = await runConsole({
      environmentId,
      input: {
        threadId,
        subagentId,
        action: "inspect",
        transcriptFromByte: snapshot.transcriptNextByte,
      },
    });
    if (current !== generation.current) return;
    lock.current = false;
    setBusy(false);
    if (result._tag === "Success") {
      const next = result.value;
      setSnapshot((previous) => {
        if (previous === null) return next;
        const previousEntries = previous.transcript?.entries ?? [];
        const offset = previousEntries.length;
        const continuation = (next.transcript?.entries ?? []).map((entry) => ({
          ...entry,
          index: offset + entry.index,
        }));
        const transcript = next.transcript
          ? {
              entries: [...previousEntries, ...continuation],
              truncated: next.transcript.truncated,
            }
          : previous.transcript;
        return {
          ...next,
          ...(transcript === undefined ? {} : { transcript }),
        };
      });
    } else {
      setFeedback({ text: t("Subagent details are unavailable."), error: true });
    }
  };

  const act = async (action: "send" | "stop" | "redispatch") => {
    if (lock.current || inactive || snapshot === null) return;
    const text = message.trim();
    if (action === "send" && (!snapshot.canSend || !text)) return;
    if (action === "stop" && !snapshot.canStop) return;
    if (action === "redispatch" && snapshot.canRedispatch !== true) return;
    lock.current = true;
    setBusy(true);
    setFeedback(undefined);
    const current = ++generation.current;
    const result =
      action === "stop"
        ? await interrupt({ environmentId, input: { threadId, subagentId } })
        : action === "send"
          ? await runConsole({
              environmentId,
              input: { threadId, subagentId, action: "send", message: text },
            })
          : await runConsole({
              environmentId,
              input: { threadId, subagentId, action: "redispatch" },
            });
    if (current !== generation.current) return;
    lock.current = false;
    setBusy(false);
    if (result._tag === "Success") {
      if (action === "send") setMessage("");
      else if (action === "stop") setSnapshot({ ...snapshot, canSend: false, canStop: false });
      else setSnapshot({ ...snapshot, canRedispatch: false });
      setFeedback({
        text:
          action === "send"
            ? t("Message accepted for this subagent.")
            : action === "stop"
              ? t("Stop requested for this subagent.")
              : t("Redispatch requested for this subagent."),
      });
    } else {
      setSnapshot({ ...snapshot, canSend: false, canStop: false });
      setFeedback({
        text: isAtomCommandOutcomeUnknown(result)
          ? t("Outcome unknown. Refresh details before trying again.")
          : t("Subagent action was not confirmed. Refresh details before trying again."),
        error: true,
      });
    }
  };

  const transcript = snapshot?.transcript;
  const formatNumber = (value: number | undefined) =>
    value === undefined ? t("Not reported") : value.toLocaleString(locale);
  return (
    <section
      aria-label={t("Subagent console")}
      className="space-y-2 border-t border-border/60 px-2.5 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-1">
        <span className="font-medium">{t("Subagent console")}</span>
        <Button
          type="button"
          size="compact"
          variant="ghost"
          disabled={busy}
          onClick={() => void inspect(environmentId, threadId, subagentId)}
        >
          {t("Refresh details")}
        </Button>
      </div>
      {busy && snapshot === null ? <p role="status">{t("Loading subagent details…")}</p> : null}
      {snapshot ? (
        <div className="space-y-1 text-muted-foreground">
          {reportedUsage === undefined ||
          (snapshot.totalTokens !== undefined && reportedUsage?.totalTokens === undefined) ? (
            <div>{t("Total tokens: {count}", { count: formatNumber(snapshot.totalTokens) })}</div>
          ) : null}
          {reportedUsage === undefined ||
          (snapshot.outputTokens !== undefined && reportedUsage?.outputTokens === undefined) ? (
            <div>{t("Output tokens: {count}", { count: formatNumber(snapshot.outputTokens) })}</div>
          ) : null}
          {transcript?.entries.length ? (
            <ol className="max-h-48 overflow-y-auto overscroll-contain rounded-md border border-border/60 p-2">
              {transcript.entries.map((entry) => (
                <li
                  key={entry.index}
                  className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                >
                  {entry.kind === "tool" ? (
                    <span className="grid gap-0.5">
                      {entry.toolName ? (
                        <span className="font-medium">{entry.toolName}</span>
                      ) : null}
                      {entry.text !== entry.toolName ? (
                        <span className="font-mono text-2xs">{entry.text}</span>
                      ) : null}
                    </span>
                  ) : (
                    entry.text
                  )}
                </li>
              ))}
            </ol>
          ) : (
            <p>{t("No subagent transcript was reported.")}</p>
          )}
          {transcript?.truncated ? (
            <p>{t("The engine returned only part of this transcript.")}</p>
          ) : null}
          {snapshot.transcriptNextByte !== undefined ? (
            <Button
              type="button"
              size="compact"
              variant="ghost"
              disabled={busy}
              onClick={() => void loadMore()}
            >
              {t("Load more")}
            </Button>
          ) : null}
          {!snapshot.canSend && !snapshot.canStop && !snapshot.canRedispatch ? (
            <p>{t("This subagent is read-only.")}</p>
          ) : null}
        </div>
      ) : null}
      {!inactive && (snapshot?.canSend || snapshot?.canStop || snapshot?.canRedispatch) ? (
        <div className="space-y-1">
          {snapshot.canSend ? (
            <div>
              <label htmlFor={messageId}>{t("Message this subagent")}</label>
              <textarea
                id={messageId}
                className="mt-1 min-h-12 w-full rounded-md border border-border bg-background p-1.5"
                value={message}
                maxLength={32_000}
                disabled={busy}
                onChange={(event) => setMessage(event.currentTarget.value)}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {snapshot.canSend ? (
              <Button
                type="button"
                size="compact"
                disabled={busy || !message.trim()}
                onClick={() => void act("send")}
              >
                {t("Send to subagent")}
              </Button>
            ) : null}
            {snapshot.canStop ? (
              <Button
                type="button"
                size="compact"
                variant="destructive-outline"
                disabled={busy}
                onClick={() => void act("stop")}
              >
                {t("Stop only this subagent")}
              </Button>
            ) : null}
            {snapshot.canRedispatch ? (
              <Button
                type="button"
                size="compact"
                variant="outline"
                disabled={busy}
                onClick={() => void act("redispatch")}
              >
                {t("Redispatch subagent")}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {feedback ? <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p> : null}
    </section>
  );
}
