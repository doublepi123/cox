import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OrchestrationV2OmpControlResult, ThreadId } from "@t3tools/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { OmpLocalMemory } from "./OmpLocalMemory";
import { useOmpControl } from "./useOmpControl";
import { useThreadActionTurn } from "./useThreadActionTurn";

type MemoryStatus = NonNullable<OrchestrationV2OmpControlResult["memory"]>;
type MemoryMetadata = Omit<MemoryStatus, "items" | "stored" | "queued">;
type MemoryItem = NonNullable<MemoryStatus["items"]>[number];

function isActiveLocalMemory(memory: MemoryMetadata | null): memory is MemoryMetadata {
  return memory !== null && memory.active && memory.backend.trim().toLowerCase() === "local";
}

function metadataOf(memory: MemoryStatus): MemoryMetadata {
  return {
    backend: memory.backend,
    active: memory.active,
    writable: memory.writable,
    searchable: memory.searchable,
    ...(memory.scope !== undefined ? { scope: memory.scope } : {}),
    ...(memory.message !== undefined ? { message: memory.message } : {}),
  };
}

function mergeMetadata(previous: MemoryMetadata | null, next: MemoryMetadata): MemoryMetadata {
  const scope = next.scope ?? previous?.scope;
  return {
    backend: next.backend,
    active: next.active,
    writable: next.writable,
    searchable: next.searchable,
    ...(scope !== undefined ? { scope } : {}),
    ...(next.message !== undefined ? { message: next.message } : {}),
  };
}

type MemorySearchEntry = MemoryItem & { readonly key: string };

function memoryEntries(items: ReadonlyArray<MemoryItem>): ReadonlyArray<MemorySearchEntry> {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const identity = JSON.stringify([item.source ?? null, item.content]);
    const ordinal = seen.get(identity) ?? 0;
    seen.set(identity, ordinal + 1);
    return { ...item, key: `${ordinal}:${identity}` };
  });
}

export function OmpMemoryInspector(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  return (
    <OmpMemoryInspectorSession
      key={`${props.environmentId}:${props.threadId}`}
      environmentId={props.environmentId}
      threadId={props.threadId}
    />
  );
}

