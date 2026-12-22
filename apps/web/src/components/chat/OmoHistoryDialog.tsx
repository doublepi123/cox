import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { OrchestrationV2OmoHistoryAction } from "@t3tools/contracts";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  DownloadIcon,
  PencilIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { translateCurrent, useTranslation } from "../../i18n";
import { useThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  omoHistoryBranchNeighbor,
  orderOmoHistoryBranches,
  type OmoHistorySnapshot,
} from "./omoHistory.logic";
import { closeOmoHistoryDialog, type OmoHistoryDialogRequest } from "./omoHistoryDialogStore";
import { useOmoHistoryExport } from "./useOmoHistoryExport";

const COMMAND_OPTIONS = { reportFailure: false, reportDefect: false };

type HistoryChange = Exclude<
  OrchestrationV2OmoHistoryAction,
  { readonly type: "inspect" | "export" }
>;

interface Feedback {
  readonly message: string;
  readonly detail?: string | undefined;
  readonly error?: boolean;
}

const OUTCOME_MESSAGES: Record<OmoHistorySnapshot["outcome"], string | null> = {
  inspected: null,
  edited: "Reply edited. The original reply stays on its own branch.",
  unchanged: "Nothing changed: the reply already has this text.",
  cancelled: "An extension cancelled this change. Nothing was written.",
  navigated: "Switched branch. Workspace files were not changed.",
  continued: "Continuing from the last reply.",
};

function failureDetail(result: AtomCommandResult<unknown, unknown>): string | undefined {
  if (result._tag !== "Failure") return undefined;
  const failure = squashAtomCommandFailure(result);
  return failure instanceof Error && failure.message ? failure.message : undefined;
}

