import type { ComputerPanelSnapshot, DesktopComputerOperationState } from "@t3tools/contracts";
import { escapeHtml } from "../startup-page.ts";

export type ComputerOverlayState = {
  readonly threadId: string;
  readonly environmentId: string;
  readonly threadTitle: string;
  readonly agent: string;
  readonly step: string;
  readonly state: DesktopComputerOperationState;
  readonly image?: string;
} & Partial<ComputerPanelSnapshot>;

type OverlayVisualState =
  | "executing-tool"
  | "waiting-model"
  | "waiting-user"
  | "waiting-confirmation"
  | "completed"
  | "failed"
  | "stopped";

type OverlayMode = "active" | "paused" | "user" | "stopped";

type OverlayAction =
  | "pause"
  | "takeover"
  | "continue"
  | "stop"
  | "revoke"
  | "resume"
  | "settings"
  | "dismiss";

const actionNames: readonly OverlayAction[] = [
  "pause",
  "takeover",
  "continue",
  "stop",
  "revoke",
  "resume",
  "settings",
  "dismiss",
];

type OverlayLabelKey =
  | OverlayVisualState
  | "waiting-answer"
  | "pause"
  | "takeover"
  | "continue"
  | "stop"
  | "revoke"
  | "resume"
  | "settings"
  | "collapse"
  | "expand"
  | "dismiss"
  | "preview"
  | "title"
  | "owner"
  | "target"
  | "activity"
  | "grants"
  | "receipt"
  | "uncertain"
  | "resumeId"
  | "foreground";

function scriptJson(value: unknown) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function clamp01(value: number) {
  return Math.min(1, Math.max(0, value));
}

function pct(value: number) {
  return `${(clamp01(value) * 100).toFixed(2)}%`;
}

function normalizeBounds(value: ComputerPanelSnapshot["bounds"]) {
  if (!value) return undefined;
  const numbers = [value.x, value.y, value.width, value.height];
  if (!numbers.every((number) => typeof number === "number" && Number.isFinite(number)))
    return undefined;
  const x = clamp01(value.x);
  const y = clamp01(value.y);
  const width = Math.min(clamp01(value.width), 1 - x);
  const height = Math.min(clamp01(value.height), 1 - y);
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}

function normalizePoint(value: ComputerPanelSnapshot["point"]) {
  if (!value) return undefined;
  if (
    typeof value.x !== "number" ||
    typeof value.y !== "number" ||
    !Number.isFinite(value.x) ||
    !Number.isFinite(value.y)
  )
    return undefined;
  return {
    x: clamp01(value.x),
    y: clamp01(value.y),
    kind: typeof value.kind === "string" ? value.kind : "",
  };
}

const safeImagePattern = /^data:image\/(?!svg)[a-z0-9.+-]+(?:;[a-z0-9=+.-]+)*,/i;

