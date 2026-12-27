const requestDeadline = 4_000;
const pickerDeadline = 90_000;
const retryDelay = 1_200;
const maximumBytes = 4 * 1024 * 1024;
const maximumArtifactBytes = 4 * 1024 * 1024;
const maximumScreenshotSide = 16_384;
const backgroundDeadline = 20_000;
const extensions = new Set(["pdf", "png", "jpg", "jpeg", "webp", "gif", "txt", "csv"]);
const approvalOperations = new Set([
  "click",
  "upload",
  "screenshot",
  "key",
  "drag",
  "download",
  "upload_artifact",
]);
let pairings = [];
let selectedPair = null;
let links = new Map();
let pendingRequests = [];
let pickup = null;
const sessionChecks = new Map();
const pairFailures = new Map();
const pendingRevocations = new Map();

importScripts("operate.js");

function textOf(value, maximum = 300) {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ").slice(0, maximum);
}

function endpointUrl(value) {
  if (typeof value !== "string" || value.length > 512) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.pathname !== "/cox-browser-link" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return null;
  return url;
}

function endpointLabel(endpoint) {
  try {
    return "Cox " + new URL(endpoint).host;
  } catch {
    return "Cox";
  }
}

function validPair(value) {
  if (!value || typeof value !== "object") return null;
  if (
    typeof value.tokenId !== "string" ||
    !value.tokenId ||
    value.tokenId.length > 80 ||
    typeof value.endpoint !== "string" ||
    !endpointUrl(value.endpoint) ||
    typeof value.token !== "string" ||
    !value.token ||
    value.token.length > 512
  )
    return null;
  const label = textOf(value.label, 80);
  if (label === value.token) return null;
  return {
    tokenId: value.tokenId,
    endpoint: value.endpoint,
    token: value.token,
    label: label || endpointLabel(value.endpoint),
  };
}

const pairingReady = chrome.storage.session
  .get(["pairings", "selectedPair", "pairing"])
  .then(async (state) => {
    const stored = [];
    if (Array.isArray(state.pairings)) {
      for (const item of state.pairings) {
        const pair = validPair(item);
        if (pair && !stored.some((entry) => entry.tokenId === pair.tokenId)) stored.push(pair);
      }
    }
    if (!stored.length && state.pairing && typeof state.pairing === "object") {
      const migrated = validPair({
        tokenId: crypto.randomUUID(),
        endpoint: state.pairing.endpoint,
        token: state.pairing.token,
        label: endpointLabel(state.pairing.endpoint),
      });
      if (migrated) stored.push(migrated);
    }
    pairings = stored;
    selectedPair =
      typeof state.selectedPair === "string" &&
      stored.some((pair) => pair.tokenId === state.selectedPair)
        ? state.selectedPair
        : (stored[0]?.tokenId ?? null);
    if (state.pairing && !Array.isArray(state.pairings)) await savePairings().catch(() => {});
    return chrome.action.setBadgeText({ text: "" }).catch(() => {});
  });

function responseError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function temporaryError(message) {
  const error = new Error(message);
  error.temporary = true;
  return error;
}

function isTemporaryFailure(error) {
  if (error?.temporary) return true;
  const status = error?.status;
  return (
    typeof status !== "number" ||
    status === 408 ||
    status === 425 ||
    status === 429 ||
    status >= 500
  );
}

function revocationOf(error) {
  if (error?.status === 403) return "pairing";
  if (error?.status === 409 && error?.message === "This Chrome tab is no longer shared.")
    return "share";
  return null;
}

function messageOf(error) {
  return String(error?.message ?? error).slice(0, 240);
}

async function savePairings() {
  await chrome.storage.session.set({ pairings, selectedPair });
  await chrome.storage.session.remove("pairing").catch(() => {});
}

function selectedPairing() {
  if (selectedPair) {
    const found = pairings.find((pair) => pair.tokenId === selectedPair);
    if (found) return found;
  }
  if (!pairings.length) return null;
  selectedPair = pairings[0].tokenId;
  return pairings[0];
}

async function removePairing(tokenId, tell = false) {
  const link = links.get(tokenId);
  if (link) await stop(link, tell);
  pendingRevocations.delete(tokenId);
  pairings = pairings.filter((pair) => pair.tokenId !== tokenId);
  pairFailures.delete(tokenId);
  if (selectedPair === tokenId) selectedPair = pairings[0]?.tokenId ?? null;
  await savePairings();
}

async function post(link, path, data = {}) {
  let response;
  try {
    response = await fetch(link.endpoint + "/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: link.token, grant: link.grant, ...data }),
      cache: "no-store",
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(requestDeadline),
    });
  } catch (error) {
    throw temporaryError(
      error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "Cox did not answer in time."
        : "Cox is temporarily unavailable.",
    );
  }
  const text = await response.text().catch(() => {
    throw temporaryError("Cox sent an unreadable response.");
  });
  let result = null;
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      if (response.ok) throw temporaryError("Cox sent an unreadable response.");
    }
  }
  if (!response.ok)
    throw responseError(
      typeof result?.error === "string" ? result.error : "The Cox browser link is not available.",
      response.status,
    );
  if (!result || typeof result !== "object")
    throw temporaryError("Cox sent an unreadable response.");
  return result;
}

async function postWithRetry(link, path, data) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await post(link, path, data);
    } catch (error) {
      if (!isTemporaryFailure(error) || attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}

function originOf(href) {
  const url = new URL(href);
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  )
    throw new Error("Only HTTPS tabs can be shared.");
  if (url.username || url.password) throw new Error("This address cannot be shared.");
  return url.origin;
}

function probe() {
  return { origin: location.origin, href: location.href };
}

function publicCommand(command) {
  const copy = { ...command };
  delete copy.pngBase64;
  return copy;
}

function activeRecord(link) {
  return link.tabs.find((record) => record.shareId === link.active) ?? null;
}

function activeOrigin(link) {
  const record = link ? activeRecord(link) : null;
  return record?.origin ?? link?.origin ?? null;
}

async function readDocument(tabId, documentId) {
  let returned;
  try {
    returned = await chrome.scripting.executeScript({
      target: documentId ? { tabId, documentIds: [documentId] } : { tabId, frameIds: [0] },
      world: "ISOLATED",
      func: probe,
    });
  } catch {
    return null;
  }
  if (!Array.isArray(returned) || returned.length !== 1 || !returned[0]) return null;
  const entry = returned[0];
  if (documentId && entry.documentId !== documentId) return null;
  if (
    !entry.documentId ||
    typeof entry.result?.origin !== "string" ||
    typeof entry.result?.href !== "string"
  )
    return null;
  return { documentId: entry.documentId, origin: entry.result.origin, href: entry.result.href };
}

