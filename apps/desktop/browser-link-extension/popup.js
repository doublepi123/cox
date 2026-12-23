const get = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const approvalWindow = location.hash === "#approval";
const allowedFiles = ".pdf,.png,.jpeg,.jpg,.webp,.gif,.txt,.csv";
const allowedExtensions = new Set(["pdf", "png", "jpeg", "jpg", "webp", "gif", "txt", "csv"]);
const maximumFileBytes = 4 * 1024 * 1024;

const messages = {
  en: {
    title: "Cox Linked Browser",
    heading: "Cox Linked Browser",
    languageButton: "中文",
    languageLabel: "Switch language to Chinese",
    notPaired: "Not paired",
    pairedNoTab: "Paired; no tab shared",
    shared: "Shared: {origin}",
    temporaryFailure: "Cannot reach Cox right now. Retrying…",
    extensionUnavailable: "Cannot reach the Cox extension. Retrying…",
    endpoint: "Cox endpoint",
    code: "One-time code",
    pair: "Pair with Cox",
    sharing:
      "Share only the selected Chrome tab with the Cox thread. Navigation or closing this tab ends sharing.",
    share: "Share this tab",
    unshare: "Stop sharing",
    reset: "Forget Cox",
    openApproval: "Review Chrome request",
    fileLabel: "Choose one file (4 MB max)",
    sendFile: "Send selected file",
    acceptClick: "Allow click",
    decline: "Decline",
    sendFilePrompt: "Send a file to {origin} in the field labelled “{name}” by the webpage.",
    clickPrompt:
      "Allow Cox to click the control labelled “{name}” by the webpage on {origin}? This may submit a form or make a change.",
    clickDestinationLink: " It would open {destination}.",
    clickDestinationForm: " It would submit the form to {destination}.",
    clickDestination: " Destination: {destination}.",
    invalidFile: "Choose one supported file of at most 4 MB.",
    readFileFailed: "Unable to read the selected file.",
    unavailable: "Chrome link is not available.",
  },
  zh: {
    title: "Cox 关联浏览器",
    heading: "Cox 关联浏览器",
    languageButton: "English",
    languageLabel: "切换到英文",
    notPaired: "未配对",
    pairedNoTab: "已配对；未共享标签页",
    shared: "已共享：{origin}",
    temporaryFailure: "暂时无法连接 Cox，正在重试…",
    extensionUnavailable: "暂时无法连接 Cox 扩展，正在重试…",
    endpoint: "Cox 端点",
    code: "一次性代码",
    pair: "与 Cox 配对",
    sharing: "仅与 Cox 线程共享所选 Chrome 标签页。导航或关闭此标签页会结束共享。",
    share: "共享此标签页",
    unshare: "停止共享",
    reset: "忘记 Cox",
    openApproval: "查看 Chrome 请求",
    fileLabel: "选择一个文件（最大 4 MB）",
    sendFile: "发送所选文件",
    acceptClick: "允许点击",
    decline: "拒绝",
    sendFilePrompt: "向网页中标签为“{name}”的字段发送文件到 {origin}。",
    clickPrompt: "允许 Cox 点击 {origin} 上网页中标为“{name}”的控件？这可能会提交表单或做出更改。",
    clickDestinationLink: "将打开 {destination}。",
    clickDestinationForm: "将提交表单到 {destination}。",
    clickDestination: "目标地址：{destination}。",
    invalidFile: "请选择一个不超过 4 MB 的受支持文件。",
    readFileFailed: "无法读取所选文件。",
    unavailable: "Chrome 链接不可用。",
  },
};

