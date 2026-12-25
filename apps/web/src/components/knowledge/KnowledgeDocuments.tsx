import {
  AuthOrchestrationOperateScope,
  AuthProvidersManageScope,
  isUnsafeKnowledgeMemory,
  type KnowledgeEntry,
  type KnowledgeFields,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import {
  BotIcon,
  FileTextIcon,
  GitBranchIcon,
  MessageSquareIcon,
  PinIcon,
  PlusIcon,
  SparklesIcon,
  TriangleAlertIcon,
  UploadIcon,
  WandSparklesIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import { useEnvironmentScope } from "~/state/session";
import { createMarkdownRenderer } from "../chat/markdownRenderer";
import { RelativeTime } from "../RelativeTime";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { KnowledgeEditor, PlanProgress, DocumentMenu } from "./KnowledgeEditor";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import { MemoryMaintenance } from "./MemoryMaintenance";
import { type KnowledgeActions, useKnowledgeActions } from "./useKnowledgeActions";

const Seen = Schema.Record(Schema.String, Schema.String);
const preview = createMarkdownRenderer({
  markdown: {
    math: false,
    breaks: true,
    escapeHtml: true,
    insights: false,
    extensions: { inert: true },
  },
  components: {},
  urlTransform: () => "",
});

function AddDocument({
  section,
  storageKey,
  personal,
  onCreated,
}: {
  section: KnowledgeSectionProps;
  storageKey: string;
  personal: boolean;
  onCreated: (entry: KnowledgeEntry) => void;
}) {
  const { t } = useTranslation();
  const { kind, data, mutate, saving } = section;
  const [value, setValue] = useLocalStorage(storageKey, "", Schema.String);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const placeholder =
    kind === "plan"
      ? t("Plan title")
      : kind === "note"
        ? t("Add a note")
        : kind === "decision"
          ? t("Record a decision")
          : t("Add a memory");

  async function create(file?: File) {
    if (busy || saving) return;
    setBusy(true);
    setError(null);
    await (async () => {
      let fields: KnowledgeFields;
      if (file) {
        if (!/\.(md|txt)$/i.test(file.name) || file.size > 512_000) {
          setError(t("Choose a .md or .txt file of up to 128,000 characters."));
          return;
        }
        const body = (await file.text()).replace(/\r\n?/g, "\n");
        if (body.length > 128_000 || body.includes("\0")) {
          setError(t("Choose a .md or .txt file of up to 128,000 characters."));
          return;
        }
        const heading = /^#\s+([^\n]+)/.exec(body.trimStart())?.[1]?.trim();
        fields = {
          kind,
          title: (heading || file.name.replace(/\.[^.]+$/, "").trim() || file.name).slice(0, 240),
          body,
        };
      } else {
        const text = value.trimStart();
        const split = text.indexOf("\n");
        const title = (split < 0 ? text : text.slice(0, split)).trim();
        if (!title) return;
        if (title.length > 240) {
          setError(t("The first line is the title. Keep it within 240 characters."));
          return;
        }
        fields = {
          kind,
          title,
          body: split < 0 ? "" : text.slice(split + 1),
          ...(kind === "memory" ? { personal } : {}),
        };
      }
      const next = await mutate({ type: "create", fields }, data.revision);
      if (!file) setValue((current) => (current === value ? "" : current));
      const existing = new Set(data.entries.map((entry) => entry.id));
      const created = next.entries.find((entry) => entry.kind === kind && !existing.has(entry.id));
      if (created) onCreated(created);
    })()
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : t("Could not add entry."));
      })
      .finally(() => setBusy(false));
  }

  return (
    <div className="p-2.5">
      <div className="flex items-end gap-1 rounded-xl border bg-background p-1 shadow-xs focus-within:border-ring">
        <textarea
          aria-label={placeholder}
          className="field-sizing-content max-h-36 min-h-8 min-w-0 flex-1 resize-none px-2 py-1.5 text-sm outline-none placeholder:text-placeholder"
          placeholder={placeholder}
          rows={1}
          value={value}
          maxLength={kind === "plan" ? 240 : 128_000}
          onChange={(event) => setValue(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void create();
            }
          }}
        />
        {kind === "plan" && (
          <>
            <input
              hidden
              type="file"
              accept=".md,.txt"
              aria-label={t("Plan file")}
              ref={picker}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void create(file);
              }}
            />
            <SharedTooltipTrigger
              label={t("Import plan (.md or .txt)")}
              render={
                <Button
                  aria-label={t("Import plan")}
                  size="icon-sm"
                  variant="ghost-muted"
                  disabled={busy || saving}
                  onClick={() => picker.current?.click()}
                >
                  <UploadIcon />
                </Button>
              }
            />
          </>
        )}
        <Button size="sm" disabled={busy || saving || !value.trim()} onClick={() => void create()}>
          <PlusIcon />
          {t("Add")}
        </Button>
      </div>
      {error && (
        <p role="alert" className="mt-1 text-xs text-destructive-foreground">
          {error}
        </p>
      )}
    </div>
  );
}

