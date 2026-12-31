import type {
  KnowledgeChange,
  KnowledgeSnapshot,
  TaskTeamInput,
  TeamWorkflowStart,
  WorkflowStudioInput,
  WorkflowStudioResult,
} from "@t3tools/contracts";
import { openDelivery, type Delivery } from "./teamConversation";
import { teamBrief } from "../chat/teamChat.logic";

export type Proposal = {
  kind: "deliver" | "consult" | "follow";
  items: Delivery[];
  sequential: boolean;
  acceptance: boolean;
  reference: string;
  storeReference?: boolean;
  taskId?: string;
};

export type Confirmed = {
  workflowStart?: TeamWorkflowStart;
  proposal: Proposal;
  teamId: string;
  runs: readonly TaskTeamInput[];
};

type Services = {
  refresh: () => Promise<KnowledgeSnapshot>;
  mutate: (change: KnowledgeChange, revision: string) => Promise<KnowledgeSnapshot>;
  call: (input: WorkflowStudioInput) => Promise<WorkflowStudioResult>;
};

export async function submitConversation(
  { proposal, teamId, runs, workflowStart }: Confirmed,
  { refresh, mutate, call }: Services,
  zh: boolean,
) {
  let snapshot = await refresh();
  const first = proposal.items[0];
  const missing = zh
    ? "未找到对应任务，请刷新后检查。"
    : "Task unavailable. Refresh and check the task.";
  const failed = zh ? "未收到运行编号。" : "The server did not return a run ID.";
  if (!first) throw new Error(missing);
  if (
    workflowStart &&
    (proposal.kind === "consult" || proposal.items.length !== 1 || runs.length !== 1)
  )
    throw new Error(
      zh ? "一次授权只能用于一项交付。" : "One workflow start requires a single delivery.",
    );
  if (proposal.kind === "consult") {
    const team = runs[0];
    if (!team) throw new Error(failed);
    const result = await call({
      action: "spaceTeam",
      key: first.id,
      team,
      displayText: first.body.trim(),
      revision: snapshot.revision,
    });
    if (!result.runId) throw new Error(failed);
    return;
  }

  const ordered = proposal.sequential && proposal.items.length > 1;
  let planId: string | undefined;
  if (ordered) {
    const body = [
      ...proposal.items.map((item, index) => `${index + 1}. ${item.title}`),
      `\n<!-- team-plan:${first.id} -->`,
    ].join("\n");
    const findPlan = () =>
      snapshot.entries.find((entry) => entry.kind === "plan" && entry.body === body);
    if (!findPlan()) {
      snapshot = await mutate(
        { type: "create", fields: { kind: "plan", title: first.title, body } },
        snapshot.revision,
      );
    }
    planId = findPlan()?.id;
    if (!planId) throw new Error(missing);
  }

  const targets: string[] = [];
  const taskBody = (item: Delivery) =>
    proposal.storeReference && proposal.reference.trim()
      ? teamBrief(item.body.trim(), proposal.reference, zh ? "引用" : "Reference")
      : item.body.trim();
  for (const item of proposal.items) {
    const previous = targets.at(-1);
    const findTask = () =>
      snapshot.entries.find((entry) =>
        proposal.taskId ? entry.id === proposal.taskId : entry.task?.requestId === item.id,
      );
    if (!proposal.taskId && !findTask()) {
      snapshot = await mutate(
        {
          type: "create",
          requestId: item.id,
          ownerTeamId: teamId,
          requireAcceptance: proposal.acceptance,
          fields: {
            kind: "todo",
            title: item.title.trim(),
            body: taskBody(item),
            priority: item.priority,
            ...(planId ? { planId, dependsOn: previous ? [previous] : [] } : {}),
          },
        },
        snapshot.revision,
      );
    }
    const task = findTask();
    if (!task || task.task?.ownerTeamId !== teamId) throw new Error(missing);
    targets.push(task.id);
  }

  for (const [index, team] of runs.entries()) {
    const item = proposal.items[index];
    const taskId = targets[index];
    if (!item || !taskId) throw new Error(missing);
    if (index > 0) snapshot = await refresh();
    const task = snapshot.entries.find((entry) => entry.id === taskId);
    if (!task || task.task?.ownerTeamId !== teamId) throw new Error(missing);
    const key = item.id;
    let runId = task.task.runs?.find((run) => run.dispatchKey === key)?.id;
    if (!runId) {
      if (
        !openDelivery(task, snapshot.entries) ||
        task.title !== item.title.trim() ||
        (!proposal.taskId && (task.body !== taskBody(item) || task.task.runs?.length))
      ) {
        throw new Error(zh ? "任务已变更，请打开任务核对。" : "Task changed. Open it to review.");
      }
      const result = await call({
        action: "taskTeam",
        ...(workflowStart ? { workflowStart } : {}),
        key,
        team: { ...team, taskId },
        revision: snapshot.revision,
      });
      runId = result.runId;
      if (!runId) throw new Error(failed);
    }
    if (proposal.kind === "follow" && item.body.trim() !== (task.body || task.title)) {
      snapshot = await refresh();
      if (!snapshot.teamMessages?.some((message) => message.id === key)) {
        await mutate(
          {
            type: "teamMessage",
            message: { id: key, teamId, kind: "task", text: item.body.trim(), taskId },
          },
          snapshot.revision,
        );
      }
    }
  }
}