const zhErrors = new Map([
  ["Choose one supported file of at most 4 MB.", "请选择一个不超过 4 MB 的受支持文件。"],
  ["Unable to read the selected file.", "无法读取所选文件。"],
  ["Chrome link is not available.", "Chrome 链接不可用。"],
  ["First pair this browser with Cox.", "请先将此浏览器与 Cox 配对。"],
  [
    "Select a loaded ordinary Chrome tab to share.",
    "请选择一个已加载的普通 Chrome 标签页进行共享。",
  ],
  ["Only HTTPS tabs can be shared.", "只能共享 HTTPS 标签页。"],
  ["This address cannot be shared.", "无法共享此地址。"],
  ["The tab navigated during sharing. Try again.", "共享期间标签页发生导航，请重试。"],
  ["The shared page changed. Share it again.", "共享的页面已更改，请重新共享。"],
  ["This tab is no longer shared.", "此标签页已不再共享。"],
  ["The request is no longer active.", "此请求已不再有效。"],
  ["No Chrome request is waiting.", "没有等待处理的 Chrome 请求。"],
  ["The approval request expired.", "批准请求已过期。"],
  ["The user declined this Chrome operation.", "用户拒绝了此 Chrome 操作。"],
  ["Enter the endpoint and code displayed by Cox.", "请输入 Cox 显示的端点和代码。"],
  ["Pairing code is invalid, used or expired.", "配对码无效、已使用或已过期。"],
  ["Browser link was revoked.", "浏览器链接已被撤销。"],
  ["Browser link revoked.", "浏览器链接已撤销。"],
  ["Browser link expired.", "浏览器链接已过期。"],
  ["This Chrome tab is no longer shared.", "此 Chrome 标签页已不再共享。"],
  ["This link leaves the approved document scope.", "此链接超出了已批准的文档范围。"],
  ["This form leaves the approved document scope.", "此表单超出了已批准的文档范围。"],
  ["The click target changed after approval was requested.", "请求批准后点击目标已更改。"],
  ["The file target changed since you opened the chooser.", "打开选择器后文件目标已更改。"],
  ["The approval does not match this Chrome operation.", "批准内容与此 Chrome 操作不匹配。"],
  [
    "Unlabelled controls cannot be approved for linked-browser click.",
    "未标记的控件无法获准进行关联浏览器点击。",
  ],
  ["Unlabelled file inputs cannot receive files.", "未标记的文件输入框无法接收文件。"],
  ["This element does not support linked browser click.", "此元素不支持关联浏览器点击。"],
  [
    "Select a supported document or image of at most 4 MB.",
    "请选择一个不超过 4 MB 的受支持文档或图片。",
  ],
  ["The Cox browser link is not available.", "Cox 浏览器链接不可用。"],
  ["Cox is temporarily unavailable.", "Cox 暂时不可用。"],
  ["Cox did not answer in time.", "Cox 未及时响应。"],
  ["Cox sent an unreadable response.", "Cox 返回了无法读取的响应。"],
  ["The Chrome operation failed.", "Chrome 操作失败。"],
  ["Unsupported browser link operation.", "不支持的浏览器链接操作。"],
  ["Only visible, ordinary text fields may be filled.", "只能填写可见的普通文本字段。"],
  ["The selected element is not an ordinary file input.", "所选元素不是普通文件输入框。"],
  ["The file type does not match this input.", "文件类型与该输入框不匹配。"],
  [
    "Inspect the shared page again for current element references.",
    "请重新检查共享页面以获取当前元素引用。",
  ],
  [
    "The referenced element changed. Inspect the shared page again.",
    "引用的元素已更改，请重新检查共享页面。",
  ],
  ["Unknown browser link request.", "未知的浏览器链接请求。"],
  ["Stale Chrome operation.", "过期的 Chrome 操作。"],
  ["This Chrome tab was unshared or navigated.", "此 Chrome 标签页已停止共享或发生导航。"],
  ["The shared Chrome tab expired or disconnected.", "共享的 Chrome 标签页已过期或断开连接。"],
  ["Browser operation was cancelled.", "浏览器操作已取消。"],
  ["Browser operation timed out. Share the tab again.", "浏览器操作超时，请重新共享标签页。"],
  [
    "No Chrome tab shared with this thread. Open Linked Chrome in the thread.",
    "此线程没有共享的 Chrome 标签页。请在线程中打开关联浏览器。",
  ],
  ["Another linked browser operation is still running.", "另一个关联浏览器操作仍在运行。"],
  ["A different Chrome tab was shared.", "已共享另一个 Chrome 标签页。"],
  ["Invalid browser link origin.", "无效的浏览器链接来源。"],
  ["Invalid browser link method.", "无效的浏览器链接方法。"],
  ["Invalid browser link request.", "无效的浏览器链接请求。"],
  ["Browser link request is too large.", "浏览器链接请求过大。"],
  ["Invalid tab share.", "无效的标签页共享。"],
  ["Unknown browser link route.", "未知的浏览器链接路由。"],
]);

function preferredLanguage() {
  const requested = query.get("lang");
  if (requested) return /^zh(?:[-_]|$)/i.test(requested) ? "zh" : "en";
  const locales =
    navigator.languages && navigator.languages.length
      ? navigator.languages
      : [navigator.language ?? "en"];
  return locales.some((locale) => /^zh(?:[-_]|$)/i.test(locale)) ? "zh" : "en";
}

