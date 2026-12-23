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
    "select",
    "combobox",
    "listbox",
    "region",
    "dialog",
    "menuitem",
    "tab",
    "option",
  ]);
  const filterRoles = new Set([...fieldRoles, "file"]);
  const verificationRoles = new Set(["status", "alert", "heading", "listitem", "img"]);
  const textInputs = new Set(["text", "search", "email", "tel", "url", "number"]);
  const keyValues = new Set(["Enter", "Escape", "ArrowUp", "ArrowDown", "Tab"]);
  const interactiveRoles = new Set([
    "button",
    "link",
    "textbox",
    "checkbox",
    "radio",
    "select",
    "menuitem",
    "tab",
    "option",
  ]);
  const candidateSelector =
    "button,a[href],input,textarea,select,[role],output,h1,h2,h3,h4,h5,h6,li,img[alt]";
  const maximumArtifactBytes = 4 * 1024 * 1024;
  const normalize = (value) => value.replace(/\s+/g, " ").trim();
  const clean = (value) =>
    normalize(value.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " ")).slice(0, 160);
  const sensitiveKey =
    /token|secret|password|passwd|pwd|pass|code|key|auth|session|sig|signature|credential|jwt|cookie|bearer|csrf|xsrf/i;
  const sensitiveAutocomplete = /password|one-time-code|cc-|webauthn/i;
  const windowOf = (element) => element?.ownerDocument?.defaultView ?? window;
  const isKind = (element, name) => {
    const win = windowOf(element);
    return Boolean(win && typeof win[name] === "function" && element instanceof win[name]);
  };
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
    if (!element || !element.isConnected || typeof element.getClientRects !== "function")
      return false;
    let node = element;
    let depth = 0;
    let first = true;
    while (node && depth < 64) {
      depth += 1;
      if (node.nodeType !== 1) break;
      if (typeof node.matches === "function" && node.matches("[hidden],[inert],[aria-hidden=true]"))
        return false;
      const win = windowOf(node);
      if (!win) return false;
      const style = win.getComputedStyle(node);
      if (style.display === "none" || style.opacity === "0") return false;
      if (first) {
        if (style.visibility !== "visible") return false;
        const rects = node.getClientRects();
        if (!rects || !rects.length) return false;
        if (
          typeof node.checkVisibility === "function" &&
          !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
        )
          return false;
      }
      first = false;
      const root = typeof node.getRootNode === "function" ? node.getRootNode() : null;
      if (root && root.host) node = root.host;
      else if (root && root.nodeType === 9) {
        const frame = root.defaultView?.frameElement ?? null;
        if (!frame) {
          if (root !== document) return false;
          break;
        }
        node = frame;
      } else break;
    }
    return true;
  };
  const sensitiveField = (element) => {
    const win = windowOf(element);
    if (isKind(element, "HTMLInputElement"))
      return (
        element.type === "password" ||
        element.type === "hidden" ||
        sensitiveAutocomplete.test(
          element.autocomplete ?? element.getAttribute("autocomplete") ?? "",
        )
      );
    if (isKind(element, "HTMLTextAreaElement") || isKind(element, "HTMLSelectElement"))
      return sensitiveAutocomplete.test(
        element.autocomplete ?? element.getAttribute("autocomplete") ?? "",
      );
    if (win && typeof win.HTMLElement === "function" && element instanceof win.HTMLElement)
      return Boolean(element.isContentEditable);
    return false;
  };
  const roleOf = (element) => {
    if (isKind(element, "HTMLInputElement")) {
      if (element.type === "file") return "file";
      if (
        element.type === "password" ||
        element.type === "hidden" ||
        sensitiveAutocomplete.test(
          element.autocomplete ?? element.getAttribute("autocomplete") ?? "",
        )
      )
        return null;
      if (textInputs.has(element.type)) return "textbox";
      if (["checkbox", "radio"].includes(element.type)) return element.type;
      if (["button", "submit"].includes(element.type)) return "button";
      return null;
    }
    if (isKind(element, "HTMLSelectElement")) {
      if (
        sensitiveAutocomplete.test(
          element.autocomplete ?? element.getAttribute("autocomplete") ?? "",
        )
      )
        return null;
      return "select";
    }
    if (isKind(element, "HTMLTextAreaElement")) return "textbox";
    if (isKind(element, "HTMLButtonElement")) return "button";
    if (isKind(element, "HTMLAnchorElement") && element.hasAttribute("href")) return "link";
    if (/^H[1-6]$/.test(element.tagName)) return "heading";
    if (element.tagName === "OUTPUT") return "status";
    if (isKind(element, "HTMLLIElement")) return "listitem";
    if (isKind(element, "HTMLImageElement")) return "img";
    const role = element.getAttribute("role");
    return fieldRoles.has(role) ? role : null;
  };
  const nameOf = (element) => {
    if (isKind(element, "HTMLImageElement")) return clean(element.alt);
    const root =
      typeof element.getRootNode === "function" ? element.getRootNode() : element.ownerDocument;
    const lookup = (id) =>
      (typeof root?.getElementById === "function" ? root.getElementById(id) : null) ??
      element.ownerDocument?.getElementById?.(id) ??
      null;
    const labelledBy = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .slice(0, 6)
      .map((id) => lookup(id)?.innerText ?? "")
      .join(" ");
    const labels = element.labels
      ? Array.from(element.labels)
          .map((label) => label.innerText)
          .join(" ")
      : "";
    const direct =
      isKind(element, "HTMLInputElement") ||
      isKind(element, "HTMLTextAreaElement") ||
      isKind(element, "HTMLSelectElement")
        ? ""
        : (element.innerText ?? "");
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
    isKind(element, "HTMLImageElement") ? element.alt : (element.innerText ?? "");
  const semanticText = (element) =>
    isKind(element, "HTMLImageElement")
      ? element.alt
      : isKind(element, "HTMLInputElement") ||
          isKind(element, "HTMLTextAreaElement") ||
          isKind(element, "HTMLSelectElement")
        ? ""
        : (element.innerText ?? "");
  const scanElements = (limit, visit) => {
    const seen = new Set();
    let count = 0;
    let truncated = false;
    let stopped = false;
    const walk = (root) => {
      if (stopped || truncated || !root || seen.has(root)) return;
      seen.add(root);
      let nodes;
      try {
        nodes = root.querySelectorAll("*");
      } catch {
        return;
      }
      for (const element of nodes) {
        if (count >= limit) {
          truncated = true;
          return;
        }
        count += 1;
        if (visit(element) === false) {
          stopped = true;
          return;
        }
        const tag = element.tagName;
        if (element.shadowRoot && visible(element)) {
          walk(element.shadowRoot);
          if (stopped || truncated) return;
        }
        if ((tag === "IFRAME" || tag === "FRAME") && visible(element)) {
          let frame = null;
          try {
            frame = element.contentDocument;
            if (frame && frame.location.origin !== origin) frame = null;
          } catch {
            frame = null;
          }
          if (frame) {
            walk(frame);
            if (stopped || truncated) return;
          }
        }
      }
    };
    walk(document);
    return { count, truncated };
  };
  const candidates = () => {
    const list = [];
    scanElements(6000, (element) => {
      if (typeof element.matches !== "function") return;
      if (element.matches(candidateSelector)) list.push(element);
      if (list.length >= 2500) return false;
    });
    return list;
  };
  const resolveEntry = (ref) => {
    if (typeof ref !== "string" || !ref || ref.length > 80) return null;
    return cache.refs.get(ref) ?? null;
  };
  const isFresh = (entry) => {
    const { element, role, name } = entry;
    return (
      element.isConnected &&
      visible(element) &&
      !element.matches(":disabled,[aria-disabled=true]") &&
      !sensitiveField(element) &&
      role === roleOf(element) &&
      name === nameOf(element)
    );
  };
  const matchesTarget = (approvalValue, target) =>
    !approvalValue || approvalValue.target === undefined || approvalValue.target === target;
  const scopeDestination = (element) => {
    const base = element.ownerDocument?.location?.href ?? location.href;
    if (isKind(element, "HTMLAnchorElement")) {
      let target;
      try {
        target = new URL(element.href, base);
      } catch {
        return null;
      }
      if (
        target.origin !== origin ||
        target.username ||
        target.password ||
        (element.target && element.target !== "_self")
      )
        return null;
      return { href: target.href, url: target, kind: "link" };
    }
    if (
      element.form &&
      ((isKind(element, "HTMLButtonElement") && element.type === "submit") ||
        (isKind(element, "HTMLInputElement") && element.type === "submit"))
    ) {
      let target;
      try {
        target = new URL(element.getAttribute("formaction") ?? element.form.action, base);
      } catch {
        return null;
      }
      const targetFrame = element.getAttribute("formtarget") ?? element.form.target;
      if (
        target.origin !== origin ||
        target.username ||
        target.password ||
        (targetFrame && targetFrame !== "_self")
      )
        return null;
      return { href: target.href, url: target, kind: "form" };
    }
    return null;
  };
  const eventOf = (target, type, init = {}, kind = "MouseEvent") => {
    const win = windowOf(target);
    const Ctor =
      (kind && typeof win[kind] === "function" && win[kind]) ||
      (kind === "PointerEvent" && typeof win.MouseEvent === "function" && win.MouseEvent) ||
      win.Event;
    const options = { bubbles: true, cancelable: true, composed: true, ...init };
    try {
      return new Ctor(type, options);
    } catch {
      return null;
    }
  };
  const dispatch = (target, type, init = {}, kind = "MouseEvent") => {
    const event = eventOf(target, type, init, kind);
    if (!event || typeof target.dispatchEvent !== "function") return true;
    return target.dispatchEvent(event);
  };
  const matchesVisibleText = (expected) => {
    const roots = [];
    const seen = new Set();
    const collect = (root) => {
      if (!root || seen.has(root)) return;
      seen.add(root);
      roots.push(root);
      let nodes;
      try {
        nodes = root.querySelectorAll("*");
      } catch {
        return;
      }
      let count = 0;
      for (const element of nodes) {
        if (++count > 4000) break;
        if (element.shadowRoot && visible(element)) collect(element.shadowRoot);
        const tag = element.tagName;
        if ((tag === "IFRAME" || tag === "FRAME") && visible(element)) {
          let frame = null;
          try {
            frame = element.contentDocument;
            if (frame && frame.location.origin !== origin) frame = null;
          } catch {
            frame = null;
          }
          if (frame) collect(frame);
        }
      }
    };
    collect(document);
    const shadowText = (root) => {
      const host = root.host;
      if (host && !visible(host)) return "";
      const parts = [];
      const visit = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 3) {
            const value = normalize(child.nodeValue ?? "");
            if (value) parts.push(value);
          } else if (child.nodeType === 1) {
            if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(child.tagName)) continue;
            if (!visible(child)) continue;
            if (child.tagName === "IMG" && child.alt) parts.push(clean(child.alt));
            if (child.shadowRoot && visible(child)) {
              const nested = shadowText(child.shadowRoot);
              if (nested) parts.push(nested);
            }
            visit(child);
          }
        }
      };
      visit(root);
      return normalize(parts.join(" "));
    };
    for (const root of roots) {
      if (root.nodeType === 9) {
        const body = root.body;
        if (
          body &&
          typeof body.innerText === "string" &&
          normalize(body.innerText).includes(expected)
        )
          return true;
        const images = root.querySelectorAll?.("img[alt]") ?? [];
        for (const image of images) {
          if (visible(image) && normalize(image.alt).includes(expected)) return true;
        }
      } else if (root.nodeType === 11) {
        if (shadowText(root).includes(expected)) return true;
      }
    }
    return false;
  };

  if (command.operation === "inspect") {
    if (
      command.role !== undefined &&
      (typeof command.role !== "string" || command.role.length > 40)
    )
      return fail("The inspect role filter is invalid.");
    if (
      command.query !== undefined &&
      (typeof command.query !== "string" || command.query.length > 160)
    )
      return fail("The inspect text query is invalid.");
    const wantedRole = typeof command.role === "string" ? command.role.trim().toLowerCase() : "";
    if (wantedRole && !filterRoles.has(wantedRole))
      return done({
        origin,
        elements: [],
        offset: 0,
        limit: 0,
        total: 0,
        truncated: false,
        contentIsUntrusted: true,
      });
    const wantedText =
      typeof command.query === "string" ? normalize(command.query).toLowerCase() : "";
    const offset = command.offset ?? 0;
    const limit = command.limit ?? 150;
    if (!Number.isInteger(offset) || offset < 0 || offset > 5000)
      return fail("The inspect offset must be an integer between 0 and 5000.");
    if (!Number.isInteger(limit) || limit < 1 || limit > 200)
      return fail("The inspect limit must be an integer between 1 and 200.");
    cache.refs.clear();
    const elements = [];
    let total = 0;
    const state = scanElements(6000, (element) => {
      if (typeof element.matches !== "function" || !element.matches(candidateSelector)) return;
      const role = roleOf(element);
      if (!role) return;
      if (wantedRole && role !== wantedRole) return;
      if (!visible(element)) return;
      const name = nameOf(element);
      if (wantedText && !name.toLowerCase().includes(wantedText)) return;
      total += 1;
      if (total > offset && elements.length < limit) {
        const ref = crypto.randomUUID();
        cache.refs.set(ref, { element, role, name });
        elements.push({
          ref,
          role,
          name,
          disabled: element.matches(":disabled,[aria-disabled=true]"),
        });
      }
    });
    return done({
      origin,
      elements,
      offset,
      limit,
      total,
      truncated: state.truncated || total > offset + elements.length,
      contentIsUntrusted: true,
    });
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
  if (command.operation === "verify_artifact") {
    if (
      typeof command.artifactId !== "string" ||
      !command.artifactId ||
      command.artifactId.length > 120
    )
      return fail("The artifact identifier is invalid.");
    if (typeof command.document !== "string" || !command.document || command.document.length > 240)
      return fail("The artifact document is invalid.");
    if (typeof command.target !== "string" || !command.target || command.target.length > 240)
      return fail("The artifact destination is invalid.");
    const expected = clean(typeof command.text === "string" ? command.text : "");
    const expectedRole = typeof command.role === "string" ? command.role.trim().toLowerCase() : "";
    const semanticRole = (element) => {
      const role = roleOf(element);
      if (role) return role;
      if (element.tagName === "P") return "paragraph";
      if (element.tagName === "TD" || element.tagName === "TH") return "cell";
      if (element.tagName === "CODE" || element.tagName === "PRE") return "code";
      return null;
    };
    const visibleSemanticText = (element) =>
      normalize(
        semanticText(element).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, " "),
      );
    let matches = 0;
    let matched = null;
    if (expected) {
      if (command.ref !== undefined) {
        const entry = resolveEntry(command.ref);
        if (
          entry &&
          isFresh(entry) &&
          (!expectedRole || semanticRole(entry.element) === expectedRole) &&
          visibleSemanticText(entry.element) === expected
        ) {
          matches = 1;
          matched = entry.element;
        }
      } else {
        const found = [];
        scanElements(6000, (element) => {
          if (["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(element.tagName)) return;
          if (!visible(element)) return;
          if (expectedRole && semanticRole(element) !== expectedRole) return;
          if (visibleSemanticText(element) === expected) found.push(element);
        });
        const leaves = found.filter(
          (element) => !found.some((other) => other !== element && element.contains(other)),
        );
        matches = leaves.length;
        if (leaves.length === 1) matched = leaves[0];
      }
    }
    return done({
      origin,
      verified: matches === 1,
      matches,
      basis: "visible page text or image alternative text",
      ...(matched
        ? {
            role: semanticRole(matched),
            text: visibleSemanticText(matched),
          }
        : {}),
      contentIsUntrusted: true,
    });
  }
  if (command.operation === "wait") {
    const expected = typeof command.text === "string" ? clean(command.text) : "";
    if (!expected) return fail("Provide the text to wait for.");
    const timeout = command.timeoutMs;
    if (!Number.isFinite(timeout) || timeout < 0 || timeout > 10000)
      return fail("The wait duration must be between 0 and 10000 milliseconds.");
    const started = performance.now();
    const deadline = started + timeout;
    return new Promise((resolve) => {
      const check = () => {
        if (matchesVisibleText(expected))
          return resolve(
            done({ found: true, waitedMs: Math.max(0, Math.round(performance.now() - started)) }),
          );
        const remaining = deadline - performance.now();
        if (remaining <= 0)
          return resolve(fail("The page text did not appear before the timeout."));
        setTimeout(check, Math.min(100, Math.max(1, remaining)));
      };
      check();
    });
  }
  if (command.operation === "scroll") {
    const x = command.x;
    const y = command.y;
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      Math.abs(x) > 100000 ||
      Math.abs(y) > 100000
    )
      return fail("The scroll offsets must be bounded numbers.");
    if (command.ref !== undefined) {
      const entry = resolveEntry(command.ref);
      if (!entry) return fail("Inspect the shared page again for current element references.");
      if (!isFresh(entry))
        return fail("The referenced element changed. Inspect the shared page again.");
      const target = entry.element;
      if (typeof target.scrollBy === "function") target.scrollBy({ left: x, top: y });
      else {
        target.scrollLeft += x;
        target.scrollTop += y;
      }
      return done({ scrolled: true, x, y, target: entry.name });
    }
    const win = document.defaultView;
    if (!win) return fail("The shared page is not available.");
    win.scrollBy(x, y);
    return done({ scrolled: true, x, y });
  }
  if (["tabs", "switch", "screenshot"].includes(command.operation))
    return fail("This operation is handled by the browser extension.");
  if (
    ![
      "click",
      "fill",
      "upload",
      "select",
      "key",
      "hover",
      "drag",
      "download",
      "upload_artifact",
    ].includes(command.operation)
  )
    return fail("Unsupported browser link operation.");
  const entry = resolveEntry(command.ref);
  if (!entry) return fail("Inspect the shared page again for current element references.");
  const { element, role, name } = entry;
  if (!isFresh(entry))
    return fail("The referenced element changed. Inspect the shared page again.");

  if (command.operation === "click") {
    if (!["button", "link", "checkbox", "radio"].includes(role) || !isKind(element, "HTMLElement"))
      return fail("This element does not support linked browser click.");
    let destination = "";
    let destinationKind = "";
    if (isKind(element, "HTMLAnchorElement")) {
      const target = new URL(element.href, element.ownerDocument?.location?.href ?? location.href);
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
      ((isKind(element, "HTMLButtonElement") && element.type === "submit") ||
        (isKind(element, "HTMLInputElement") && element.type === "submit"))
    ) {
      const target = new URL(
        element.getAttribute("formaction") ?? element.form.action,
        element.ownerDocument?.location?.href ?? location.href,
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
        target: name,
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
      approval.destinationKind !== destinationKind ||
      !matchesTarget(approval, name)
    )
      return fail("The click target changed after approval was requested.");
    element.click();
    return done({ dispatched: true });
  }
  if (command.operation === "fill") {
    if (
      role !== "textbox" ||
      !(isKind(element, "HTMLInputElement") || isKind(element, "HTMLTextAreaElement")) ||
      element.readOnly ||
      sensitiveAutocomplete.test(element.autocomplete ?? element.getAttribute("autocomplete") ?? "")
    )
      return fail("Only visible, ordinary text fields may be filled.");
    const win = windowOf(element);
    const prototype = isKind(element, "HTMLInputElement")
      ? win.HTMLInputElement.prototype
      : win.HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, command.value);
    element.dispatchEvent(new win.Event("input", { bubbles: true }));
    element.dispatchEvent(new win.Event("change", { bubbles: true }));
    return done({ matched: element.value === command.value });
  }
  if (command.operation === "upload") {
    if (role !== "file" || !isKind(element, "HTMLInputElement") || element.webkitdirectory)
      return fail("The selected element is not an ordinary file input.");
    if (!name) return fail("Unlabelled file inputs cannot receive files.");
    const originalAccept = element.accept.slice(0, 240);
    if (!approval) return done({ target: name, name, role: "file", accept: originalAccept });
    cache.refs.clear();
    if (
      approval.kind !== "upload" ||
      approval.name !== name ||
      approval.accept !== originalAccept ||
      !matchesTarget(approval, name)
    )
      return fail("The file target changed since you opened the chooser.");
    const upload = approval.file;
    if (
      !upload ||
      typeof upload.name !== "string" ||
      typeof upload.type !== "string" ||
      typeof upload.data !== "string"
    )
      return fail("The approved file is invalid.");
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
    let binary;
    try {
      binary = atob(upload.data);
    } catch {
      return fail("The approved file data is invalid.");
    }
    if (!binary.length || binary.length > 4 * 1024 * 1024)
      return fail("The approved file is too large.");
    if (!isFresh(entry)) return fail("The file target changed since you opened the chooser.");
    const data = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    const win = windowOf(element);
    const file = new win.File([data], upload.name, { type: upload.type });
    const transfer = new win.DataTransfer();
    transfer.items.add(file);
    element.files = transfer.files;
    element.dispatchEvent(new win.Event("input", { bubbles: true }));
    element.dispatchEvent(new win.Event("change", { bubbles: true }));
    return done({ selected: true, verified: false });
  }
  if (command.operation === "select") {
    if (
      role !== "select" ||
      !isKind(element, "HTMLSelectElement") ||
      sensitiveField(element) ||
      typeof command.value !== "string" ||
      command.value.length > 2048
    )
      return fail("Only visible, ordinary select controls may be changed.");
    const win = windowOf(element);
    const option = Array.from(element.options).find((item) => {
      if (item.value !== command.value || item.disabled || item.hidden) return false;
      const parent = item.parentElement;
      return !(parent && isKind(parent, "HTMLOptGroupElement") && parent.disabled);
    });
    if (!option || option.disabled) return fail("The requested option is not available.");
    const previous = element.value;
    element.value = option.value;
    if (element.value !== option.value) {
      element.value = previous;
      return fail("The requested option could not be selected.");
    }
    element.dispatchEvent(new win.Event("input", { bubbles: true }));
    element.dispatchEvent(new win.Event("change", { bubbles: true }));
    return done({ selected: true, value: element.value });
  }
  if (command.operation === "key") {
    const key = command.key;
    if (
      !keyValues.has(key) ||
      !interactiveRoles.has(role) ||
      !isKind(element, "HTMLElement") ||
      sensitiveField(element)
    )
      return fail("Only visible, ordinary controls may receive linked browser keys.");
    if (!name) return fail("Unlabelled controls cannot be approved for linked-browser keys.");
    if (!approval) return done({ target: name, name, role, key });
    cache.refs.clear();
    if (
      approval.kind !== "key" ||
      approval.name !== name ||
      approval.role !== role ||
      approval.key !== key ||
      !matchesTarget(approval, name)
    )
      return fail("The key target changed after approval was requested.");
    if (!isFresh(entry)) return fail("The key target changed after approval was requested.");
    if (typeof element.focus === "function") element.focus({ preventScroll: true });
    const code = key;
    const keyInit = { key, code, bubbles: true, cancelable: true, composed: true };
    const notCancelled = dispatch(element, "keydown", keyInit, "KeyboardEvent");
    if (notCancelled && (key === "Enter" || key === "Escape")) {
      const press = eventOf(element, "keypress", keyInit, "KeyboardEvent");
      if (press) element.dispatchEvent(press);
    }
    if (key === "Tab" && notCancelled) {
      const focusable = [];
      scanElements(6000, (item) => {
        if (
          !item.matches?.("a[href],button,input,select,textarea,[tabindex],[contenteditable=true]")
        )
          return;
        if (
          !visible(item) ||
          item.matches(":disabled,[aria-disabled=true],[tabindex='-1']") ||
          sensitiveField(item)
        )
          return;
        if (isKind(item, "HTMLInputElement") && item.type === "hidden") return;
        focusable.push(item);
        if (focusable.length >= 1000) return false;
      });
      const index = focusable.indexOf(element);
      if (index >= 0 && focusable.length > 1) {
        const next = focusable[(index + 1) % focusable.length];
        if (typeof next.focus === "function") next.focus({ preventScroll: true });
      }
    }
    dispatch(element, "keyup", keyInit, "KeyboardEvent");
    return done({ dispatched: true, key });
  }
  if (command.operation === "hover") {
    if (!interactiveRoles.has(role) || !isKind(element, "HTMLElement") || sensitiveField(element))
      return fail("Only visible, ordinary controls may be hovered.");
    const init = { button: 0, buttons: 0, pointerId: 1 };
    dispatch(element, "pointerover", init, "PointerEvent");
    dispatch(element, "pointerenter", { ...init, bubbles: false }, "PointerEvent");
    dispatch(element, "mouseover", init, "MouseEvent");
    dispatch(element, "mouseenter", { ...init, bubbles: false }, "MouseEvent");
    dispatch(element, "pointermove", init, "PointerEvent");
    dispatch(element, "mousemove", init, "MouseEvent");
    return done({ hovered: true, target: name, name, role });
  }
  if (command.operation === "drag") {
    if (!interactiveRoles.has(role) || !isKind(element, "HTMLElement") || sensitiveField(element))
      return fail("Only visible, ordinary controls may be dragged.");
    if (!name) return fail("Unlabelled controls cannot be approved for linked-browser drag.");
    const destinationEntry = resolveEntry(command.to);
    if (!destinationEntry)
      return fail("Inspect the shared page again for the drag destination reference.");
    if (destinationEntry.element === element)
      return fail("The drag destination must differ from the dragged element.");
    if (!isFresh(destinationEntry))
      return fail("The drag destination changed. Inspect the shared page again.");
    const destinationName = destinationEntry.name;
    if (!destinationName) return fail("Unlabelled controls cannot be drag destinations.");
    const destinationInfo = scopeDestination(destinationEntry.element);
    const destination = destinationInfo?.href ?? "";
    const destinationKind = destinationInfo?.kind ?? "";
    if (!approval)
      return done({
        target: name,
        name,
        role,
        to: destinationName,
        destination,
        destinationLabel: destinationInfo ? displayDestination(destinationInfo.url) : "",
        destinationKind,
      });
    cache.refs.clear();
    if (
      approval.kind !== "drag" ||
      approval.name !== name ||
      approval.role !== role ||
      approval.to !== destinationName ||
      approval.destination !== destination ||
      approval.destinationKind !== destinationKind ||
      !matchesTarget(approval, name)
    )
      return fail("The drag target changed after approval was requested.");
    if (!isFresh(entry) || !isFresh(destinationEntry))
      return fail("The drag target changed after approval was requested.");
    const currentDestination = scopeDestination(destinationEntry.element);
    if (
      (currentDestination?.href ?? "") !== destination ||
      (currentDestination?.kind ?? "") !== destinationKind
    )
      return fail("The drag target changed after approval was requested.");
    const win = windowOf(element);
    let transfer = null;
    try {
      transfer = new win.DataTransfer();
    } catch {
      transfer = null;
    }
    const dragTypes = new Set(["dragstart", "dragenter", "dragover", "drop", "dragend"]);
    const dragEvent = (target, type, init = {}) => {
      const drag = dragTypes.has(type);
      const event = eventOf(
        target,
        type,
        { ...init, ...(transfer && drag ? { dataTransfer: transfer } : {}) },
        drag ? "DragEvent" : init.pointer ? "PointerEvent" : "MouseEvent",
      );
      if (event && typeof target.dispatchEvent === "function") target.dispatchEvent(event);
    };
    const down = { button: 0, buttons: 1, pointerId: 1 };
    const move = { button: 0, buttons: 1, pointerId: 1 };
    const up = { button: 0, buttons: 0, pointerId: 1 };
    dragEvent(element, "pointerdown", { ...down, pointer: true });
    dragEvent(element, "mousedown", down);
    dragEvent(element, "dragstart", { ...down, pointer: true });
    dragEvent(destinationEntry.element, "pointermove", { ...move, pointer: true });
    dragEvent(destinationEntry.element, "mousemove", move);
    dragEvent(destinationEntry.element, "dragenter", { ...move, pointer: true });
    dragEvent(destinationEntry.element, "dragover", { ...move, pointer: true });
    dragEvent(destinationEntry.element, "drop", { ...up, pointer: true });
    dragEvent(destinationEntry.element, "pointerup", { ...up, pointer: true });
    dragEvent(destinationEntry.element, "mouseup", up);
    dragEvent(element, "dragend", { ...up, pointer: true });
    return done({ dragged: true, target: name, to: destinationName });
  }
  if (command.operation === "download") {
    if (
      role !== "link" ||
      !isKind(element, "HTMLAnchorElement") ||
      !element.hasAttribute("download")
    )
      return fail("Only visible same-origin download links may be approved for download.");
    if (!name) return fail("Unlabelled download links cannot be approved.");
    let target;
    try {
      target = new URL(element.href, element.ownerDocument?.location?.href ?? location.href);
    } catch {
      return fail("Only visible same-origin download links may be approved for download.");
    }
    if (
      target.origin !== origin ||
      target.username ||
      target.password ||
      (element.target && element.target !== "_self")
    )
      return fail("Only visible same-origin download links may be approved for download.");
    const destination = target.href;
    if (!approval)
      return done({
        target: name,
        name,
        role: "link",
        destination,
        destinationLabel: displayDestination(target),
        destinationKind: "link",
      });
    cache.refs.clear();
    if (
      approval.kind !== "download" ||
      approval.name !== name ||
      approval.role !== "link" ||
      approval.destination !== destination ||
      approval.destinationKind !== "link" ||
      !matchesTarget(approval, name)
    )
      return fail("The download link changed after approval was requested.");
    if (!isFresh(entry)) return fail("The download link changed after approval was requested.");
    const current = new URL(element.href, element.ownerDocument?.location?.href ?? location.href);
    if (
      !element.hasAttribute("download") ||
      current.href !== destination ||
      current.origin !== origin
    )
      return fail("The download link changed after approval was requested.");
    element.click();
    return done({ downloaded: true, target: name, destination: displayDestination(current) });
  }
  if (command.operation === "upload_artifact") {
    if (role !== "file" || !isKind(element, "HTMLInputElement") || element.webkitdirectory)
      return fail("The selected element is not an ordinary file input.");
    if (!name) return fail("Unlabelled file inputs cannot receive artifacts.");
    if (
      typeof command.artifactId !== "string" ||
      !command.artifactId ||
      command.artifactId.length > 120 ||
      /[\u0000-\u001f\u007f]/.test(command.artifactId)
    )
      return fail("The artifact identifier is invalid.");
    const documentName = typeof command.document === "string" ? clean(command.document) : "";
    const targetName = typeof command.target === "string" ? clean(command.target) : "";
    if (!documentName || typeof command.document !== "string" || command.document.length > 240)
      return fail("The artifact document is invalid.");
    if (!targetName || typeof command.target !== "string" || command.target.length > 240)
      return fail("The artifact destination is invalid.");
    const originalAccept = element.accept.slice(0, 240);
    if (!approval)
      return done({
        target: targetName,
        name,
        role: "file",
        document: documentName,
        artifactId: command.artifactId,
        accept: originalAccept,
      });
    cache.refs.clear();
    if (
      approval.kind !== "upload_artifact" ||
      approval.name !== name ||
      approval.role !== "file" ||
      approval.target !== targetName ||
      approval.document !== documentName ||
      approval.artifactId !== command.artifactId ||
      (approval.accept !== undefined && approval.accept !== originalAccept) ||
      !matchesTarget(approval, targetName)
    )
      return fail("The artifact target changed after approval was requested.");
    if (!isFresh(entry)) return fail("The artifact target changed after approval was requested.");
    const upload = approval.file;
    if (
      !upload ||
      typeof upload !== "object" ||
      typeof upload.name !== "string" ||
      typeof upload.type !== "string" ||
      typeof upload.data !== "string"
    )
      return fail("The approved artifact is invalid.");
    if (upload.type.toLowerCase() !== "image/png")
      return fail("Only PNG artifacts can be inserted.");
    if (
      upload.name.length < 5 ||
      upload.name.length > 240 ||
      upload.name.trim() !== upload.name ||
      !upload.name.toLowerCase().endsWith(".png") ||
      upload.name.includes("..") ||
      /[\\/\u0000-\u001f\u007f]/.test(upload.name)
    )
      return fail("The artifact filename is not valid.");
    const accept = element.accept
      .toLowerCase()
      .split(",")
      .map((type) => type.trim())
      .filter(Boolean);
    const fileName = upload.name.toLowerCase();
    if (
      accept.length &&
      !accept.some(
        (type) =>
          type === "image/png" ||
          type === "image/*" ||
          (type.startsWith(".") && fileName.endsWith(type)),
      )
    )
      return fail("This file input does not accept PNG artifacts.");
    if (upload.data.length > Math.ceil(maximumArtifactBytes / 3) * 4 + 4)
      return fail("The PNG artifact is too large.");
    if (!upload.data || !/^[A-Za-z0-9+/]+={0,2}$/.test(upload.data) || upload.data.length % 4 === 1)
      return fail("The artifact data is invalid.");
    let binary;
    try {
      binary = atob(upload.data);
    } catch {
      return fail("The artifact data is invalid.");
    }
    if (!binary.length || binary.length > maximumArtifactBytes)
      return fail("The PNG artifact is too large.");
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let index = 0; index < signature.length; index += 1) {
      if (binary.charCodeAt(index) !== signature[index])
        return fail("The artifact data is not a PNG image.");
    }
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    const win = windowOf(element);
    let file;
    let transfer;
    try {
      file = new win.File([bytes], upload.name, { type: "image/png" });
      transfer = new win.DataTransfer();
      transfer.items.add(file);
      element.files = transfer.files;
      element.dispatchEvent(new win.Event("input", { bubbles: true }));
      element.dispatchEvent(new win.Event("change", { bubbles: true }));
    } catch {
      return fail("The browser did not accept the PNG artifact.");
    }
    if (
      element.files.length !== 1 ||
      element.files[0]?.name !== upload.name ||
      element.files[0]?.type !== "image/png"
    )
      return fail("The browser did not accept the PNG artifact.");
    return done({ inserted: true, attachment: upload.name });
  }
  return fail("Unsupported browser link operation.");
}
