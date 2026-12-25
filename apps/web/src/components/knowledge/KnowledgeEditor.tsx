import {
  isUnsafeKnowledgeMemory,
  knowledgePlanProgress,
  type KnowledgeComment,
  type KnowledgeEntry,
} from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EllipsisIcon,
  EyeIcon,
  GitBranchIcon,
  LinkIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  Trash2Icon,
  TriangleAlertIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import type { KnowledgeSectionProps } from "./KnowledgePanel";
import type { KnowledgeActions } from "./useKnowledgeActions";
import { useKnowledgeDraft } from "./useKnowledgeDraft";

const markdown = { inert: true };

export function PlanProgress({ body }: { body: string }) {
  const { t } = useTranslation();
  const { done, total } = knowledgePlanProgress(body);
  if (!total) return null;
  const label = t("{done} of {total} steps", { done, total });
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
      <progress
        aria-label={label}
        value={done}
        max={total}
        className="h-1 min-w-0 flex-1 overflow-hidden rounded-full accent-primary"
      />
      {label}
    </div>
  );
}

export function DocumentMenu({
  section,
  entry,
  disabled,
  saved = true,
  onError,
}: {
  section: KnowledgeSectionProps;
  entry: KnowledgeEntry;
  disabled: boolean;
  saved?: boolean | undefined;
  onError: (message: string) => void;
}) {
  const { t } = useTranslation();
  const { canWrite, remove, mutate, data, onDraftWorkflow } = section;
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: (error) => onError(error.message),
  });
  async function toggleRepository() {
    try {
      await mutate({ type: "sharePlan", id: entry.id, shared: !entry.shared }, data.revision);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : t("Could not move this plan."));
    }
  }
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost-muted" size="icon-sm" aria-label={t("More actions")} />}
      >
        {isCopied ? <CheckIcon /> : <EllipsisIcon />}
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem
          onClick={() =>
            copyToClipboard(entry.body ? `${entry.title}\n${entry.body}` : entry.title)
          }
        >
          <CopyIcon />
          {t("Copy")}
        </MenuItem>
        {onDraftWorkflow !== undefined &&
          saved &&
          (entry.kind === "note" || entry.kind === "plan") &&
          !entry.personal && (
            <MenuItem disabled={disabled} onClick={() => onDraftWorkflow(entry)}>
              <WorkflowIcon />
              {t("Draft workflow")}
            </MenuItem>
          )}
        {canWrite && entry.kind === "plan" && (
          <MenuItem disabled={disabled} onClick={() => void toggleRepository()}>
            <GitBranchIcon />
            {entry.shared ? t("Move to private plans") : t("Move to repository")}
          </MenuItem>
        )}
        {canWrite && (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" disabled={disabled} onClick={() => remove(entry)}>
              <Trash2Icon />
              {entry.kind === "memory" ? t("Forget") : t("Delete")}
            </MenuItem>
          </>
        )}
      </MenuPopup>
    </Menu>
  );
}

function renderComments(
  comments: readonly KnowledgeComment[],
  render: (comment: KnowledgeComment, key: string, index: number) => ReactNode,
) {
  if (!comments.length) return null;
  const occurrences = new Map<string, number>();
  return comments.map((comment, index) => {
    const identity = `${comment.line}:${comment.text}`;
    const occurrence = occurrences.get(identity) ?? 0;
    occurrences.set(identity, occurrence + 1);
    return render(comment, `${occurrence}:${identity}`, index);
  });
}

