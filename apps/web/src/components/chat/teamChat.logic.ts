import type {
  KnowledgeSnapshot,
  TaskTeamInput,
  ThreadId,
  WorkflowStudioInput,
} from "@t3tools/contracts";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import type { ComposerCommandItem } from "./ComposerCommandMenu";

export function teamMenuItems(data: KnowledgeSnapshot | null, search: string, zh: boolean) {
  const query = search.toLowerCase();
  const items: Extract<ComposerCommandItem, { type: "dispatch" }>[] = [];
  for (const kind of ["team", "member"] as const) {
    const label = kind === "team" ? (zh ? "团队" : "Team") : zh ? "成员" : "Member";
    if (kind.startsWith(query)) {
      items.push({
        id: `dispatch:${kind}`,
        type: "dispatch",
        label: `@${kind}`,
        description: zh ? `选择${label}` : `Choose ${kind}`,
      });
    }
    if (!data || !query) continue;
    const project = kind === "team" ? data.teams : data.taskRoles;
    const global = kind === "team" ? data.globalTeams : data.globalTaskRoles;
    for (const item of [...(project ?? []), ...(global ?? [])]) {
      if (!item.name.toLowerCase().includes(query)) continue;
      const target = `${kind}:${item.id}`;
      const local = project?.some((row) => row.id === item.id);
      items.push({
        id: `dispatch:${target}`,
        type: "dispatch",
        label: `@${item.name}`,
        description: `${label} · ${local ? (zh ? "项目" : "Project") : zh ? "全局" : "Global"}`,
        target,
      });
    }
  }
  return items;
}

export function teamMention(prompt: string) {
  const match = /^\s*@(team|member|团队|成员)(?:\s+|[：:]|$)/iu.exec(prompt);
  if (!match) return null;
  return {
    kind: /^(team|团队)$/iu.test(match[1] ?? "") ? "team" : "member",
    body: prompt.slice(match[0].length).trimStart(),
  } as const;
}

export function routesToTeam(prompt: string, pinned: string) {
  return Boolean(teamMention(prompt) || (pinned && prompt.trim() && !/^\s*\//u.test(prompt)));
}

export function teamBrief(prompt: string, context: string, label: string) {
  return sanitizeLinkedPrompt(context.trim() ? `${prompt}\n\n${label}\n${context}` : prompt).text;
}

export function teamRequest(
  team: TaskTeamInput,
  revision: string,
  key: string,
  threadId: ThreadId,
  existingTask: boolean,
): WorkflowStudioInput {
  return existingTask
    ? { action: "taskTeam", team, revision, key, threadId }
    : { action: "chatTeam", team, revision, key, threadId };
}
