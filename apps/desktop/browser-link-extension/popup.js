const get = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
const approvalWindow = location.hash === "#approval";
const allowedFiles = ".pdf,.png,.jpeg,.jpg,.webp,.gif,.txt,.csv";
const allowedExtensions = new Set(["pdf", "png", "jpeg", "jpg", "webp", "gif", "txt", "csv"]);
const maximumFileBytes = 4 * 1024 * 1024;
const approvalOperations = new Set([
  "click",
  "screenshot",
  "key",
  "drag",
  "download",
  "upload_artifact",
]);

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
    forgetLocal: "Forget local trust",
    deniedLocal: "Local pairing needs Chrome permission. You can still pair manually below.",
    localPair: "Trust and pair with local Cox",
    pairAnother: "Pair another thread",
    pairsLabel: "Paired browser",
    selectedPair: "Selected: {label}",
    sharing:
      "Share only the selected Chrome tab with the Cox thread. Navigation or closing this tab ends sharing.",
    share: "Share this tab",
    unshare: "Stop sharing",
    unshareAll: "Stop sharing all tabs",
    reset: "Forget Cox",
    sameOriginLabel: "Allow Cox to continue on the same origin in this tab",
    sameOriginHint:
      "Off by default. Only this origin is shared; sign-in state and cookies are never shared with other origins or pages.",
    privacyTitle: "Privacy and permissions",
    privacy:
      "Cox can read and act only in tabs you explicitly share or open. Origin permission is requested only for the HTTPS origin you enter, one origin at a time. Actions need your approval, files and artifacts are inserted only after approval, and screenshots stay in Cox rather than being sent to the model. Passwords, one-time codes and raw credentials are never read or shared.",
    backgroundLabel: "HTTPS address to open in a background tab",
    backgroundUrl: "Address",
    openBackground: "Request origin and open background tab",
    backgroundPrompt:
      "Chrome will ask to allow this one origin so Cox can open it in a new inactive tab.",
    openApproval: "Open in separate window",
    fileLabel: "Choose one file (4 MB max)",
    sendFile: "Send selected file",
    acceptClick: "Allow click",
    acceptScreenshot: "Allow screenshot",
    acceptKey: "Allow key press",
    acceptDrag: "Allow drag",
    acceptDownload: "Allow download",
    acceptArtifact: "Allow insert",
    acceptGeneric: "Allow action",
    decline: "Decline",
    approvalTitle: "Chrome request",
    sendFilePrompt: "Send a file to {origin} in the field labelled “{name}” by the webpage.",
    clickPrompt:
      "Allow Cox to click the control labelled “{name}” by the webpage on {origin}? This may submit a form or make a change.",
    clickDestinationLink: " It would open {destination}.",
    clickDestinationForm: " It would submit the form to {destination}.",
    clickDestination: " Destination: {destination}.",
    screenshotPrompt:
      "Allow Cox to capture a screenshot of the shared page on {origin}? The image is saved for Cox only and is never sent to the model.",
    keyPrompt:
      "Allow Cox to press the {key} key in “{name}” on {origin}? This may submit or change the page.",
    dragPrompt:
      "Allow Cox to drag “{name}” to “{to}” on {origin}? This may change or submit the page.",
    dragDestination: " Destination: {destination}.",
    downloadPrompt:
      "Allow Cox to click the download link “{name}” on {origin}? It downloads from {destination}.",
    uploadArtifactPrompt:
      "Allow Cox to insert the approved artifact into “{name}” on {origin}? The artifact is inserted as PNG only; no file picker is opened.",
    uploadArtifactDetails: " Document: {document}. Destination field: {target}.",
    verifyArtifactPrompt:
      "Cox is verifying that the shared page on {origin} shows the expected text “{text}”.",
    invalidFile: "Choose one supported file of at most 4 MB.",
    readFileFailed: "Unable to read the selected file.",
    invalidBackground: "Enter a valid HTTPS address without credentials.",
    permissionDenied: "Chrome did not grant permission for this origin.",
    permissionFailed: "Chrome could not request permission for this origin.",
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
    forgetLocal: "取消信任本机 Cox",
    deniedLocal: "本机配对需要 Chrome 授权。也可以在下方手动配对。",
    localPair: "信任本机 Cox 并配对",
    pairAnother: "配对另一个线程",
    pairsLabel: "已配对的浏览器",
    selectedPair: "已选择：{label}",
    sharing: "仅与 Cox 线程共享所选 Chrome 标签页。导航或关闭此标签页会结束共享。",
    share: "共享此标签页",
    unshare: "停止共享",
    unshareAll: "停止共享所有标签页",
    reset: "忘记 Cox",
    sameOriginLabel: "允许 Cox 在此标签页的同源页面继续",
    sameOriginHint: "默认关闭。仅共享此来源；登录状态和 Cookie 不会共享给其他来源或页面。",
    privacyTitle: "隐私与权限",
    privacy:
      "Cox 只能读取和操作你明确共享或打开的标签页。来源权限仅针对你输入的那一个 HTTPS 来源单独请求。操作需要你的批准，文件与制品仅在批准后插入，截图只保存在 Cox 中而不会发送给模型。绝不会读取或共享密码、一次性代码或原始凭据。",
    backgroundLabel: "要在后台标签页打开的 HTTPS 地址",
    backgroundUrl: "地址",
    openBackground: "请求来源权限并打开后台标签页",
    backgroundPrompt: "Chrome 将询问是否允许此单个来源，以便 Cox 在新的非活动标签页中打开它。",
    openApproval: "在单独窗口打开",
    fileLabel: "选择一个文件（最大 4 MB）",
    sendFile: "发送所选文件",
    acceptClick: "允许点击",
    acceptScreenshot: "允许截图",
    acceptKey: "允许按键",
    acceptDrag: "允许拖动",
    acceptDownload: "允许下载",
    acceptArtifact: "允许插入",
    acceptGeneric: "允许操作",
    decline: "拒绝",
    approvalTitle: "Chrome 请求",
    sendFilePrompt: "向网页中标签为“{name}”的字段发送文件到 {origin}。",
    clickPrompt: "允许 Cox 点击 {origin} 上网页中标为“{name}”的控件？这可能会提交表单或做出更改。",
    clickDestinationLink: "将打开 {destination}。",
    clickDestinationForm: "将提交表单到 {destination}。",
    clickDestination: "目标地址：{destination}。",
    screenshotPrompt: "允许 Cox 对 {origin} 上共享的页面截图？图片仅保存给 Cox，绝不会发送给模型。",
    keyPrompt: "允许 Cox 在 {origin} 的“{name}”中按下 {key} 键？这可能会提交或更改页面。",
    dragPrompt: "允许 Cox 在 {origin} 上将“{name}”拖动到“{to}”？这可能会更改或提交页面。",
    dragDestination: "目标地址：{destination}。",
    downloadPrompt: "允许 Cox 点击 {origin} 上的下载链接“{name}”？它将从 {destination} 下载。",
    uploadArtifactPrompt:
      "允许 Cox 将已批准的制品插入到 {origin} 上的“{name}”？制品仅以 PNG 插入，不会打开文件选择器。",
    uploadArtifactDetails: "文档：{document}。目标字段：{target}。",
    verifyArtifactPrompt: "Cox 正在验证 {origin} 上的共享页面是否显示预期文本“{text}”。",
    invalidFile: "请选择一个不超过 4 MB 的受支持文件。",
    readFileFailed: "无法读取所选文件。",
    invalidBackground: "请输入不含凭据的有效 HTTPS 地址。",
    permissionDenied: "Chrome 未授予此来源的权限。",
    permissionFailed: "Chrome 无法为此来源请求权限。",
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
  ["Start local pairing in Cox first.", "请先在 Cox 的「连接 Chrome」中发起本机配对。"],
  ["Stop sharing before switching threads.", "请先停止共享，再切换会话。"],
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
  ["Enter a valid HTTPS address without credentials.", "请输入不含凭据的有效 HTTPS 地址。"],
  ["Chrome did not grant permission for this origin.", "Chrome 未授予此来源的权限。"],
  ["Chrome could not request permission for this origin.", "Chrome 无法为此来源请求权限。"],
  ["Origin permission is only requested for HTTPS addresses.", "仅会为 HTTPS 地址请求来源权限。"],
  ["Open the extension popup to pair.", "请打开扩展弹窗进行配对。"],
  ["Open the extension popup to share.", "请打开扩展弹窗进行共享。"],
  ["Open the extension popup to open a background tab.", "请打开扩展弹窗打开后台标签页。"],
  ["Open the extension popup to stop sharing.", "请打开扩展弹窗停止共享。"],
  ["Open the extension popup to forget Cox.", "请打开扩展弹窗忘记 Cox。"],
  ["Open the extension popup to select a browser.", "请打开扩展弹窗选择浏览器。"],
  ["Select a paired browser.", "请选择一个已配对的浏览器。"],
  ["The background tab was closed before sharing.", "共享前后台标签页已关闭。"],
  ["The background tab cannot be shared.", "无法共享此后台标签页。"],
  ["The background tab left the approved origin.", "后台标签页离开了已批准的来源。"],
  ["The background tab did not finish loading.", "后台标签页未完成加载。"],
  [
    "The background tab navigated during sharing. Try again.",
    "共享期间后台标签页发生导航，请重试。",
  ],
  ["Chrome could not open the background tab.", "Chrome 无法打开后台标签页。"],
  ["Chrome could not capture the shared tab.", "Chrome 无法截取共享标签页。"],
  ["The shared tab changed during the screenshot.", "截图期间共享标签页已更改。"],
  ["Chrome did not return a PNG screenshot.", "Chrome 未返回 PNG 截图。"],
  ["The artifact data is invalid.", "制品数据无效。"],
  ["The artifact data is not a PNG image.", "制品数据不是 PNG 图像。"],
  ["The artifact destination is invalid.", "制品目标无效。"],
  ["The artifact document is invalid.", "制品文档无效。"],
  ["The artifact filename is not valid.", "制品文件名无效。"],
  ["The artifact identifier is invalid.", "制品标识符无效。"],
  ["The artifact target changed after approval was requested.", "请求批准后制品目标已更改。"],
  ["The approved artifact is invalid.", "已批准的制品无效。"],
  ["The approved artifact is not a PNG image.", "已批准的制品不是 PNG 图像。"],
  ["The PNG artifact is too large.", "PNG 制品过大。"],
  ["Only PNG artifacts can be inserted.", "只能插入 PNG 制品。"],
  ["This file input does not accept PNG artifacts.", "此文件输入框不接受 PNG 制品。"],
  ["Unlabelled file inputs cannot receive artifacts.", "未标记的文件输入框无法接收制品。"],
  ["The browser did not accept the PNG artifact.", "浏览器未接受 PNG 制品。"],
  ["Open the Chrome request window to choose a file.", "请打开 Chrome 请求窗口以选择文件。"],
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
let pairingOpen = false;
let localTrusted = false;
let lastResult = {
  paired: false,
  origin: null,
  request: null,
  temporaryFailure: false,
  pairs: [],
  selectedPair: "",
};
let errorMessage = "";
let warningKey = "";
const actionQueue = [];
const pendingActions = new Set();
let actionRunning = false;
let actionEpoch = 0;
let statusInFlight = false;
let approvalRevision = 0;
let approvalSignature = "";
let approvalGesture = null;