let language = preferredLanguage();
let request = null;
let lastResult = { paired: false, origin: null, request: null, temporaryFailure: false };
let errorMessage = "";
let warningKey = "";
const actionQueue = [];
const pendingActions = new Set();
let actionRunning = false;
let actionEpoch = 0;
let statusInFlight = false;

function t(key, values = {}) {
  const template = messages[language]?.[key] ?? messages.en[key] ?? messages.en.unavailable ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name) =>
    Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : "",
  );
}

function localizeError(message) {
  if (!message) return "";
  if (language === "zh") return zhErrors.get(message) ?? message;
  return message;
}

function setWarning(key) {
  warningKey = key;
  const text = key ? t(key) : "";
  get("warning").textContent = text;
  get("warning").hidden = !text;
}

function showError(message) {
  errorMessage = message ?? "";
  get("error").textContent = localizeError(errorMessage);
}

function reportActionError(error) {
  showError(error?.message ?? "Chrome link is not available.");
  if (error?.connection) setWarning("extensionUnavailable");
  else if (error?.temporary) setWarning("temporaryFailure");
}

function isAvailable(id) {
  const element = get(id);
  return Boolean(element && !element.closest("[hidden]"));
}

function renderStatus() {
  const { paired, origin } = lastResult;
  get("status").textContent = origin
    ? t("shared", { origin })
    : paired
      ? t("pairedNoTab")
      : t("notPaired");
}

function promptFor(current, origin) {
  const name = "“" + current.name + "”";
  if (current.operation === "upload") return t("sendFilePrompt", { origin: origin ?? "", name });
  const base = t("clickPrompt", { origin: origin ?? "", name });
  if (!current.destination) return base;
  const key =
    current.destinationKind === "link"
      ? "clickDestinationLink"
      : current.destinationKind === "form"
        ? "clickDestinationForm"
        : "clickDestination";
  return base + t(key, { destination: current.destination });
}

function renderPrompt() {
  const show = approvalWindow && Boolean(request);
  get("target").hidden = !show;
  get("target").textContent = show ? promptFor(request, lastResult.origin) : "";
}

function render(result) {
  const origin = typeof result.origin === "string" ? result.origin : null;
  const paired = Boolean(result.paired);
  const nextRequest = result.request ?? null;
  lastResult = {
    paired,
    origin,
    request: nextRequest,
    temporaryFailure: Boolean(result.temporaryFailure),
  };
  renderStatus();
  get("pair").hidden = approvalWindow || paired;
  get("sharing").hidden = approvalWindow || !paired;
  get("unshare").hidden = !origin;
  get("openApproval").hidden = approvalWindow || !nextRequest;
  get("upload").hidden = !approvalWindow || nextRequest?.operation !== "upload";
  get("acceptClick").hidden = !approvalWindow || nextRequest?.operation !== "click";
  get("decline").hidden = !approvalWindow || !nextRequest;
  if (request && request.id !== nextRequest?.id) get("file").value = "";
  request = nextRequest;
  renderPrompt();
  setWarning(lastResult.temporaryFailure ? "temporaryFailure" : "");
}

function applyLanguage() {
  document.documentElement.lang = language === "zh" ? "zh-CN" : "en";
  document.title = t("title");
  get("heading").textContent = t("heading");
  get("language").textContent = t("languageButton");
  get("language").setAttribute("aria-label", t("languageLabel"));
  get("endpointLabel").textContent = t("endpoint");
  get("codeLabel").textContent = t("code");
  get("pairButton").textContent = t("pair");
  get("sharingText").textContent = t("sharing");
  get("share").textContent = t("share");
  get("unshare").textContent = t("unshare");
  get("reset").textContent = t("reset");
  get("openApproval").textContent = t("openApproval");
  get("fileLabel").textContent = t("fileLabel");
  get("sendFile").textContent = t("sendFile");
  get("acceptClick").textContent = t("acceptClick");
  get("decline").textContent = t("decline");
  renderStatus();
  renderPrompt();
  setWarning(warningKey);
  showError(errorMessage);
}