export function OmoHistoryDialog({ request }: { readonly request: OmoHistoryDialogRequest }) {
  const { t } = useTranslation();
  const { threadRef } = request;
  const busy = threadRuntimeIsActive(useThreadShell(threadRef)?.runtime);
  const runHistory = useOrchestrationCommand(threadEnvironment.omoHistory, COMMAND_OPTIONS);
  const exportHistory = useOmoHistoryExport();
  const [snapshot, setSnapshot] = useState<OmoHistorySnapshot | null>(null);
  const [branchOrder, setBranchOrder] = useState<ReadonlyArray<string>>([]);
  const [pending, setPending] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [editing, setEditing] = useState<{
    readonly entryId: string;
    readonly text: string;
  } | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const requestedEdit = useRef(request.editEntryId);
  const open = useRef(false);
  const inFlight = useRef(0);
  const latestInspect = useRef(0);
  const branchHeadingId = useId();
  const messagesHeadingId = useId();

  const send = async (action: OrchestrationV2OmoHistoryAction) => {
    inFlight.current++;
    setPending(true);
    const result = await runHistory({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, action },
    });
    inFlight.current--;
    if (!open.current) return null;
    setPending(inFlight.current > 0);
    return result;
  };

  const accept = (next: OmoHistorySnapshot) => {
    setSnapshot(next);
    setBranchOrder((previous) => orderOmoHistoryBranches(previous, next.branches));
    const entryId = requestedEdit.current;
    if (entryId === undefined) return;
    requestedEdit.current = undefined;
    const reply = next.messages.find(
      (message) => message.role === "assistant" && message.id === entryId,
    );
    if (reply) setEditing({ entryId, text: reply.text });
    else setFeedback({ message: "That reply is no longer on the active branch." });
  };

  const inspect = useStableCallback(async (): Promise<OmoHistorySnapshot | null> => {
    const current = ++latestInspect.current;
    const result = await send({ type: "inspect" });
    if (result === null || current !== latestInspect.current) return null;
    if (result._tag === "Success" && result.value.type === "history") {
      accept(result.value);
      return result.value;
    }
    if (!isAtomCommandInterrupted(result)) {
      setFeedback({
        message: "Could not load session history.",
        detail: failureDetail(result),
        error: true,
      });
    }
    return null;
  });

  useEffect(() => {
    open.current = true;
    void inspect();
    return () => {
      open.current = false;
    };
  }, [inspect]);

  useEffect(() => {
    if (!busy) return;
    return () => {
      if (open.current) void inspect();
    };
  }, [inspect, busy]);

  const change = async (action: HistoryChange) => {
    if (pending || busy) return;
    setFeedback(null);
    const result = await send(action);
    if (result === null) return;
    latestInspect.current++;
    if (result._tag === "Success" && result.value.type === "history") {
      const next = result.value;
      accept(next);
      if (next.outcome === "continued") {
        toastManager.add({
          type: "success",
          title: translateCurrent("Continuing from the last reply."),
        });
        closeOmoHistoryDialog(request);
        return;
      }
      if (next.outcome === "edited") setEditing(null);
      const message = OUTCOME_MESSAGES[next.outcome];
      setFeedback(message === null ? null : { message });
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const unknown = isAtomCommandOutcomeUnknown(result);
    const detail = failureDetail(result);
    const refreshed = await inspect();
    setFeedback(
      unknown
        ? {
            message: "The result is unknown. History was refreshed; check it before trying again.",
            error: true,
          }
        : refreshed !== null && refreshed.leafId !== action.expectedLeafId
          ? {
              message:
                "The conversation changed before this change was applied. History was refreshed; review it and try again.",
              error: true,
            }
          : { message: "History was not changed.", detail, error: true },
    );
  };

  const exportHtml = async () => {
    setExporting(true);
    await exportHistory(threadRef);
    setExporting(false);
  };

  const leafId = snapshot?.leafId ?? null;
  const canChange = snapshot !== null && !busy && !pending;
  const position = leafId === null ? 0 : branchOrder.indexOf(leafId) + 1;
  const currentBranch = snapshot?.branches.find((branch) => branch.entryId === leafId);
  const canCycle = canChange && omoHistoryBranchNeighbor(branchOrder, leafId, 1) !== null;
  const goToBranch = (step: 1 | -1) => {
    const entryId = omoHistoryBranchNeighbor(branchOrder, leafId, step);
    if (entryId !== null) void change({ type: "resume", entryId, expectedLeafId: leafId });
  };
  const editingLost =
    editing !== null &&
    snapshot !== null &&
    !snapshot.messages.some(
      (message) => message.role === "assistant" && message.id === editing.entryId,
    );
  const close = () => closeOmoHistoryDialog(request);

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogPopup width="2xl">
        <DialogHeader>
          <DialogTitle>{t("Session history")}</DialogTitle>
          <DialogDescription>
            {t(
              "Edit replies on the active branch, continue from the last reply, or switch between branch tips.",
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {snapshot === null ? null : (
            <>
              <section
                aria-labelledby={branchHeadingId}
                className="space-y-2 rounded-lg border bg-muted/40 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 id={branchHeadingId} className="font-medium text-sm">
                    {t("Branch")}
                  </h3>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="outline"
                      aria-label={t("Previous branch")}
                      disabled={!canCycle}
                      onClick={() => goToBranch(-1)}
                    >
                      <ChevronLeftIcon />
                    </Button>
                    <span aria-live="polite" className="min-w-16 text-center text-sm tabular-nums">
                      {position > 0
                        ? t("Branch {position} of {count}", {
                            position,
                            count: branchOrder.length,
                          })
                        : t("No branch selected")}
                    </span>
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="outline"
                      aria-label={t("Next branch")}
                      disabled={!canCycle}
                      onClick={() => goToBranch(1)}
                    >
                      <ChevronRightIcon />
                    </Button>
                  </div>
                </div>
                {currentBranch?.label ? (
                  <p dir="auto" className="truncate text-sm">
                    {currentBranch.label}
                  </p>
                ) : null}
                <p className="text-muted-foreground text-xs">
                  {t(
                    "Switching branches changes only the conversation context. Workspace files stay as they are; checkpoint rollback is the separate way to restore files.",
                  )}
                </p>
              </section>
              <section aria-labelledby={messagesHeadingId} className="space-y-2">
                <h3 id={messagesHeadingId} className="font-medium text-sm">
                  {t("Active branch")}
                </h3>
                {snapshot.messages.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    {t("This branch has no messages yet.")}
                  </p>
                ) : (
                  <ol className="max-h-56 space-y-2 overflow-y-auto overscroll-contain sm:max-h-[50vh]">
                    {snapshot.messages.map((message) => (
                      <li key={message.id} className="rounded-lg border px-3 py-2">
                        <div className="flex min-h-6 items-center justify-between gap-2">
                          <span className="font-medium text-muted-foreground text-xs">
                            {message.role === "assistant" ? t("Assistant") : t("User")}
                          </span>
                          {message.role === "assistant" && editing?.entryId !== message.id ? (
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              disabled={pending}
                              onClick={() =>
                                setEditing({ entryId: message.id, text: message.text })
                              }
                            >
                              <PencilIcon />
                              {t("Edit reply")}
                            </Button>
                          ) : null}
                        </div>
                        {editing?.entryId === message.id ? (
                          <form
                            className="mt-2 space-y-2"
                            onSubmit={(event) => {
                              event.preventDefault();
                              if (leafId === null || editing.text.trim().length === 0) return;
                              void change({
                                type: "edit",
                                entryId: editing.entryId,
                                text: editing.text,
                                expectedLeafId: leafId,
                              });
                            }}
                          >
                            <Textarea
                              autoFocus
                              dir="auto"
                              aria-label={t("Reply text")}
                              value={editing.text}
                              disabled={pending}
                              onChange={(event) =>
                                setEditing({
                                  entryId: message.id,
                                  text: event.currentTarget.value,
                                })
                              }
                            />
                            <div className="flex flex-wrap justify-end gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={pending}
                                onClick={() => setEditing(null)}
                              >
                                {t("Cancel")}
                              </Button>
                              <Button
                                type="submit"
                                size="sm"
                                disabled={
                                  !canChange || leafId === null || editing.text.trim().length === 0
                                }
                              >
                                {t("Save reply")}
                              </Button>
                            </div>
                          </form>
                        ) : (
                          <p
                            dir="auto"
                            className="mt-1 line-clamp-4 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]"
                          >
                            {message.text}
                          </p>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            </>
          )}
        </DialogPanel>
        <div className="space-y-1 px-6 pb-3 text-sm empty:hidden">
          <p role="status" className="text-muted-foreground empty:hidden">
            {snapshot === null && pending ? t("Loading session history…") : null}
            {busy ? t("Wait for the current turn to finish before changing history.") : null}
            {editingLost ? t("That reply is no longer on the active branch.") : null}
            {feedback && !feedback.error ? t(feedback.message) : null}
          </p>
          <p role="alert" className="text-destructive empty:hidden">
            {feedback?.error ? t(feedback.message) : null}
            {feedback?.error && feedback.detail ? ` ${feedback.detail}` : null}
          </p>
        </div>
        <DialogFooter layout="between">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => void inspect()}
          >
            <RefreshCwIcon />
            {t("Refresh")}
          </Button>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              flexible
              disabled={exporting}
              onClick={() => void exportHtml()}
            >
              <DownloadIcon />
              {t("Export HTML")}
            </Button>
            {snapshot?.canContinue ? (
              <Button
                type="button"
                size="sm"
                flexible
                disabled={!canChange || leafId === null}
                onClick={() => {
                  if (leafId !== null) void change({ type: "continue", expectedLeafId: leafId });
                }}
              >
                {t("Continue")}
              </Button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
