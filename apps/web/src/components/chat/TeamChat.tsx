import type {
  EnvironmentId,
  KnowledgeEntry,
  KnowledgeSnapshot,
  ProjectId,
  ThreadId,
  WorkflowRun,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import * as Schema from "effect/Schema";
import { UsersRoundIcon } from "lucide-react";
import { createContext, lazy, Suspense, use, useState, type ReactNode } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTranslation } from "~/i18n";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentThreadDetails } from "~/state/threads";
import { useProjectKnowledge, useTaskWritePermission } from "../knowledge/useProjectKnowledge";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useWorkflowStudio } from "../workflows/useWorkflowStudio";
import { WorkflowChat, type WorkflowChatProps } from "../workflows/WorkflowChat";
import { handoffReference, parseTeamHandoff, type TeamHandoff } from "./teamChat.logic";

const TeamDispatchDialog = lazy(() => import("./TeamDispatchDialog"));
const TeamTimelineCards = lazy(() => import("./TeamTimelineCards"));

export type TeamTimelineState = Scope & { runs: readonly WorkflowRun[] };

type TeamCard = { run: WorkflowRun; task: KnowledgeEntry | undefined };
export type TeamHistory = Scope & {
  readonly data: KnowledgeSnapshot | null;
  readonly cards: readonly TeamCard[];
};

export function useTeamHistory(
  scope: Scope,
  timeline: TeamTimelineState | null,
): TeamHistory | null {
  const { allowed } = useWorkflowStudio(scope.environmentId);
  const visible =
    allowed &&
    timeline !== null &&
    timeline.environmentId === scope.environmentId &&
    timeline.projectId === scope.projectId &&
    timeline.threadId === scope.threadId;
  const { data, loading } = useProjectKnowledge(
    scope.environmentId,
    scope.projectId,
    true,
    visible,
  );
  if (!visible || loading) return null;
  const linked = new Map<string, KnowledgeEntry>();
  for (const entry of data?.entries ?? []) {
    if (entry.kind !== "todo") continue;
    for (const ref of entry.task?.runs ?? []) linked.set(ref.id, entry);
  }
  const seen = new Set<string>();
  const cards: TeamCard[] = [];
  for (const run of timeline.runs) {
    const task = linked.get(run.runId);
    const key = task ? `task:${task.id}` : `run:${run.runId}`;
    if (seen.has(key) || task?.task?.archivedAt) continue;
    seen.add(key);
    if (
      !task &&
      (!run.endedAt ||
        run.result === null ||
        (typeof run.result === "string" &&
          !run.result.replaceAll(/COX_TEAM_RESULT:[^\n]*/gu, "").trim()))
    )
      continue;
    cards.push({ run, task });
  }
  return cards.length ? { ...scope, data, cards: cards.reverse() } : null;
}

export function TeamTimeline({ state }: { state: TeamHistory }) {
  return (
    <Suspense fallback={null}>
      <TeamTimelineCards {...state} />
    </Suspense>
  );
}

export type TeamDraft = {
  prompt: string;
  handoff?: TeamHandoff;
  target?: string;
  context?: string;
  messageId?: string;
  taskId?: string;
  blocked?: string;
  sent?: () => void;
};

type Scope = { environmentId: EnvironmentId; projectId: ProjectId; threadId: ThreadId };
const TeamContext = createContext<{
  open: (draft: TeamDraft) => void;
  pinned: string;
  unpin: () => void;
} | null>(null);
const Revision = createContext(0);

export function useTeamChat() {
  return use(TeamContext);
}

export function TeamWorkflowChat(props: WorkflowChatProps) {
  const revision = use(Revision);
  const chat = useTeamChat();
  return (
    <WorkflowChat
      {...props}
      teamRevision={revision}
      onOpenTeam={chat ? props.onOpenTeam : undefined}
    />
  );
}

export function TeamChatProvider({
  environmentId,
  projectId,
  threadId,
  enabled,
  planning,
  children,
}: Scope & { enabled: boolean; planning: boolean; children: ReactNode }) {
  const scope = JSON.stringify([environmentId, projectId, threadId]);
  const [pinned, setPinned] = useLocalStorage(`cox:chat-team:${scope}`, "", Schema.String);
  const [draft, setDraft] = useState<(TeamDraft & { scope: string }) | null>(null);
  const [revision, setRevision] = useState(0);
  const studio = useWorkflowStudio(environmentId);
  const writable = useTaskWritePermission(environmentId);
  const available = enabled && writable && studio.allowed;
  if (draft && (!available || draft.scope !== scope)) setDraft(null);
  const open = (input: TeamDraft) => {
    const handoff = input.target || input.context ? null : parseTeamHandoff(input.prompt);
    const reference = handoff?.reference
      ? handoffReference(
          appAtomRegistry.get(
            environmentThreadDetails.visibleTurnItemsAtom(scopeThreadRef(environmentId, threadId)),
          ),
          threadId,
        )
      : null;
    setDraft({
      ...input,
      scope,
      ...(handoff ? { handoff } : {}),
      ...reference,
    });
  };
  return (
    <TeamContext value={available ? { pinned, unpin: () => setPinned(""), open } : null}>
      <Revision value={revision}>{children}</Revision>
      {available && draft?.scope === scope && (
        <Suspense fallback={null}>
          <TeamDispatchDialog
            key={scope}
            environmentId={environmentId}
            projectId={projectId}
            threadId={threadId}
            planning={planning}
            draft={draft}
            pinned={pinned}
            call={studio.call}
            onStarted={(target) => {
              setPinned(target);
              setRevision((current) => current + 1);
              draft.sent?.();
            }}
            onClose={() => setDraft((current) => (current === draft ? null : current))}
          />
        </Suspense>
      )}
    </TeamContext>
  );
}

export function TransferToTeam({ text, onOpen }: { text: string; onOpen?: () => void }) {
  const chat = useTeamChat();
  const { language } = useTranslation();
  if (!chat || !text.trim()) return null;
  const label = language === "zh" ? "转交给团队或成员" : "Send to a team or member";
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          variant={onOpen ? "glass" : "ghost-muted"}
          size="xs"
          aria-label={label}
          onClick={(event) => {
            const messageId =
              event.currentTarget.closest<HTMLElement>("[data-message-id]")?.dataset.messageId;
            chat.open({
              prompt:
                language === "zh"
                  ? "请按以下内容完成任务并提供验证结果。"
                  : "Complete the task described below and provide verification results.",
              context: text,
              ...(messageId ? { messageId } : {}),
            });
            onOpen?.();
          }}
        />
      }
      label={label}
    >
      <UsersRoundIcon className="size-3.5" />
    </SharedTooltipTrigger>
  );
}
