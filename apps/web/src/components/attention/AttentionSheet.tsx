import { useNavigate } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { lazy, Suspense, useState, useRef, useLayoutEffect } from "react";
import { useTranslation } from "~/i18n";
import { useEnvironmentIdentities, usePrimaryEnvironmentId } from "~/state/environments";
import { buildThreadRouteParams } from "~/threadRoutes";
import { ProjectKnowledgeSheet } from "../knowledge/KnowledgeLauncher";
import { openTodoDetails } from "../knowledge/taskViewEvents";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { useAttention } from "./attentionEvents";
import { WorkflowArchiveButton } from "../workflows/WorkflowArchiveButton";
import { nextAttentionKey } from "./attentionQueue";
import { useAttentionRows, type AttentionItem } from "./TaskAttentionButton";

const Question = lazy(() =>
  import("../workflows/WorkflowRunFeed").then((m) => ({ default: m.WorkflowQuestionCard })),
);
const ThreadActions = lazy(() =>
  import("./ThreadAttentionActions").then((m) => ({ default: m.ThreadAttentionActions })),
);

export function AttentionSheet() {
  const primary = usePrimaryEnvironmentId();
  const target = useAttention((s) => s.environmentId) ?? primary;
  return target ? <Queue key={target} environmentId={target} /> : null;
}