function clearApprovalGesture() {
  approvalGesture = null;
}

function requestSignature(current, origin) {
  if (!current) return "";
  return JSON.stringify([
    current.id,
    current.operation,
    current.name,
    current.target,
    current.role,
    current.destination,
    current.destinationKind,
    current.accept,
    current.key,
    current.to,
    current.document,
    current.artifactId,
    current.text,
    origin,
  ]);
}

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

function approvalLabel(operation) {
  switch (operation) {
    case "click":
      return "acceptClick";
    case "screenshot":
      return "acceptScreenshot";
    case "key":
      return "acceptKey";
    case "drag":
      return "acceptDrag";
    case "download":
      return "acceptDownload";
    case "upload_artifact":
      return "acceptArtifact";
    default:
      return "acceptGeneric";
  }
}

function renderStatus() {
  const { paired, origin, selectedPair, pairs } = lastResult;
  get("status").textContent = origin
    ? t("shared", { origin })
    : paired
      ? t("pairedNoTab")
      : t("notPaired");
  const selected = pairs.find((pair) => pair.tokenId === selectedPair);
  get("selectedPair").hidden = !selected;
  get("selectedPair").textContent = selected ? t("selectedPair", { label: selected.label }) : "";
}

function destinationSuffix(current, linkKey, formKey, genericKey) {
  if (!current.destination) return "";
  const key =
    current.destinationKind === "link"
      ? linkKey
      : current.destinationKind === "form"
        ? formKey
        : genericKey;
  return t(key, { destination: current.destination });
}