async function sendMessage(message) {
  let result;
  try {
    result = await chrome.runtime.sendMessage(message);
  } catch {
    const error = new Error("Chrome link is not available.");
    error.connection = true;
    throw error;
  }
  if (!result) {
    const error = new Error("Chrome link is not available.");
    error.connection = true;
    throw error;
  }
  if (result.error) {
    const error = new Error(
      typeof result.error === "string" ? result.error : "Chrome link is not available.",
    );
    if (result.temporaryFailure) error.temporary = true;
    throw error;
  }
  return result;
}

function actionKey(kind, data = {}) {
  if (kind === "acceptClick" || kind === "decline" || kind === "selection")
    return kind + ":" + data.id;
  return kind;
}

function enqueueAction(key, run) {
  if (key && pendingActions.has(key)) return false;
  if (key) pendingActions.add(key);
  actionEpoch += 1;
  actionQueue.push({ key, run });
  void drainActions();
  return true;
}

async function drainActions() {
  if (actionRunning) return;
  actionRunning = true;
  try {
    while (actionQueue.length) {
      const item = actionQueue.shift();
      try {
        await item.run();
      } catch (error) {
        reportActionError(error);
      } finally {
        if (item.key) pendingActions.delete(item.key);
      }
    }
  } finally {
    actionRunning = false;
  }
}

async function runAction(kind, data = {}) {
  showError("");
  try {
    const result = await sendMessage({ kind, ...data });
    render(result);
    return true;
  } catch (error) {
    reportActionError(error);
    return false;
  }
}

function queueAction(kind, data = {}) {
  return enqueueAction(actionKey(kind, data), async () => {
    if (!isAvailable(kind)) return;
    await runAction(kind, data);
  });
}

async function pollStatus() {
  if (statusInFlight || actionRunning || actionQueue.length) return;
  statusInFlight = true;
  const epoch = actionEpoch;
  try {
    const result = await sendMessage({ kind: "status" });
    if (epoch !== actionEpoch || actionRunning || actionQueue.length) return;
    render(result);
  } catch (error) {
    if (epoch !== actionEpoch || actionRunning || actionQueue.length) return;
    setWarning(error?.temporary ? "temporaryFailure" : "extensionUnavailable");
  } finally {
    statusInFlight = false;
  }
}

function readSelectedFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Unable to read the selected file."));
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const comma = result.indexOf(",");
      if (comma < 0) {
        reject(new Error("Unable to read the selected file."));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

get("language").addEventListener("click", (event) => {
  if (!event.isTrusted) return;
  language = language === "zh" ? "en" : "zh";
  applyLanguage();
});

get("pair").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!event.isTrusted || !isAvailable("pair")) return;
  const endpoint = get("endpoint").value.trim();
  const code = get("code").value.trim();
  get("code").value = "";
  queueAction("pair", { endpoint, code });
});

for (const id of ["share", "unshare", "reset", "openApproval"]) {
  get(id).addEventListener("click", (event) => {
    if (!event.isTrusted || !isAvailable(id)) return;
    if (id === "openApproval") queueAction(id, { lang: language });
    else queueAction(id);
  });
}

for (const id of ["acceptClick", "decline"]) {
  get(id).addEventListener("click", (event) => {
    if (!event.isTrusted || !request || !isAvailable(id)) return;
    const requestId = request.id;
    enqueueAction(id + ":" + requestId, async () => {
      if (!request || request.id !== requestId || !isAvailable(id)) return;
      await runAction(id, { id: requestId });
    });
  });
}

get("upload").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!event.isTrusted || !request || !isAvailable("upload")) return;
  const selected = get("file").files[0];
  const extension = selected?.name.includes(".")
    ? selected.name.split(".").pop().toLowerCase()
    : "";
  if (!selected || selected.size > maximumFileBytes || !allowedExtensions.has(extension)) {
    showError("Choose one supported file of at most 4 MB.");
    return;
  }
  const requestId = request.id;
  enqueueAction("selection:" + requestId, async () => {
    if (!request || request.id !== requestId || !isAvailable("upload")) return;
    showError("");
    try {
      const data = await readSelectedFile(selected);
      if (!request || request.id !== requestId) return;
      const result = await sendMessage({
        kind: "selection",
        id: requestId,
        file: { name: selected.name, type: selected.type, data },
      });
      render(result);
      if (request?.id !== requestId) get("file").value = "";
    } catch (error) {
      reportActionError(error);
    }
  });
});

get("file").accept = allowedFiles;
if (approvalWindow) get("pair").hidden = true;
applyLanguage();
void pollStatus();
setInterval(() => void pollStatus(), 750);
