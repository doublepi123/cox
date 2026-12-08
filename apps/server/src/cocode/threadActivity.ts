import type {
  OrchestrationV2RunStatus,
  OrchestrationV2TurnItem,
  ThreadId,
} from "@t3tools/contracts";

export interface ThreadActivity {
  readonly type: "thread";
  readonly threadId: ThreadId;
  readonly title: string;
  readonly path: string;
  readonly state: "running" | "waiting" | "completed" | "failed" | "interrupted";
  readonly tool: string | null;
  readonly message: string | null;
}

const phoneTools: ReadonlySet<string> = new Set([
  "android_inspect",
  "android_screenshot",
  "android_click",
  "android_long_click",
  "android_scroll",
  "android_set_text",
  "android_tap",
  "android_swipe",
  "android_global_action",
  "android_launch_app",
  "android_list_apps",
]);

export const isPhoneTool = (item: OrchestrationV2TurnItem) =>
  item.type === "dynamic_tool" &&
  (item.toolSource?.key === "mcp:cocode-android" ||
    (item.toolName !== null &&
      (/cocode[-_]android/u.test(item.toolName) ||
        phoneTools.has(item.toolName.split(/__|[./:]/u).at(-1) ?? ""))));

export function terminalState(status: OrchestrationV2RunStatus, stopRequested: boolean) {
  switch (status) {
    case "preparing":
    case "queued":
    case "starting":
    case "running":
    case "waiting":
      return null;
    case "completed":
    case "failed":
      return stopRequested ? "interrupted" : status;
    case "interrupted":
    case "cancelled":
    case "rolled_back":
      return "interrupted";
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

function toolLabel(item: OrchestrationV2TurnItem): string | null {
  switch (item.type) {
    case "dynamic_tool":
      return item.title || item.toolName;
    case "command_execution":
      return item.title || item.input || "Command";
    case "file_change":
      return item.title || "File change";
    case "file_search":
      return item.title || "File search";
    case "web_search":
      return item.title || "Web search";
    case "compaction":
      return item.title || "Compaction";
    case "subagent":
      return item.title || "Subagent";
    case "handoff":
    case "fork":
    case "thread_created":
    case "notification":
    case "user_message":
    case "assistant_message":
    case "reasoning":
    case "proposed_plan":
    case "todo_list":
    case "user_input_request":
    case "approval_request":
    case "checkpoint":
    case "run_interrupt_request":
    case "run_interrupt_result":
    case "system_notice":
    case "error":
    case "secret_request":
    case "link_request":
      return null;
    default: {
      const exhaustive: never = item;
      return exhaustive;
    }
  }
}

export function currentTool(items: readonly OrchestrationV2TurnItem[]) {
  const running = items.filter((item) => item.status === "running");
  if (running.some(isPhoneTool)) return null;
  for (let index = running.length - 1; index >= 0; index--) {
    const item = running[index];
    if (item === undefined) continue;
    const label = toolLabel(item);
    if (label !== null) return label;
  }
  return null;
}

export function latestMessage(items: readonly OrchestrationV2TurnItem[]) {
  const message = items.findLast((item) => item.type === "assistant_message");
  const text = message?.text.replace(/\s+/gu, " ").trim();
  if (!text) return null;
  const chars = Array.from(text);
  return chars.length > 280 ? chars.slice(0, 279).join("") + "…" : text;
}