function dropSharedTab(link, record, tell) {
  if (links.get(link.tokenId) !== link) return Promise.resolve();
  const index = link.tabs.indexOf(record);
  if (index < 0) return Promise.resolve();
  link.tabs.splice(index, 1);
  if (link.active === record.shareId) link.active = link.tabs[0]?.shareId ?? null;
  if (!link.tabs.length) return stop(link, tell);
  updateBadge();
  return Promise.resolve();
}

function findSharedTab(tabId) {
  const matches = [];
  for (const link of links.values())
    for (const record of link.tabs) if (record.tabId === tabId) matches.push({ link, record });
  return matches;
}

async function waitForRevocation(tokenId) {
  for (;;) {
    const pending = pendingRevocations.get(tokenId);
    if (!pending || pending.failed) return;
    await pending.promise;
  }
}

function beginRevocation(link) {
  const tokenId = link.tokenId;
  const pending = {
    link,
    origin: activeOrigin(link) ?? link.origin,
    failed: false,
    error: null,
    promise: null,
  };
  pending.promise = post(link, "revoke").then(
    () => {
      if (pendingRevocations.get(tokenId) === pending) pendingRevocations.delete(tokenId);
    },
    (error) => {
      if (error?.status === 403 || error?.status === 409) {
        if (pendingRevocations.get(tokenId) === pending) pendingRevocations.delete(tokenId);
        return;
      }
      pending.failed = true;
      pending.error = error;
    },
  );
  pendingRevocations.set(tokenId, pending);
  return pending;
}

function revocationError(pending) {
  const error = pending?.error;
  if (error && isTemporaryFailure(error)) return error;
  return temporaryError("Cox is temporarily unavailable.");
}

async function retryRevocation(tokenId) {
  const pending = pendingRevocations.get(tokenId);
  if (!pending) return true;
  if (!pending.failed) await pending.promise;
  const current = pendingRevocations.get(tokenId);
  if (!current) return true;
  if (!current.failed) return false;
  const retried = beginRevocation(current.link);
  await retried.promise;
  return !retried.failed;
}

async function stop(link, tell) {
  if (!link || links.get(link.tokenId) !== link) return true;
  links.delete(link.tokenId);
  clearTimeout(link.pollTimer);
  link.pollTimer = null;
  link.polling = false;
  link.temporaryFailure = false;
  const removed = pendingRequests.filter((request) => request.link === link);
  pendingRequests = pendingRequests.filter((request) => request.link !== link);
  for (const request of removed) clearTimeout(request.timer);
  if (pickup && pickup.link === link) pickup = null;
  activateNextRequest();
  void updateBadge();
  if (!tell) return true;
  const pending = beginRevocation(link);
  await pending.promise;
  return !pending.failed;
}

function next(link, delay) {
  clearTimeout(link.pollTimer);
  link.pollTimer = setTimeout(() => void poll(link), delay);
}