function Queue({ environmentId }: { environmentId: EnvironmentId }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const environments = useEnvironmentIdentities();
  const { filter, rows, online, incomplete, projects, archived } = useAttentionRows(environmentId);
  const [selection, setSelection] = useState<{ key: string; order: string[] } | null>(null);
  const [review, setReview] = useState<Extract<AttentionItem, { kind: "review" }> | null>(null);
  const [resolved, setResolved] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const resume = useAttention((s) => s.resume);
  useLayoutEffect(() => {
    if (!resume || selection || !list.current || !rows.length) return;
    const container = list.current;
    container.scrollTop = resume.top;
    const button = Array.from(container.querySelectorAll("button")).find(
      (b) => b.dataset.key === resume.key,
    );
    (button ?? container).focus({ preventScroll: true });
    useAttention.setState({ resume: null });
  }, [resume, selection, rows.length]);
  const leaveQueue = () =>
    useAttention.setState({
      open: false,
      returning: true,
      environmentId,
      resume: selection ? { key: selection.key, top: scroll.current } : null,
    });
  const active = rows.find((item) => item.key === selection?.key);
  const archivedRun = selection ? archived.get(selection.key) : undefined;
  const hasNext = rows.some((item) => item.key !== selection?.key);
  const openThread = (ref: ScopedThreadRef) => {
    leaveQueue();
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  };
  const choose = (key: string) => {
    setResolved("");
    setSelection({ key, order: rows.map((r) => r.key) });
  };
  const advance = () => {
    if (!selection) return;
    const next =
      nextAttentionKey(selection.order, selection.key, new Set(rows.map((r) => r.key))) ??
      rows.find((r) => r.key !== selection.key)?.key;
    if (next) choose(next);
    else setSelection(null);
  };
  const openSource = (item: AttentionItem) => {
    if (item.kind === "thread") return openThread(item.ref);
    if (item.kind === "review") {
      openTodoDetails({ environmentId, projectId: item.projectId, entryId: item.id });
      setReview(item);
      return;
    }
    leaveQueue();
    void navigate({ to: "/workflows", search: { env: environmentId, run: item.runId } });
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) useAttention.setState({ open: false, returning: false, resume: null });
      }}
    >
      <SheetPopup side="right" variant="right-panel" width="wide">
        <SheetHeader>
          <SheetTitle>{t("Action inbox")}</SheetTitle>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="truncate">
              {environments.find((e) => e.environmentId === environmentId)?.label}
            </span>
            <select
              aria-label={t("Project")}
              value={filter}
              className="min-h-11 min-w-0 max-w-full rounded-md border bg-background px-2 sm:min-h-8"
              onChange={(e) => {
                useAttention.setState({ filter: e.target.value, environmentId });
                setSelection(null);
              }}
            >
              <option value="">{t("All projects")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            <span className="text-xs text-muted-foreground">{t("Grouped by source")}</span>
          </div>
          {(!online || incomplete) && (
            <p role="status" className="text-xs text-muted-foreground">
              {online ? t("Some sources are unavailable.") : t("Offline")}
            </p>
          )}
          <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row">
            <div
              ref={list}
              tabIndex={-1}
              onScroll={(event) => {
                if (event.currentTarget.clientHeight)
                  scroll.current = event.currentTarget.scrollTop;
              }}
              className={`min-h-0 min-w-0 flex-1 divide-y overflow-auto ${selection ? "hidden md:block" : ""}`}
            >
              {rows.length === 0 && online && !incomplete && (
                <p className="py-8 text-center text-sm text-muted-foreground">
                  {t("No decisions pending")}
                </p>
              )}
              {rows.map((item) => (
                <button
                  key={item.key}
                  data-key={item.key}
                  type="button"
                  className="grid w-full gap-1 rounded-md px-2 py-3 text-start text-sm hover:bg-accent aria-pressed:bg-muted"
                  aria-pressed={active?.key === item.key}
                  onClick={() => choose(item.key)}
                >
                  <span className="truncate text-xs text-muted-foreground">
                    {projects.find((p) => p.id === item.projectId)?.title ?? t("Workflow")} ·{" "}
                    {item.label} ·{" "}
                    <time dateTime={item.at}>{new Date(item.at).toLocaleString()}</time>
                  </span>
                  <span className="wrap-anywhere">{item.title}</span>
                </button>
              ))}
            </div>
            {selection && (
              <div className="min-h-0 min-w-0 flex-1 space-y-3 overflow-auto text-sm">
                <div className="flex justify-between gap-2">
                  <Button
                    variant="ghost"
                    size="sm-touch"
                    onClick={() => {
                      useAttention.setState({
                        resume: { key: selection.key, top: scroll.current },
                      });
                      setSelection(null);
                    }}
                  >
                    {t("Back")}
                  </Button>
                  {hasNext ? (
                    <Button variant="outline" size="sm-touch" onClick={advance}>
                      {t("Next")}
                    </Button>
                  ) : archivedRun ? (
                    <Button
                      size="sm-touch"
                      onClick={() =>
                        useAttention.setState({ open: false, returning: false, resume: null })
                      }
                    >
                      {t("Done")}
                    </Button>
                  ) : null}
                </div>
                {!online ? (
                  <p>{t("Offline")}</p>
                ) : archivedRun ? (
                  <div className="grid justify-items-start gap-2">
                    <h3 className="font-medium wrap-anywhere">
                      {archivedRun.title || archivedRun.workflow}
                    </h3>
                    <p role="status">{t("Run archived. History and logs are kept.")}</p>
                    <WorkflowArchiveButton environmentId={environmentId} run={archivedRun} undo />
                  </div>
                ) : !active || active.key === resolved ? (
                  <p role="status">{t("Request closed or already handled.")}</p>
                ) : (
                  <>
                    <h3 className="font-medium wrap-anywhere">{active.title}</h3>
                    {active.kind === "workflow" && active.run?.detail && (
                      <p className="max-h-48 overflow-auto whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                        {active.run.detail}
                      </p>
                    )}
                    <Button variant="outline" size="sm-touch" onClick={() => openSource(active)}>
                      {active.kind === "review"
                        ? t("Review result")
                        : active.kind === "thread"
                          ? t("Open thread")
                          : t("Open run")}
                    </Button>
                    {active.kind === "workflow" && active.run && (
                      <WorkflowArchiveButton environmentId={environmentId} run={active.run} />
                    )}
                    <Suspense key={active.key} fallback={<p>{t("Loading…")}</p>}>
                      {active.kind === "thread" && (
                        <ThreadActions
                          threadRef={active.ref}
                          onResolved={() => setResolved(active.key)}
                        />
                      )}
                      {active.kind === "workflow" && active.question && (
                        <Question
                          question={active.question}
                          environmentId={environmentId}
                          onOpenThread={(thread) =>
                            openThread(
                              scopeThreadRef(
                                thread.environmentId
                                  ? EnvironmentId.make(thread.environmentId)
                                  : environmentId,
                                ThreadId.make(thread.threadId),
                              ),
                            )
                          }
                        />
                      )}
                    </Suspense>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
        {review && (
          <ProjectKnowledgeSheet
            environmentId={environmentId}
            projectId={review.projectId}
            initialEntryId={review.id}
            onClose={() => setReview(null)}
          />
        )}
      </SheetPopup>
    </Sheet>
  );
}
