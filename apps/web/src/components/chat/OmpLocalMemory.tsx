import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type OrchestrationV2OmpControlResult,
  type ThreadId,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useTranslation } from "../../i18n";
import { useEnvironmentScope } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { useOmpControl } from "./useOmpControl";

type LocalMemorySnapshot = NonNullable<OrchestrationV2OmpControlResult["localMemory"]>;
type MutationKind = "edit" | "delete";

type LessonEdit = {
  readonly revision: string;
  readonly target: string;
  readonly draft: string;
  readonly index: number | null;
};

function snapshotOf(next: LocalMemorySnapshot): LocalMemorySnapshot {
  return {
    revision: next.revision,
    lessons: [...next.lessons],
    ...(next.summary !== undefined ? { summary: next.summary } : {}),
  };
}

function reconcileEdit(current: LessonEdit | null, next: LocalMemorySnapshot): LessonEdit | null {
  if (current === null) return null;
  const matches = next.lessons.flatMap((lesson, index) =>
    lesson === current.target ? [index] : [],
  );
  if (matches.length === 1) {
    return current.index === matches[0] ? current : { ...current, index: matches[0] ?? null };
  }
  if (
    next.revision === current.revision &&
    current.index !== null &&
    next.lessons[current.index] === current.target
  ) {
    return current;
  }
  return current.index === null ? current : { ...current, index: null };
}

export function OmpLocalMemory({
  environmentId,
  threadId,
  writable,
  fullAccess,
  reloadKey,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly writable: boolean;
  readonly fullAccess: boolean;
  readonly reloadKey: number;
}) {
  const { t } = useTranslation();
  const canRead = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  if (!canRead) {
    return (
      <section
        aria-label={t("Local memory")}
        className="min-w-0 space-y-1 rounded border border-border/60 bg-muted/10 p-1.5"
        data-omp-local-memory
      >
        <h5 className="text-2xs font-medium text-muted-foreground">{t("Local memory")}</h5>
        <p className="min-w-0 text-xs text-muted-foreground break-words">
          {t("Local memory requires provider management permission.")}
        </p>
      </section>
    );
  }
  return (
    <LocalMemoryEditor
      environmentId={environmentId}
      threadId={threadId}
      writable={writable}
      fullAccess={fullAccess}
      reloadKey={reloadKey}
    />
  );
}