function promptFor(current, origin) {
  const name = current.name || "";
  const text = (value) => (typeof value === "string" ? value : "");
  switch (current.operation) {
    case "upload":
      return t("sendFilePrompt", { origin: origin ?? "", name });
    case "screenshot":
      return t("screenshotPrompt", { origin: origin ?? "" });
    case "key":
      return t("keyPrompt", {
        origin: origin ?? "",
        name,
        key: text(current.key || current.accept || "Enter"),
      });
    case "drag":
      return (
        t("dragPrompt", { origin: origin ?? "", name, to: text(current.to || current.target) }) +
        destinationSuffix(
          current,
          "clickDestinationLink",
          "clickDestinationForm",
          "dragDestination",
        )
      );
    case "download":
      return t("downloadPrompt", {
        origin: origin ?? "",
        name,
        destination: text(current.destination || current.target || origin || ""),
      });
    case "upload_artifact":
      return (
        t("uploadArtifactPrompt", { origin: origin ?? "", name }) +
        t("uploadArtifactDetails", {
          document: text(current.document),
          target: text(current.target),
        })
      );
    case "verify_artifact":
      return t("verifyArtifactPrompt", {
        origin: origin ?? "",
        text: text(current.text),
      });
    default:
      return (
        t("clickPrompt", { origin: origin ?? "", name }) +
        destinationSuffix(
          current,
          "clickDestinationLink",
          "clickDestinationForm",
          "clickDestination",
        )
      );
  }
}