function cleanText(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeState(raw: string, step: string): OverlayVisualState {
  if (raw === "operating")
    return step === "waiting-user" || step === "waiting-answer" ? "waiting-user" : "executing-tool";
  return raw as OverlayVisualState;
}

function normalizeMode(raw: string, state: OverlayVisualState): OverlayMode {
  return raw === "active" || raw === "paused" || raw === "user" || raw === "stopped"
    ? raw
    : state === "stopped"
      ? "stopped"
      : "active";
}

function visibleActions(
  state: OverlayVisualState,
  mode: OverlayMode,
  step: string,
): readonly OverlayAction[] {
  if (state === "stopped" || mode === "stopped") return ["resume", "revoke", "dismiss"];
  if (state === "failed") return ["settings", "stop", "revoke", "dismiss"];
  if (state === "completed") return ["stop", "revoke", "dismiss"];
  if (mode === "paused") return ["continue", "takeover", "stop", "revoke", "dismiss"];
  if (mode === "user") return ["continue", "stop", "revoke", "dismiss"];
  if (
    state === "waiting-confirmation" ||
    state === "waiting-user" ||
    step === "waiting-answer" ||
    step === "waiting-user" ||
    step === "open-cox-to-approve"
  )
    return ["takeover", "stop", "revoke", "dismiss"];
  return ["pause", "takeover", "stop", "revoke", "dismiss"];
}

function isTerminal(state: OverlayVisualState, mode: OverlayMode) {
  if (mode === "stopped") return true;
  if (state === "completed" || state === "failed" || state === "stopped") return true;
  return false;
}

function stateLabelFor(
  current: OverlayVisualState,
  step: string,
  labels: Record<OverlayLabelKey, string>,
) {
  if (current !== "waiting-user") return labels[current] ?? current;
  return step === "waiting-answer" ? labels["waiting-answer"] : labels["waiting-user"];
}

type OverlayShortLabelKey =
  | "paused"
  | "inControl"
  | "waitingConfirmation"
  | "openCox"
  | "waitingAnswer"
  | "waitingUser"
  | "workflow"
  | "fillForm";

function headlineFor(
  state: OverlayVisualState,
  mode: OverlayMode,
  step: string,
  labels: Record<OverlayLabelKey, string>,
  short: Record<OverlayShortLabelKey, string>,
  steps: Record<string, string>,
) {
  if (state === "stopped" || mode === "stopped") return labels.stopped;
  if (state === "failed") return labels.failed;
  if (state === "completed") return labels.completed;
  if (mode === "paused") return short.paused || stateLabelFor(state, step, labels);
  if (mode === "user") return short.inControl;
  if (state === "waiting-confirmation" || step === "open-cox-to-approve")
    return step === "open-cox-to-approve"
      ? short.openCox || labels["waiting-confirmation"]
      : short.waitingConfirmation || labels["waiting-confirmation"];
  if (step === "waiting-answer") return short.waitingAnswer || labels["waiting-answer"];
  if (step === "waiting-user" || state === "waiting-user")
    return short.waitingUser || labels["waiting-user"];
  const progress = /^(fillForm|workflow):(\d+)\/(\d+)$/.exec(step);
  if (progress) {
    const key = progress[1]!;
    const name = key === "fillForm" || key === "workflow" ? short[key] : key;
    return `${name} ${progress[2]}/${progress[3]}`;
  }
  if (state === "waiting-model") return labels["waiting-model"];
  const text = steps[step] ?? step;
  return text || labels["executing-tool"];
}

export function createComputerOverlayPage(
  locale: string,
  value: ComputerOverlayState,
  collapsed = true,
) {
  const zh = /^zh(?:[-_]|$)/i.test(locale);
  const initialStep = cleanText(value.step);
  const state = normalizeState(cleanText(value.state) || "operating", initialStep);
  const rawMode = cleanText(value.mode);
  const mode = normalizeMode(rawMode, state);
  const modeVisible = rawMode.length > 0;
  const labels: Record<OverlayLabelKey, string> = zh
    ? {
        "executing-tool": "正在执行工具",
        "waiting-model": "等待模型",
        "waiting-user": "等待你暂停操作",
        "waiting-answer": "等待你回答或批准",
        "waiting-confirmation": "等待确认",
        completed: "已完成",
        failed: "失败",
        stopped: "已停止",
        pause: "暂停",
        takeover: "接管操作",
        continue: "继续",
        stop: "停止",
        revoke: "撤销授权",
        resume: "恢复",
        settings: "打开设置",
        collapse: "收起",
        expand: "展开",
        dismiss: "关闭",
        preview: "目标窗口截图",
        title: "电脑控制",
        owner: "控制者",
        target: "目标窗口",
        activity: "最近操作",
        grants: "应用权限",
        receipt: "结果",
        uncertain: "部分结果不确定",
        resumeId: "恢复项",
        foreground: "前台",
      }
    : {
        "executing-tool": "Executing tool",
        "waiting-model": "Waiting for model",
        "waiting-user": "Waiting for you to pause",
        "waiting-answer": "Waiting for your answer or approval",
        "waiting-confirmation": "Waiting for confirmation",
        completed: "Completed",
        failed: "Failed",
        stopped: "Stopped",
        pause: "Pause",
        takeover: "Take over",
        continue: "Continue",
        stop: "Stop",
        revoke: "Revoke access",
        resume: "Resume",
        settings: "Settings",
        collapse: "Collapse",
        expand: "Expand",
        dismiss: "Dismiss",
        preview: "Target window screenshot",
        title: "Computer control",
        owner: "Owner",
        target: "Target window",
        activity: "Recent activity",
        grants: "App access",
        receipt: "Receipt",
        uncertain: "Some results uncertain",
        resumeId: "Resume ID",
        foreground: "Foreground",
      };
  const shortLabels: Record<OverlayShortLabelKey, string> = zh
    ? {
        paused: "已暂停",
        inControl: "你正在操作",
        waitingConfirmation: "等待确认",
        openCox: "打开 Cox 确认",
        waitingAnswer: "等待你的回答",
        waitingUser: "等待你操作",
        workflow: "流程",
        fillForm: "表单",
      }
    : {
        paused: "Paused",
        inControl: "You're in control",
        waitingConfirmation: "Confirm to continue",
        openCox: "Open Cox to approve",
        waitingAnswer: "Waiting for answer",
        waitingUser: "Waiting for you",
        workflow: "Workflow",
        fillForm: "Form",
      };
  const steps: Record<string, string> = zh
    ? {
        status: "读取状态",
        windows: "查看窗口",
        screenshot: "截取窗口",
        uiTree: "读取界面",
        click: "点击",
        type: "输入文字",
        press: "按下按键",
        scroll: "滚动",
        element: "操作界面元素",
        foreground: "切换前台",
        fillForm: "填写表单",
        "form-blocked": "表单填写中断",
        workflow: "运行电脑流程",
        "open-cox-to-approve": "打开 Cox 以确认应用权限",
        "workflow-blocked": "电脑流程中断",
      }
    : {
        status: "Reading status",
        windows: "Listing windows",
        screenshot: "Capturing window",
        uiTree: "Reading interface",
        click: "Clicking",
        type: "Typing text",
        press: "Pressing keys",
        scroll: "Scrolling",
        element: "Operating interface element",
        foreground: "Switching to foreground",
        fillForm: "Filling the form",
        "form-blocked": "Form filling interrupted",
        workflow: "Running computer workflow",
        "open-cox-to-approve": "Open Cox to approve app access",
        "workflow-blocked": "Computer workflow interrupted",
      };
  const modeLabels: Record<OverlayMode, string> = zh
    ? { active: "运行中", paused: "已暂停", user: "你正在操作", stopped: "已停止" }
    : { active: "Active", paused: "Paused", user: "You are in control", stopped: "Stopped" };
  const accessLabels: Record<string, string> = zh
    ? { observe: "观察", session: "本次对话", once: "一次", task: "此任务" }
    : { observe: "Observe", session: "This conversation", once: "Once", task: "This task" };
  const stateText = stateLabelFor(state, initialStep, labels);
  const headline = headlineFor(state, mode, initialStep, labels, shortLabels, steps);
  const visible = visibleActions(state, mode, initialStep);
  const terminal = isTerminal(state, mode);
  const expanded = !collapsed;
  const actionLabels: Record<OverlayAction, string> = {
    pause: labels.pause,
    takeover: labels.takeover,
    continue: labels.continue,
    stop: labels.stop,
    revoke: labels.revoke,
    resume: labels.resume,
    settings: labels.settings,
    dismiss: labels.dismiss,
  };
  const icon = (path: string) =>
    `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  const actionIcons: Record<OverlayAction, string> = {
    pause: icon('<path d="M9 7v10M15 7v10"/>'),
    continue: icon('<path d="M9 6.5 17 12l-8 5.5z"/>'),
    takeover: icon('<path d="M6 4.5 17 11l-4.8.9-2.3 4.6z"/><path d="m13.5 13.5 4.5 4.5"/>'),
    stop: icon('<rect x="6.5" y="6.5" width="11" height="11" rx="2.5"/>'),
    resume: icon('<path d="M19 12a7 7 0 1 1-2.2-5.1"/><path d="M19 5v5h-5"/>'),
    settings: icon(
      '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2M12 18.5v2M4.9 7.2l1.7 1M17.4 15.8l1.7 1M4.9 16.8l1.7-1M17.4 8.2l1.7-1"/>',
    ),
    revoke: icon(
      '<path d="M12 3.5 19 6v5.2c0 4.2-2.9 7.4-7 9.3-4.1-1.9-7-5.1-7-9.3V6z"/><path d="m9.5 9.5 5 5m0-5-5 5"/>',
    ),
    dismiss: icon('<path d="m7 7 10 10M17 7 7 17"/>'),
  };
  const collapseIcon = icon('<path d="m7 10 5 5 5-5"/>');
  const statusIcon =
    '<svg class="status-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/></svg>';
  const slotFor: Partial<Record<OverlayAction, string>> = {
    pause: "first",
    continue: "first",
    resume: "first",
    takeover: "second",
    settings: "second",
    stop: "third",
  };
  const footerVisible = expanded || terminal;
  const actionButton = (action: OverlayAction) => {
    const show =
      action === "revoke"
        ? expanded && visible.includes(action)
        : action === "stop"
          ? visible.includes(action) && (expanded || !terminal)
          : action === "dismiss"
            ? footerVisible && visible.includes(action)
            : visible.includes(action);
    const slot = slotFor[action];
    const label = escapeHtml(actionLabels[action]);
    return `<button type="button" class="icon-button" id="act-${action}" data-action="${action}"${slot ? ` data-slot="${slot}"` : ""} aria-label="${label}" title="${label}"${show ? "" : " hidden"}>${actionIcons[action]}</button>`;
  };
  const primaryActionNames: readonly OverlayAction[] = [
    "pause",
    "continue",
    "resume",
    "takeover",
    "settings",
    "stop",
  ];
  const primaryActions = primaryActionNames.map(actionButton).join("");
  const footerActions = (["revoke", "dismiss"] as const).map(actionButton).join("");
  const compactTerminalInitial = terminal && !expanded;
  const targetApp = cleanText(value.app);
  const targetWindow = cleanText(value.windowId);
  const targetTitle = cleanText(value.title) || targetWindow;
  const targetIcon =
    typeof value.icon === "string" && safeImagePattern.test(value.icon) ? value.icon : "";
  const targetVisible = Boolean(targetApp || targetTitle || targetIcon);
  const owner = cleanText(value.owner);
  const agentText = cleanText(value.agent);
  const agentDuplicate = Boolean(
    agentText && owner && agentText.toLowerCase() === owner.toLowerCase(),
  );
  const threadTitle = cleanText(value.threadTitle);
  const threadId = typeof value.threadId === "string" ? value.threadId : "";
  const environmentId = typeof value.environmentId === "string" ? value.environmentId : "";
  const threadText = threadTitle || agentText || threadId;
  const threadPath = `/${environmentId}/${threadId}`;
  const bounds = normalizeBounds(value.bounds);
  const point = normalizePoint(value.point);
  const imageValue =
    typeof value.image === "string" && safeImagePattern.test(value.image) ? value.image : "";
  const hasImage = Boolean(imageValue);
  const image = hasImage
    ? `<img alt="${escapeHtml(labels.preview)}" src="${escapeHtml(imageValue)}">`
    : "";
  const boundsAttr =
    hasImage && bounds
      ? ` style="left:${pct(bounds.x)};top:${pct(bounds.y)};width:${pct(bounds.width)};height:${pct(bounds.height)}"`
      : " hidden";
  const pointerAttr =
    hasImage && point ? ` style="left:${pct(point.x)};top:${pct(point.y)}"` : " hidden";
  const pointerKind = cleanText(point?.kind);
  const pointerKindVisible = Boolean(hasImage && point && pointerKind);
  const activityText = (item: { step: string; state: string }) => {
    const stepKey = cleanText(item.step);
    const stateKey = cleanText(item.state);
    const stepValue =
      stepKey === "waiting-answer" ? labels["waiting-answer"] : (steps[stepKey] ?? stepKey);
    const stateValue =
      stateKey === "operating"
        ? labels["executing-tool"]
        : (labels[stateKey as OverlayVisualState] ?? stateKey);
    return [stepValue, stateValue].filter(Boolean).join(" · ");
  };
  const activities = (value.activities ?? [])
    .filter((item) => activityText(item).length > 0)
    .slice(-4);
  const activityItems = activities
    .map((item) => `<li>${escapeHtml(activityText(item))}</li>`)
    .join("");
  const grantText = (grant: { app: string; access: string }) => {
    const app = cleanText(grant.app);
    const access = cleanText(grant.access);
    return [app, accessLabels[access] ?? access].filter(Boolean).join(" · ");
  };
  const grants = (value.grants ?? []).filter((grant) => grantText(grant).length > 0);
  const grantItems = grants.map((grant) => `<li>${escapeHtml(grantText(grant))}</li>`).join("");
  const receipt = value.receipt;
  const receiptText = (() => {
    if (!receipt) return "";
    const parts = [labels.receipt];
    const status = cleanText(receipt.status);
    if (status) parts.push(status);
    if (
      typeof receipt.completed === "number" &&
      Number.isFinite(receipt.completed) &&
      typeof receipt.total === "number" &&
      Number.isFinite(receipt.total)
    )
      parts.push(`${receipt.completed}/${receipt.total}`);
    if (receipt.uncertain) parts.push(labels.uncertain);
    const resumeId = cleanText(receipt.resumeId);
    if (resumeId) parts.push(`${labels.resumeId}: ${resumeId}`);
    return parts.length > 1 ? parts.join(" · ") : "";
  })();
  const target = `<div class="target" id="target"${targetVisible ? "" : " hidden"}>${targetIcon ? `<img class="target-icon" id="target-icon" alt="" src="${escapeHtml(targetIcon)}">` : `<img class="target-icon" id="target-icon" alt="" hidden>`}<div class="target-copy"><span id="target-app"${targetApp ? "" : " hidden"}>${escapeHtml(targetApp)}</span><span id="target-title"${targetTitle ? "" : " hidden"}>${escapeHtml(targetTitle)}</span></div></div>`;
  const previewMarkup = `<div class="preview" id="preview"${hasImage ? "" : " hidden"}>${image}<div class="bounds" id="bounds"${boundsAttr}></div><div class="pointer" id="pointer"${pointerAttr}><span class="pointer-kind" id="pointer-kind"${pointerKindVisible ? "" : " hidden"}>${pointerKindVisible ? escapeHtml(pointerKind) : ""}</span></div></div>`;
  const activitiesMarkup = `<div class="section" id="activities-section"${activities.length ? "" : " hidden"}><div class="section-title">${escapeHtml(labels.activity)}</div><ul id="activities">${activityItems}</ul></div>`;
  const grantsMarkup = `<div class="section" id="grants-section"${grants.length ? "" : " hidden"}><div class="section-title">${escapeHtml(labels.grants)}</div><ul id="grants">${grantItems}</ul></div>`;
  const receiptMarkup = `<div class="receipt" id="receipt"${receiptText ? "" : " hidden"}>${escapeHtml(receiptText)}</div>`;
  const factsMarkup = `<div class="facts"><span id="agent"${agentText && !agentDuplicate ? "" : " hidden"}>${escapeHtml(agentText)}</span><span id="owner"${owner ? "" : " hidden"}>${owner ? `${escapeHtml(labels.owner)}: ${escapeHtml(owner)}` : ""}</span><span id="mode" data-mode="${escapeHtml(mode)}"${modeVisible ? "" : " hidden"}>${modeVisible ? escapeHtml(modeLabels[mode]) : ""}</span><span id="foreground"${value.foreground === true ? "" : " hidden"}>${escapeHtml(labels.foreground)}</span></div>`;
  const threadButton = `<button type="button" class="thread" id="thread" data-path="${escapeHtml(threadPath)}"${threadText ? ` title="${escapeHtml(threadText)}"` : " hidden"}>${escapeHtml(threadText)}</button>`;
  const summary = `<div class="summary"><div class="line"><span id="step"${headline ? "" : " hidden"}>${escapeHtml(headline)}</span><span class="state" id="state" role="status" data-state="${escapeHtml(state)}">${escapeHtml(stateText)}</span></div><div class="sub">${threadButton}</div></div>`;
  const footerActionsMarkup = `<div class="details-actions" id="details-actions" role="group"${footerVisible ? "" : " hidden"}>${footerActions}</div>`;
  const script = `(() => {
  const b = window.coxComputerOverlay;
  if (!b) return;
  const L = ${scriptJson(labels)};
  const H = ${scriptJson(shortLabels)};
  const S = ${scriptJson(steps)};
  const M = ${scriptJson(modeLabels)};
  const A = ${scriptJson(accessLabels)};
  const actionNames = ${scriptJson(actionNames)};
  const get = (id) => document.getElementById(id);
  const panel = get("panel");
  if (!panel) return;
  const content = get("content");
  const collapse = get("collapse");
  const thread = get("thread");
  const stateEl = get("state");
  const stepEl = get("step");
  const agentEl = get("agent");
  const ownerEl = get("owner");
  const modeEl = get("mode");
  const foregroundEl = get("foreground");
  const targetEl = get("target");
  const targetIcon = get("target-icon");
  const targetApp = get("target-app");
  const targetTitle = get("target-title");
  const activitiesSection = get("activities-section");
  const activitiesEl = get("activities");
  const grantsSection = get("grants-section");
  const grantsEl = get("grants");
  const receiptEl = get("receipt");
  const preview = get("preview");
  const boundsEl = get("bounds");
  const pointerEl = get("pointer");
  const pointerKindEl = get("pointer-kind");
  const detailsActions = get("details-actions");
  const details = get("details");
  const compactSlot = get("compact-slot");
  const single = (element) => ({
    text: (value) => {
      if (element && element.textContent !== value) element.textContent = value;
    },
    hidden: (value) => {
      if (element && element.hidden !== value) element.hidden = value;
    },
    attr: (name, value) => {
      if (element && typeof element.setAttribute === "function" && element.getAttribute(name) !== value)
        element.setAttribute(name, value);
    },
    style: (name, value) => {
      if (element && element.style && element.style[name] !== value) element.style[name] = value;
    },
  });
  const stateNode = single(stateEl);
  const stepNode = single(stepEl);
  const agentNode = single(agentEl);
  const ownerNode = single(ownerEl);
  const modeNode = single(modeEl);
  const foregroundNode = single(foregroundEl);
  const targetNode = single(targetEl);
  const targetIconNode = single(targetIcon);
  const targetAppNode = single(targetApp);
  const targetTitleNode = single(targetTitle);
  const activitiesSectionNode = single(activitiesSection);
  const activitiesNode = single(activitiesEl);
  const grantsSectionNode = single(grantsSection);
  const grantsNode = single(grantsEl);
  const receiptNode = single(receiptEl);
  const previewNode = single(preview);
  const boundsNode = single(boundsEl);
  const pointerNode = single(pointerEl);
  const pointerKindNode = single(pointerKindEl);
  const detailsActionsNode = single(detailsActions);
  const compactSlotNode = single(compactSlot);
  const collapseNode = single(collapse);
  const threadNode = single(thread);
  const actions = {};
  const settle = (result) => {
    if (result && typeof result.catch === "function") result.catch(() => undefined);
  };
  const send = (action) => {
    if (typeof b.action === "function") settle(b.action(action));
  };
  for (const name of actionNames) {
    const button = get("act-" + name);
    if (!button) continue;
    actions[name] = button;
    button.addEventListener("click", () => {
      if (name === "dismiss") panel.hidden = true;
      send(name);
    });
  }
  let currentState = ${scriptJson(state)};
  let currentMode = ${scriptJson(mode)};
  let currentStep = ${scriptJson(initialStep)};
  let expanded = ${expanded ? "true" : "false"};
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const num = (n) => typeof n === "number" && Number.isFinite(n);
  const clean = (value) => typeof value === "string" ? value.trim() : "";
  const joinParts = (parts) => parts.filter(Boolean).join(" · ");
  const pct = (n) => (clamp(n) * 100).toFixed(2) + "%";
  const safeImage = (value) => typeof value === "string" && /^data:image\\/(?!svg)[a-z0-9.+-]+(?:;[a-z0-9=+.-]+)*,/i.test(value) ? value : "";
  const normalizeState = ${normalizeState.toString()};
  const normalizeMode = ${normalizeMode.toString()};
  const stateLabelFor = ${stateLabelFor.toString()};
  const headlineFor = ${headlineFor.toString()};
  const visibleActions = ${visibleActions.toString()};
  const isTerminal = ${isTerminal.toString()};
  const layout = () => {
    const terminal = isTerminal(currentState, currentMode);
    if (panel.dataset) {
      const terminalValue = terminal ? "true" : "false";
      const collapsedValue = expanded ? "false" : "true";
      if (panel.dataset.terminal !== terminalValue) panel.dataset.terminal = terminalValue;
      if (panel.dataset.collapsed !== collapsedValue) panel.dataset.collapsed = collapsedValue;
      if (panel.dataset.state !== currentState) panel.dataset.state = currentState;
      if (panel.dataset.mode !== currentMode) panel.dataset.mode = currentMode;
    }
    if (content && content.hidden !== !expanded) content.hidden = !expanded;
    const collapseLabel = expanded ? L.collapse : L.expand;
    collapseNode.attr("aria-expanded", expanded ? "true" : "false");
    collapseNode.attr("aria-label", collapseLabel);
    collapseNode.attr("title", collapseLabel);
    const visible = visibleActions(currentState, currentMode, currentStep);
    for (const name of actionNames) {
      const button = actions[name];
      if (!button) continue;
      let show = visible.indexOf(name) >= 0;
      if (name === "revoke") show = show && expanded;
      if (name === "stop") show = show && (expanded || !terminal);
      if (name === "dismiss") show = show && (expanded || terminal);
      if (button.hidden !== !show) button.hidden = !show;
    }
    detailsActionsNode.hidden(!(expanded || terminal));
    const compactTerminal = terminal && !expanded;
    if (detailsActions && compactSlot && details) {
      const holder = compactTerminal ? compactSlot : details;
      if (typeof holder.appendChild === "function" && detailsActions.parentNode !== holder)
        holder.appendChild(detailsActions);
    }
    compactSlotNode.hidden(!compactTerminal);
  };
  const setThread = (value) => {
    const title = clean(value.threadTitle);
    const agent = clean(value.agent);
    const threadId = typeof value.threadId === "string" ? value.threadId : "";
    const environmentId = typeof value.environmentId === "string" ? value.environmentId : "";
    const text = title || agent || threadId;
    threadNode.text(text);
    threadNode.hidden(!text);
    if (text) threadNode.attr("title", text);
    else if (thread && typeof thread.removeAttribute === "function") thread.removeAttribute("title");
    if (thread && thread.dataset && typeof value.environmentId === "string" && typeof value.threadId === "string")
      thread.dataset.path = "/" + environmentId + "/" + threadId;
  };
  const setAgent = (value, owner) => {
    const agent = clean(value.agent);
    const duplicate = agent.length > 0 && owner.length > 0 && agent.toLowerCase() === owner.toLowerCase();
    agentNode.text(agent);
    agentNode.hidden(!agent || duplicate);
  };
  const setMeta = (value, mode) => {
    const owner = clean(value.owner);
    ownerNode.text(owner ? L.owner + ": " + owner : "");
    ownerNode.hidden(!owner);
    const rawMode = clean(value.mode);
    const hasMode = rawMode.length > 0;
    modeNode.hidden(!hasMode);
    modeNode.text(hasMode ? (M[mode] || mode) : "");
    if (modeEl && modeEl.dataset && modeEl.dataset.mode !== mode) modeEl.dataset.mode = mode;
    foregroundNode.hidden(value.foreground !== true);
  };
  const setTarget = (value) => {
    const app = clean(value.app);
    const title = clean(value.title);
    const windowId = clean(value.windowId);
    const label = title || windowId;
    const icon = safeImage(value.icon);
    targetNode.hidden(!(app || label || icon));
    if (targetIcon) {
      if (icon) {
        if (targetIcon.src !== icon) targetIcon.src = icon;
        targetIconNode.hidden(false);
      } else {
        targetIconNode.hidden(true);
        if (typeof targetIcon.removeAttribute === "function") targetIcon.removeAttribute("src");
      }
    }
    targetAppNode.text(app);
    targetAppNode.hidden(!app);
    targetTitleNode.text(label);
    targetTitleNode.hidden(!label);
  };
  const listItem = (text) => {
    const li = document.createElement("li");
    li.textContent = text;
    return li;
  };
  const activityStep = (raw) => {
    const key = clean(raw);
    return key === "waiting-answer" ? L["waiting-answer"] : (S[key] || key);
  };
  const activityState = (raw) => {
    const key = clean(raw);
    return key === "operating" ? L["executing-tool"] : (L[key] || key);
  };
  const setActivities = (items) => {
    if (!activitiesEl || !activitiesSection) return;
    const list = Array.isArray(items)
      ? items.map((item) => joinParts([
          activityStep(item && typeof item.step === "string" ? item.step : ""),
          activityState(item && typeof item.state === "string" ? item.state : ""),
        ])).filter(Boolean).slice(-4)
      : [];
    activitiesSectionNode.hidden(list.length === 0);
    activitiesEl.replaceChildren();
    for (const text of list) activitiesEl.appendChild(listItem(text));
  };
  const setGrants = (items) => {
    if (!grantsEl || !grantsSection) return;
    const list = Array.isArray(items)
      ? items.map((grant) => {
          const app = grant && typeof grant.app === "string" ? clean(grant.app) : "";
          const access = grant && typeof grant.access === "string" ? clean(grant.access) : "";
          return joinParts([app, A[access] || access]);
        }).filter(Boolean)
      : [];
    grantsSectionNode.hidden(list.length === 0);
    grantsEl.replaceChildren();
    for (const text of list) grantsEl.appendChild(listItem(text));
  };
  const setReceipt = (receipt) => {
    if (!receipt || typeof receipt !== "object") {
      receiptNode.hidden(true);
      receiptNode.text("");
      return;
    }
    const parts = [L.receipt];
    const status = clean(receipt.status);
    if (status) parts.push(status);
    if (num(receipt.completed) && num(receipt.total)) parts.push(receipt.completed + "/" + receipt.total);
    if (receipt.uncertain) parts.push(L.uncertain);
    const resumeId = clean(receipt.resumeId);
    if (resumeId) parts.push(L.resumeId + ": " + resumeId);
    const text = parts.length > 1 ? parts.join(" · ") : "";
    receiptNode.text(text);
    receiptNode.hidden(!text);
  };
  const validBounds = (rect) => {
    if (!rect || typeof rect !== "object") return null;
    if (!num(rect.x) || !num(rect.y) || !num(rect.width) || !num(rect.height)) return null;
    const x = clamp(rect.x);
    const y = clamp(rect.y);
    const width = Math.min(clamp(rect.width), 1 - x);
    const height = Math.min(clamp(rect.height), 1 - y);
    return width > 0 && height > 0 ? { x, y, width, height } : null;
  };
  const validPoint = (point) => {
    if (!point || typeof point !== "object" || !num(point.x) || !num(point.y)) return null;
    return { x: clamp(point.x), y: clamp(point.y), kind: clean(point.kind) };
  };
  const setPreview = (image, bounds, point) => {
    if (!preview) return;
    const validImage = safeImage(image);
    const hasImage = Boolean(validImage);
    previewNode.hidden(!hasImage);
    const images = typeof preview.getElementsByTagName === "function" ? preview.getElementsByTagName("img") : [];
    let img = images.length ? images[0] : null;
    if (hasImage) {
      if (!img) {
        img = document.createElement("img");
        img.alt = L.preview;
        preview.insertBefore(img, preview.firstChild || null);
      }
      if (img.alt !== L.preview) img.alt = L.preview;
      if (img.src !== validImage) img.src = validImage;
    } else if (img && img.parentNode) {
      img.parentNode.removeChild(img);
    }
    const rect = hasImage ? validBounds(bounds) : null;
    boundsNode.hidden(!rect);
    if (rect) {
      boundsNode.style("left", pct(rect.x));
      boundsNode.style("top", pct(rect.y));
      boundsNode.style("width", pct(rect.width));
      boundsNode.style("height", pct(rect.height));
    }
    const p = hasImage ? validPoint(point) : null;
    pointerNode.hidden(!p);
    pointerKindNode.hidden(!(p && p.kind));
    if (p) {
      pointerNode.style("left", pct(p.x));
      pointerNode.style("top", pct(p.y));
      pointerKindNode.text(p.kind);
    } else pointerKindNode.text("");
  };
  const apply = (value) => {
    if (!value || typeof value !== "object") return;
    panel.hidden = false;
    const rawStep = clean(value.step);
    const rawState = clean(value.state) || "operating";
    const state = normalizeState(rawState, rawStep);
    currentState = state;
    currentMode = normalizeMode(clean(value.mode), state);
    currentStep = rawStep;
    const headline = headlineFor(state, currentMode, rawStep, L, H, S);
    stepNode.text(headline);
    stepNode.hidden(!headline);
    stateNode.text(stateLabelFor(state, rawStep, L));
    if (stateEl && stateEl.dataset && stateEl.dataset.state !== state) stateEl.dataset.state = state;
    setThread(value);
    setAgent(value, clean(value.owner));
    setMeta(value, currentMode);
    setTarget(value);
    setActivities(value.activities);
    setGrants(value.grants);
    setReceipt(value.receipt);
    setPreview(typeof value.image === "string" ? value.image : "", value.bounds, value.point);
    layout();
  };
  if (thread) thread.addEventListener("click", () => {
    const path = thread.dataset ? thread.dataset.path : "";
    if (path && typeof b.navigate === "function") settle(b.navigate(path));
  });
  if (collapse) collapse.addEventListener("click", () => {
    expanded = !expanded;
    layout();
    if (typeof b.collapse === "function") settle(b.collapse(!expanded));
  });
  if (typeof document.addEventListener === "function") document.addEventListener("keydown", (event) => {
    if (!expanded || panel.hidden || !event || event.key !== "Escape") return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    expanded = false;
    layout();
    if (typeof b.collapse === "function") settle(b.collapse(true));
  });
  if (thread && thread.dataset) thread.dataset.path = ${scriptJson(threadPath)};
  stateNode.text(${scriptJson(stateText)});
  stepNode.text(${scriptJson(headline)});
  stepNode.hidden(!${headline ? "true" : "false"});
  if (stateEl && stateEl.dataset && stateEl.dataset.state !== currentState)
    stateEl.dataset.state = currentState;
  layout();
  if (typeof b.onUpdate === "function") b.onUpdate(apply);
})();`;
  const css = `:root {
  color-scheme: light dark;
  --text: light-dark(#1f2328, #f0f2f5);
  --muted: light-dark(#666c75, #a5abb5);
  --surface: light-dark(rgba(255, 255, 255, .96), rgba(30, 31, 36, .96));
  --line: light-dark(rgba(15, 23, 42, .12), rgba(255, 255, 255, .13));
  --hover: light-dark(rgba(15, 23, 42, .065), rgba(255, 255, 255, .085));
  --pressed: light-dark(rgba(15, 23, 42, .11), rgba(255, 255, 255, .14));
  --focus: light-dark(#2563eb, #8ab4ff);
  --ok: light-dark(#1a7f37, #5fd08a);
  --warn: light-dark(#9a5b00, #e5b04c);
  --danger: light-dark(#b42318, #ff7b72);
  --info: light-dark(#2563eb, #8ab4ff);
  --preview: light-dark(#f3f4f6, #15161a);
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { height: 100%; margin: 0; overflow: hidden; }
body {
  padding: 4px 6px 8px;
  background: transparent;
  color: var(--text);
  font: 12px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif;
  -webkit-font-smoothing: antialiased;
}
main#panel {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-width: 0;
  overflow: hidden;
  border-radius: 18px;
  background: var(--surface);
  box-shadow: inset 0 0 0 1px var(--line), 0 2px 6px light-dark(rgba(15, 23, 42, .18), rgba(0, 0, 0, .5)), 0 1px 2px light-dark(rgba(15, 23, 42, .1), rgba(0, 0, 0, .35));
  backdrop-filter: blur(14px);
}
.bar {
  flex: none;
  height: 44px;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 6px 0 8px;
  -webkit-app-region: drag;
  user-select: none;
}
.lead {
  flex: none;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  color: var(--info);
  -webkit-app-region: drag;
}
.status-icon { width: 16px; height: 16px; display: block; }
#panel[data-state="executing-tool"] .lead { color: var(--ok); }
#panel[data-state="waiting-model"] .lead,
#panel[data-state="waiting-user"] .lead,
#panel[data-state="waiting-confirmation"] .lead { color: var(--warn); }
#panel[data-state="completed"] .lead { color: var(--ok); }
#panel[data-mode="paused"] .lead,
#panel[data-mode="user"] .lead { color: var(--warn); }
#panel[data-state="failed"] .lead,
#panel[data-state="stopped"] .lead,
#panel[data-mode="stopped"] .lead { color: var(--danger); }
.summary {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 1px;
  overflow: hidden;
}
.line, .sub {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
}
.line { font-size: 12px; }
#step {
  flex: 1 1 auto;
  min-width: 0;
  font-weight: 650;
  overflow: hidden;
  text-overflow: ellipsis;
}
#state {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}
.sub { font-size: 11px; color: var(--muted); }
.thread {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: 4px;
  -webkit-app-region: no-drag;
}
.thread:hover { color: var(--text); text-decoration: underline; text-underline-offset: 2px; }
.actions {
  flex: none;
  display: grid;
  grid-template-columns: repeat(3, 28px);
  gap: 2px;
  width: 88px;
  align-items: center;
  -webkit-app-region: no-drag;
}
.icon-button {
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 9px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  color: var(--muted);
  font: inherit;
  cursor: pointer;
  -webkit-app-region: no-drag;
  transition: background-color 120ms ease, color 120ms ease, transform 120ms ease;
}
.icon-button svg { width: 16px; height: 16px; display: block; }
.icon-button:hover { background: var(--hover); color: var(--text); }
.icon-button:active { background: var(--pressed); transform: scale(.96); }
.icon-button:focus-visible, button:focus-visible, .thread:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 1px;
}
.icon-button[data-action="stop"] { color: var(--danger); }
.icon-button[data-action="stop"]:hover {
  background: light-dark(rgba(180, 35, 24, .1), rgba(255, 123, 114, .14));
  color: var(--danger);
}
.icon-button[data-action="takeover"] { color: var(--text); }
.icon-button[data-action="resume"], .icon-button[data-action="continue"] { color: var(--ok); }
.icon-button[data-action="settings"] { color: var(--warn); }
.actions .icon-button[data-slot="first"] { grid-column: 1; }
.actions .icon-button[data-slot="second"] { grid-column: 2; }
.actions .icon-button[data-slot="third"] { grid-column: 3; }
#collapse { flex: none; color: var(--muted); }
#collapse svg { transition: transform 140ms ease; }
#collapse[aria-expanded="true"] svg { transform: rotate(180deg); }
#content {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.details {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 2px 10px 40px;
  min-width: 0;
}
.preview {
  position: relative;
  flex: none;
  display: inline-block;
  align-self: center;
  max-width: 100%;
  margin-top: 6px;
  border-radius: 10px;
  background: var(--preview);
  box-shadow: 0 0 0 1px var(--line);
}
.preview img {
  display: block;
  width: auto;
  height: auto;
  max-width: 100%;
  max-height: 184px;
  object-fit: contain;
  border-radius: 10px;
}
.bounds {
  position: absolute;
  border: 1.5px solid var(--info);
  background: light-dark(rgba(37, 99, 235, .14), rgba(138, 180, 255, .18));
  border-radius: 4px;
  pointer-events: none;
}
.pointer {
  position: absolute;
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: var(--danger);
  box-shadow: 0 0 0 2px light-dark(rgba(255, 255, 255, .9), rgba(15, 23, 42, .85));
  transform: translate(-50%, -50%);
  pointer-events: none;
}
.pointer-kind {
  position: absolute;
  left: 14px;
  top: -3px;
  white-space: nowrap;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--danger);
  text-shadow: 0 0 4px var(--surface);
}
.target { display: flex; align-items: flex-start; gap: 7px; min-width: 0; }
.target-icon {
  width: 20px;
  height: 20px;
  flex: none;
  border-radius: 5px;
  object-fit: contain;
}
.target-copy { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
#target-app { font-size: 10.5px; color: var(--muted); overflow-wrap: anywhere; }
#target-title { font-size: 12px; font-weight: 600; overflow-wrap: anywhere; }
.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  font-size: 10.5px;
  color: var(--muted);
  min-width: 0;
}
.facts span { min-width: 0; overflow-wrap: anywhere; }
#mode { font-weight: 600; }
.section, .receipt { border-top: 1px solid var(--line); padding-top: 6px; min-width: 0; }
.section-title { font-size: 10.5px; font-weight: 600; color: var(--muted); margin-bottom: 3px; }
.section ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.section li { font-size: 11px; overflow-wrap: anywhere; white-space: normal; }
.receipt { font-size: 11px; color: var(--muted); overflow-wrap: anywhere; }
.details-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
  -webkit-app-region: no-drag;
}
.details-actions .icon-button {
  background: var(--surface);
  box-shadow: 0 0 0 1px var(--line);
}
.details-actions .icon-button:hover { background: var(--hover); }
.compact-slot {
  position: absolute;
  top: 8px;
  right: 40px;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 4px;
  -webkit-app-region: no-drag;
}
.compact-slot .icon-button {
  background: transparent;
  box-shadow: none;
  backdrop-filter: none;
}
.compact-slot .icon-button:hover { background: var(--hover); }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; }
}`;
  return `<!doctype html><html lang="${zh ? "zh" : "en"}"><meta charset="utf-8"><meta name="color-scheme" content="light dark"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';"><title>${escapeHtml(labels.title)}</title><style>${css}</style><main id="panel" data-collapsed="${expanded ? "false" : "true"}" data-terminal="${terminal ? "true" : "false"}" data-state="${escapeHtml(state)}" data-mode="${escapeHtml(mode)}"><header class="bar"><span class="lead" aria-hidden="true">${statusIcon}</span>${summary}<div class="actions" id="actions">${primaryActions}</div><div class="compact-slot" id="compact-slot"${compactTerminalInitial ? "" : " hidden"}>${compactTerminalInitial ? footerActionsMarkup : ""}</div><button type="button" class="icon-button" id="collapse" aria-controls="content" aria-label="${expanded ? escapeHtml(labels.collapse) : escapeHtml(labels.expand)}" title="${expanded ? escapeHtml(labels.collapse) : escapeHtml(labels.expand)}" aria-expanded="${expanded ? "true" : "false"}">${collapseIcon}</button></header><div id="content"${expanded ? "" : " hidden"}><div class="details" id="details">${previewMarkup}${target}${factsMarkup}${activitiesMarkup}${grantsMarkup}${receiptMarkup}${compactTerminalInitial ? "" : footerActionsMarkup}</div></div></main><script>${script}</script></html>`;
}
