import type { KnowledgeEntry, KnowledgeSnapshot, TeamMessage } from "@t3tools/contracts";
import { knowledgeTodoBlocked } from "./knowledgeActions.logic";

export type Delivery = {
  id: string;
  title: string;
  body: string;
  priority: KnowledgeEntry["priority"];
};

const ordered =
  /依次|按顺序|先.+(?:再|然后|最后)|完成后|接着|然后|随后|\b(?:then|in order|sequentially)\b/isu;
const numbering =
  /(?:^|[\s，,。；;]|(?<=[：:]))(?:[（(]?\d{1,3}[)）.、．](?!\d)|[一二三四五六七八九十]+、|第[一二三四五六七八九十\d]+(?:件事?|项|个任务)[：:]?)/gu;

const supportingStep =
  /^(?:(?:补充?|加上?|写|跑|做|进行|完善|执行|通过|编写|添加)?(?:回归|单元|集成|自动化|端到端)?(?:测试|用例|验证)|(?:交给我|给我|让我|请我|等我|提交|交付|发给我)?(?:验收|确认|看一下|看看)|(?:add|write|run)\s+(?:regression\s+)?tests?\b|(?:send|submit).*for (?:review|approval))/iu;
const acceptanceOnly =
  /^(?:(?:交给我|给我|让我|请我|等我|提交|交付|发给我)?(?:验收|确认|看一下|看看)|(?:send|submit)(?: it)? for (?:review|approval))[。.!！]?$/iu;

export function proposeDeliveries(text: string, split = false) {
  const sequential = ordered.test(text);
  const explicit =
    split || sequential || /另外|同时|还有|还要|分别|独立|多项|两件|\balso\b/iu.test(text);
  const lines = text
    .replace(numbering, "\n")
    .replace(/(?:^|\n)\s*[-*•]\s+/gu, "\n")
    .replace(/(先[^，,。；;\n]+?)再(?=\S)/gu, "$1\n")
    .replace(
      /[，。、,]\s*(?=修复|优化|新增|添加|更新|补充|检查|整理|实现|编写|重构|测试|设计|调整)/gu,
      (separator) => (explicit ? "\n" : separator),
    )
    .split(
      /[\n;；]+|[，,。]?\s*(?:另外|同时|然后|接着|随后|最后|完成后再|还要|再帮我)|[，,。]\s*(?:再|还有|也要)|\s+(?:and then|then|also)\s+/iu,
    )
    .map((part) => part.trim())
    .filter(Boolean);
  if (lines.length > 1 && /[：:]$/u.test(lines[0] ?? "")) lines.shift();
  const grouped: string[] = [];
  for (const line of lines) {
    if (
      grouped.length &&
      (acceptanceOnly.test(line) ||
        (!split && supportingStep.test(line) && !/另外|独立|分别/u.test(text)))
    )
      grouped[grouped.length - 1] += `\n${line}`;
    else grouped.push(line);
  }
  const items = grouped.length > 1 ? grouped : [text.trim()];
  const singleGoal = items.length === 1 && lines.length > 1;
  return {
    sequential: items.length > 1 && sequential,
    items: items.map((body): Omit<Delivery, "id"> => ({
      title: (singleGoal ? lines[0]!.replace(/^先/u, "") : body.split("\n", 1)[0]!)
        .slice(0, 240)
        .trim(),
      body,
      priority: /紧急|优先|尽快|\burgent\b/iu.test(body)
        ? "high"
        : /不急|有空|\blow priority\b/iu.test(body)
          ? "low"
          : "normal",
    })),
  };
}

export function statusQuestion(text: string) {
  if (/^(?:留言|Note):/iu.test(text)) return false;
  if (text.startsWith("查看进度:")) return true;
  return /怎么样了|进[度展](?:如何|怎样|怎么样|[？?]|$)|做到哪|做完了?吗|完成了?吗|什么状态|汇报.*进[展度]|(?:查看|查询|看看).*(?:任务|状态)[？?。]?$|\b(?:how (?:are|is|did)|what(?:'s| is) the (?:status|progress)|status update|any updates?)\b/iu.test(
    text.trim(),
  );
}

export function teamEntries(snapshot: KnowledgeSnapshot, teamId: string) {
  return snapshot.entries.flatMap((entry) => {
    const task = entry.task;
    if (
      entry.kind !== "todo" ||
      !task ||
      (task.ownerTeamId !== teamId && !task.collaboratorTeamIds?.includes(teamId))
    )
      return [];
    const runs = task.runs?.filter((run) => (run.teamId ?? task.ownerTeamId) === teamId);
    return [{ ...entry, task: { ...task, ...(runs ? { runs } : {}) } }];
  });
}

export function statusEntries(tasks: readonly KnowledgeEntry[], message: TeamMessage) {
  const day = new Date(message.at);
  const yesterday = /昨天|昨日|\byesterday\b/iu.test(message.text);
  const filterDate = yesterday || /今天|今日|\btoday\b/iu.test(message.text);
  if (yesterday) day.setDate(day.getDate() - 1);
  const candidates = tasks.filter(
    (task) =>
      Date.parse(task.createdAt) <= Date.parse(message.at) &&
      (!filterDate ||
        [task.createdAt, ...(task.task?.runs?.map((run) => run.at) ?? [])].some(
          (at) => new Date(at).toDateString() === day.toDateString(),
        )),
  );
  const query = message.text
    .replace(/^(?:查看进度|Status update):\s*/iu, "")
    .trim()
    .toLowerCase();
  const matching = candidates.filter(
    ({ title }) => query.includes(title.toLowerCase()) || title.toLowerCase().includes(query),
  );
  return matching.length ? matching : candidates;
}

export function deliveryStatus(
  task: KnowledgeEntry,
  entries: readonly KnowledgeEntry[],
  zh: boolean,
) {
  if (task.task?.archivedAt) return zh ? "已归档" : "Archived";
  if (task.done) return zh ? "已完成" : "Done";
  if (task.task?.submittedAt) return zh ? "待验收" : "Awaiting review";
  if (knowledgeTodoBlocked(task, entries)) return zh ? "等待前置任务" : "Blocked by dependencies";
  if (task.task?.rejectReason) return zh ? "已退回" : "Changes requested";
  return zh ? "未完成" : "Open";
}

export function openDelivery(task: KnowledgeEntry, entries: readonly KnowledgeEntry[]) {
  return (
    !task.done &&
    !task.task?.archivedAt &&
    !task.task?.submittedAt &&
    !knowledgeTodoBlocked(task, entries)
  );
}

export function conversationRows(snapshot: KnowledgeSnapshot, teamId: string) {
  const tasks = teamEntries(snapshot, teamId);
  const messages = (snapshot.teamMessages ?? []).filter((message) => message.teamId === teamId);
  const rows = [
    ...tasks.map((entry) => ({
      key: `task:${entry.id}`,
      at: entry.createdAt,
      entry,
      message: null,
    })),
    ...messages.map((message) => ({
      key: `message:${message.id}`,
      at: message.at,
      entry: null,
      message,
    })),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { tasks, rows };
}
