const requestDeadline = 4_000;
const pickerDeadline = 90_000;
const maximumBytes = 4 * 1024 * 1024;
const extensions = new Set(["pdf", "png", "jpg", "jpeg", "webp", "gif", "txt", "csv"]);
let active = null;
let pairing = null;
let pickup = null;
let pollTimer = null;
let inFlight = null;
const pairingReady = chrome.storage.session.get("pairing").then((state) => {
  pairing = state.pairing ?? null;
  return chrome.action.setBadgeText({ text: "" });
});

async function savePairing(pair) {
  pairing = pair;
  if (pair) await chrome.storage.session.set({ pairing: pair });
  else await chrome.storage.session.remove("pairing");
}

async function post(link, path, data = {}) {
  const response = await fetch(link.endpoint + "/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: link.token, grant: link.grant, ...data }),
    cache: "no-store",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(requestDeadline),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "The Cox browser link is not available.");
  return result;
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

async function run(link, command, approval) {
  if (active !== link) throw new Error("This tab is no longer shared.");
  const tab = await chrome.tabs.get(link.tabId);
  if (active !== link || tab.url !== link.href || tab.pendingUrl || tab.status !== "complete")
    throw new Error("The shared page changed. Share it again.");
  const returned = await chrome.scripting.executeScript({
    target: { tabId: link.tabId, documentIds: [link.documentId] },
    world: "ISOLATED",
    func: operate,
    args: [link.origin, link.href, link.grant, command, approval ?? null],
  });
  if (active !== link || returned.length !== 1 || returned[0].documentId !== link.documentId)
    throw new Error("The Chrome operation did not run in the shared document.");
  const result = returned[0].result;
  if (!result?.ok) throw new Error(result?.error ?? "The Chrome operation failed.");
  return result.value;
}

function operate(origin, href, grant, command, approval) {
  const fail = (error) => ({ ok: false, error });
  const done = (value) => ({ ok: true, value });
  if (location.origin !== origin || location.href !== href || window !== window.top)
    return fail("The shared page changed. Share it again.");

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
  const visible = (element) => {
    if (
      !element.isConnected ||
      !element.getClientRects().length ||
      element.closest("[hidden],[inert],[aria-hidden=true]")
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
    if (element instanceof HTMLAnchorElement) {
      const target = new URL(element.href, location.href);
      if (
        target.origin !== origin ||
        (element.target && element.target !== "_self") ||
        element.hasAttribute("download")
      )
        return fail("This link leaves the approved document scope.");
      destination = target.href;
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
      if (target.origin !== origin || (targetFrame && targetFrame !== "_self"))
        return fail("This form leaves the approved document scope.");
      destination = target.href;
    }
    if (!name) return fail("Unlabelled controls cannot be approved for linked-browser click.");
    if (!approval) return done({ name, role, destination });
    cache.refs.clear();
    if (
      approval.kind !== "click" ||
      approval.name !== name ||
      approval.role !== role ||
      approval.destination !== destination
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
  if (active !== link) return;
  await post(link, "result", { id: command.id, ...result });
}

async function poll(link) {
  if (active !== link) return;
  try {
    const { command } = await post(link, "next");
    if (active !== link) return;
    if (command) {
      inFlight = command.id;
      try {
        await post(link, "permit", { id: command.id });
        const result = await run(link, command);
        if (["upload", "click"].includes(command.operation) && active === link) {
          await chrome.action.setBadgeText({
            text: command.operation === "upload" ? "FILE" : "ASK",
          });
          pickup = {
            link,
            command,
            ...result,
            timer: setTimeout(() => {
              if (pickup?.command !== command) return;
              pickup = null;
              void chrome.action.setBadgeText({ text: "ON" });
              void reply(link, command, {
                ok: false,
                error: "The approval request expired.",
              }).catch(() => stop(link, false));
            }, pickerDeadline),
          };
        } else await reply(link, command, { ok: true, result });
      } catch (error) {
        await reply(link, command, { ok: false, error: String(error.message).slice(0, 240) });
      } finally {
        if (inFlight === command.id) inFlight = null;
      }
    }
    if (active === link) next(link, 450);
  } catch {
    await stop(link, false);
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
    await chrome.action.setBadgeText({ text: "ON" });
    next(link, 0);
  } catch (error) {
    await stop(link, true);
    throw error;
  }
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
  const popup = chrome.runtime.getURL("popup.html");
  const approvalWindow = sender.url === popup + "#approval";
  if (sender.id !== chrome.runtime.id || (!approvalWindow && sender.url !== popup)) return false;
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
    } else if (message.kind === "share") await share();
    else if (message.kind === "unshare") await stop(active, true);
    else if (message.kind === "reset") {
      await stop(active, true);
      await savePairing(null);
    } else if (message.kind === "openApproval") {
      if (!pickup || !active || approvalWindow) throw new Error("No Chrome request is waiting.");
      await chrome.windows.create({
        url: popup + "#approval",
        type: "popup",
        width: 450,
        height: 340,
      });
    } else if (["selection", "acceptClick", "decline"].includes(message.kind)) {
      const request = pickup;
      if (
        !approvalWindow ||
        !request ||
        request.command.id !== message.id ||
        active !== request.link
      )
        throw new Error("The request is no longer active.");
      const { link, command } = request;
      if (inFlight === command.id) throw new Error("The request is not yet ready.");
      clearTimeout(request.timer);
      pickup = null;
      void chrome.action.setBadgeText({ text: "ON" });
      try {
        if (message.kind === "decline") throw new Error("The user declined this Chrome operation.");
        if (command.operation === "click" && message.kind === "acceptClick") {
          await post(link, "permit", { id: command.id });
          const result = await run(link, command, {
            kind: "click",
            name: request.name,
            role: request.role,
            destination: request.destination,
          });
          await reply(link, command, { ok: true, result });
          return { paired: Boolean(pairing), origin: active?.origin ?? null, request: null };
        }
        if (command.operation !== "upload" || message.kind !== "selection")
          throw new Error("The approval does not match this Chrome operation.");
        const { file } = message;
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
          atob(file.data).length > maximumBytes
        )
          throw new Error("Select a supported document or image of at most 4 MB.");
        await post(link, "permit", { id: command.id });
        const result = await run(link, command, {
          kind: "upload",
          name: request.name,
          accept: request.accept,
          file,
        });
        await reply(link, command, { ok: true, result });
      } catch (error) {
        await reply(link, command, { ok: false, error: String(error.message).slice(0, 240) });
        throw error;
      }
    } else if (message.kind === "status") {
      if (pairing && !active) {
        const tested = pairing;
        await post(tested, "session").catch(() => {
          if (pairing === tested) return savePairing(null);
        });
      }
    } else throw new Error("Unknown browser link request.");
    return {
      paired: Boolean(pairing),
      origin: active?.origin ?? null,
      request: pickup
        ? { id: pickup.command.id, name: pickup.name, operation: pickup.command.operation }
        : null,
    };
  })().then(respond, (error) => respond({ error: String(error.message).slice(0, 260) }));
  return true;
});
