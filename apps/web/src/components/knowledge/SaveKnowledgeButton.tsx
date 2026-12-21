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

export function SaveKnowledgeDialogView({
  draft,
  onClose,
  knowledge,
}: SaveDialogProps & { knowledge: SaveDialogKnowledge }) {
  const { t } = useTranslation();
  const { threadRef, projectId, kind, messageId } = draft;
  const { environmentId, threadId } = threadRef;
  const { data, error, saving, canWrite, mutate, refresh } = knowledge;
  const [title, setTitle] = useState(draft.title);
  const [body, setBody] = useState(draft.body);
  const [failure, setFailure] = useState<string | null>(null);
  const tooLong = body.length > 128000;
  const disabled = !canWrite || !data || saving || tooLong || !title.trim() || !body.trim();
  const submit = async () => {
    if (disabled || !data) return;
    setFailure(null);
    const source: KnowledgeSource = { threadId, messageId };
    try {
      const next = await mutate(
        { type: "create", fields: { kind, title: title.trim(), body, source } },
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
      openKnowledge({ environmentId, projectId, ...(created ? { entryId: created.id } : {}) });
    } catch (cause) {
      setFailure(cause instanceof Error ? cause.message : t("Could not save to project"));
    }
  };
  const problem =
    failure ?? error ?? (data && !canWrite ? t("Project knowledge is read-only") : null);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup width="xl" showCloseButton={!saving}>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {kind === "plan" ? t("Save plan to project") : t("Save as project note")}
            </DialogTitle>
            <DialogDescription>
              {kind === "note" && data?.repositoryEnabled
                ? t(
                    "This note will be saved in the repository. The link to this message stays local.",
                  )
                : t("Includes a link back to this message.")}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="grid gap-3">
              <label className="grid gap-1.5 text-xs font-medium">
                {t("Title")}
                <Input
                  dir="auto"
                  maxLength={240}
                  value={title}
                  disabled={saving}
                  onChange={(event) => setTitle(event.target.value)}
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
                  onChange={(event) => setBody(event.target.value)}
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
            <Button type="button" size="sm" variant="outline" onClick={onClose} disabled={saving}>
              {t("Cancel")}
            </Button>
            {error && !data ? (
              <Button type="button" size="sm" onClick={refresh}>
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