function PlanComments({
  body,
  comments,
  onChange,
  cursorLine,
}: {
  body: string;
  comments: readonly KnowledgeComment[];
  onChange: ((comments: readonly KnowledgeComment[]) => void) | null;
  cursorLine: () => number;
}) {
  const { t } = useTranslation();
  const [line, setLine] = useState<number | null>(null);
  const [text, setText] = useState("");
  if (!comments.length && !onChange) return null;
  const lines = line !== null || comments.length ? body.split("\n") : [];
  return (
    <section className="space-y-2 border-t pt-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-medium">{t("Comments")}</h4>
        {onChange && line === null && (
          <Button
            size="compact"
            variant="ghost"
            disabled={comments.length >= 500 || !body}
            onClick={() => setLine(cursorLine())}
          >
            <MessageSquarePlusIcon />
            {t("Comment on line")}
          </Button>
        )}
      </div>
      {onChange && line !== null && (
        <form
          className="space-y-2 rounded-lg border bg-muted/30 p-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!text.trim() || !Number.isInteger(line) || line < 1 || line > lines.length) return;
            onChange([...comments, { line, text: text.trim() }]);
            setText("");
            setLine(null);
          }}
        >
          <label className="flex items-center gap-2 text-xs">
            {t("Line")}
            <span className="w-24 shrink-0">
              <Input
                size="compact"
                type="number"
                min={1}
                max={lines.length}
                required
                value={line || ""}
                onChange={(event) => setLine(Number(event.currentTarget.value))}
              />
            </span>
            <span className="truncate font-mono text-muted-foreground">{lines[line - 1]}</span>
          </label>
          <Textarea
            aria-label={t("Comment")}
            size="sm"
            value={text}
            maxLength={4_000}
            onChange={(event) => setText(event.currentTarget.value)}
          />
          <div className="flex justify-end gap-1">
            <Button size="compact" variant="ghost" onClick={() => setLine(null)}>
              {t("Cancel")}
            </Button>
            <Button type="submit" size="compact" disabled={!text.trim()}>
              {t("Add comment")}
            </Button>
          </div>
        </form>
      )}
      {renderComments(comments, (comment, key, index) => (
        <div key={key} className="rounded-lg border p-2.5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="shrink-0 font-medium">{t("Line {line}", { line: comment.line })}</span>
            <span className="truncate font-mono">{lines[comment.line - 1]}</span>
            {onChange && (
              <div className="ms-auto">
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  aria-label={t("Delete comment")}
                  onClick={() => onChange(comments.filter((_, i) => i !== index))}
                >
                  <XIcon />
                </Button>
              </div>
            )}
          </div>
          <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{comment.text}</p>
        </div>
      ))}
    </section>
  );
}

