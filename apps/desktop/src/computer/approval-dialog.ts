import { desktopText } from "../native-text.ts";

export type AppApprovalPromptTarget = {
  threadTitle: string;
  agent: string;
  windowId: string;
  app: string;
  title: string;
  resumeWorkflow?: true;
  foreground?: { reason: string };
};

export type ForegroundPromptTarget = {
  agent: string;
  threadTitle: string;
  windowId: string;
  reason: string;
  app?: string;
  title?: string;
};

export type NativePrompt = {
  type: "question";
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
};

export type AppApprovalDecision = boolean | "observe" | "once" | "task";

function appWindowLine(app: string, title: string): string {
  return [app.slice(0, 120), title.slice(0, 160)].filter(Boolean).join(" · ");
}

function windowDetail(locale: string, app: string, title: string, windowId: string): string {
  return desktopText(locale, "Window: {window}", {
    window: [appWindowLine(app, title), windowId.slice(0, 200)].filter(Boolean).join(" · "),
  });
}

function taskDetail(locale: string, threadTitle: string, agent: string): string {
  return desktopText(locale, "Task: {task}", {
    task: `${threadTitle.slice(0, 160)} · ${agent.slice(0, 80)}`,
  });
}

function appApprovalChoices(locale: string): string[] {
  return [
    desktopText(locale, "Don't Allow"),
    desktopText(locale, "Allow for This Task"),
    desktopText(locale, "More Options…"),
  ];
}

function moreOptionsPrompt(locale: string, prompt: NativePrompt): NativePrompt {
  return {
    ...prompt,
    buttons: [
      desktopText(locale, "Cancel"),
      desktopText(locale, "Once"),
      desktopText(locale, "This Conversation"),
      desktopText(locale, "Observe Only"),
    ],
    cancelId: 0,
    defaultId: 0,
  };
}

export function appApprovalPrompt(locale: string, target: AppApprovalPromptTarget): NativePrompt {
  if (target.resumeWorkflow) {
    return {
      type: "question",
      message: desktopText(locale, "Continue the interrupted computer workflow?"),
      detail: [
        windowDetail(locale, target.app, target.title, target.windowId),
        taskDetail(locale, target.threadTitle, target.agent),
        desktopText(
          locale,
          "Already verified steps will not be repeated. Uncertain steps are checked before continuing.",
        ),
      ].join("\n"),
      buttons: [desktopText(locale, "Don't Allow"), desktopText(locale, "Resume")],
      cancelId: 0,
      defaultId: 0,
    };
  }
  const app = target.app.slice(0, 120);
  const foreground = target.foreground;
  if (foreground) {
    return {
      type: "question",
      message: desktopText(
        locale,
        "Allow Cox to control {app} and use temporary foreground for this window?",
        { app },
      ),
      detail: [
        desktopText(locale, "Reason: {reason}", { reason: foreground.reason.slice(0, 1000) }),
        windowDetail(locale, target.app, target.title, target.windowId),
        taskDetail(locale, target.threadTitle, target.agent),
        desktopText(
          locale,
          "App access applies only to this app instance and excludes destructive actions and file uploads. Foreground is temporary for this window only: it switches focus and sends pointer and keyboard input. Observe Only never grants foreground.",
        ),
      ].join("\n"),
      buttons: appApprovalChoices(locale),
      cancelId: 0,
      defaultId: 0,
    };
  }
  return {
    type: "question",
    message: desktopText(locale, "Allow Cox to control {app}?", { app }),
    detail: [
      windowDetail(locale, target.app, target.title, target.windowId),
      taskDetail(locale, target.threadTitle, target.agent),
      desktopText(
        locale,
        "App access applies only to this app instance and excludes destructive actions and file uploads. Observe Only is view-only; foreground still needs a separate prompt.",
      ),
    ].join("\n"),
    buttons: appApprovalChoices(locale),
    cancelId: 0,
    defaultId: 0,
  };
}

export async function requestAppApproval(
  locale: string,
  target: AppApprovalPromptTarget,
  show: (prompt: NativePrompt) => Promise<number>,
): Promise<AppApprovalDecision> {
  const prompt = appApprovalPrompt(locale, target);
  const response = await show(prompt);
  if (target.resumeWorkflow) return response === 1;
  if (response === 1) return "task";
  if (response !== 2) return false;
  const options = await show(moreOptionsPrompt(locale, prompt));
  if (options === 1) return "once";
  if (options === 2) return true;
  if (options === 3) return "observe";
  return false;
}

export function foregroundApprovalPrompt(
  locale: string,
  target: ForegroundPromptTarget,
): NativePrompt {
  const app = target.app?.slice(0, 120).trim() ?? "";
  return {
    type: "question",
    message: desktopText(
      locale,
      app
        ? "Allow Cox to use temporary foreground for {app}?"
        : "Allow Cox to use temporary foreground for this window?",
      app ? { app } : {},
    ),
    detail: [
      desktopText(locale, "Reason: {reason}", { reason: target.reason.slice(0, 1000) }),
      windowDetail(locale, target.app ?? "", target.title ?? "", target.windowId),
      taskDetail(locale, target.threadTitle, target.agent),
      desktopText(
        locale,
        "Foreground is temporary for this window only: it switches focus to this window and sends pointer and keyboard input.",
      ),
    ].join("\n"),
    buttons: [desktopText(locale, "Cancel"), desktopText(locale, "Allow")],
    cancelId: 0,
    defaultId: 0,
  };
}

export function foregroundApprovalDecision(response: number): boolean {
  return response === 1;
}