function inlineRequest() {
  if (!request) return null;
  if (approvalWindow) return request;
  return request.operation === "upload" ? null : request;
}

function renderPrompt() {
  const current = inlineRequest();
  const show = Boolean(current);
  get("target").hidden = !show;
  get("target").textContent = show ? promptFor(current, lastResult.origin) : "";
}

function readPairs(result) {
  if (!Array.isArray(result.pairs)) return [];
  const seen = new Set();
  const pairs = [];
  for (const pair of result.pairs) {
    if (
      !pair ||
      typeof pair.tokenId !== "string" ||
      !pair.tokenId ||
      typeof pair.label !== "string" ||
      seen.has(pair.tokenId)
    )
      continue;
    seen.add(pair.tokenId);
    pairs.push({ tokenId: pair.tokenId, label: pair.label.slice(0, 120) });
  }
  return pairs;
}

function renderPairs() {
  const select = get("pairs");
  const pairs = lastResult.pairs;
  const selected = lastResult.selectedPair;
  select.replaceChildren();
  for (const pair of pairs) {
    const option = document.createElement("option");
    option.value = pair.tokenId;
    option.textContent = pair.label;
    select.append(option);
  }
  if (selected && pairs.some((pair) => pair.tokenId === selected)) select.value = selected;
  const show = lastResult.paired && pairs.length > 0 && !approvalWindow && !lastResult.request;
  get("pairsSection").hidden = !show;
  select.disabled = !show;
}

