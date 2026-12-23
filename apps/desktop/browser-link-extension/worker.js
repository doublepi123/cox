const requestDeadline = 4_000;
const pickerDeadline = 90_000;
const retryDelay = 1_200;
const maximumBytes = 4 * 1024 * 1024;
const extensions = new Set(["pdf", "png", "jpg", "jpeg", "webp", "gif", "txt", "csv"]);
let active = null;
let pairing = null;
let pickup = null;
let pollTimer = null;
let polling = null;
let temporaryFailure = false;
let sessionCheck = null;
const pairingReady = chrome.storage.session.get("pairing").then((state) => {
  pairing = state.pairing ?? null;
  return chrome.action.setBadgeText({ text: "" });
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

async function savePairing(pair) {
  pairing = pair;
  if (pair) await chrome.storage.session.set({ pairing: pair });
  else await chrome.storage.session.remove("pairing");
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

async function handleRevocation(link, error) {
  const kind = revocationOf(error);
  if (!kind) return false;
  if (active === link) await stop(link, false);
  if (kind === "pairing" && pairing?.token === link.token) await savePairing(null);
  temporaryFailure = false;
  return true;
}

async function run(link, command, approval) {
  if (active !== link) throw new Error("This tab is no longer shared.");
  const tab = await chrome.tabs.get(link.tabId).catch(() => null);
  if (
    active !== link ||
    !tab ||
    tab.url !== link.href ||
    tab.pendingUrl ||
    tab.status !== "complete"
  ) {
    if (active === link) await stop(link, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  let returned;
  try {
    returned = await chrome.scripting.executeScript({
      target: { tabId: link.tabId, documentIds: [link.documentId] },
      world: "ISOLATED",
      func: operate,
      args: [link.origin, link.href, link.grant, command, approval ?? null],
    });
  } catch {
    if (active === link) await stop(link, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  if (active !== link || returned.length !== 1 || returned[0].documentId !== link.documentId) {
    if (active === link) await stop(link, true);
    const error = new Error("The shared page changed. Share it again.");
    error.code = "page-changed";
    throw error;
  }
  const result = returned[0].result;
  if (!result?.ok) {
    if (result?.code === "page-changed" && active === link) await stop(link, true);
    const error = new Error(result?.error ?? "The Chrome operation failed.");
    if (result?.code) error.code = result.code;
    throw error;
  }
  return result.value;
}

function operate(origin, href, grant, command, approval) {
  const fail = (error, code) => (code ? { ok: false, error, code } : { ok: false, error });
  const done = (value) => ({ ok: true, value });
  if (location.origin !== origin || location.href !== href || window !== window.top) {
    delete globalThis.coxLinkedBrowserDocument;
    return fail("The shared page changed. Share it again.", "page-changed");
  }

  const cache = (globalThis.coxLinkedBrowserDocument ??= { grant, refs: new Map() });
  if (cache.grant !== grant) {
    cache.grant = grant;
    cache.refs.clear();
  }
  const fieldRoles = new Set([
    "button",
    "link",
    "textbox",
    "searchbox",
    "checkbox",
    "radio",
    "status",
    "alert",
    "heading",
    "listitem",
    "img",
  ]);
  const verificationRoles = new Set(["status", "alert", "heading", "listitem", "img"]);
  const textInputs = new Set(["text", "search", "email", "tel", "url", "number"]);
  const normalize = (value) => value.replace(/\s+/g, " ").trim();
  const clean = (value) =>
    normalize(value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")).slice(0, 160);
  const sensitiveKey =
    /token|secret|password|passwd|pwd|pass|code|key|auth|session|sig|signature|credential|jwt|cookie|bearer|csrf|xsrf/i;
  const displayDestination = (url) => {
    let display = url.origin + url.pathname;
    if (url.search) {
      const parts = url.search
        .slice(1)
        .split("&")
        .map((part) => {
          const separator = part.indexOf("=");
          const rawKey = separator < 0 ? part : part.slice(0, separator);
          let key = rawKey;
          try {
            key = decodeURIComponent(rawKey.replace(/\+/g, " "));
          } catch {}
          return separator >= 0 && sensitiveKey.test(key) ? rawKey + "=[hidden]" : part;
        });
      display += "?" + parts.join("&");
    }
    if (url.hash) {
      const value = url.hash.slice(1);
      let decoded = value;
      try {
        decoded = decodeURIComponent(value);
      } catch {}
      display +=
        sensitiveKey.test(decoded) || decoded.includes("=") || decoded.length > 24
          ? "#[hidden]"
          : "#" + value;
    }
    display = display.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, "");
    return display.length > 300 ? display.slice(0, 297) + "..." : display;
  };
  const visible = (element) => {
    if (
      !element.isConnected ||
      !element.getClientRects().length ||
      element.closest("[hidden],[inert],[aria-hidden=true]") ||
      (typeof element.checkVisibility === "function" &&
        !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
    )
      return false;
    const style = getComputedStyle(element);
    return style.visibility === "visible" && style.display !== "none" && style.opacity !== "0";
  };
  const roleOf = (element) => {
    if (element instanceof HTMLInputElement) {
      if (element.type === "file") return "file";
      if (
        element.type === "password" ||
        element.type === "hidden" ||
        /password|one-time-code|cc-|webauthn/i.test(element.autocomplete)
      )
        return null;
      if (textInputs.has(element.type)) return "textbox";
      if (["checkbox", "radio"].includes(element.type)) return element.type;
      if (["button", "submit"].includes(element.type)) return "button";
      return null;
    }
    if (element instanceof HTMLTextAreaElement) return "textbox";
    if (element instanceof HTMLButtonElement) return "button";
    if (element instanceof HTMLAnchorElement && element.hasAttribute("href")) return "link";
    if (/^H[1-6]$/.test(element.tagName)) return "heading";
    if (element.tagName === "OUTPUT") return "status";
    if (element instanceof HTMLLIElement) return "listitem";
    if (element instanceof HTMLImageElement) return "img";
    const role = element.getAttribute("role");
    return fieldRoles.has(role) ? role : null;
  };
  const nameOf = (element) => {
    if (element instanceof HTMLImageElement) return clean(element.alt);
    const labelledBy = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .slice(0, 6)
      .map((id) => document.getElementById(id)?.innerText ?? "")
      .join(" ");
    const labels = element.labels
      ? Array.from(element.labels)
          .map((label) => label.innerText)
          .join(" ")
      : "";
    const direct =
      element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
        ? ""
        : element.innerText;
    return clean(
      element.getAttribute("aria-label") ||
        labelledBy ||
        labels ||
        direct ||
        element.getAttribute("placeholder") ||
        "",
    );
  };
  const verifiedName = (element) =>
    element instanceof HTMLImageElement ? element.alt : (element.innerText ?? "");
  const candidates = () =>
    Array.from(
      document.querySelectorAll(
        "button,a[href],input,textarea,[role],output,h1,h2,h3,h4,h5,h6,li,img[alt]",
      ),
    ).slice(0, 2500);
  if (command.operation === "inspect") {
    cache.refs.clear();
    const elements = [];
    for (const element of candidates()) {
      const role = roleOf(element);
      if (!role || !visible(element)) continue;
      const ref = crypto.randomUUID();
      const name = nameOf(element);
      cache.refs.set(ref, { element, role, name });
      elements.push({
        ref,
        role,
        name,
        disabled: element.matches(":disabled,[aria-disabled=true]"),
      });
      if (elements.length >= 150) break;
    }
    return done({ origin, elements, contentIsUntrusted: true });
  }
  if (command.operation === "verify") {
    const expected = clean(command.text);
    const pinned = command.ref ? cache.refs.get(command.ref) : null;
    const matches = (command.ref ? (pinned ? [pinned.element] : []) : candidates()).filter(
      (entry) => {
        const role = roleOf(entry);
        return (
          role &&
          verificationRoles.has(role) &&
          (!command.role || command.role === role) &&
          visible(entry) &&
          expected.length > 0 &&
          normalize(
            verifiedName(entry).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " "),
          ) === expected
        );
      },
    );
    return done({
      origin,
      verified: matches.length === 1,
      matches: matches.length,
      basis: "visible semantic text or image alternative text",
      contentIsUntrusted: true,
    });
  }
  const entry = cache.refs.get(command.ref);
  if (!entry) return fail("Inspect the shared page again for current element references.");
  const { element, role, name } = entry;
  if (
    !visible(element) ||
    element.matches(":disabled,[aria-disabled=true]") ||
    role !== roleOf(element) ||
    name !== nameOf(element)
  )
    return fail("The referenced element changed. Inspect the shared page again.");
  if (command.operation === "click") {
    if (
      !["button", "link", "checkbox", "radio"].includes(role) ||
      !(element instanceof HTMLElement)
    )
      return fail("This element does not support linked browser click.");
    let destination = "";
    let destinationKind = "";
    if (element instanceof HTMLAnchorElement) {
      const target = new URL(element.href, location.href);
      if (
        target.origin !== origin ||
        target.username ||
        target.password ||
        (element.target && element.target !== "_self") ||
        element.hasAttribute("download")
      )
        return fail("This link leaves the approved document scope.");
      destination = target.href;
      destinationKind = "link";
    } else if (
      element.form &&
      ((element instanceof HTMLButtonElement && element.type === "submit") ||
        (element instanceof HTMLInputElement && element.type === "submit"))
    ) {
      const target = new URL(
        element.getAttribute("formaction") ?? element.form.action,
        location.href,
      );
      const targetFrame = element.getAttribute("formtarget") ?? element.form.target;
      if (
        target.origin !== origin ||
        target.username ||
        target.password ||
        (targetFrame && targetFrame !== "_self")
      )
        return fail("This form leaves the approved document scope.");
      destination = target.href;
      destinationKind = "form";
    }
    if (!name) return fail("Unlabelled controls cannot be approved for linked-browser click.");
    if (!approval)
      return done({
        name,
        role,
        destination,
        destinationLabel: destination ? displayDestination(new URL(destination)) : "",
        destinationKind,
      });
    cache.refs.clear();
    if (
      approval.kind !== "click" ||
      approval.name !== name ||
      approval.role !== role ||
      approval.destination !== destination ||
      approval.destinationKind !== destinationKind
    )
      return fail("The click target changed after approval was requested.");
    element.click();
    return done({ dispatched: true });
  }
  if (command.operation === "fill") {
    if (
      role !== "textbox" ||
      !(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) ||
      element.readOnly ||
      /password|one-time-code|cc-|webauthn/i.test(element.autocomplete)
    )
      return fail("Only visible, ordinary text fields may be filled.");
    const prototype =
      element instanceof HTMLInputElement
        ? HTMLInputElement.prototype
        : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, command.value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return done({ matched: element.value === command.value });
  }
  if (command.operation === "upload") {
    if (role !== "file" || !(element instanceof HTMLInputElement) || element.webkitdirectory)
      return fail("The selected element is not an ordinary file input.");
    if (!name) return fail("Unlabelled file inputs cannot receive files.");
    const originalAccept = element.accept.slice(0, 240);
    if (!approval) return done({ name, accept: originalAccept });
    cache.refs.clear();
    if (approval.kind !== "upload" || approval.name !== name || approval.accept !== originalAccept)
      return fail("The file target changed since you opened the chooser.");
    const upload = approval.file;
    const accept = element.accept
      .toLowerCase()
      .split(",")
      .map((type) => type.trim())
      .filter(Boolean);
    const fileName = upload.name.toLowerCase();
    const mime = upload.type.toLowerCase();
    if (
      accept.length &&
      !accept.some((type) =>
        type.startsWith(".")
          ? fileName.endsWith(type)
          : type.endsWith("/*")
            ? mime.startsWith(type.slice(0, -1))
            : mime === type,
      )
    )
      return fail("The file type does not match this input.");
    const data = Uint8Array.from(atob(upload.data), (character) => character.charCodeAt(0));
    const file = new File([data], upload.name, { type: upload.type });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    element.files = transfer.files;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return done({ selected: true, verified: false });
  }
  return fail("Unsupported browser link operation.");
}

async function stop(link, tell) {
  if (!link || active !== link) return;
  active = null;
  clearTimeout(pollTimer);
  pollTimer = null;
  temporaryFailure = false;
  if (pickup?.link === link) {
    clearTimeout(pickup.timer);
    pickup = null;
  }
  await chrome.action.setBadgeText({ text: "" });
  if (tell) await post(link, "revoke").catch(() => {});
}

function next(link, delay) {
  clearTimeout(pollTimer);
  pollTimer = setTimeout(() => void poll(link), delay);
}

async function reply(link, command, result) {
  for (let attempt = 0; ; attempt += 1) {
    if (active !== link) return false;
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

async function poll(link) {
  if (active !== link || polling === link) return;
  polling = link;
  try {
    let command;
    try {
      ({ command } = await post(link, "next"));
    } catch (error) {
      if (active !== link) return;
      if (await handleRevocation(link, error)) return;
      temporaryFailure = true;
      next(link, retryDelay);
      return;
    }
    if (active !== link) return;
    temporaryFailure = false;
    if (command) await handleCommand(link, command);
    if (active === link) next(link, 450);
  } finally {
    if (polling === link) polling = null;
  }
}

async function handleCommand(link, command) {
  try {
    await postWithRetry(link, "permit", { id: command.id });
  } catch (error) {
    if (active !== link || (await handleRevocation(link, error))) return;
    await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
    return;
  }
  let result;
  try {
    result = await run(link, command);
  } catch (error) {
    if (error?.code === "page-changed") {
      if (active === link) await stop(link, true);
      return;
    }
    if (active !== link) return;
    await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
    return;
  }
  if (active !== link) return;
  if (["upload", "click"].includes(command.operation)) {
    await chrome.action.setBadgeText({
      text: command.operation === "upload" ? "FILE" : "ASK",
    });
    if (active !== link) return;
    const request = {
      link,
      command,
      ...result,
      busy: false,
      deadline: Date.now() + pickerDeadline,
      timer: null,
    };
    request.timer = setTimeout(() => {
      if (pickup !== request || request.busy || active !== link) return;
      expirePickup(request);
    }, pickerDeadline);
    pickup = request;
    return;
  }
  await reply(link, command, { ok: true, result }).catch(() => {});
}

function releasePickup(request) {
  if (pickup !== request) return;
  clearTimeout(request.timer);
  request.timer = null;
  request.busy = false;
  pickup = null;
  if (active === request.link) void chrome.action.setBadgeText({ text: "ON" });
}

function expirePickup(request) {
  if (pickup !== request || request.busy) return;
  const { link, command } = request;
  releasePickup(request);
  void reply(link, command, { ok: false, error: "The approval request expired." }).catch(() => {});
}

function rescheduleExpiry(request) {
  if (pickup !== request || active !== request.link) return;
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
  if (request.busy) throw new Error("The request is no longer active.");
  if (message.kind === "selection") {
    if (command.operation !== "upload")
      throw new Error("The approval does not match this Chrome operation.");
    validateUploadFile(message.file);
  } else if (message.kind === "acceptClick") {
    if (command.operation !== "click")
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
      if (isTemporaryFailure(error) && pickup === request && active === link) {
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
    if (isTemporaryFailure(error) && pickup === request && active === link) {
      request.busy = false;
      rescheduleExpiry(request);
    } else {
      const revoked = await handleRevocation(link, error);
      if (!revoked && active === link && pickup === request) {
        releasePickup(request);
        await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
      }
    }
    throw error;
  }
  if (active !== link) throw new Error("This tab is no longer shared.");
  releasePickup(request);
  const approval =
    message.kind === "acceptClick"
      ? {
          kind: "click",
          name: request.name,
          role: request.role,
          destination: request.destination,
          destinationKind: request.destinationKind,
        }
      : { kind: "upload", name: request.name, accept: request.accept, file: message.file };
  let result;
  try {
    result = await run(link, command, approval);
  } catch (error) {
    if (error?.code === "page-changed") {
      if (active === link) await stop(link, true);
      throw error;
    }
    if (active !== link) throw error;
    if (await handleRevocation(link, error)) throw error;
    await reply(link, command, { ok: false, error: messageOf(error) }).catch(() => {});
    throw error;
  }
  if (active !== link) throw new Error("This tab is no longer shared.");
  try {
    await reply(link, command, { ok: true, result });
  } catch (error) {
    await handleRevocation(link, error);
    throw error;
  }
}

async function share() {
  if (!pairing) throw new Error("First pair this browser with Cox.");
  const pair = pairing;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || tab.pendingUrl || tab.status !== "complete" || tab.incognito)
    throw new Error("Select a loaded ordinary Chrome tab to share.");
  const origin = originOf(tab.url);
  if (active) await stop(active, true);
  const [document] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, frameIds: [0] },
    world: "ISOLATED",
    func: probe,
  });
  if (
    !document?.documentId ||
    document.result?.origin !== origin ||
    document.result.href !== tab.url
  )
    throw new Error("The tab navigated during sharing. Try again.");
  const link = {
    ...pair,
    tabId: tab.id,
    documentId: document.documentId,
    origin,
    href: tab.url,
    grant: crypto.randomUUID(),
  };
  active = link;
  try {
    await post(link, "share", { origin });
    if (active !== link) throw new Error("The tab navigated during sharing. Try again.");
    temporaryFailure = false;
    await chrome.action.setBadgeText({ text: "ON" });
    next(link, 0);
  } catch (error) {
    await stop(link, true);
    if (error?.status === 403 && pairing?.token === link.token) await savePairing(null);
    throw error;
  }
}

function checkSession() {
  const tested = pairing;
  if (!tested || active) return null;
  if (sessionCheck) return sessionCheck;
  const pending = (async () => {
    try {
      await post(tested, "session");
      if (pairing === tested) temporaryFailure = false;
    } catch (error) {
      if (pairing !== tested) return;
      if (error?.status === 403) {
        await savePairing(null);
        temporaryFailure = false;
      } else temporaryFailure = true;
    }
  })();
  const tracked = pending.finally(() => {
    if (sessionCheck === tracked) sessionCheck = null;
  });
  sessionCheck = tracked;
  return tracked;
}

function snapshot() {
  return {
    paired: Boolean(pairing),
    origin: active?.origin ?? null,
    request: pickup
      ? {
          id: pickup.command.id,
          name: pickup.name,
          operation: pickup.command.operation,
          destination: pickup.destinationLabel ?? "",
          destinationKind: pickup.destinationKind ?? "",
          accept: pickup.accept ?? "",
        }
      : null,
    temporaryFailure,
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
  if (url.protocol !== popup.protocol || url.host !== popup.host || url.pathname !== popup.pathname)
    return null;
  return url.hash === "#approval" ? "approval" : "main";
}

chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (tabId === active?.tabId && (change.url || change.status === "loading" || change.discarded))
    void stop(active, true);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === active?.tabId) void stop(active, true);
});
chrome.tabs.onReplaced.addListener((_, tabId) => {
  if (tabId === active?.tabId) void stop(active, true);
});
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const popupUrl = chrome.runtime.getURL("popup.html");
  const senderKind = senderWindow(sender.url);
  const approvalWindow = senderKind === "approval";
  if (sender.id !== chrome.runtime.id || !senderKind) return false;
  void (async () => {
    await pairingReady;
    if (message.kind === "pair") {
      const url = new URL(message.endpoint);
      if (
        url.protocol !== "http:" ||
        url.hostname !== "127.0.0.1" ||
        !url.port ||
        url.pathname !== "/cox-browser-link" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        typeof message.code !== "string" ||
        !/^[A-Za-z0-9_-]{32}$/.test(message.code)
      )
        throw new Error("Enter the endpoint and code displayed by Cox.");
      const endpoint = url.href;
      if (active) await stop(active, true);
      const { token } = await post({ endpoint }, "pair", { code: message.code });
      await savePairing({ endpoint, token });
      temporaryFailure = false;
    } else if (message.kind === "share") await share();
    else if (message.kind === "unshare") await stop(active, true);
    else if (message.kind === "reset") {
      await stop(active, true);
      await savePairing(null);
      temporaryFailure = false;
    } else if (message.kind === "openApproval") {
      if (!pickup || pickup.busy || !active || approvalWindow)
        throw new Error("No Chrome request is waiting.");
      const lang = message.lang === "zh" ? "zh" : "en";
      await chrome.windows.create({
        url: popupUrl + (lang === "zh" ? "?lang=zh" : "") + "#approval",
        type: "popup",
        width: 450,
        height: 420,
      });
    } else if (["selection", "acceptClick", "decline"].includes(message.kind)) {
      const request = pickup;
      if (
        !approvalWindow ||
        !request ||
        request.busy ||
        request.command.id !== message.id ||
        active !== request.link
      )
        throw new Error("The request is no longer active.");
      await decide(request, message);
    } else if (message.kind === "status") {
      if (pairing && !active) await checkSession();
      else if (!pairing) temporaryFailure = false;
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