async function reply(link, command, result) {
  for (let attempt = 0; ; attempt += 1) {
    if (links.get(link.tokenId) !== link) return false;
    try {
      await post(link, "result", { id: command.id, ...result });
      return true;
    } catch (error) {
      if (await handleRevocation(link, error)) return false;
      if (error?.status === 409) return true;
      if (!isTemporaryFailure(error) || attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
}

async function handleRevocation(link, error) {
  const kind = revocationOf(error);
  if (!kind) return false;
  if (kind === "pairing") {
    const current = pairings.find((pair) => pair.tokenId === link.tokenId);
    if (current && current.token === link.token) {
      await stop(link, false);
      pairings = pairings.filter((pair) => pair.tokenId !== link.tokenId);
      pairFailures.delete(link.tokenId);
      if (selectedPair === link.tokenId) selectedPair = pairings[0]?.tokenId ?? null;
      await savePairings();
      return true;
    }
  }
  await stop(link, false);
  return true;
}

async function poll(link) {
  if (links.get(link.tokenId) !== link || link.polling) return;
  link.polling = true;
  try {
    let command;
    try {
      ({ command } = await post(link, "next"));
    } catch (error) {
      if (links.get(link.tokenId) !== link) return;
      if (await handleRevocation(link, error)) return;
      link.temporaryFailure = true;
      next(link, retryDelay);
      return;
    }
    if (links.get(link.tokenId) !== link) return;
    link.temporaryFailure = false;
    if (command) {
      try {
        await handleCommand(link, command);
      } catch (error) {
        if (links.get(link.tokenId) === link)
          await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
      }
    }
    if (links.get(link.tokenId) === link) next(link, 450);
  } finally {
    link.polling = false;
  }
}

async function settleSameOrigin(link, record) {
  const deadline = Date.now() + 5_000;
  for (;;) {
    if (links.get(link.tokenId) !== link || !link.tabs.includes(record)) return false;
    const tab = await chrome.tabs.get(record.tabId).catch(() => null);
    if (!tab || tab.incognito) return false;
    if (!tab.pendingUrl && tab.status === "complete" && tab.url) {
      if (!sameOriginUrl(tab.url, record.origin)) return false;
      const document = await readDocument(tab.id);
      if (document && document.origin === record.origin && document.href === tab.url) {
        record.href = document.href;
        record.documentId = document.documentId;
        record.windowId = tab.windowId;
        record.title = tab.title ?? record.title ?? "";
        record.navigating = false;
        return true;
      }
    }
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function run(link, command, approval) {
  if (links.get(link.tokenId) !== link) throw new Error("This tab is no longer shared.");
  const record = activeRecord(link);
  if (!record) {
    await stop(link, true);
    const error = new Error("This tab is no longer shared.");
    error.code = "page-changed";
    throw error;
  }
  let tab = await chrome.tabs.get(record.tabId).catch(() => null);
  if (
    record.sameOrigin &&
    tab &&
    !tab.incognito &&
    (record.navigating ||
      tab.pendingUrl ||
      tab.status !== "complete" ||
      (tab.url && tab.url !== record.href && sameOriginUrl(tab.url, record.origin)))
  ) {
    if (!(await settleSameOrigin(link, record))) {
      if (links.get(link.tokenId) === link) await dropSharedTab(link, record, true);
      const error = new Error("The shared page changed. Share it again.");
      error.code = "page-changed";
      throw error;
    }
    tab = await chrome.tabs.get(record.tabId).catch(() => null);
  }
  if (
    links.get(link.tokenId) !== link ||
    link.active !== record.shareId ||
    !tab ||
    tab.url !== record.href ||
    tab.pendingUrl ||
    tab.status !== "complete" ||
    tab.incognito
  ) {
    if (links.get(link.tokenId) === link) await dropSharedTab(link, record, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  let returned;
  try {
    returned = await chrome.scripting.executeScript({
      target: { tabId: record.tabId, documentIds: [record.documentId] },
      world: "ISOLATED",
      func: operate,
      args: [record.origin, record.href, link.grant, publicCommand(command), approval ?? null],
    });
  } catch {
    if (links.get(link.tokenId) === link) await dropSharedTab(link, record, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  if (
    links.get(link.tokenId) !== link ||
    link.active !== record.shareId ||
    !Array.isArray(returned) ||
    returned.length !== 1 ||
    returned[0].documentId !== record.documentId
  ) {
    if (links.get(link.tokenId) === link) await dropSharedTab(link, record, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  let result = returned[0].result;
  if (result && typeof result.then === "function") result = await result;
  if (!result?.ok) {
    if (result?.code === "page-changed" && links.get(link.tokenId) === link)
      await dropSharedTab(link, record, true);
    const error = new Error(result?.error ?? "The Chrome operation failed.");
    if (result?.code) error.code = result.code;
    throw error;
  }
  return result.value;
}

function decodePng(data, message) {
  if (
    typeof data !== "string" ||
    !data.length ||
    data.length > Math.ceil(maximumArtifactBytes / 3) * 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
  )
    throw new Error(message);
  let bytes;
  try {
    bytes = atob(data);
  } catch {
    throw new Error(message);
  }
  if (bytes.length < 24 || bytes.length > maximumArtifactBytes) throw new Error(message);
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let index = 0; index < signature.length; index += 1)
    if (bytes.charCodeAt(index) !== signature[index]) throw new Error(message);
  if (bytes.slice(12, 16) !== "IHDR") throw new Error(message);
  const width =
    ((bytes.charCodeAt(16) << 24) |
      (bytes.charCodeAt(17) << 16) |
      (bytes.charCodeAt(18) << 8) |
      bytes.charCodeAt(19)) >>>
    0;
  const height =
    ((bytes.charCodeAt(20) << 24) |
      (bytes.charCodeAt(21) << 16) |
      (bytes.charCodeAt(22) << 8) |
      bytes.charCodeAt(23)) >>>
    0;
  if (!width || !height || width > maximumScreenshotSide || height > maximumScreenshotSide)
    throw new Error(message);
  return { pngBase64: data, width, height };
}

function artifactFileName(document) {
  let name = typeof document === "string" ? document.replace(/\\/g, "/").split("/").pop() : "";
  name = textOf(name, 200)
    .trim()
    .replace(/\.{2,}/g, ".");
  if (!name) name = "artifact";
  if (!/\.png$/i.test(name)) name = name.replace(/\.[^.]*$/, "") + ".png";
  if (name.length < 5 || !name.toLowerCase().endsWith(".png")) name = "artifact.png";
  return name.slice(0, 240);
}

function approvalFields(request) {
  const details = request.details ?? {};
  const name = textOf(details.name ?? "", 160);
  const target = textOf(details.target ?? details.name ?? "", 160);
  return {
    target,
    name,
    role: textOf(details.role ?? "", 80),
    destination: textOf(details.destination ?? "", 300),
    destinationKind: textOf(details.destinationKind ?? "", 40),
    accept: textOf(details.accept ?? request.command.accept ?? "", 240),
    key: textOf(details.key ?? request.command.key ?? "", 40),
    to: textOf(details.to ?? request.command.to ?? "", 160),
    document: textOf(details.document ?? request.command.document ?? "", 200),
    artifactId: textOf(details.artifactId ?? request.command.artifactId ?? "", 120),
  };
}

function buildApproval(request) {
  const fields = approvalFields(request);
  const operation = request.command.operation;
  const base = {
    kind: operation,
    target: fields.target,
    name: fields.name,
    role: fields.role,
  };
  if (operation === "click" || operation === "download")
    return {
      ...base,
      destination: fields.destination,
      destinationKind: fields.destinationKind,
    };
  if (operation === "key") return { ...base, key: fields.key };
  if (operation === "drag")
    return {
      ...base,
      to: fields.to,
      destination: fields.destination,
      destinationKind: fields.destinationKind,
    };
  if (operation === "upload_artifact") {
    const artifact = decodePng(request.artifact, "The approved artifact is not a PNG image.");
    return {
      ...base,
      document: fields.document,
      artifactId: fields.artifactId,
      file: {
        name: artifactFileName(fields.document),
        type: "image/png",
        data: artifact.pngBase64,
      },
    };
  }
  return base;
}

function buildUploadApproval(request, file) {
  const fields = approvalFields(request);
  return {
    kind: "upload",
    target: fields.target,
    name: fields.name,
    role: fields.role,
    accept: fields.accept,
    file,
  };
}

function requestSnapshot(request) {
  if (!request) return null;
  const fields = approvalFields(request);
  return {
    id: request.command.id,
    operation: request.command.operation,
    name: fields.name,
    target: fields.target,
    role: fields.role,
    destination: textOf(request.details?.destinationLabel ?? fields.destination, 300),
    destinationKind: fields.destinationKind,
    accept: fields.accept,
    key: textOf(request.details?.key ?? request.command.key ?? "", 40),
    to: fields.to,
    document: fields.document,
    artifactId: fields.artifactId,
    text: textOf(request.details?.text ?? request.command.text ?? "", 300),
  };
}

async function updateBadge() {
  const text = pickup
    ? pickup.command.operation === "upload"
      ? "FILE"
      : "ASK"
    : links.size
      ? "ON"
      : "";
  await chrome.action.setBadgeText({ text }).catch(() => {});
}

function activateNextRequest() {
  if (pickup) return;
  while (
    pendingRequests.length &&
    links.get(pendingRequests[0].link.tokenId) !== pendingRequests[0].link
  ) {
    const removed = pendingRequests.shift();
    clearTimeout(removed.timer);
  }
  const request = pendingRequests[0];
  if (!request) {
    void updateBadge();
    return;
  }
  pickup = request;
  request.busy = false;
  request.deadline = Date.now() + pickerDeadline;
  clearTimeout(request.timer);
  request.timer = setTimeout(() => {
    if (pickup !== request || request.busy) return;
    expirePickup(request);
  }, pickerDeadline);
  void updateBadge();
}

function enqueueRequest(request) {
  pendingRequests.push(request);
  if (!pickup) activateNextRequest();
  else void updateBadge();
}

function releasePickup(request) {
  if (pickup === request) pickup = null;
  clearTimeout(request.timer);
  request.timer = null;
  request.busy = false;
  const index = pendingRequests.indexOf(request);
  if (index >= 0) pendingRequests.splice(index, 1);
  activateNextRequest();
  void updateBadge();
}

function expirePickup(request) {
  if (pickup !== request || request.busy) return;
  const { link, command } = request;
  releasePickup(request);
  void reply(link, command, { ok: false, error: "The approval request expired." }).catch(() => {});
}

function rescheduleExpiry(request) {
  if (pickup !== request || links.get(request.link.tokenId) !== request.link) return;
  clearTimeout(request.timer);
  request.timer = setTimeout(
    () => {
      if (pickup !== request || request.busy) return;
      expirePickup(request);
    },
    Math.max(0, request.deadline - Date.now()),
  );
}

function validateUploadFile(file) {
  let bytes;
  try {
    bytes = typeof file?.data === "string" ? atob(file.data).length : -1;
  } catch {
    bytes = -1;
  }
  if (
    !file ||
    typeof file.name !== "string" ||
    !file.name ||
    file.name.length > 240 ||
    /[\\/\u0000-\u001f\u007f]/.test(file.name) ||
    !extensions.has(file.name.split(".").pop().toLowerCase()) ||
    typeof file.type !== "string" ||
    file.type.length > 100 ||
    typeof file.data !== "string" ||
    file.data.length > Math.ceil(maximumBytes / 3) * 4 ||
    bytes < 0 ||
    bytes > maximumBytes
  )
    throw new Error("Select a supported document or image of at most 4 MB.");
}

async function decide(request, message) {
  const { link, command } = request;
  if (request.busy || pickup !== request) throw new Error("The request is no longer active.");
  if (links.get(link.tokenId) !== link) throw new Error("This tab is no longer shared.");
  const operation = command.operation;
  if (message.kind === "selection") {
    if (operation !== "upload")
      throw new Error("The approval does not match this Chrome operation.");
    validateUploadFile(message.file);
  } else if (message.kind === "acceptClick") {
    if (!approvalOperations.has(operation) || operation === "upload")
      throw new Error("The approval does not match this Chrome operation.");
  } else if (message.kind !== "decline") {
    throw new Error("The approval does not match this Chrome operation.");
  }
  request.busy = true;
  clearTimeout(request.timer);
  request.timer = null;
  if (message.kind === "decline") {
    try {
      await reply(link, command, {
        ok: false,
        error: "The user declined this Chrome operation.",
      });
    } catch (error) {
      if (isTemporaryFailure(error) && pickup === request && links.get(link.tokenId) === link) {
        request.busy = false;
        rescheduleExpiry(request);
      } else releasePickup(request);
      throw error;
    }
    releasePickup(request);
    return;
  }
  try {
    await postWithRetry(link, "permit", { id: command.id });
  } catch (error) {
    if (isTemporaryFailure(error) && pickup === request && links.get(link.tokenId) === link) {
      request.busy = false;
      rescheduleExpiry(request);
    } else {
      const revoked = await handleRevocation(link, error);
      if (!revoked && links.get(link.tokenId) === link && pickup === request) {
        releasePickup(request);
        await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
      }
    }
    throw error;
  }
  if (links.get(link.tokenId) !== link) {
    releasePickup(request);
    throw new Error("This tab is no longer shared.");
  }
  const approval =
    message.kind === "selection"
      ? buildUploadApproval(request, message.file)
      : buildApproval(request);
  releasePickup(request);
  let result;
  try {
    if (operation === "screenshot") result = await captureScreenshot(link);
    else result = await run(link, command, approval);
  } catch (error) {
    if (error?.code === "page-changed") {
      if (links.get(link.tokenId) === link) {
        if (await handleRevocation(link, error)) throw error;
        await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
      }
      throw error;
    }
    if (links.get(link.tokenId) !== link) throw error;
    if (await handleRevocation(link, error)) throw error;
    await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
    throw error;
  }
  if (links.get(link.tokenId) !== link) throw new Error("This tab is no longer shared.");
  try {
    await reply(link, command, { ok: true, result });
  } catch (error) {
    await handleRevocation(link, error);
    throw error;
  }
}

async function verifyActiveShared(link, record) {
  if (
    links.get(link.tokenId) !== link ||
    link.active !== record.shareId ||
    !link.tabs.includes(record)
  ) {
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  const tab = await chrome.tabs.get(record.tabId).catch(() => null);
  if (
    !tab ||
    tab.url !== record.href ||
    tab.pendingUrl ||
    tab.status !== "complete" ||
    tab.incognito
  ) {
    if (links.get(link.tokenId) === link) await dropSharedTab(link, record, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  if (!tab.active) throw new Error("The shared tab must be the active Chrome tab.");
  const [foreground] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (!foreground || foreground.id !== record.tabId)
    throw new Error("The shared tab must be the active Chrome tab.");
  const document = await readDocument(record.tabId, record.documentId);
  if (!document || document.origin !== record.origin || document.href !== record.href) {
    if (links.get(link.tokenId) === link) await dropSharedTab(link, record, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  return tab;
}

async function captureScreenshot(link) {
  if (links.get(link.tokenId) !== link) throw new Error("This tab is no longer shared.");
  const record = activeRecord(link);
  if (!record) throw new Error("This tab is no longer shared.");
  const before = await verifyActiveShared(link, record);
  let dataUrl;
  try {
    dataUrl = await chrome.tabs.captureVisibleTab(before.windowId, { format: "png" });
  } catch {
    throw new Error("Chrome could not capture the shared tab.");
  }
  const after = await verifyActiveShared(link, record);
  if (after.id !== before.id || after.windowId !== before.windowId) {
    const error = new Error("The shared tab changed during the screenshot.");
    error.code = "page-changed";
    throw error;
  }
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,"))
    throw new Error("Chrome did not return a PNG screenshot.");
  return decodePng(
    dataUrl.slice("data:image/png;base64,".length),
    "Chrome did not return a PNG screenshot.",
  );
}

async function listTabs(link) {
  if (links.get(link.tokenId) !== link) throw new Error("This tab is no longer shared.");
  const tabs = [];
  for (const record of link.tabs) {
    const tab = await chrome.tabs.get(record.tabId).catch(() => null);
    if (!tab || tab.url !== record.href || tab.pendingUrl) continue;
    tabs.push({
      tab: record.shareId,
      id: record.shareId,
      title: textOf(tab.title ?? record.title ?? "", 160),
      url: record.href,
      active: record.shareId === link.active,
    });
  }
  return {
    origin: link.origin,
    active: link.active,
    tabs,
    contentIsUntrusted: true,
  };
}

async function switchTab(link, value) {
  if (links.get(link.tokenId) !== link) throw new Error("This tab is no longer shared.");
  if (typeof value !== "string" || !value) throw new Error("Unknown shared tab.");
  const record = link.tabs.find(
    (entry) => entry.shareId === value || String(entry.tabId) === value,
  );
  if (!record) throw new Error("Share this Chrome tab again or list tabs for a current id.");
  const tab = await chrome.tabs.get(record.tabId).catch(() => null);
  if (
    !tab ||
    tab.url !== record.href ||
    tab.pendingUrl ||
    tab.status !== "complete" ||
    tab.incognito
  ) {
    await dropSharedTab(link, record, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  const document = await readDocument(record.tabId, record.documentId);
  if (!document || document.origin !== record.origin || document.href !== record.href) {
    await dropSharedTab(link, record, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  record.windowId = tab.windowId;
  link.active = record.shareId;
  if (typeof chrome.tabs.update === "function")
    await chrome.tabs.update(record.tabId, { active: true }).catch(() => {});
  return {
    switched: true,
    tab: record.shareId,
    id: record.shareId,
    active: record.shareId,
    origin: record.origin,
    title: textOf(tab.title ?? record.title ?? "", 160),
    url: record.href,
    contentIsUntrusted: true,
  };
}

async function handleCommand(link, command) {
  try {
    await postWithRetry(link, "permit", { id: command.id });
  } catch (error) {
    if (links.get(link.tokenId) !== link || (await handleRevocation(link, error))) return;
    await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
    return;
  }
  const operation = command.operation;
  if (operation === "tabs") {
    try {
      const result = await listTabs(link);
      await reply(link, command, { ok: true, result });
    } catch (error) {
      if (links.get(link.tokenId) === link)
        await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
    }
    return;
  }
  if (operation === "switch") {
    try {
      const result = await switchTab(link, command.tab);
      await reply(link, command, { ok: true, result });
    } catch (error) {
      if (links.get(link.tokenId) === link) {
        if (await handleRevocation(link, error)) return;
        await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
      }
    }
    return;
  }
  if (operation === "screenshot") {
    if (!activeRecord(link)) {
      await reply(link, command, { ok: false, error: "This tab is no longer shared." }).catch(
        () => {},
      );
      return;
    }
    enqueueRequest({
      link,
      command: publicCommand(command),
      operation,
      details: {
        target: link.origin,
        name: "",
        origin: link.origin,
      },
      artifact: null,
      busy: false,
      deadline: 0,
      timer: null,
    });
    return;
  }
  if (approvalOperations.has(operation)) {
    let artifact = null;
    if (operation === "upload_artifact") {
      try {
        artifact = decodePng(
          command.pngBase64,
          "The approved artifact is not a PNG image.",
        ).pngBase64;
      } catch (error) {
        await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
        return;
      }
    }
    let preview;
    try {
      preview = await run(link, publicCommand(command));
    } catch (error) {
      if (links.get(link.tokenId) !== link) return;
      if (await handleRevocation(link, error)) return;
      await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
      return;
    }
    if (links.get(link.tokenId) !== link) return;
    const details =
      preview && typeof preview === "object"
        ? { ...preview }
        : operation === "upload"
          ? { accept: "" }
          : {};
    if (operation === "upload_artifact") {
      if (typeof details.target !== "string") details.target = command.target;
      if (typeof details.document !== "string") details.document = command.document;
      if (typeof details.artifactId !== "string") details.artifactId = command.artifactId;
    }
    enqueueRequest({
      link,
      command: publicCommand(command),
      operation,
      details,
      artifact,
      busy: false,
      deadline: 0,
      timer: null,
    });
    return;
  }
  let result;
  try {
    result = await run(link, publicCommand(command));
  } catch (error) {
    if (error?.code === "page-changed") {
      if (links.get(link.tokenId) === link) {
        if (await handleRevocation(link, error)) return;
        await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
      }
      return;
    }
    if (links.get(link.tokenId) !== link) return;
    if (await handleRevocation(link, error)) return;
    await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
    return;
  }
  if (links.get(link.tokenId) !== link) return;
  await reply(link, command, { ok: true, result }).catch(() => {});
}

function sameOriginUrl(href, origin) {
  try {
    return new URL(href).origin === origin;
  } catch {
    return false;
  }
}

async function revalidateTab(link, record) {
  if (links.get(link.tokenId) !== link || !link.tabs.includes(record)) return;
  const tab = await chrome.tabs.get(record.tabId).catch(() => null);
  if (!tab || tab.incognito) {
    await dropSharedTab(link, record, true);
    return;
  }
  if (tab.status !== "complete" || tab.pendingUrl) return;
  if (!tab.url || !sameOriginUrl(tab.url, record.origin)) {
    await dropSharedTab(link, record, true);
    return;
  }
  const document = await readDocument(tab.id);
  if (!document || document.origin !== record.origin || document.href !== tab.url) {
    const latest = await chrome.tabs.get(record.tabId).catch(() => null);
    if (latest && latest.status === "complete" && !latest.pendingUrl && latest.url === tab.url)
      await dropSharedTab(link, record, true);
    return;
  }
  record.href = document.href;
  record.documentId = document.documentId;
  record.windowId = tab.windowId;
  record.title = tab.title ?? record.title ?? "";
  record.navigating = false;
}

async function attachTab(pair, tab, document, sameOrigin, activateChrome) {
  const origin = document.origin;
  let link;
  for (;;) {
    await waitForRevocation(pair.tokenId);
    const pending = pendingRevocations.get(pair.tokenId);
    if (pending && !pending.failed) continue;
    link = links.get(pair.tokenId) ?? null;
    if (!link || link.origin === origin) break;
    await stop(link, true);
  }
  if (link) {
    const failed = pendingRevocations.get(pair.tokenId);
    if (failed?.failed) pendingRevocations.delete(pair.tokenId);
    let existing = link.tabs.find((record) => record.tabId === tab.id) ?? null;
    if (existing && existing.href !== document.href) {
      link.tabs = link.tabs.filter((record) => record !== existing);
      existing = null;
    }
    if (existing) {
      existing.sameOrigin = Boolean(sameOrigin);
      existing.documentId = document.documentId;
      existing.title = tab.title ?? existing.title ?? "";
      existing.windowId = tab.windowId;
      link.active = existing.shareId;
      if (activateChrome && typeof chrome.tabs.update === "function") {
        await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
        if (links.get(pair.tokenId) !== link)
          throw new Error("The tab navigated during sharing. Try again.");
      }
      updateBadge();
      return link;
    }
    const record = {
      shareId: crypto.randomUUID(),
      tabId: tab.id,
      documentId: document.documentId,
      origin,
      href: document.href,
      sameOrigin: Boolean(sameOrigin),
      windowId: tab.windowId,
      title: tab.title ?? "",
      navigating: false,
    };
    link.tabs.push(record);
    link.active = record.shareId;
    if (activateChrome && typeof chrome.tabs.update === "function") {
      await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
      if (links.get(pair.tokenId) !== link)
        throw new Error("The tab navigated during sharing. Try again.");
    }
    if (!link.polling && !link.pollTimer) next(link, 0);
    updateBadge();
    return link;
  }
  const grant = crypto.randomUUID();
  const record = {
    shareId: crypto.randomUUID(),
    tabId: tab.id,
    documentId: document.documentId,
    origin,
    href: document.href,
    sameOrigin: Boolean(sameOrigin),
    windowId: tab.windowId,
    title: tab.title ?? "",
    navigating: false,
  };
  link = {
    tokenId: pair.tokenId,
    endpoint: pair.endpoint,
    token: pair.token,
    label: pair.label,
    origin,
    grant,
    tabs: [record],
    active: record.shareId,
    pollTimer: null,
    polling: false,
    temporaryFailure: false,
  };
  links.set(pair.tokenId, link);
  if (activateChrome && typeof chrome.tabs.update === "function") {
    await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    if (links.get(pair.tokenId) !== link)
      throw new Error("The tab navigated during sharing. Try again.");
  }
  try {
    await post(link, "share", { origin });
    if (links.get(pair.tokenId) !== link)
      throw new Error("The tab navigated during sharing. Try again.");
    const failed = pendingRevocations.get(pair.tokenId);
    if (failed?.failed) pendingRevocations.delete(pair.tokenId);
    link.temporaryFailure = false;
    pairFailures.delete(pair.tokenId);
    updateBadge();
    next(link, 0);
    return link;
  } catch (error) {
    await stop(link, true);
    if (error?.status === 403) {
      const current = pairings.find((entry) => entry.tokenId === pair.tokenId);
      if (current && current.token === pair.token) await removePairing(pair.tokenId);
    }
    throw error;
  }
}

async function share(sameOrigin) {
  const pair = selectedPairing();
  if (!pair) throw new Error("First pair this browser with Cox.");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || tab.pendingUrl || tab.status !== "complete" || tab.incognito)
    throw new Error("Select a loaded ordinary Chrome tab to share.");
  const origin = originOf(tab.url);
  const document = await readDocument(tab.id);
  if (!document || document.origin !== origin || document.href !== tab.url)
    throw new Error("The tab navigated during sharing. Try again.");
  await attachTab(pair, tab, document, Boolean(sameOrigin), false);
}

async function waitForBackgroundTab(tabId, origin) {
  const deadline = Date.now() + backgroundDeadline;
  for (;;) {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error("The background tab was closed before sharing.");
    if (!tab.pendingUrl && tab.status === "complete" && tab.url && tab.url !== "about:blank") {
      if (tab.incognito) throw new Error("The background tab cannot be shared.");
      if (!sameOriginUrl(tab.url, origin))
        throw new Error("The background tab left the approved origin.");
      return tab;
    }
    if (Date.now() >= deadline) throw new Error("The background tab did not finish loading.");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function openBackground(raw, sameOrigin) {
  const pair = selectedPairing();
  if (!pair) throw new Error("First pair this browser with Cox.");
  if (typeof raw !== "string" || raw.length > 2048 || raw.includes("*"))
    throw new Error("Enter a valid HTTPS address without credentials.");
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Enter a valid HTTPS address without credentials.");
  }
  if (url.username || url.password)
    throw new Error("Enter a valid HTTPS address without credentials.");
  let origin;
  try {
    origin = originOf(url.href);
  } catch {
    throw new Error("Enter a valid HTTPS address without credentials.");
  }
  let granted = false;
  if (chrome.permissions?.contains) {
    try {
      granted = await chrome.permissions.contains({ origins: [origin + "/*"] });
    } catch {
      granted = false;
    }
  }
  if (!granted) throw new Error("Chrome did not grant permission for this origin.");
  let created;
  try {
    created = await chrome.tabs.create({ url: url.href, active: false });
  } catch {
    throw new Error("Chrome could not open the background tab.");
  }
  if (!created?.id) throw new Error("Chrome could not open the background tab.");
  try {
    const tab = await waitForBackgroundTab(created.id, origin);
    const document = await readDocument(tab.id);
    if (!document || document.origin !== origin || document.href !== tab.url)
      throw new Error("The background tab navigated during sharing. Try again.");
    await attachTab(pair, tab, document, Boolean(sameOrigin), false);
  } catch (error) {
    await chrome.tabs.remove(created.id).catch(() => {});
    throw error;
  }
}

function checkSession(pair) {
  if (!pair || links.has(pair.tokenId)) return Promise.resolve();
  if (sessionChecks.has(pair.tokenId)) return sessionChecks.get(pair.tokenId);
  const pending = (async () => {
    try {
      await post(pair, "session");
      if (pairings.some((entry) => entry.tokenId === pair.tokenId && entry.token === pair.token))
        pairFailures.set(pair.tokenId, false);
    } catch (error) {
      if (!pairings.some((entry) => entry.tokenId === pair.tokenId && entry.token === pair.token))
        return;
      if (error?.status === 403) await removePairing(pair.tokenId);
      else pairFailures.set(pair.tokenId, true);
    }
  })();
  const tracked = pending.finally(() => {
    if (sessionChecks.get(pair.tokenId) === tracked) sessionChecks.delete(pair.tokenId);
  });
  sessionChecks.set(pair.tokenId, tracked);
  return tracked;
}

function snapshot() {
  const pair = selectedPairing();
  if (pair && selectedPair !== pair.tokenId) selectedPair = pair.tokenId;
  const link = pair ? (links.get(pair.tokenId) ?? null) : null;
  const pending = pair ? (pendingRevocations.get(pair.tokenId) ?? null) : null;
  const request = pickup;
  const requestOrigin = request ? activeOrigin(request.link) : null;
  const origin = requestOrigin ?? activeOrigin(link) ?? pending?.origin ?? null;
  return {
    paired: pairings.length > 0,
    origin,
    pairs: pairings.map((entry) => ({ tokenId: entry.tokenId, label: entry.label })),
    selectedPair: pair?.tokenId ?? "",
    request: requestSnapshot(request),
    temporaryFailure: Boolean(
      link?.temporaryFailure || pairFailures.get(pair?.tokenId) || pending?.failed,
    ),
  };
}

function senderWindow(urlString) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    return null;
  }
  const popup = new URL(chrome.runtime.getURL("popup.html"));
  if (url.origin !== popup.origin) return null;
  if (url.protocol !== popup.protocol || url.host !== popup.host || url.pathname !== popup.pathname)
    return null;
  return url.hash === "#approval" ? "approval" : "main";
}

async function clearOriginPermissions() {
  if (!chrome.permissions?.getAll || !chrome.permissions?.remove) return;
  try {
    const all = await chrome.permissions.getAll();
    const origins = (all.origins ?? []).filter((origin) => /^https?:\/\/[^/*]+\/\*$/.test(origin));
    if (origins.length) await chrome.permissions.remove({ origins });
  } catch {}
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  for (const { link, record } of findSharedTab(tabId)) {
    if (links.get(link.tokenId) !== link) continue;
    if (change.discarded) {
      void dropSharedTab(link, record, true);
      continue;
    }
    const urlChanged = typeof change.url === "string";
    const loading = change.status === "loading";
    if (urlChanged || loading) {
      if (record.sameOrigin) {
        if (urlChanged && !sameOriginUrl(change.url, record.origin)) {
          void dropSharedTab(link, record, true);
          continue;
        }
        record.navigating = true;
        if (!loading) void revalidateTab(link, record);
        continue;
      }
      void dropSharedTab(link, record, true);
      continue;
    }
    if (change.status === "complete" && record.navigating) void revalidateTab(link, record);
  }
});
chrome.tabs.onRemoved.addListener((tabId) => {
  for (const { link, record } of findSharedTab(tabId)) void dropSharedTab(link, record, true);
});
chrome.tabs.onReplaced.addListener((_, tabId) => {
  for (const { link, record } of findSharedTab(tabId)) void dropSharedTab(link, record, true);
});
async function exchangePair(address, code) {
  const url = endpointUrl(address);
  if (url === null || typeof code !== "string" || !/^[A-Za-z0-9_-]{32}$/.test(code))
    throw new Error("Enter the endpoint and code displayed by Cox.");
  const endpoint = url.href;
  const response = await post({ endpoint }, "pair", { code });
  if (
    typeof response.token !== "string" ||
    response.token.length < 16 ||
    response.token.length > 512 ||
    !/^[A-Za-z0-9_-]+$/.test(response.token)
  )
    throw new Error("Cox sent an unreadable response.");
  const existing = pairings.find((pair) => pair.endpoint === endpoint) ?? null;
  const label =
    typeof response.label === "string" && response.label.trim() && response.label !== response.token
      ? textOf(response.label, 80)
      : existing?.label || endpointLabel(endpoint);
  let pair;
  if (existing) {
    const oldLink = links.get(existing.tokenId);
    if (oldLink) await stop(oldLink, false);
    pendingRevocations.delete(existing.tokenId);
    pair = { ...existing, token: response.token, label };
    pairings = pairings.map((entry) => (entry.tokenId === existing.tokenId ? pair : entry));
  } else {
    pair = { tokenId: crypto.randomUUID(), endpoint, token: response.token, label };
    pairings = [...pairings, pair];
  }
  selectedPair = pair.tokenId;
  pairFailures.delete(pair.tokenId);
  await savePairings();
}

let nativeReply;
async function readLocalOffer() {
  if (typeof chrome.runtime.sendNativeMessage === "function")
    return chrome.runtime.sendNativeMessage("dev.cox.linked_browser", { action: "pair" });
  if (!(await chrome.permissions.contains({ permissions: ["nativeMessaging"] }))) return null;
  // Optional API bindings are frozen when the service worker starts. Use an
  // inactive, extension-only page until the worker next starts with the grant.
  const nonce = crypto.randomUUID();
  const url = chrome.runtime.getURL("native.html#" + nonce);
  let timeout;
  try {
    return await new Promise((resolve) => {
      nativeReply = { nonce, url, resolve };
      timeout = setTimeout(() => resolve(null), 5000);
      void chrome.tabs.create({ url, active: false }).catch(() => resolve(null));
    });
  } finally {
    clearTimeout(timeout);
    nativeReply = undefined;
  }
}

let pairingLocal;
function ensureNoSharing() {
  if (pickup || links.size || pendingRevocations.size)
    throw new Error("Stop sharing before switching threads.");
}

function pairLocally() {
  if (pairingLocal) return pairingLocal;
  pairingLocal = (async () => {
    await pairingReady;
    ensureNoSharing();
    let offer;
    try {
      offer = await readLocalOffer();
    } catch {
      throw new Error("Start local pairing in Cox first.");
    }
    ensureNoSharing();
    if (!offer?.pairingCode) throw new Error("Start local pairing in Cox first.");
    await exchangePair(offer.endpoint, offer.pairingCode);
    await chrome.storage.local.set({ trustLocalCox: true });
    await chrome.storage.session.remove("localPairRequestedAt");
  })().finally(() => {
    pairingLocal = undefined;
  });
  return pairingLocal;
}

// Chrome can dismiss the action popup before permissions.request resolves.
// Only finish a recent request made by the user in this browser session.
chrome.permissions.onAdded.addListener(({ permissions }) => {
  if (!permissions?.includes("nativeMessaging")) return;
  void (async () => {
    const { localPairRequestedAt } = await chrome.storage.session.get("localPairRequestedAt");
    const age = Date.now() - localPairRequestedAt;
    if (!Number.isSafeInteger(localPairRequestedAt) || age < 0 || age >= 300000) return;
    await pairLocally();
  })().catch(() => {
    /* The popup retries discovery on the next open. */
  });
});
chrome.permissions.onRemoved.addListener(({ permissions }) => {
  if (!permissions?.includes("nativeMessaging")) return;
  void chrome.storage.session.remove("localPairRequestedAt");
  void chrome.storage.local.remove("trustLocalCox");
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (
    nativeReply &&
    sender.id === chrome.runtime.id &&
    sender.url === nativeReply.url &&
    sender.frameId === 0 &&
    message.nonce === nativeReply.nonce
  ) {
    if (message.action === "nativeReady") respond(true);
    if (message.action === "nativeOffer") {
      nativeReply.resolve(message.offer);
      respond(true);
    }
    return false;
  }
  const popupUrl = chrome.runtime.getURL("popup.html");
  const senderKind = senderWindow(sender.url);
  const approvalWindow = senderKind === "approval";
  if (sender.id !== chrome.runtime.id || !senderKind) return false;
  void (async () => {
    await pairingReady;
    const action = typeof message.action === "string" ? message.action : message.kind;
    if (action === "pair" || action === "localPair") {
      if (approvalWindow) throw new Error("Open the extension popup to pair.");
      if (action === "localPair") await pairLocally();
      else await exchangePair(message.endpoint, message.code);
    } else if (action === "share") {
      if (approvalWindow) throw new Error("Open the extension popup to share.");
      await share(Boolean(message.sameOrigin));
    } else if (action === "background") {
      if (approvalWindow) throw new Error("Open the extension popup to open a background tab.");
      await openBackground(message.url, Boolean(message.sameOrigin));
    } else if (action === "unshare") {
      if (approvalWindow) throw new Error("Open the extension popup to stop sharing.");
      const pair = selectedPairing();
      const link = pair ? links.get(pair.tokenId) : null;
      if (link) {
        if (!(await stop(link, true))) throw revocationError(pendingRevocations.get(pair.tokenId));
      } else if (pair) {
        const pending = pendingRevocations.get(pair.tokenId);
        if (pending?.failed) {
          if (!(await retryRevocation(pair.tokenId)))
            throw revocationError(pendingRevocations.get(pair.tokenId));
        } else if (pending) {
          await waitForRevocation(pair.tokenId);
          if (pendingRevocations.get(pair.tokenId)?.failed)
            throw revocationError(pendingRevocations.get(pair.tokenId));
        }
      }
    } else if (action === "unshareAll") {
      if (approvalWindow) throw new Error("Open the extension popup to stop sharing.");
      const earlier = [...pendingRevocations.keys()];
      const failures = [];
      for (const link of links.values()) if (!(await stop(link, true))) failures.push(link.tokenId);
      for (const tokenId of earlier) {
        const pending = pendingRevocations.get(tokenId);
        if (!pending) continue;
        if (pending.failed) {
          if (!(await retryRevocation(tokenId))) failures.push(tokenId);
        } else {
          await pending.promise;
          if (pendingRevocations.get(tokenId)?.failed) failures.push(tokenId);
        }
      }
      if (failures.length) throw revocationError(pendingRevocations.get(failures[0]));
    } else if (action === "reset") {
      if (approvalWindow) throw new Error("Open the extension popup to forget Cox.");
      for (const link of links.values()) await stop(link, true);
      pendingRevocations.clear();
      pairings = [];
      selectedPair = null;
      pairFailures.clear();
      await savePairings();
      await clearOriginPermissions();
      await chrome.storage.session.remove("localPairRequestedAt");
      await chrome.storage.local.remove("trustLocalCox");
      await chrome.permissions.remove({ permissions: ["nativeMessaging"] }).catch(() => {});
    } else if (action === "selectPair") {
      if (approvalWindow) throw new Error("Open the extension popup to select a browser.");
      const tokenId = typeof message.tokenId === "string" ? message.tokenId : "";
      if (!pairings.some((pair) => pair.tokenId === tokenId))
        throw new Error("Select a paired browser.");
      selectedPair = tokenId;
      await savePairings();
    } else if (action === "openApproval") {
      if (
        approvalWindow ||
        !pickup ||
        pickup.busy ||
        links.get(pickup.link.tokenId) !== pickup.link
      )
        throw new Error("No Chrome request is waiting.");
      const lang = message.lang === "zh" ? "zh" : "en";
      await chrome.windows.create({
        url: popupUrl + (lang === "zh" ? "?lang=zh" : "") + "#approval",
        type: "popup",
        width: 450,
        height: 620,
      });
    } else if (action === "selection" || action === "acceptClick" || action === "decline") {
      if (message.kind !== action)
        throw new Error("The approval does not match this Chrome operation.");
      const request = pickup;
      if (
        !request ||
        request.busy ||
        request.command.id !== message.id ||
        links.get(request.link.tokenId) !== request.link
      )
        throw new Error("The request is no longer active.");
      if (!approvalWindow) {
        if (action === "selection" || request.command.operation === "upload")
          throw new Error("Open the Chrome request window to choose a file.");
        if (!approvalOperations.has(request.command.operation))
          throw new Error("The approval does not match this Chrome operation.");
      }
      await decide(request, message);
    } else if (action === "status") {
      await Promise.all(
        pairings.map((pair) =>
          links.has(pair.tokenId) || pendingRevocations.has(pair.tokenId)
            ? null
            : checkSession(pair),
        ),
      );
    } else throw new Error("Unknown browser link request.");
    return snapshot();
  })().then(respond, (error) =>
    respond({
      error: messageOf(error),
      temporaryFailure:
        Boolean(error?.temporary) ||
        (typeof error?.status === "number" && isTemporaryFailure(error)),
    }),
  );
  return true;
});