function render(result) {
  const origin = typeof result.origin === "string" ? result.origin : null;
  const paired = Boolean(result.paired);
  const nextRequest = result.request ?? null;
  const nextSignature = requestSignature(nextRequest, origin);
  if (nextSignature !== approvalSignature) {
    approvalSignature = nextSignature;
    approvalRevision += 1;
    clearApprovalGesture();
  }
  lastResult = {
    paired,
    origin,
    request: nextRequest,
    temporaryFailure: Boolean(result.temporaryFailure),
    pairs: readPairs(result),
    selectedPair: typeof result.selectedPair === "string" ? result.selectedPair : "",
  };
  renderStatus();
  renderPairs();
  const pending = Boolean(nextRequest);
  const pendingMain = pending && !approvalWindow;
  const reviewable = approvalWindow
    ? nextRequest
    : nextRequest?.operation === "upload"
      ? null
      : nextRequest;
  get("approval").hidden = !pending;
  get("forgetLocal").hidden = !localTrusted || approvalWindow || pending;
  get("pair").hidden = approvalWindow || pending || (paired && !pairingOpen);
  get("pairAnother").hidden = approvalWindow || pending || !paired || pairingOpen;
  get("sharing").hidden = approvalWindow || !paired;
  get("sharingText").hidden = pendingMain;
  get("sameOriginRow").hidden = pendingMain;
  get("sameOriginHint").hidden = pendingMain;
  get("share").hidden = pendingMain;
  get("reset").hidden = pendingMain;
  get("unshare").hidden = !origin;
  get("unshareAll").hidden = !origin;
  get("backgroundForm").hidden = approvalWindow || pending || !paired;
  get("privacySection").hidden = approvalWindow || pending;
  get("openApproval").hidden = approvalWindow || !pending;
  get("upload").hidden = !approvalWindow || nextRequest?.operation !== "upload";
  const operation = nextRequest?.operation ?? "";
  get("approval").dataset.operation = operation;
  get("acceptClick").hidden = !reviewable || !approvalOperations.has(operation);
  get("acceptClick").textContent = t(approvalLabel(operation));
  get("decline").hidden = !reviewable;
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
  get("forgetLocal").textContent = t("forgetLocal");
  get("localPair").textContent = t("localPair");
  get("pairAnother").textContent = t("pairAnother");
  get("pairsLabel").textContent = t("pairsLabel");
  get("sharingText").textContent = t("sharing");
  get("sameOriginLabel").textContent = t("sameOriginLabel");
  get("sameOriginHint").textContent = t("sameOriginHint");
  get("share").textContent = t("share");
  get("unshare").textContent = t("unshare");
  get("unshareAll").textContent = t("unshareAll");
  get("reset").textContent = t("reset");
  get("privacyTitle").textContent = t("privacyTitle");
  get("privacy").textContent = t("privacy");
  get("backgroundLabel").textContent = t("backgroundLabel");
  get("background").textContent = t("openBackground");
  get("backgroundPrompt").textContent = t("backgroundPrompt");
  get("openApproval").textContent = t("openApproval");
  get("approvalTitle").textContent = t("approvalTitle");
  get("fileLabel").textContent = t("fileLabel");
  get("sendFile").textContent = t("sendFile");
  get("acceptClick").textContent = t(approvalLabel(request?.operation ?? ""));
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
    const result = await sendMessage({ kind, action: kind, ...data });
    if (kind === "reset") localTrusted = false;
    if (kind === "pair") pairingOpen = false;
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
    const result = await sendMessage({ kind: "status", action: "status" });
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

function backgroundUrl() {
  const raw = get("backgroundUrl").value.trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (
    url.protocol !== "https:" ||
    !url.hostname ||
    url.username ||
    url.password ||
    raw.includes("*") ||
    url.origin === "null"
  )
    return null;
  return url;
}

get("language").addEventListener("click", (event) => {
  if (!event.isTrusted) return;
  language = language === "zh" ? "en" : "zh";
  applyLanguage();
});

function pairLocally(automatic) {
  enqueueAction("localPair", async () => {
    if (approvalWindow || request || !isAvailable("localPair")) return;
    try {
      const result = await sendMessage({ action: "localPair" });
      localTrusted = true;
      pairingOpen = false;
      showError("");
      render(result);
    } catch (error) {
      if (!automatic) reportActionError(error);
    }
  });
}

get("localPair").addEventListener("click", async (event) => {
  if (!event.isTrusted || approvalWindow || !isAvailable("localPair")) return;
  // Record only the click time. Request the permission in the same user gesture.
  const pending = chrome.storage.session.set({ localPairRequestedAt: Date.now() });
  const granted = await chrome.permissions
    .request({ permissions: ["nativeMessaging"] })
    .catch(() => false);
  await pending;
  if (granted) pairLocally(false);
  else {
    await chrome.storage.session.remove("localPairRequestedAt");
    showError(t("deniedLocal"));
  }
});

get("forgetLocal").addEventListener("click", (event) => {
  if (!event.isTrusted || !isAvailable("forgetLocal")) return;
  enqueueAction("forgetLocal", async () => {
    await chrome.storage.session.remove("localPairRequestedAt");
    await chrome.storage.local.remove("trustLocalCox");
    localTrusted = false;
    get("forgetLocal").hidden = true;
    await chrome.permissions.remove({ permissions: ["nativeMessaging"] });
  });
});

get("pair").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!event.isTrusted || !isAvailable("pair")) return;
  const endpoint = get("endpoint").value.trim();
  const code = get("code").value.trim();
  get("code").value = "";
  queueAction("pair", { endpoint, code });
});

get("pairAnother").addEventListener("click", (event) => {
  if (!event.isTrusted || !isAvailable("pairAnother")) return;
  pairingOpen = true;
  render(lastResult);
  if (localTrusted) pairLocally(true);
  else get("endpoint").focus();
});

get("share").addEventListener("click", (event) => {
  if (!event.isTrusted || !isAvailable("share")) return;
  const sameOrigin = Boolean(get("sameOrigin").checked);
  queueAction("share", { sameOrigin });
});

