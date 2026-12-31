import type {
  KnowledgeSnapshot,
  OrchestrationV2ProjectedTurnItem,
  TaskTeamInput,
  TeamProfile,
  ThreadId,
  WorkflowStudioInput,
} from "@t3tools/contracts";
import { sanitizeLinkedPrompt } from "@t3tools/shared/promptLinks";
import type { ComposerCommandItem } from "./ComposerCommandMenu";

export function teamMenuItems(data: KnowledgeSnapshot | null, search: string, zh: boolean) {
  const query = search.trim().toLowerCase();
  const items: Extract<ComposerCommandItem, { type: "dispatch" }>[] = [];
  for (const kind of ["team", "member"] as const) {
    const label = kind === "team" ? (zh ? "团队" : "Team") : zh ? "成员" : "Member";
    const category = kind === "team" ? "团队" : "成员";
    const matchingKind = query === kind || query === category;
    const project = kind === "team" ? data?.teams : data?.taskRoles;
    const global = kind === "team" ? data?.globalTeams : data?.globalTaskRoles;
    const candidates = [...(project ?? []), ...(global ?? [])];
    const matches = query
      ? candidates.filter((item) => matchingKind || item.name.toLowerCase().includes(query))
      : candidates.slice(0, 3);
    for (const item of matches) {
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
    if (kind.startsWith(query) || category.startsWith(query)) {
      items.push({
        id: `dispatch:${kind}`,
        type: "dispatch",
        label: `@${kind}`,
        description: zh ? `选择${label}` : `Choose ${kind}`,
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

export interface TeamHandoff {
  recipient: string;
  reference: boolean;
  consult: boolean;
}

export function handoffReference(
  rows: readonly OrchestrationV2ProjectedTurnItem[],
  threadId: ThreadId,
) {
  const row = rows.findLast(
    ({ item }) =>
      item.type === "user_message" ||
      item.type === "assistant_message" ||
      item.type === "proposed_plan",
  );
  if (!row || row.sourceThreadId !== threadId || row.visibility !== "local") return null;
  const { item } = row;
  if (item.status !== "completed") return null;
  if (item.type === "proposed_plan" && !item.streaming && item.markdown.trim())
    return { context: item.markdown.trim(), messageId: item.id };
  if (
    item.type === "assistant_message" &&
    !item.streaming &&
    !item.textOmitted &&
    (!item.phase || item.phase === "final_answer") &&
    item.text.trim()
  )
    return { context: item.text.trim(), messageId: item.messageId };
  return null;
}

const handoffVerb =
  /^(?:(?:把|将)[^，。；!?！？]+?)?(?:交给|交由|转交给|分配给|派给|派发给|委托给|下发给)\s*(.+)$/u;
const teamAction =
  /^(?:来|去|帮|负责|执行|实施|处理|跟进|完成|接手|开发|实现|修复|修改|更新|检查|审查|评审|复核|做|写|设计|优化|分析|评估|看|下发|派发|安排|测试|验证|给|改|拆分|落地|[，,:：])/u;
const previousDiscussion =
  /刚才|刚刚|上面|前面|上述|之前|前文|上条|上一条|刚讨论|(?:这个|这份|这套|该)(?:方案|计划|需求|任务|设计|问题|改动)|\b(?:this|that|above|previous|last|discussed)\b/iu;

function requestedTeam(request: string, consult: boolean) {
  const transfer = handoffVerb.exec(request);
  const instruction = /^(?:让|安排|叫|给|找|问问|咨询一下|咨询)\s*(.+)$/u.exec(request);
  const target = (transfer?.[1] ?? instruction?.[1] ?? request).replace(/^@/u, "");
  const named = /^[^，。；：:、!?！？]{0,56}?(?:团队|组|队伍|战队|team)/iu.exec(target)?.[0];
  if (named) {
    const rest = target.slice(named.length).trim();
    if (consult || teamAction.test(rest) || (transfer && /^[。！!]?$/u.test(rest))) return named;
  }
  if (!transfer) return null;
  return /^(.{1,60}?)(?:[：:]|\s*(?:执行|处理|跟进|实施|接手|来做|负责|落地)[。！!]?$)/u.exec(
    target,
  )?.[1];
}

export function parseTeamHandoff(prompt: string): TeamHandoff | null {
  const text = prompt.trim();
  const first = text.split("\n", 1)[0] ?? "";
  if (
    !first ||
    /^[/@>`"'“「]/u.test(first) ||
    /不要|不用|不必|别(?:再|让|派|发|交|下发)|取消派发|暂不|不想|先不|而不是|或者|还是/u.test(text)
  )
    return null;
  const request = first.replace(/^(?:(?:请你?|麻烦你?|帮我|直接|现在|再)\s*)+/u, "");
  const consult = /^(?:问问|咨询)/u.test(request);
  if (!consult && /[?？]|(?:吗|么|呢)[。！!]*$|是否|如何|如果|能否|举例|比如/u.test(first))
    return null;
  const english =
    /^(?:please\s+)?(?:hand(?:\s+off)?|send|assign|delegate|pass)\s+.+?\s+to\s+(?:the\s+)?([\w -]{0,56}team)\b/iu.exec(
      first,
    );
  const directed =
    /^(?:请|麻烦|让|安排|叫|给|找|问问|咨询)/u.test(first) ||
    handoffVerb.test(request) ||
    /^(?:让|安排|叫|给|找)/u.test(request);
  const recipient = (english?.[1] ?? (directed ? requestedTeam(request, consult) : null))?.trim();
  if (!recipient) return null;
  return {
    recipient,
    reference: previousDiscussion.test(first),
    consult:
      consult ||
      /只(?:给|提|做)(?:建议|分析|评估)|仅咨询|只读|不(?:实施|改动|修改|执行)|\badvice only\b/iu.test(
        text,
      ),
  };
}

export function handoffTeam(teams: readonly TeamProfile[], recipient: string) {
  const name = recipient.toLowerCase();
  const generic = name === "团队" || name === "team";
  const matches = generic
    ? teams.filter((team) => team.isDefault || teams.length === 1)
    : teams.filter((team) => team.name.trim().toLowerCase() === name);
  const [match] = matches;
  return matches.length === 1 && match ? `team:${match.id}` : "";
}

export function routesToTeam(prompt: string, pinned: string) {
  return Boolean(
    teamMention(prompt) ||
    parseTeamHandoff(prompt) ||
    (pinned && prompt.trim() && !/^\s*\//u.test(prompt)),
  );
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