function OmpMemoryInspectorSession({
  environmentId,
  threadId,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { t } = useTranslation();
  const runOmpControl = useOmpControl();
  const turn = useThreadActionTurn(environmentId, threadId);
  const [memory, setMemory] = useState<MemoryMetadata | null>(null);
  const [localReloadKey, setLocalReloadKey] = useState(0);
  const [statusLoaded, setStatusLoaded] = useState(false);
  const [statusPending, setStatusPending] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchPending, setSearchPending] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [items, setItems] = useState<ReadonlyArray<MemoryItem>>([]);
  const [content, setContent] = useState("");
  const [savePending, setSavePending] = useState(false);
  const [saveOutcome, setSaveOutcome] = useState<{
    readonly stored?: number;
    readonly queued?: boolean;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(false);
  const statusTokenRef = useRef(0);
  const searchTokenRef = useRef(0);
  const saveTokenRef = useRef(0);
  const metadataTokenRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      statusTokenRef.current++;
      searchTokenRef.current++;
      saveTokenRef.current++;
      metadataTokenRef.current++;
    };
  }, []);

  const runStatus = useStableCallback(async () => {
    const token = ++statusTokenRef.current;
    const metadataToken = ++metadataTokenRef.current;
    setStatusPending(true);
    setError(null);
    const result = await runOmpControl({
      environmentId,
      input: { threadId, action: { type: "memoryStatus" } },
    });
    if (!mountedRef.current || token !== statusTokenRef.current) return;
    setStatusPending(false);
    setStatusLoaded(true);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setError(atomCommandFailureMessage(result) || t("Memory request failed."));
      return;
    }
    const next = result.value.memory;
    if (next === undefined) {
      if (metadataToken === metadataTokenRef.current) setMemory(null);
      return;
    }
    if (metadataToken !== metadataTokenRef.current) return;
    const metadata = metadataOf(next);
    setMemory((previous) => mergeMetadata(previous, metadata));
  });

  useEffect(() => {
    void runStatus();
  }, [runStatus]);

  const search = useStableCallback(async (event: FormEvent) => {
    event.preventDefault();
    const query = searchQuery.trim();
    if (query.length === 0) return;
    const token = ++searchTokenRef.current;
    const metadataToken = ++metadataTokenRef.current;
    setSearchPending(true);
    setError(null);
    const result = await runOmpControl({
      environmentId,
      input: { threadId, action: { type: "memorySearch", query } },
    });
    if (!mountedRef.current || token !== searchTokenRef.current) return;
    setSearchPending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setError(atomCommandFailureMessage(result) || t("Memory request failed."));
      return;
    }
    const next = result.value.memory;
    if (next !== undefined && metadataToken === metadataTokenRef.current) {
      const metadata = metadataOf(next);
      setMemory((previous) => mergeMetadata(previous, metadata));
    }
    setItems(next?.items ?? []);
    setHasSearched(true);
  });

  const save = useStableCallback(async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = content.trim();
    if (trimmed.length === 0) return;
    const token = ++saveTokenRef.current;
    const metadataToken = ++metadataTokenRef.current;
    setSavePending(true);
    setSaveOutcome(null);
    setError(null);
    const result = await runOmpControl({
      environmentId,
      input: { threadId, action: { type: "memorySave", content: trimmed } },
    });
    if (!mountedRef.current || token !== saveTokenRef.current) return;
    setSavePending(false);
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      setError(atomCommandFailureMessage(result) || t("Memory request failed."));
      return;
    }
    const next = result.value.memory;
    if (next !== undefined && metadataToken === metadataTokenRef.current) {
      const metadata = metadataOf(next);
      setMemory((previous) => mergeMetadata(previous, metadata));
    }
    setSaveOutcome({
      ...(next?.stored !== undefined ? { stored: next.stored } : {}),
      ...(next?.queued !== undefined ? { queued: next.queued } : {}),
    });
    setContent("");
    if (isActiveLocalMemory(memory)) setLocalReloadKey((value) => value + 1);
  });

  const backendOff =
    memory !== null && (memory.backend.trim().toLowerCase() === "off" || !memory.active);
  const localBackend = memory !== null && !backendOff && isActiveLocalMemory(memory);
  const searchable = memory !== null && !backendOff && memory.searchable && !localBackend;
  const writable = memory !== null && !backendOff && memory.writable;
  const searchDisabled = !searchable || searchPending || searchQuery.trim().length === 0;
  const saveDisabled = !writable || savePending || content.trim().length === 0;
  const saveMessage =
    saveOutcome === null
      ? null
      : saveOutcome.queued === true
        ? t("Memory save queued.")
        : saveOutcome.stored !== undefined && saveOutcome.stored > 1
          ? t("Saved {count} memories.", { count: saveOutcome.stored })
          : saveOutcome.stored === 1
            ? t("Saved 1 memory.")
            : t("Memory saved.");
  const memoryMessage = memory?.message;
  const memoryItems = memoryEntries(items);

  return (
    <section
      aria-label={t("Oh My Pi memory")}
      className="min-w-0 space-y-1.5 rounded-md border border-border/60 p-2"
      data-omp-memory-inspector
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <h4 className="text-2xs font-medium text-muted-foreground">{t("Oh My Pi memory")}</h4>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={statusPending}
          onClick={() => void runStatus()}
        >
          {statusPending ? t("Refreshing…") : t("Refresh memory")}
        </Button>
      </div>
      {error !== null ? (
        <p role="alert" className="min-w-0 text-xs text-destructive break-words">
          {error}
        </p>
      ) : null}
      {!statusLoaded && statusPending ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t("Loading memory…")}
        </p>
      ) : null}
      {statusLoaded && memory === null && error === null ? (
        <p className="text-xs text-muted-foreground">{t("Memory status is unavailable.")}</p>
      ) : null}
      {memory !== null ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
          <span className="min-w-0 truncate">
            {t("Backend: {backend}", { backend: memory.backend })}
          </span>
          {memory.scope !== undefined ? (
            <span className="min-w-0 truncate">{t("Scope: {scope}", { scope: memory.scope })}</span>
          ) : null}
        </div>
      ) : null}
      {backendOff ? (
        <p className="text-xs text-muted-foreground">{t("Memory is off for this session.")}</p>
      ) : null}
      {memoryMessage !== undefined ? (
        <p role="alert" className="min-w-0 text-xs text-warning break-words">
          {memoryMessage}
        </p>
      ) : null}
      {memory !== null && !backendOff && !memory.searchable && !localBackend ? (
        <p className="text-xs text-muted-foreground">
          {t("Search is not available for this memory backend.")}
        </p>
      ) : null}
      {memory !== null && !backendOff && !memory.writable && !localBackend ? (
        <p className="text-xs text-muted-foreground">
          {t("Saving is not available for this memory backend.")}
        </p>
      ) : null}
      {memory !== null && localBackend ? (
        <OmpLocalMemory
          environmentId={environmentId}
          threadId={threadId}
          writable={memory.writable}
          fullAccess={turn.fullAccess}
          reloadKey={localReloadKey}
        />
      ) : null}
      {searchable ? (
        <form className="flex min-w-0 flex-col gap-1" onSubmit={(event) => void search(event)}>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <div className="min-w-0 flex-1 basis-40">
              <Input
                size="compact"
                aria-label={t("Search memory")}
                placeholder={t("Search memory")}
                value={searchQuery}
                disabled={searchPending}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
            <Button type="submit" size="xs" variant="outline" disabled={searchDisabled}>
              {searchPending ? t("Searching…") : t("Search")}
            </Button>
          </div>
          {hasSearched && !searchPending ? (
            memoryItems.length > 0 ? (
              <ul aria-label={t("Memory search results")} className="flex min-w-0 flex-col gap-1">
                {memoryItems.map((item) => (
                  <li
                    key={item.key}
                    className="min-w-0 rounded border border-border/60 bg-muted/20 px-2 py-1 text-xs"
                  >
                    <p className="min-w-0 whitespace-pre-wrap break-words">{item.content}</p>
                    {item.source !== undefined ? (
                      <p className="min-w-0 truncate text-2xs text-muted-foreground">
                        {item.source}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">{t("No memories found.")}</p>
            )
          ) : null}
        </form>
      ) : null}
      {writable ? (
        <form className="flex min-w-0 flex-col gap-1" onSubmit={(event) => void save(event)}>
          <label className="flex min-w-0 flex-col gap-1 text-2xs text-muted-foreground">
            <span>{t("Memory to save")}</span>
            <Textarea
              size="sm"
              aria-label={t("Memory to save")}
              placeholder={t("Write a memory to save")}
              value={content}
              disabled={savePending}
              onChange={(event) => setContent(event.target.value)}
            />
          </label>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <Button type="submit" size="xs" variant="outline" disabled={saveDisabled}>
              {savePending ? t("Saving…") : t("Save to memory")}
            </Button>
            {saveMessage !== null ? (
              <span role="status" className="min-w-0 text-2xs text-muted-foreground">
                {saveMessage}
              </span>
            ) : null}
          </div>
        </form>
      ) : null}
    </section>
  );
}