for (const id of ["unshare", "unshareAll", "reset", "openApproval"]) {
  get(id).addEventListener("click", (event) => {
    if (!event.isTrusted || !isAvailable(id)) return;
    if (id === "openApproval") queueAction(id, { lang: language });
    else queueAction(id);
  });
}

get("pairs").addEventListener("change", (event) => {
  if (!event.isTrusted || !isAvailable("pairsSection")) return;
  const tokenId = get("pairs").value;
  if (!tokenId || tokenId === lastResult.selectedPair) return;
  enqueueAction("selectPair", async () => {
    if (!lastResult.paired) return;
    await runAction("selectPair", { tokenId });
  });
});

get("backgroundForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!event.isTrusted || !isAvailable("background")) return;
  const url = backgroundUrl();
  if (!url) {
    showError("Enter a valid HTTPS address without credentials.");
    return;
  }
  const pattern = url.origin + "/*";
  if (!chrome.permissions?.request) {
    showError("Origin permission is only requested for HTTPS addresses.");
    return;
  }
  showError("");
  let granted;
  try {
    granted = await chrome.permissions.request({ origins: [pattern] });
  } catch {
    showError("Chrome could not request permission for this origin.");
    return;
  }
  if (!granted) {
    showError("Chrome did not grant permission for this origin.");
    return;
  }
  const sameOrigin = Boolean(get("sameOrigin").checked);
  enqueueAction("background", async () => {
    if (!isAvailable("background")) return;
    await runAction("background", { url: url.href, sameOrigin });
  });
});

for (const id of ["acceptClick", "decline"]) {
  const button = get(id);
  button.addEventListener("pointerdown", (event) => {
    if (!event.isTrusted || event.button !== 0 || !request || !isAvailable(id)) {
      clearApprovalGesture();
      return;
    }
    approvalGesture = {
      type: "pointer",
      id: request.id,
      kind: id,
      revision: approvalRevision,
    };
  });
  button.addEventListener("pointercancel", clearApprovalGesture);
  button.addEventListener("pointerleave", clearApprovalGesture);
  button.addEventListener("keydown", (event) => {
    if (
      !event.isTrusted ||
      event.repeat ||
      (event.key !== "Enter" && event.key !== " ") ||
      !request ||
      !isAvailable(id)
    ) {
      clearApprovalGesture();
      return;
    }
    approvalGesture = {
      type: "key",
      id: request.id,
      kind: id,
      revision: approvalRevision,
    };
  });
  button.addEventListener("click", (event) => {
    const gesture = approvalGesture;
    clearApprovalGesture();
    if (!event.isTrusted || !request || !isAvailable(id)) return;
    if (
      !gesture ||
      gesture.id !== request.id ||
      gesture.kind !== id ||
      gesture.revision !== approvalRevision
    )
      return;
    if (event.detail > 0 ? gesture.type !== "pointer" : gesture.type !== "key") return;
    const requestId = request.id;
    enqueueAction(id + ":" + requestId, async () => {
      if (!request || request.id !== requestId || !isAvailable(id)) return;
      await runAction(id, { id: requestId });
    });
  });
}
get("file").accept = allowedFiles;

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
        action: "selection",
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

if (approvalWindow) get("pair").hidden = true;
window.addEventListener("pointerup", () => {
  setTimeout(() => {
    if (approvalGesture?.type === "pointer") clearApprovalGesture();
  }, 0);
});
window.addEventListener("blur", clearApprovalGesture);
applyLanguage();
void pollStatus()
  .then(async () => {
    if (approvalWindow || (await chrome.runtime.getPlatformInfo()).os !== "mac") return;
    get("localPair").hidden = false;
    if (!(await chrome.permissions.contains({ permissions: ["nativeMessaging"] }))) return;
    localTrusted = (await chrome.storage.local.get("trustLocalCox")).trustLocalCox === true;
    const { localPairRequestedAt } = await chrome.storage.session.get("localPairRequestedAt");
    const age = Date.now() - localPairRequestedAt;
    const retry = Number.isSafeInteger(localPairRequestedAt) && age >= 0 && age < 300000;
    if (localTrusted) get("forgetLocal").hidden = Boolean(request);
    if ((localTrusted || retry) && !lastResult.paired && !warningKey) pairLocally(true);
  })
  .catch(() => {});
setInterval(() => void pollStatus(), 750);