function DocumentPreview({ text }: { text: string }) {
  const body = preview.parse(text.slice(0, 280));
  preview.remember(body);
  return (
    <div className="pointer-events-none line-clamp-2 text-xs leading-5 wrap-anywhere text-muted-foreground [&_pre]:whitespace-pre-wrap">
      {preview.element(body)}
    </div>
  );
}

function DocumentRow({
  section,
  entry,
  pinned,
  seen,
  onOpen,
  onError,
}: {
  section: KnowledgeSectionProps;
  entry: KnowledgeEntry;
  pinned: boolean;
  seen: string | undefined;
  onOpen: () => void;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const active = section.selectedId === entry.id;
  const unsafe = entry.kind === "memory" && isUnsafeKnowledgeMemory(entry);
  return (
    <li
      className={cn(
        "group/entry relative space-y-1.5 rounded-xl border p-3 [content-visibility:auto] [contain-intrinsic-size:auto_6rem] hover:bg-accent/50",
        active ? "border-primary/35 bg-primary/5" : "border-border/70",
      )}
    >
      <div className="flex items-start gap-1">
        <button
          type="button"
          aria-current={active || undefined}
          onClick={onOpen}
          className="line-clamp-2 min-w-0 flex-1 cursor-pointer text-start text-sm font-medium wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        >
          {entry.title}
        </button>
        {pinned && (
          <PinIcon
            aria-label={t("In session context")}
            className="size-3.5 shrink-0 text-primary"
          />
        )}
        {!active && (
          <div className="relative -my-1.5 -me-1.5">
            <DocumentMenu
              section={section}
              entry={entry}
              disabled={section.saving}
              onError={onError}
            />
          </div>
        )}
      </div>
      {entry.body && <DocumentPreview text={entry.body} />}
      {entry.kind === "plan" && <PlanProgress body={entry.body} />}
      <div className="pointer-events-none flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
        {entry.kind === "memory" && !active && seen !== entry.updatedAt && (
          <Badge variant="info" size="sm">
            {seen ? t("Changed") : t("New")}
          </Badge>
        )}
        {unsafe && (
          <Badge variant="warning" size="sm">
            <TriangleAlertIcon />
            {t("Not sent to agents")}
          </Badge>
        )}
        {entry.author === "agent" && (
          <Badge variant="secondary" size="sm">
            <BotIcon />
            {t("Agent")}
          </Badge>
        )}
        {entry.category && (
          <span className="max-w-full truncate text-foreground/80">{entry.category}</span>
        )}
        {entry.source && <span>{t("From chat")}</span>}
        {entry.shared && <GitBranchIcon className="size-3" aria-label={t("In repository")} />}
        {entry.comments.length > 0 && (
          <span className="inline-flex items-center gap-1">
            <MessageSquareIcon className="size-3" />
            {entry.comments.length}
          </span>
        )}
        <span className="ms-auto">
          <RelativeTime timestamp={entry.updatedAt} />
        </span>
      </div>
    </li>
  );
}

export function KnowledgeDocuments(section: KnowledgeSectionProps) {
  const actions = useKnowledgeActions(section);
  const permissionScope =
    section.kind === "memory" && section.canWrite ? section.environmentId : null;
  const canMaintainMemory = useEnvironmentScope(permissionScope, AuthProvidersManageScope);
  const canOperate = useEnvironmentScope(permissionScope, AuthOrchestrationOperateScope);
  return (
    <KnowledgeDocumentsView
      {...section}
      actions={actions}
      canMaintainMemory={canMaintainMemory && canOperate}
    />
  );
}

export function KnowledgeDocumentsView(
  section: KnowledgeSectionProps & { actions: KnowledgeActions; canMaintainMemory?: boolean },
) {
  const { t } = useTranslation();
  const {
    actions,
    data,
    environmentId,
    projectId,
    kind,
    selectedId,
    select,
    query,
    canWrite,
    threadId,
    canMaintainMemory = false,
  } = section;
  const scope = `cox:knowledge:${JSON.stringify([environmentId, projectId, kind])}`;
  const [seen, setSeen] = useLocalStorage(`${scope}:seen`, {}, Seen);
  const [showPersonal, setShowPersonal] = useState(false);
  const [maintenanceOpen, setMaintenanceOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tidying, setTidying] = useState(false);
  const documents = data.entries.filter((entry) => entry.kind === kind);
  const selected = documents.find((entry) => entry.id === selectedId);
  const personal = kind === "memory" && (selected?.personal ?? showPersonal);
  const needle = query.toLowerCase();
  const matches = documents.filter(
    (entry) =>
      !needle ||
      entry.title.toLowerCase().includes(needle) ||
      entry.body.toLowerCase().includes(needle) ||
      entry.category.toLowerCase().includes(needle),
  );
  const visible = matches.filter((entry) => entry.personal === personal);
  const pinned = new Set(
    data.pins.filter((pin) => pin.threadId === threadId).map((pin) => pin.entryId),
  );
  const tidyTarget = documents[0];

  function open(entry: KnowledgeEntry) {
    if (entry.kind === "memory") {
      setSeen((current) => ({ ...current, [entry.id]: entry.updatedAt }));
      setShowPersonal(entry.personal);
    }
    select(entry.id);
  }

  async function tidy(entry: KnowledgeEntry) {
    setError(null);
    setTidying(true);
    try {
      await actions.launch(entry, "new", "tidy");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not start a new thread."));
    }
    setTidying(false);
  }

  return (
    <div className="@container/docs flex min-h-0 min-w-0 flex-1">
      <div
        className={cn(
          "min-h-0 min-w-0 flex-col",
          selected
            ? "hidden @2xl/docs:flex @2xl/docs:w-2/5 @2xl/docs:max-w-sm @2xl/docs:border-e"
            : "flex flex-1",
        )}
      >
        {kind === "memory" && (
          <div className="flex flex-wrap items-center gap-1 px-2 pt-2">
            {([false, true] as const).map((isPersonal) => (
              <Button
                key={String(isPersonal)}
                variant={personal === isPersonal ? "secondary" : "ghost-muted"}
                aria-pressed={personal === isPersonal}
                size="compact"
                onClick={() => {
                  setShowPersonal(isPersonal);
                  setMaintenanceOpen(false);
                  select(null);
                }}
              >
                {isPersonal ? t("About you") : t("Project")}
                <span className="text-muted-foreground tabular-nums">
                  {matches.filter((entry) => entry.personal === isPersonal).length}
                </span>
              </Button>
            ))}
            {tidyTarget && canWrite && (
              <div className="ms-auto">
                <Button
                  variant="ghost"
                  size="compact"
                  title={t("Tidy up in a new chat")}
                  disabled={tidying || section.saving || !data.toolsEnabled}
                  onClick={() => void tidy(tidyTarget)}
                >
                  <SparklesIcon />
                  {t("Tidy up")}
                </Button>
              </div>
            )}
            {!personal && canMaintainMemory && canWrite && data.memoryEnabled && (
              <Button
                variant="ghost"
                size="compact"
                aria-haspopup="dialog"
                title={t("Review project memories locally or in a regular agent thread.")}
                onClick={() => setMaintenanceOpen(true)}
              >
                <WandSparklesIcon />
                {t("Memory maintenance")}
              </Button>
            )}
          </div>
        )}
        {canWrite && (
          <AddDocument
            key={`${scope}:${personal}`}
            section={section}
            storageKey={`${scope}:${personal}:add`}
            personal={personal}
            onCreated={open}
          />
        )}
        {error && (
          <p role="alert" className="px-3 pb-2 text-xs text-destructive-foreground">
            {error}
          </p>
        )}
        <ul className="scrollbar-gutter-stable min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-2.5 pt-1 pb-4">
          {visible.length === 0 && (
            <li className="flex flex-col items-center gap-2 px-4 py-12 text-center text-sm text-muted-foreground">
              <FileTextIcon className="size-6 opacity-60" />
              {query
                ? t("No matching entries")
                : kind === "plan"
                  ? t("No plans yet")
                  : kind === "decision"
                    ? t("No decisions yet")
                    : kind === "memory"
                      ? t("No memories yet")
                      : t("No notes yet")}
            </li>
          )}
          {visible.map((entry) => (
            <DocumentRow
              key={entry.id}
              section={section}
              entry={entry}
              pinned={pinned.has(entry.id)}
              seen={seen[entry.id]}
              onOpen={() => open(entry)}
              onError={setError}
            />
          ))}
        </ul>
      </div>
      {selected && (
        <KnowledgeEditor
          key={selected.id}
          section={section}
          entry={selected}
          actions={actions}
          pinned={pinned.has(selected.id)}
          storageKey={`${scope}:edit:${selected.id}`}
        />
      )}
      {maintenanceOpen &&
        kind === "memory" &&
        !personal &&
        canMaintainMemory &&
        canWrite &&
        data.memoryEnabled && (
          <MemoryMaintenance
            environmentId={environmentId}
            projectId={projectId}
            openThread={actions.openThread}
            toolsEnabled={data.toolsEnabled}
            onClose={() => setMaintenanceOpen(false)}
          />
        )}
    </div>
  );
}