function LocalMemoryEditor({
  environmentId,
  threadId,
  writable,
  fullAccess,
  reloadKey,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly writable: boolean;
  readonly fullAccess: boolean;
  readonly reloadKey: number;
}) {
  const { t } = useTranslation();
  const runOmpControl = useOmpControl();
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>();
  const canWrite = writable && fullAccess;
  const [snapshot, setSnapshot] = useState<LocalMemorySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [editing, setEditing] = useState<LessonEdit | null>(null);
  const [pendingDeleteIndex, setPendingDeleteIndex] = useState<number | null>(null);
  const [mutation, setMutation] = useState<MutationKind | null>(null);
  const mountedRef = useRef(false);
  const loadedReloadKeyRef = useRef<number | null>(null);
  const loadTokenRef = useRef(0);
  const mutationTokenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadTokenRef.current++;
      mutationTokenRef.current++;
    };
  }, []);

  const load = useStableCallback(async () => {
    const token = ++loadTokenRef.current;
    setLoading(true);
    setError(null);
    const result = await runOmpControl({
      environmentId,
      input: { threadId, action: { type: "localMemoryRead" } },
    });
    if (!mountedRef.current || token !== loadTokenRef.current) return;
    setLoading(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setError(atomCommandFailureMessage(result) || t("Local memory request failed."));
      return;
    }
    const next = result.value.localMemory;
    if (next === undefined) {
      setError(t("Local memory is unavailable."));
      return;
    }
    const nextSnapshot = snapshotOf(next);
    setSnapshot(nextSnapshot);
    setPendingDeleteIndex(null);
    setEditing((current) => reconcileEdit(current, nextSnapshot));
  });

  useEffect(() => {
    if (loadedReloadKeyRef.current === reloadKey) return;
    loadedReloadKeyRef.current = reloadKey;
    void load();
    return () => {
      loadedReloadKeyRef.current = null;
    };
  }, [load, reloadKey]);

  const submitLesson = useStableCallback(
    async (kind: MutationKind, index: number, content: string | null) => {
      if (!canWrite || snapshot === null) return;
      const token = ++mutationTokenRef.current;
      setMutation(kind);
      setError(null);
      setFeedback(null);
      const result = await runOmpControl({
        environmentId,
        input: {
          threadId,
          action: { type: "localMemoryEdit", revision: snapshot.revision, index, content },
        },
      });
      if (!mountedRef.current || token !== mutationTokenRef.current) return;
      setMutation(null);
      if (result._tag === "Failure") {
        if (isAtomCommandInterrupted(result)) return;
        setError(atomCommandFailureMessage(result) || t("Local memory request failed."));
        return;
      }
      const next = result.value.localMemory;
      if (next !== undefined) {
        setSnapshot(snapshotOf(next));
      } else {
        void load();
      }
      if (kind === "edit") {
        setEditing(null);
        setFeedback(t("Lesson updated."));
      } else {
        setPendingDeleteIndex(null);
        setFeedback(t("Lesson removed."));
      }
    },
  );

  const startEdit = (index: number, content: string) => {
    if (!canWrite || snapshot === null) return;
    setEditing({
      revision: snapshot.revision,
      target: content,
      draft: content,
      index,
    });
    setPendingDeleteIndex(null);
    setError(null);
    setFeedback(null);
  };

  const cancelEdit = () => {
    if (mutation !== null) return;
    setEditing(null);
    setError(null);
  };

  const requestDelete = (index: number) => {
    if (!canWrite) return;
    setPendingDeleteIndex(index);
    setEditing(null);
    setError(null);
    setFeedback(null);
  };

  const cancelDelete = () => {
    if (mutation !== null) return;
    setPendingDeleteIndex(null);
    setError(null);
  };

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const summary = snapshot?.summary;
  const summaryMatches =
    summary !== undefined &&
    (normalizedQuery.length === 0 || summary.toLowerCase().includes(normalizedQuery));
  const visibleLessons =
    snapshot === null
      ? []
      : snapshot.lessons
          .map((content, index) => ({ content, index }))
          .filter(
            ({ content }) =>
              normalizedQuery.length === 0 || content.toLowerCase().includes(normalizedQuery),
          );
  const writeDisabled = mutation !== null || loading;
  const busy = mutation !== null;
  const activeEditIndex = editing?.index ?? null;
  const detachedDraft = editing !== null && editing.index === null ? editing.draft : null;

  return (
    <section
      aria-label={t("Local memory")}
      className="min-w-0 space-y-1.5 rounded border border-border/60 bg-muted/10 p-1.5"
      data-omp-local-memory
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <h5 className="text-2xs font-medium text-muted-foreground">{t("Local memory")}</h5>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={loading || mutation !== null}
          onClick={() => void load()}
        >
          {loading ? t("Refreshing…") : t("Refresh lessons")}
        </Button>
      </div>
      {error !== null ? (
        <p role="alert" className="min-w-0 text-xs text-destructive break-words">
          {error}
        </p>
      ) : null}
      {loading && snapshot === null ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("Loading local memory…")}
        </p>
      ) : null}
      {snapshot !== null && !writable ? (
        <p className="text-2xs text-muted-foreground">{t("Local memory is read-only.")}</p>
      ) : null}
      {snapshot !== null && writable && !fullAccess ? (
        <p className="text-2xs text-muted-foreground">
          {t("Switch to Full access with the Default interaction mode to edit or remove lessons.")}
        </p>
      ) : null}
      {snapshot !== null ? (
        <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
          <span>{t("Search local memory")}</span>
          <Input
            size="compact"
            aria-label={t("Search local memory")}
            placeholder={t("Search lessons and summary")}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
          />
        </label>
      ) : null}
      {summary !== undefined && summaryMatches ? (
        <div
          className="min-w-0 space-y-0.5 rounded border border-border/60 bg-muted/20 p-1.5"
          data-omp-local-memory-summary
        >
          <h6 className="text-2xs font-medium text-muted-foreground">{t("Memory summary")}</h6>
          <p className="min-w-0 text-xs whitespace-pre-wrap break-words">{summary}</p>
        </div>
      ) : null}
      {snapshot !== null ? (
        <div className="min-w-0 space-y-1" data-omp-local-memory-lessons>
          <h6 className="text-2xs font-medium text-muted-foreground">{t("Lessons")}</h6>
          {visibleLessons.length > 0 ? (
            <ul aria-label={t("Local memory lessons")} className="flex min-w-0 flex-col gap-1">
              {visibleLessons.map((item) => {
                const activeEdit =
                  editing !== null && editing.index === item.index ? editing : null;
                return (
                  <li
                    key={`${item.index}:${item.content}`}
                    className="min-w-0 space-y-1 rounded border border-border/60 bg-muted/20 px-2 py-1 text-xs"
                  >
                    {activeEdit !== null ? (
                      <div className="min-w-0 space-y-1">
                        <p className="min-w-0 text-muted-foreground whitespace-pre-wrap break-words">
                          {item.content}
                        </p>
                        <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
                          <span>{t("Edit lesson {number}", { number: item.index + 1 })}</span>
                          <Textarea
                            size="sm"
                            aria-label={t("Edit lesson")}
                            value={activeEdit.draft}
                            disabled={busy}
                            onChange={(event) =>
                              setEditing((current) =>
                                current !== null &&
                                current.index === item.index &&
                                current.target === item.content
                                  ? { ...current, draft: event.target.value }
                                  : current,
                              )
                            }
                          />
                        </label>
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={writeDisabled || activeEdit.draft.trim().length === 0}
                            onClick={() => {
                              if (activeEdit === null) return;
                              void submitLesson("edit", item.index, activeEdit.draft.trim());
                            }}
                          >
                            {mutation === "edit" ? t("Saving…") : t("Save lesson")}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={cancelEdit}
                          >
                            {t("Cancel")}
                          </Button>
                        </div>
                      </div>
                    ) : pendingDeleteIndex === item.index ? (
                      <div className="min-w-0 space-y-1">
                        <p className="min-w-0 whitespace-pre-wrap break-words">{item.content}</p>
                        <p className="text-2xs text-warning">{t("Remove this lesson?")}</p>
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="destructive-outline"
                            disabled={writeDisabled}
                            onClick={() => void submitLesson("delete", item.index, null)}
                          >
                            {mutation === "delete" ? t("Removing…") : t("Confirm remove")}
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={busy}
                            onClick={cancelDelete}
                          >
                            {t("Cancel")}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="min-w-0 whitespace-pre-wrap break-words">{item.content}</p>
                        {canWrite ? (
                          <div className="flex min-w-0 flex-wrap items-center gap-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              aria-label={t("Edit lesson {number}", { number: item.index + 1 })}
                              disabled={
                                writeDisabled ||
                                activeEditIndex !== null ||
                                pendingDeleteIndex !== null
                              }
                              onClick={() => startEdit(item.index, item.content)}
                            >
                              {t("Edit")}
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              aria-label={t("Remove lesson {number}", { number: item.index + 1 })}
                              disabled={
                                writeDisabled || editing !== null || pendingDeleteIndex !== null
                              }
                              onClick={() => requestDelete(item.index)}
                            >
                              {t("Remove")}
                            </Button>
                          </div>
                        ) : null}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : normalizedQuery.length > 0 ? (
            summaryMatches ? null : (
              <p className="text-xs text-muted-foreground">{t("No matching local memories.")}</p>
            )
          ) : (
            <p className="text-xs text-muted-foreground">{t("No lessons saved.")}</p>
          )}
          {detachedDraft !== null ? (
            <div
              className="min-w-0 space-y-1 rounded border border-warning/50 bg-warning/10 p-1.5"
              data-omp-local-memory-stale-draft
            >
              <p className="min-w-0 text-2xs text-warning break-words">
                {t(
                  "The lesson you were editing changed. Your unsaved draft was not applied; copy it, then choose a lesson to edit.",
                )}
              </p>
              <Textarea
                size="sm"
                readOnly
                aria-label={t("Unsaved lesson draft")}
                value={detachedDraft}
              />
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    if (detachedDraft === null) return;
                    copyToClipboard(detachedDraft, undefined);
                  }}
                >
                  {isCopied ? t("Copied") : t("Copy draft")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={cancelEdit}
                >
                  {t("Discard draft")}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
      {feedback !== null ? (
        <p role="status" className="text-2xs text-muted-foreground">
          {feedback}
        </p>
      ) : null}
    </section>
  );
}