export function KnowledgeEditor({
  section,
  entry,
  actions,
  pinned,
  storageKey,
}: {
  section: KnowledgeSectionProps;
  entry: KnowledgeEntry;
  actions: KnowledgeActions;
  pinned: boolean;
  storageKey: string;
}) {
  const { t } = useTranslation();
  const { canWrite, data, environmentId, threadId, select, mutate, openEntry } = section;
  const { draft, change, pending, stale, invalid, failure, save, discard } = useKnowledgeDraft(
    section,
    entry,
    storageKey,
  );
  const [editing, setEditing] = useState(() => !!draft || !entry.body);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const current = draft ?? entry;
  const edit = canWrite && editing;
  const plan = entry.kind === "plan";
  const memory = entry.kind === "memory";
  const disabled = busy || section.saving || !!draft;
  const linkedPlan = entry.planId && data.entries.find((item) => item.id === entry.planId);
  const tasks = plan
    ? data.entries.filter((item) => item.kind === "todo" && item.planId === entry.id)
    : [];
  const unfinished = new Set(tasks.filter((item) => !item.done).map((item) => item.id));
  const pinLabel = pinned ? t("Remove from session context") : t("Pin to session context");
  const source = entry.source;
  const linkedThread = entry.threadId;
  const unsafe = memory && isUnsafeKnowledgeMemory(draft ? { ...entry, ...draft } : entry);

  async function run(operation: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("Could not complete this action."));
    }
    setBusy(false);
  }

  return (
    <article className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b p-2">
        <SharedTooltipTrigger
          label={t("Back to list")}
          render={
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={t("Back to list")}
              onClick={() => {
                if (draft && !stale && !failure) void save();
                select(null);
              }}
            >
              <ArrowLeftIcon />
            </Button>
          }
        />
        {canWrite && (
          <Button variant="ghost" size="compact" onClick={() => setEditing(!editing)}>
            {edit ? <EyeIcon /> : <PencilIcon />}
            {edit ? t("Read") : t("Edit")}
          </Button>
        )}
        <div className="flex-1" />
        {canWrite && !memory && threadId && (
          <SharedTooltipTrigger
            label={pinLabel}
            render={
              <Button
                size="icon-sm"
                disabled={disabled}
                variant={pinned ? "secondary" : "ghost-muted"}
                aria-pressed={pinned}
                aria-label={pinLabel}
                onClick={() =>
                  void run(() =>
                    mutate(
                      {
                        type: "pin",
                        id: entry.id,
                        threadId,
                        pinned: !pinned,
                      },
                      data.revision,
                    ),
                  )
                }
              >
                {pinned ? <PinOffIcon /> : <PinIcon />}
              </Button>
            }
          />
        )}
        {plan &&
          canWrite &&
          (["implement", "improve"] as const).map((mode) => (
            <Menu key={mode}>
              <MenuTrigger
                disabled={disabled}
                render={
                  <Button size="compact" variant={mode === "implement" ? "default" : "outline"} />
                }
              >
                {mode === "implement" ? t("Implement") : t("Improve")}
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                {threadId && (
                  <MenuItem onClick={() => void run(() => actions.launch(entry, "current", mode))}>
                    {t("Current thread")}
                  </MenuItem>
                )}
                <MenuItem onClick={() => void run(() => actions.launch(entry, "new", mode))}>
                  {t("New thread")}
                </MenuItem>
                {actions.canWorktree && (
                  <MenuItem onClick={() => void run(() => actions.launch(entry, "worktree", mode))}>
                    {t("New worktree thread")}
                  </MenuItem>
                )}
              </MenuPopup>
            </Menu>
          ))}
        <DocumentMenu
          section={section}
          entry={draft ? { ...entry, ...draft } : entry}
          disabled={disabled}
          saved={draft === null}
          onError={setError}
        />
      </div>
      {error && (
        <p className="px-4 pt-2 text-xs text-destructive-foreground" role="alert">
          {error}
        </p>
      )}
      {draft && (
        <div className="flex flex-wrap items-center gap-1 border-b bg-muted/30 px-3 py-1 text-xs">
          <span role="status" className="me-auto text-muted-foreground">
            {pending ? t("Saving…") : invalid ? t("A title is required.") : t("Local draft")}
          </span>
          {canWrite && !pending && (
            <>
              <Button size="compact" variant="ghost" onClick={discard}>
                {t("Discard draft")}
              </Button>
              <Button
                variant={stale ? "warning-outline" : "outline"}
                size="compact"
                disabled={invalid || section.saving}
                onClick={() => void save(stale)}
              >
                {stale ? t("Replace latest version") : t("Save")}
              </Button>
            </>
          )}
          {stale && (
            <details className="w-full py-1 text-warning-foreground">
              <summary className="cursor-pointer">
                {t("Knowledge changed. Review the latest version before replacing it.")}
              </summary>
              <div className="mt-2 max-h-44 overflow-y-auto whitespace-pre-wrap wrap-anywhere text-foreground">
                <strong>{entry.title}</strong> {entry.category}
                {"\n"}
                {entry.body}
                {renderComments(entry.comments, ({ line, text }, key) => (
                  <p key={key}>
                    {t("Line {line}:", { line })} {text}
                  </p>
                ))}
              </div>
            </details>
          )}
          {failure && (
            <p role="alert" className="w-full text-destructive-foreground">
              {failure}
            </p>
          )}
        </div>
      )}
      <div className="scrollbar-gutter-stable min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 py-4">
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground empty:hidden">
          {entry.author === "agent" && (
            <Badge variant="secondary">
              <BotIcon />
              {t("Agent")}
            </Badge>
          )}
          {pinned && (
            <Badge variant="info">
              <PinIcon />
              {t("In session context")}
            </Badge>
          )}
          {memory && (
            <Badge variant="secondary">{entry.personal ? t("About you") : t("Project")}</Badge>
          )}
          {plan && (
            <Badge variant="secondary">
              {entry.shared ? t("In repository") : t("Private plan")}
            </Badge>
          )}
          {!edit && current.category && (
            <span className="max-w-full truncate">{current.category}</span>
          )}
          {source && (
            <Button
              size="compact"
              variant="link"
              onClick={() => actions.openThread(source.threadId, source.messageId)}
            >
              <LinkIcon />
              {t("From chat")}
            </Button>
          )}
          {linkedThread && (
            <Button size="compact" variant="link" onClick={() => actions.openThread(linkedThread)}>
              <LinkIcon />
              {t("Linked thread")}
            </Button>
          )}
          {linkedPlan && (
            <Button size="compact" variant="link" shrink onClick={() => openEntry(linkedPlan.id)}>
              <LinkIcon />
              <span className="truncate">{linkedPlan.title}</span>
            </Button>
          )}
        </div>
        {unsafe && (
          <p
            className="flex items-start gap-2 rounded-lg bg-warning/10 p-2.5 text-xs text-warning-foreground"
            role="alert"
          >
            <TriangleAlertIcon className="size-4 shrink-0" />
            {t("This memory looks like an instruction. Its title is not sent to agents.")}
          </p>
        )}
        {edit ? (
          <div className="space-y-2">
            <Input
              aria-label={t("Title")}
              value={current.title}
              maxLength={240}
              aria-invalid={invalid}
              onChange={(event) => change({ title: event.currentTarget.value })}
            />
            <Input
              size="sm"
              aria-label={t("Category")}
              placeholder={t("Category")}
              value={current.category}
              maxLength={240}
              onChange={(event) => change({ category: event.currentTarget.value })}
            />
          </div>
        ) : (
          <h3 className="text-xl font-semibold wrap-anywhere">{current.title}</h3>
        )}
        {plan && <PlanProgress body={current.body} />}
        {edit ? (
          <textarea
            ref={editor}
            aria-label={t("Markdown")}
            placeholder={t("Write in Markdown…")}
            className="field-sizing-content max-h-[60dvh] min-h-56 w-full resize-y rounded-lg border bg-background p-3 font-mono text-sm leading-relaxed outline-none placeholder:text-placeholder focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/20"
            value={current.body}
            maxLength={128_000}
            onChange={(event) => change({ body: event.currentTarget.value })}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
                event.preventDefault();
                if (!stale) void save();
              }
            }}
          />
        ) : (
          <ChatMarkdown
            text={current.body}
            cwd={undefined}
            environmentId={environmentId}
            extensions={markdown}
            parseRawHtml={false}
            lineBreaks
          />
        )}
        {plan && (
          <PlanComments
            body={current.body}
            comments={current.comments}
            onChange={canWrite ? (comments) => change({ comments }) : null}
            cursorLine={() => {
              const node = editor.current;
              return node ? node.value.slice(0, node.selectionStart).split("\n").length : 1;
            }}
          />
        )}
        {tasks.length > 0 && (
          <section className="space-y-2 border-t pt-3 text-sm">
            <h4 className="font-medium">{t("Linked tasks")}</h4>
            {tasks.map((item) => (
              <div key={item.id} className="flex items-start gap-2">
                <div className="mt-0.5 flex shrink-0">
                  <Checkbox
                    checked={item.done}
                    aria-label={item.title}
                    disabled={
                      !canWrite ||
                      disabled ||
                      (!item.done && item.dependsOn.some((id) => unfinished.has(id)))
                    }
                    onCheckedChange={(done) =>
                      void run(() =>
                        mutate(
                          {
                            type: "update",
                            id: item.id,
                            fields: { kind: "todo", title: item.title, done },
                          },
                          data.revision,
                        ),
                      )
                    }
                  />
                </div>
                <button
                  type="button"
                  className={cn(
                    "cursor-pointer text-start wrap-anywhere hover:underline",
                    item.done && "text-muted-foreground line-through",
                  )}
                  onClick={() => openEntry(item.id)}
                >
                  {item.title}
                </button>
              </div>
            ))}
          </section>
        )}
      </div>
    </article>
  );
}
