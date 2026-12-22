import type {
  RuntimeSubagent,
  RuntimeSubagentStatus,
  SubagentActivityEntry,
} from "@t3tools/client-runtime/state/subagentRuntime";
import type { useTranslation } from "../../i18n";

type Translate = ReturnType<typeof useTranslation>["t"];

type ToolVerb = {
  readonly running: string;
  readonly completed: string;
};

const TOOL_VERBS: Readonly<Record<string, ToolVerb>> = {
  read: { running: "Reading {target}", completed: "Read {target}" },
  edit: { running: "Editing {target}", completed: "Edited {target}" },
  write: { running: "Writing {target}", completed: "Wrote {target}" },
  grep: { running: "Searching {target}", completed: "Searched {target}" },
  bash: { running: "Running {target}", completed: "Ran {target}" },
};

export function formatSubagentToolActivity(
  summary: string,
  status: RuntimeSubagentStatus,
  t: Translate,
  active = false,
): string | null {
  const match = /^(read|edit|write|grep|bash)\s+·\s+(.+)$/iu.exec(summary.trim());
  if (!match) return null;
  const tool = match[1]!.toLowerCase();
  const target = match[2]!.trim();
  if (!target || (tool !== "grep" && tool !== "bash" && /\s/u.test(target))) return null;
  const verb = TOOL_VERBS[tool]!;
  const running = active && status === "running";
  return t(running ? verb.running : verb.completed, { target });
}

export interface SubagentActivityPresentation {
  readonly text: string;
  readonly at: string | null;
  readonly isError: boolean;
}

export function presentSubagentActivity(
  agent: Pick<
    RuntimeSubagent,
    "status" | "streaming" | "lastToolName" | "recentActivity" | "progress" | "result"
  > & { readonly error?: string | null | undefined },
  t: Translate,
): SubagentActivityPresentation | null {
  const latest = agent.recentActivity.find((entry) => entry.summary.trim());
  const currentTool = agent.lastToolName?.trim() || null;
  const current = currentTool
    ? {
        text: formatSubagentToolActivity(currentTool, agent.status, t, true) ?? currentTool,
        at: null,
        isError: false,
      }
    : null;
  const historical =
    !currentTool && latest
      ? {
          text: formatSubagentToolActivity(latest.summary, agent.status, t) ?? latest.summary,
          at: latest.at ?? null,
          isError: latest.isError === true,
        }
      : null;
  const activity = current ?? historical;
  if (agent.status === "completed") {
    return { text: agent.result?.trim() || t("Completed"), at: null, isError: false };
  }
  if (agent.status === "failed") {
    const text =
      agent.error?.trim() ||
      agent.result?.trim() ||
      (activity?.isError ? activity.text : null) ||
      null;
    return text ? { text, at: null, isError: true } : null;
  }
  if (agent.status === "cancelled" || agent.status === "interrupted") {
    const result = agent.result?.trim();
    return result ? { text: result, at: null, isError: false } : null;
  }
  if (agent.streaming === "thinking") {
    return { text: t("Thinking"), at: null, isError: false };
  }
  if (agent.streaming === "text") {
    return { text: t("Writing a response"), at: null, isError: false };
  }
  if (agent.streaming === "call") {
    return activity ?? { text: t("Preparing a tool call"), at: null, isError: false };
  }
  if (activity) return activity;
  const progress = agent.progress?.trim();
  if (progress) return { text: progress, at: null, isError: false };
  const result = agent.result?.trim();
  return result ? { text: result, at: null, isError: false } : null;
}

export function formatSubagentActivityEntry(entry: SubagentActivityEntry, t: Translate): string {
  return formatSubagentToolActivity(entry.summary, "completed", t) ?? entry.summary;
}
