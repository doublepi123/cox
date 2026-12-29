import {
  AuthFilesystemWriteScope,
  type KnowledgeChange,
  type KnowledgeSnapshot,
  type KnowledgeSource,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { NotebookPenIcon } from "lucide-react";
import { createContext, use, useState, type ComponentType, type ReactNode } from "react";
import { isGuestPage } from "~/guestPage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTranslation } from "~/i18n";
import { useThreadWorkspace } from "~/state/entities";
import { useEnvironmentScope } from "~/state/session";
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
import { Input } from "../ui/input";
import { MenuItem } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { openKnowledge } from "./knowledgeEvents";
import { openTodoDetails } from "./taskViewEvents";
import { useProjectKnowledge } from "./useProjectKnowledge";

type SaveRequest = {
  kind: "note" | "plan";
  messageId: string;
  title: string;
  body: string;
};

type SaveDraft = SaveRequest & {
  threadRef: ScopedThreadRef;
  projectId: ProjectId;
};

type SaveDialogProps = {
  draft: SaveDraft;
  onClose: () => void;
};

const SaveKnowledgeContext = createContext<((request: SaveRequest) => void) | null>(null);

export function SaveKnowledgeProvider({
  threadRef,
  children,
  dialog: SaveDialog = SaveKnowledgeDialog,
}: {
  threadRef: ScopedThreadRef | null;
  children: ReactNode;
  dialog?: ComponentType<SaveDialogProps>;
}) {
  const canWrite = useEnvironmentScope(
    isGuestPage() ? null : (threadRef?.environmentId ?? null),
    AuthFilesystemWriteScope,
  );
  const projectId = useThreadWorkspace(canWrite ? threadRef : null)?.projectId;
  const [draft, setDraft] = useState<SaveDraft | null>(null);
  const open = useStableCallback((request: SaveRequest) => {
    if (threadRef && projectId) setDraft({ ...request, threadRef, projectId });
  });
  const current =
    draft &&
    draft.threadRef.environmentId === threadRef?.environmentId &&
    draft.threadRef.threadId === threadRef.threadId &&
    draft.projectId === projectId;
  if (draft && !current) setDraft(null);

  return (
    <SaveKnowledgeContext value={projectId ? open : null}>
      {children}
      {current ? <SaveDialog draft={draft} onClose={() => setDraft(null)} /> : null}
    </SaveKnowledgeContext>
  );
}

export function SaveKnowledgeButton(
  props: {
    messageId: string;
    body: string;
  } & (
    | { variant: "message" }
    | { variant: "selection"; onOpen: () => void }
    | { variant: "plan"; title: string }
  ),
) {
  const { t } = useTranslation();
  const open = use(SaveKnowledgeContext);
  if (!open) return null;
  const save = () => {
    const title =
      props.variant === "plan" ? props.title : props.body.trimStart().replace(/^#{1,6}\s+/u, "");
    open({
      kind: props.variant === "plan" ? "plan" : "note",
      title: title.match(/^.{1,120}/u)?.[0]?.trim() || t("Note"),
      body: props.body,
      messageId: props.messageId,
    });
    if (props.variant === "selection") props.onOpen();
  };
  if (props.variant === "plan") {
    return <MenuItem onClick={save}>{t("Save plan to project")}</MenuItem>;
  }
  const label = t("Save as project note");
  if (props.variant === "selection") {
    return (
      <Button type="button" size="xs" variant="glass" onClick={save}>
        <NotebookPenIcon aria-hidden="true" className="size-3.5" />
        {label}
      </Button>
    );
  }
  return (
    <SharedTooltipTrigger
      render={
        <Button type="button" size="xs" variant="ghost-muted" aria-label={label} onClick={save} />
      }
      label={label}
    >
      <NotebookPenIcon className="size-3" />
    </SharedTooltipTrigger>
  );
}

export interface SaveDialogKnowledge {
  readonly data: KnowledgeSnapshot | null;
  readonly error: string | null;
  readonly saving: boolean;
  readonly canWrite: boolean;
  readonly mutate: (change: KnowledgeChange, revision: string) => Promise<KnowledgeSnapshot>;
  readonly refresh: () => void;
}

function SaveKnowledgeDialog(props: SaveDialogProps) {
  const { threadRef, projectId } = props.draft;
  const knowledge = useProjectKnowledge(threadRef.environmentId, projectId);
  return <SaveKnowledgeDialogView {...props} knowledge={knowledge} />;
}

export interface KnowledgeNoteDialogProps {
  readonly heading: ReactNode;
  readonly description: ReactNode;
  readonly beforeFields?: ReactNode;
  readonly title: string;
  readonly body: string;
  readonly onTitleChange: (value: string) => void;
  readonly onBodyChange: (value: string) => void;
  readonly saving: boolean;
  readonly canWrite: boolean;
  readonly data: KnowledgeSnapshot | null;
  readonly error: string | null;
  readonly failure: string | null;
  readonly onCancel: () => void;
  readonly onSubmit?: (() => void) | undefined;
  readonly onRefresh?: () => void;
}

export function KnowledgeNoteDialog({
  heading,
  description,
  beforeFields,
  title,
  body,
  onTitleChange,
  onBodyChange,
  saving,
  canWrite,
  data,
  error,
  failure,
  onCancel,
  onSubmit,
  onRefresh,
}: KnowledgeNoteDialogProps) {
  const { t } = useTranslation();
  const tooLong = body.length > 128000;
  const disabled =
    !onSubmit || !canWrite || !data || saving || tooLong || !title.trim() || !body.trim();
  const problem =
    failure ?? error ?? (data && !canWrite ? t("Project knowledge is read-only") : null);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onCancel();
      }}
    >
      <DialogPopup width="xl" showCloseButton={!saving}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled && onSubmit) onSubmit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{heading}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-3">
              {beforeFields}
              <label className="grid gap-1.5 text-xs font-medium">
                {t("Title")}
                <Input
                  dir="auto"
                  maxLength={240}
                  value={title}
                  disabled={saving}
                  onChange={(event) => onTitleChange(event.target.value)}
                />
              </label>
              <label className="grid gap-1.5 text-xs font-medium">
                {t("Content")}
                <Textarea
                  dir="auto"
                  value={body}
                  disabled={saving}
                  aria-invalid={tooLong}
                  scrollable
                  onChange={(event) => onBodyChange(event.target.value)}
                />
              </label>
              {tooLong ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("Shorten the content to 128,000 characters or fewer.")}
                </p>
              ) : null}
              {problem ? (
                <p role="alert" className="text-sm text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" size="sm" variant="outline" onClick={onCancel} disabled={saving}>
              {t("Cancel")}
            </Button>
            {error && !data && onRefresh ? (
              <Button type="button" size="sm" onClick={onRefresh}>
                {t("Retry")}
              </Button>
            ) : (
              <Button type="submit" size="sm" disabled={disabled}>
                {saving ? t("Saving...") : t("Save")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function SaveKnowledgeDialogView({
  draft,
  onClose,
  knowledge,
}: SaveDialogProps & { knowledge: SaveDialogKnowledge }) {
  const { t } = useTranslation();
  const { threadRef, projectId, messageId } = draft;
  const [asTodo, setAsTodo] = useState(false);
  const kind = asTodo ? "todo" : draft.kind;
  const { environmentId, threadId } = threadRef;
  const { data, error, saving, canWrite, mutate, refresh } = knowledge;
  const [title, setTitle] = useState(draft.title);
  const [body, setBody] = useState(draft.body);
  const [failure, setFailure] = useState<string | null>(null);
  const submit = async () => {
    if (!canWrite || !data || saving) return;
    setFailure(null);
    const source: KnowledgeSource = { threadId, messageId };
    try {
      const next = await mutate(
        {
          type: "create",
          fields: { kind, title: title.trim(), body, source, ...(asTodo ? { threadId } : {}) },
        },
        data.revision,
      );
      const created = next.entries.find(
        (entry) =>
          entry.kind === kind &&
          entry.source?.threadId === threadId &&
          entry.source.messageId === messageId &&
          !data.entries.some((previous) => previous.id === entry.id),
      );
      onClose();
      if (asTodo && created) openTodoDetails({ environmentId, projectId, entryId: created.id });
      openKnowledge({ environmentId, projectId, ...(created ? { entryId: created.id } : {}) });
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : t("Could not save to project"));
    }
  };

  return (
    <KnowledgeNoteDialog
      beforeFields={
        draft.kind === "note" && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={asTodo}
              disabled={saving}
              onChange={(e) => setAsTodo(e.target.checked)}
            />
            {t("Save as project todo")}
          </label>
        )
      }
      heading={
        kind === "plan"
          ? t("Save plan to project")
          : asTodo
            ? t("Save as project todo")
            : t("Save as project note")
      }
      description={
        asTodo && data?.repositoryEnabled
          ? t("The todo is shared in the repository. Conversation links stay local.")
          : kind === "note" && data?.repositoryEnabled
            ? t("This note will be saved in the repository. The link to this message stays local.")
            : t("Includes a link back to this message.")
      }
      title={title}
      body={body}
      onTitleChange={setTitle}
      onBodyChange={setBody}
      saving={saving}
      canWrite={canWrite}
      data={data}
      error={error}
      failure={failure}
      onCancel={onClose}
      onSubmit={() => void submit()}
      onRefresh={refresh}
    />
  );
}
