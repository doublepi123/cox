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

function visibleActions(state: OverlayVisualState, mode: OverlayMode): readonly OverlayAction[] {
  if (state === "stopped" || mode === "stopped") return ["resume", "revoke", "dismiss"];
  if (state === "failed") return ["settings", "stop", "revoke", "dismiss"];
  if (state === "completed") return ["stop", "revoke", "dismiss"];
  if (mode === "user") return ["continue", "stop", "revoke"];
  if (mode === "paused" || state === "waiting-user")
    return ["continue", "takeover", "stop", "revoke"];
  return ["pause", "takeover", "stop", "revoke"];
}

export function createComputerOverlayPage(locale: string, value: ComputerOverlayState) {
  const zh = /^zh(?:[-_]|$)/i.test(locale);
  const state: OverlayVisualState =
    value.state === "operating"
      ? value.step === "waiting-user"
        ? "waiting-user"
        : "executing-tool"
      : value.state;
  const mode: OverlayMode = value.mode ?? (state === "stopped" ? "stopped" : "active");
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
  const stateLabel = (current: OverlayVisualState, step: string) =>
    current === "waiting-user"
      ? step === "waiting-answer"
        ? labels["waiting-answer"]
        : labels["waiting-user"]
      : labels[current];
  const progress = /^(fillForm|workflow):(\d+)\/(\d+)$/.exec(value.step);
  const step =
    state === "waiting-user"
      ? ""
      : progress
        ? `${steps[progress[1]!] ?? progress[1]} · ${progress[2]}/${progress[3]}`
        : (steps[value.step] ?? value.step);
  const actions = visibleActions(state, mode);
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
  const actionButtons = actionNames
    .map(
      (action) =>
        `<button id="act-${action}" data-action="${action}"${actions.includes(action) ? "" : " hidden"}>${actionLabels[action]}</button>`,
    )
    .join("");
  const targetApp = value.app ?? "";
  const targetWindow = value.windowId ?? "";
  const targetTitle = value.title || targetWindow;
  const targetIcon = value.icon ?? "";
  const targetVisible = Boolean(targetApp || targetTitle || targetIcon);
  const owner = value.owner ?? "";
  const modeVisible = value.mode !== undefined;
  const bounds = normalizeBounds(value.bounds);
  const point = normalizePoint(value.point);
  const hasImage = Boolean(value.image);
  const image = hasImage
    ? `<img alt="${labels.preview}" src="${escapeHtml(value.image ?? "")}">`
    : "";
  const boundsAttr =
    hasImage && bounds
      ? ` style="left:${pct(bounds.x)};top:${pct(bounds.y)};width:${pct(bounds.width)};height:${pct(bounds.height)}"`
      : " hidden";
  const pointerAttr =
    hasImage && point ? ` style="left:${pct(point.x)};top:${pct(point.y)}"` : " hidden";
  const pointerKind = point?.kind ?? "";
  const activityText = (item: { step: string; state: string }) =>
    `${steps[item.step] ?? item.step} · ${labels[item.state as OverlayVisualState] ?? item.state}`;
  const activities = (value.activities ?? []).slice(-4);
  const activityItems = activities
    .map((item) => `<li>${escapeHtml(activityText(item))}</li>`)
    .join("");
  const grants = value.grants ?? [];
  const grantItems = grants
    .map(
      (grant) =>
        `<li>${escapeHtml(`${grant.app} · ${accessLabels[grant.access] ?? grant.access}`)}</li>`,
    )
    .join("");
  const receipt = value.receipt;
  const receiptParts: string[] = [];
  if (receipt) {
    receiptParts.push(labels.receipt);
    if (receipt.status) receiptParts.push(receipt.status);
    if (typeof receipt.completed === "number" && typeof receipt.total === "number")
      receiptParts.push(`${receipt.completed}/${receipt.total}`);
    if (receipt.uncertain) receiptParts.push(labels.uncertain);
    if (receipt.resumeId) receiptParts.push(`${labels.resumeId}: ${receipt.resumeId}`);
  }
  const receiptText = receiptParts.join(" · ");
  const script = `(() => {
  const b = window.coxComputerOverlay;
  if (!b) return;
  const L = ${scriptJson(labels)};
  const S = ${scriptJson(steps)};
  const M = ${scriptJson(modeLabels)};
  const A = ${scriptJson(accessLabels)};
  const get = (id) => document.getElementById(id);
  const panel = get("panel");
  if (!panel) return;
  const content = get("content");
  const collapse = get("collapse");
  const dismiss = get("dismiss");
  const thread = get("thread");
  const agent = get("agent");
  const stepEl = get("step");
  const stateEl = get("state");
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
  const actionNames = ${scriptJson(actionNames)};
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
  if (dismiss) dismiss.addEventListener("click", () => {
    panel.hidden = true;
    send("dismiss");
  });
  if (collapse && content) collapse.addEventListener("click", () => {
    const hidden = content.hidden = !content.hidden;
    collapse.textContent = hidden ? "+" : "−";
    collapse.setAttribute("aria-label", hidden ? L.expand : L.collapse);
    collapse.setAttribute("aria-expanded", hidden ? "false" : "true");
    if (typeof b.collapse === "function") settle(b.collapse(hidden));
  });
  if (thread) thread.addEventListener("click", () => {
    const path = thread.dataset ? thread.dataset.path : "";
    if (path && typeof b.navigate === "function") settle(b.navigate(path));
  });
  const clamp = (n) => Math.min(1, Math.max(0, n));
  const num = (n) => typeof n === "number" && Number.isFinite(n);
  const pct = (n) => (clamp(n) * 100).toFixed(2) + "%";
  const normalizeState = (state, step) => state === "operating" ? (step === "waiting-user" ? "waiting-user" : "executing-tool") : state;
  const stateLabel = (state, step) => state === "waiting-user" ? (step === "waiting-answer" ? L["waiting-answer"] : L["waiting-user"]) : (L[state] || state);
  const formatStep = (step, state) => {
    if (state === "waiting-user") return "";
    const match = /^(fillForm|workflow):(\\d+)\\/(\\d+)$/.exec(step);
    if (match) return (S[match[1]] || match[1]) + " · " + match[2] + "/" + match[3];
    return S[step] || step;
  };
  const visibleActions = (state, mode) => {
    if (state === "stopped" || mode === "stopped") return ["resume", "revoke", "dismiss"];
    if (state === "failed") return ["settings", "stop", "revoke", "dismiss"];
    if (state === "completed") return ["stop", "revoke", "dismiss"];
    if (mode === "user") return ["continue", "stop", "revoke"];
    if (mode === "paused" || state === "waiting-user") return ["continue", "takeover", "stop", "revoke"];
    return ["pause", "takeover", "stop", "revoke"];
  };
  const safeImage = (value) => typeof value === "string" && /^data:image\\/(?!svg)/i.test(value);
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
    return { x: clamp(point.x), y: clamp(point.y), kind: typeof point.kind === "string" ? point.kind : "" };
  };
  const setMeta = (value, mode) => {
    const owner = typeof value.owner === "string" ? value.owner : "";
    if (ownerEl) {
      ownerEl.textContent = owner ? L.owner + ": " + owner : "";
      ownerEl.hidden = !owner;
    }
    if (modeEl) {
      const hasMode = typeof value.mode === "string" && value.mode.length > 0;
      modeEl.hidden = !hasMode;
      if (hasMode) {
        modeEl.textContent = M[mode] || mode;
        modeEl.dataset.mode = mode;
      }
    }
    if (foregroundEl) foregroundEl.hidden = value.foreground !== true;
  };
  const setTarget = (value) => {
    if (!targetEl) return;
    const app = typeof value.app === "string" ? value.app : "";
    const title = typeof value.title === "string" ? value.title : "";
    const windowId = typeof value.windowId === "string" ? value.windowId : "";
    const icon = safeImage(value.icon) ? value.icon : "";
    const label = title || windowId;
    targetEl.hidden = !(app || label || icon);
    if (targetIcon) {
      if (icon) {
        targetIcon.src = icon;
        targetIcon.hidden = false;
      } else {
        targetIcon.hidden = true;
        targetIcon.removeAttribute("src");
      }
    }
    if (targetApp) {
      targetApp.textContent = app;
      targetApp.hidden = !app;
    }
    if (targetTitle) {
      targetTitle.textContent = label;
      targetTitle.hidden = !label;
    }
  };
  const listItem = (text) => {
    const li = document.createElement("li");
    li.textContent = text;
    return li;
  };
  const setActivities = (items) => {
    if (!activitiesEl || !activitiesSection) return;
    const list = Array.isArray(items) ? items.slice(-4) : [];
    activitiesSection.hidden = list.length === 0;
    activitiesEl.replaceChildren();
    for (const item of list) {
      const step = item && typeof item.step === "string" ? item.step : "";
      const state = item && typeof item.state === "string" ? item.state : "";
      activitiesEl.appendChild(listItem((S[step] || step) + " · " + (L[state] || state)));
    }
  };
  const setGrants = (items) => {
    if (!grantsEl || !grantsSection) return;
    const list = Array.isArray(items) ? items : [];
    grantsSection.hidden = list.length === 0;
    grantsEl.replaceChildren();
    for (const grant of list) {
      const app = grant && typeof grant.app === "string" ? grant.app : "";
      const access = grant && typeof grant.access === "string" ? grant.access : "";
      grantsEl.appendChild(listItem(app + " · " + (A[access] || access)));
    }
  };
  const setReceipt = (receipt) => {
    if (!receiptEl) return;
    if (!receipt || typeof receipt !== "object") {
      receiptEl.hidden = true;
      receiptEl.textContent = "";
      return;
    }
    const parts = [L.receipt];
    if (typeof receipt.status === "string" && receipt.status) parts.push(receipt.status);
    if (num(receipt.completed) && num(receipt.total)) parts.push(receipt.completed + "/" + receipt.total);
    if (receipt.uncertain) parts.push(L.uncertain);
    if (typeof receipt.resumeId === "string" && receipt.resumeId) parts.push(L.resumeId + ": " + receipt.resumeId);
    receiptEl.textContent = parts.join(" · ");
    receiptEl.hidden = false;
  };
  const setPreview = (image, bounds, point) => {
    if (!preview) return;
    const hasImage = safeImage(image);
    preview.hidden = !hasImage;
    const images = typeof preview.getElementsByTagName === "function" ? preview.getElementsByTagName("img") : [];
    let img = images.length ? images[0] : null;
    if (hasImage) {
      if (!img) {
        img = document.createElement("img");
        img.alt = L.preview;
        preview.insertBefore(img, preview.firstChild || null);
      }
      img.alt = L.preview;
      img.src = image;
    } else if (img && img.parentNode) {
      img.parentNode.removeChild(img);
    }
    if (boundsEl) {
      const rect = hasImage ? validBounds(bounds) : null;
      if (rect) {
        boundsEl.hidden = false;
        boundsEl.style.left = pct(rect.x);
        boundsEl.style.top = pct(rect.y);
        boundsEl.style.width = pct(rect.width);
        boundsEl.style.height = pct(rect.height);
      } else boundsEl.hidden = true;
    }
    if (pointerEl) {
      const p = hasImage ? validPoint(point) : null;
      if (p) {
        pointerEl.hidden = false;
        pointerEl.style.left = pct(p.x);
        pointerEl.style.top = pct(p.y);
        if (pointerKindEl) {
          pointerKindEl.textContent = p.kind;
          pointerKindEl.hidden = !p.kind;
        }
      } else pointerEl.hidden = true;
    }
  };
  const apply = (value) => {
    if (!value || typeof value !== "object") return;
    panel.hidden = false;
    const step = typeof value.step === "string" ? value.step : "";
    const state = normalizeState(typeof value.state === "string" ? value.state : "", step);
    const mode = typeof value.mode === "string" && value.mode ? value.mode : state === "stopped" ? "stopped" : "active";
    if (thread) {
      if (typeof value.threadTitle === "string") thread.textContent = value.threadTitle;
      if (thread.dataset && typeof value.environmentId === "string" && typeof value.threadId === "string")
        thread.dataset.path = "/" + value.environmentId + "/" + value.threadId;
    }
    if (agent && typeof value.agent === "string") agent.textContent = value.agent;
    if (stepEl) stepEl.textContent = formatStep(step, state);
    if (stateEl) {
      stateEl.dataset.state = state;
      stateEl.textContent = stateLabel(state, step);
    }
    setMeta(value, mode);
    setTarget(value);
    setActivities(value.activities);
    setGrants(value.grants);
    setReceipt(value.receipt);
    setPreview(typeof value.image === "string" ? value.image : "", value.bounds, value.point);
    const visible = visibleActions(state, mode);
    for (const name of actionNames) {
      const button = actions[name];
      if (button) button.hidden = visible.indexOf(name) < 0;
    }
  };
  if (typeof b.onUpdate === "function") b.onUpdate(apply);
})();`;
  const target = `<div class="target" id="target"${targetVisible ? "" : " hidden"}><span class="target-label">${labels.target}</span><img class="icon" id="target-icon" alt=""${targetIcon ? ` src="${escapeHtml(targetIcon)}"` : " hidden"}>${targetApp ? `<span id="target-app">${escapeHtml(targetApp)}</span>` : `<span id="target-app" hidden></span>`}${targetTitle ? `<span id="target-title">${escapeHtml(targetTitle)}</span>` : `<span id="target-title" hidden></span>`}</div>`;
  const previewMarkup = `<div class="preview" id="preview"${hasImage ? "" : " hidden"}>${image}<div class="bounds" id="bounds"${boundsAttr}></div><div class="pointer" id="pointer"${pointerAttr}><span class="pointer-kind" id="pointer-kind"${pointerKind ? "" : " hidden"}>${escapeHtml(pointerKind)}</span></div></div>`;
  const activitiesMarkup = `<div class="section" id="activities-section"${activities.length ? "" : " hidden"}><div class="section-title">${labels.activity}</div><ul id="activities">${activityItems}</ul></div>`;
  const grantsMarkup = `<div class="section" id="grants-section"${grants.length ? "" : " hidden"}><div class="section-title">${labels.grants}</div><ul id="grants">${grantItems}</ul></div>`;
  const receiptMarkup = `<div class="receipt" id="receipt"${receipt ? "" : " hidden"}>${escapeHtml(receiptText)}</div>`;
  const ownerMarkup = owner ? `${labels.owner}: ${escapeHtml(owner)}` : "";
  return `<!doctype html><html lang="${zh ? "zh" : "en"}"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline';"><title>${labels.title}</title><style>[hidden]{display:none!important}html,body{height:100%;overflow:hidden}body{margin:0;background:transparent;color:light-dark(#202124,#f3f3f4);font:13px/1.4 system-ui}*{box-sizing:border-box}main{display:flex;flex-direction:column;height:100%;border:1px solid light-dark(#d4d4d8,#39393e);border-radius:8px;background:light-dark(#fff,#202024);overflow:hidden;box-shadow:0 4px 20px #0004}.bar{flex:none;height:34px;display:flex;align-items:center;justify-content:space-between;padding:0 10px;-webkit-app-region:drag}.bar strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.bar button{-webkit-app-region:no-drag}button{border:0;background:transparent;color:inherit;cursor:pointer;font:inherit;padding:5px}#content{min-height:0;overflow:auto}.copy{padding:3px 12px 10px}.title{font-weight:650;cursor:pointer;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.meta,.step{color:light-dark(#65656d,#b7b7bf);overflow-wrap:anywhere}.target{display:flex;align-items:center;gap:6px;color:light-dark(#65656d,#b7b7bf);overflow-wrap:anywhere;font-size:12px}.target .icon{width:16px;height:16px;border-radius:3px;flex:none;object-fit:contain}.target-label{font-weight:600}.state{font-weight:600}.state[data-state=executing-tool]{color:#15803d}.state[data-state=waiting-model],.state[data-state=waiting-user],.state[data-state=waiting-confirmation]{color:#a16207}.state[data-state=failed]{color:#dc2626}.state[data-state=stopped]{color:#b91c1c}.state[data-state=completed]{color:#2563eb}.row{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-top:4px}.actions{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}.actions button{border:1px solid light-dark(#d4d4d8,#4a4a50);border-radius:5px;padding:3px 8px}.actions button[data-action=resume],.actions button[data-action=continue],.actions button[data-action=settings]{background:#15803d;border-color:#15803d;color:#fff}.actions button[data-action=stop],.actions button[data-action=revoke]{color:#b91c1c;border-color:light-dark(#fca5a5,#7f1d1d)}.preview{position:relative;flex:none;border-top:1px solid light-dark(#e4e4e7,#39393e);background:light-dark(#f4f4f5,#111113)}.preview img{display:block;width:100%;height:150px;object-fit:contain}.bounds{position:absolute;border:2px solid #2563eb;background:#2563eb26;border-radius:3px;pointer-events:none}.pointer{position:absolute;width:12px;height:12px;border-radius:50%;background:#dc2626;box-shadow:0 0 0 2px #fff8;transform:translate(-50%,-50%);pointer-events:none}.pointer-kind{position:absolute;left:14px;top:-2px;white-space:nowrap;font-size:11px;font-weight:600;color:#dc2626;text-shadow:0 0 3px #fff}.section{padding:4px 12px;border-top:1px solid light-dark(#e4e4e7,#39393e);font-size:11px}.section-title{font-weight:600;color:light-dark(#65656d,#b7b7bf)}.section ul{list-style:none;margin:2px 0 0;padding:0;display:flex;flex-direction:column;gap:1px}.section li{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.receipt{padding:4px 12px;border-top:1px solid light-dark(#e4e4e7,#39393e);font-size:11px;color:light-dark(#65656d,#b7b7bf);overflow-wrap:anywhere}.mode{font-weight:600}.badge{font-weight:600;color:#a16207}</style><main id="panel"><div class="bar"><strong>${labels.title}</strong><span><button id="collapse" aria-label="${labels.collapse}" aria-expanded="true">−</button><button id="dismiss" aria-label="${labels.dismiss}">×</button></span></div><div id="content"><div class="copy"><a class="title" id="thread" data-path="/${escapeHtml(value.environmentId)}/${escapeHtml(value.threadId)}">${escapeHtml(value.threadTitle)}</a><div class="meta" id="agent">${escapeHtml(value.agent)}</div>${target}<div class="meta" id="ownership"><span id="owner"${owner ? "" : " hidden"}>${ownerMarkup}</span><span class="mode" id="mode" data-mode="${escapeHtml(mode)}"${modeVisible ? "" : " hidden"}>${modeLabels[mode]}</span><span class="badge" id="foreground"${value.foreground ? "" : " hidden"}>${labels.foreground}</span></div><div class="step" id="step">${escapeHtml(step)}</div><div class="row"><div class="state" id="state" role="status" data-state="${state}">${stateLabel(state, value.step)}</div><div class="actions" id="actions">${actionButtons}</div></div></div>${activitiesMarkup}${grantsMarkup}${receiptMarkup}${previewMarkup}</div></main><script>${script}</script></html>`;
}
