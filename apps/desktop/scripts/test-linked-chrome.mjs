import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { createComputerWorkflowFixture } from "../../../scripts/computer-workflow-fixture.mjs";
import { BrowserLink } from "../src/browser-link/broker.ts";

const run = promisify(execFile);
if (process.platform !== "linux" || !process.env.DISPLAY)
  throw new Error("Run this test inside a Linux xvfb-run display.");

const extension = fileURLToPath(new URL("../browser-link-extension", import.meta.url));
const pngHeader = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const profile = await mkdtemp(join(tmpdir(), "cox-linked-chrome-"));
const broker = new BrowserLink();
const fixture = createComputerWorkflowFixture();
let context;
let secureServer;

try {
  await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${fixture.address().port}`;
  const tlsKey = join(profile, "fixture-key.pem");
  const tlsCert = join(profile, "fixture-cert.pem");
  await run(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      tlsKey,
      "-out",
      tlsCert,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
    ],
    { timeout: 15_000 },
  );
  secureServer = createHttpsServer(
    { key: await readFile(tlsKey), cert: await readFile(tlsCert) },
    (_request, response) => {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(
        `<!doctype html><html lang="en"><meta charset="utf-8"><title>Secure background fixture</title>
        <main style="height:220vh"><h1>Secure background fixture</h1><button type="button">Secure action</button>
        <label>Item<input id="item"></label><label>City<input id="city"></label>
        <button onclick="one.showModal()">Review</button><output id="result">Pending</output>
        <dialog id="one"><button onclick="two.showModal()">Details</button>
        <dialog id="two"><button onclick="two.close();one.close();result.textContent=item.value+' / '+city.value">Confirm</button></dialog></dialog>
        </main></html>`,
      );
    },
  );
  await new Promise((resolve) => secureServer.listen(0, "127.0.0.1", resolve));
  const secureSite = `https://127.0.0.1:${secureServer.address().port}`;
  const setup = await broker.start({ threadId: "fixture" });
  context = await chromium.launchPersistentContext(profile, {
    headless: false,
    locale: "en-US",
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      "--disable-background-networking",
      "--disable-sync",
      "--no-first-run",
      "--no-default-browser-check",
      "--ignore-certificate-errors",
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
    ],
  });
  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent("serviceworker", { timeout: 10_000 }));
  const destination = context.pages()[0];
  const fixtureForm = await context.newPage();
  await fixtureForm.goto(site + "/gateway");
  await fixtureForm.getByLabel("Gateway URL").fill("https://example.invalid/v1");
  await fixtureForm.getByLabel("Gateway name").fill("Demo gateway");
  await fixtureForm.getByLabel("Gateway protocol").selectOption("OpenAI-compatible");
  await fixtureForm.getByLabel("Enable in draft").check();
  assert.equal(await fixtureForm.locator("#saved").innerText(), "Draft only");
  const png = await fixtureForm.locator("main").screenshot();
  await fixtureForm.goto(site + "/binding");
  await fixtureForm.getByLabel("Provider").selectOption("Codex");
  await fixtureForm.getByText("Model services ready", { exact: true }).waitFor();
  await fixtureForm.getByLabel("Model service").selectOption("Demo gateway");
  const bindingPng = await fixtureForm.locator("main").screenshot();
  assert.notEqual(
    createHash("sha256").update(png).digest("hex"),
    createHash("sha256").update(bindingPng).digest("hex"),
  );
  await fixtureForm.close();
  await destination.goto(site + "/fixture-sign-in");
  assert.equal(await destination.title(), "Cox guide fixture");

  const popup = await context.newPage();
  const popupUrl = new URL("popup.html", worker.url()).href;
  await popup.goto(popupUrl);
  await popup.locator("#endpoint").fill(setup.endpoint);
  await popup.locator("#code").fill(setup.pairingCode);
  await popup.getByRole("button", { name: "Pair with Cox" }).click();
  await popup.getByText("Paired; no tab shared", { exact: true }).waitFor();
  assert.equal(await popup.locator("#sameOrigin").isChecked(), false);
  assert.equal(await popup.locator("#acceptClick").isVisible(), false);
  assert.equal(await popup.locator("#upload").isVisible(), false);
  assert.equal(await popup.locator("#decline").isVisible(), false);
  assert.equal(await popup.locator("#target").isVisible(), false);
  const bilingual = await context.newPage();
  await bilingual.goto(popupUrl + "?lang=zh");
  await bilingual.getByText("已配对；未共享标签页", { exact: true }).waitFor();
  assert.equal(await bilingual.getByRole("button", { name: "共享此标签页" }).isVisible(), true);
  await bilingual.close();

  await destination.bringToFront();
  const selected = () =>
    worker.evaluate(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return { id: tab?.id, url: tab?.url, status: tab?.status };
    });
  const beforeGesture = await selected();
  assert.equal(beforeGesture.url, undefined, "The bundled extension must not see unshared URLs.");
  const search = await run(
    "xdotool",
    ["search", "--sync", "--onlyvisible", "--name", "Cox guide fixture"],
    { timeout: 8_000 },
  );
  const window = search.stdout.trim().split("\n")[0];
  const shareGuide = async (sameOrigin = false) => {
    await popup.locator("#sameOrigin").setChecked(sameOrigin);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await destination.bringToFront();
      await run("xdotool", ["windowfocus", "--sync", window], { timeout: 5_000 });
      if ((await selected()).url !== site + "/document")
        await run("xdotool", ["key", "--clearmodifiers", "ctrl+shift+y"], { timeout: 5_000 });
      for (let poll = 0; poll < 20; poll += 1) {
        const tab = await selected();
        if (
          tab.id === beforeGesture.id &&
          tab.url === site + "/document" &&
          tab.status === "complete"
        )
          break;
        await setTimeout(100);
      }
      const active = await selected();
      if (
        active.id !== beforeGesture.id ||
        active.url !== site + "/document" ||
        active.status !== "complete"
      )
        continue;
      const share = popup.getByRole("button", { name: "Share this tab" });
      await share.waitFor({ state: "visible" });
      await share.press("Enter");
      if (
        await popup
          .getByText("Shared: " + site, { exact: true })
          .waitFor({ timeout: 1_500 })
          .then(
            () => true,
            () => false,
          )
      )
        return;
    }
    throw new Error(
      "Could not share the selected guide after the native activeTab gesture: " +
        (await popup.locator("#error").textContent()),
    );
  };
  await shareGuide();
  await assert.rejects(broker.execute("wrong-thread", { operation: "inspect" }), /No Chrome tab/);
  const call = (action) => broker.execute("fixture", action);
  const track = (promise) =>
    promise.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
  const resolveTracked = async (tracked) => {
    const outcome = await tracked;
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  };
  const ref = async (role, name) => {
    const { elements } = await call({ operation: "inspect" });
    const match = elements.find((element) => element.role === role && element.name === name);
    assert(match, `No visible ${role} named ${name}`);
    return match.ref;
  };
  const refsNamed = async (...names) => {
    const { elements } = await call({ operation: "inspect" });
    return names.map((name) => {
      const match = elements.find((element) => element.name === name);
      assert(match, `No visible control named ${name}`);
      return match.ref;
    });
  };
  const refNamed = async (name) => (await refsNamed(name))[0];
  const review = async (label) => {
    await popup.locator("#target").waitFor({ timeout: 10_000 });
    const button = popup.getByRole("button", { name: label });
    await button.waitFor({ timeout: 10_000 });
    assert.equal(await button.getAttribute("id"), "acceptClick");
    assert.equal(await popup.locator("#decline").isVisible(), true);
    return button;
  };
  const clickInline = async (label) => {
    const pages = context.pages().length;
    const button = await review(label);
    if (label === "Allow click") {
      const prompt = await popup.locator("#target").innerText();
      assert.match(prompt, /control labelled “[^“”]+” by the webpage/);
      assert.equal((prompt.match(/[“”]/g) ?? []).length, 2, prompt);
    }
    await button.click();
    assert.equal(context.pages().length, pages, "Inline approval must not open another window.");
  };
  const verifyFigure = async (marker, checksum) => {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const item = destination.locator(`li[data-marker="${marker}"]`);
      if (
        (await item.count()) === 1 &&
        (await item.innerText().catch(() => "")) === `${marker} ${checksum}`
      )
        return item;
      await setTimeout(100);
    }
    throw new Error(`The figure ${marker} was not stored with checksum ${checksum}.`);
  };

  let operation = track(call({ operation: "upload", ref: await ref("file", "Guide image") }));
  await popup.getByRole("button", { name: "Open in separate window" }).waitFor();
  assert.equal(await popup.locator("#acceptClick").isVisible(), false);
  assert.equal(await popup.locator("#upload").isVisible(), false);
  assert.equal(await popup.locator("#decline").isVisible(), false);
  assert.equal(await destination.locator("#image").evaluate((input) => input.files.length), 0);
  const opened = track(context.waitForEvent("page"));
  await popup.getByRole("button", { name: "Open in separate window" }).click();
  let approval = await resolveTracked(opened);
  await approval
    .getByText(/Send a file to .* Guide image|Send a file to .*“Guide image”/)
    .waitFor();
  assert.equal(await approval.locator("#pair").isVisible(), false);
  assert.equal(await approval.locator("#sharing").isVisible(), false);
  assert.equal(await approval.locator("#acceptClick").isVisible(), false);
  assert.equal(await approval.locator("#upload").isVisible(), true);
  assert.equal(await approval.locator("#decline").isVisible(), true);
  await approval.getByLabel("Choose one file (4 MB max)").setInputFiles({
    name: "fixture.png",
    mimeType: "image/png",
    buffer: png,
  });
  await setTimeout(900);
  assert.match(await approval.locator("#target").innerText(), /Guide image/);
  assert.equal(
    await approval.getByLabel("Choose one file (4 MB max)").evaluate((input) => input.files.length),
    1,
  );
  await approval.getByRole("button", { name: "Send selected file" }).click();
  assert.deepEqual(await resolveTracked(operation), { selected: true, verified: false });
  console.log("Gateway screenshot selected.");
  await approval.close();

  operation = track(
    call({
      operation: "click",
      ref: await ref("checkbox", "Simulate interruption after insert"),
    }),
  );
  const inlinePages = context.pages().length;
  await clickInline("Allow click");
  assert.deepEqual(await resolveTracked(operation), { dispatched: true });
  assert.equal(context.pages().length, inlinePages);
  operation = track(call({ operation: "click", ref: await ref("button", "Insert image") }));
  await popup.getByText(/Insert image.*the webpage/).waitFor();
  await clickInline("Allow click");
  assert.deepEqual(await resolveTracked(operation), { dispatched: true });
  assert.equal(context.pages().length, inlinePages);
  await destination.getByText(/Outcome unknown/).waitFor();
  console.log("Gateway insert acknowledgement lost; reopening guide.");

  await destination.reload();
  await popup.getByText("Paired; no tab shared", { exact: true }).waitFor();
  assert.equal(broker.status("fixture").origin, null);
  await assert.rejects(call({ operation: "inspect" }), /No Chrome tab/);
  await shareGuide();
  const checksum = createHash("sha256").update(png).digest("hex");
  const marker = destination.locator('li[data-marker="gateway-figure"]');
  let markerCount = await marker.count();
  for (let attempt = 0; markerCount === 0 && attempt < 30; attempt += 1) {
    await setTimeout(100);
    markerCount = await marker.count();
  }
  assert.equal(markerCount, 1, "The uncertain operation must have inserted exactly one figure.");
  assert.equal(await marker.innerText(), `gateway-figure ${checksum}`);
  for (const [role, text] of [
    ["img", "gateway-figure"],
    ["listitem", `gateway-figure ${checksum}`],
  ]) {
    const { verified, matches, origin } = await call({ operation: "verify", role, text });
    assert.deepEqual({ verified, matches, origin }, { verified: true, matches: 1, origin: site });
  }

  await destination.locator("#marker").selectOption("binding-figure");
  operation = track(call({ operation: "upload", ref: await ref("file", "Guide image") }));
  await popup.getByRole("button", { name: "Open in separate window" }).waitFor();
  const bindingApproval = track(context.waitForEvent("page"));
  await popup.getByRole("button", { name: "Open in separate window" }).click();
  approval = await resolveTracked(bindingApproval);
  const bindingPicker = approval.getByLabel("Choose one file (4 MB max)");
  await bindingPicker.waitFor();
  await bindingPicker.setInputFiles({
    name: "binding.png",
    mimeType: "image/png",
    buffer: bindingPng,
  });
  await approval.getByRole("button", { name: "Send selected file" }).click();
  assert.deepEqual(await resolveTracked(operation), { selected: true, verified: false });
  console.log("Binding screenshot selected after approval appeared.");
  await approval.close();
  operation = track(call({ operation: "click", ref: await ref("button", "Insert image") }));
  await clickInline("Allow click");
  assert.deepEqual(await resolveTracked(operation), { dispatched: true });
  await destination.getByText("Inserted and acknowledged", { exact: true }).waitFor();
  const bindingChecksum = createHash("sha256").update(bindingPng).digest("hex");
  const binding = destination.locator('li[data-marker="binding-figure"]');
  await binding.waitFor();
  assert.equal(await marker.count(), 1);
  assert.equal(await binding.count(), 1);
  assert.equal(await binding.innerText(), "binding-figure " + bindingChecksum);
  const verification = await call({
    operation: "verify",
    role: "listitem",
    text: "binding-figure " + bindingChecksum,
  });
  assert.equal(verification.verified, true);
  assert.equal(verification.matches, 1);

  await worker.evaluate(() => {
    const original = globalThis.fetch;
    globalThis.__coxOriginalFetch = original;
    globalThis.__coxBlockFetch = true;
    globalThis.fetch = (...args) =>
      globalThis.__coxBlockFetch
        ? Promise.reject(new TypeError("Temporary network failure for the linked browser test."))
        : original.apply(globalThis, args);
  });
  try {
    await popup.getByText("Cannot reach Cox right now. Retrying…").waitFor();
    assert.equal(await popup.locator("#status").innerText(), "Shared: " + site);
    assert.equal(broker.status("fixture").origin, site);
    await setTimeout(1_300);
    assert.equal(await popup.locator("#status").innerText(), "Shared: " + site);
    assert.equal(broker.status("fixture").origin, site);
  } finally {
    await worker.evaluate(() => {
      globalThis.__coxBlockFetch = false;
      globalThis.fetch = globalThis.__coxOriginalFetch;
      delete globalThis.__coxOriginalFetch;
      delete globalThis.__coxBlockFetch;
    });
  }
  await popup.getByText("Cannot reach Cox right now. Retrying…").waitFor({ state: "hidden" });
  await popup.getByText("Shared: " + site, { exact: true }).waitFor();
  console.log("Temporary poll failure keeps sharing; revoked still clears it.");

  await destination.evaluate((siteOrigin) => {
    const link = document.createElement("a");
    link.href = `${siteOrigin}/gateway?view=exact&token=link-secret-token#secret-link-fragment`;
    link.textContent = "Gateway link with secret";
    const form = document.createElement("form");
    form.action = `${siteOrigin}/binding?mode=exact&access_token=form-secret-token`;
    form.method = "get";
    const button = document.createElement("button");
    button.type = "submit";
    button.textContent = "Gateway form with secret";
    form.append(button);
    document.querySelector("main")?.append(link, form);
  }, site);
  await destination.evaluate(() => {
    const hiddenButton = document.createElement("button");
    hiddenButton.type = "button";
    hiddenButton.textContent = "Hidden action";
    hiddenButton.hidden = true;
    hiddenButton.addEventListener("click", () => {
      window.__hiddenAction = true;
    });
    const hiddenLink = document.createElement("a");
    hiddenLink.href = "/gateway";
    hiddenLink.textContent = "Hidden link";
    hiddenLink.style.display = "none";
    hiddenLink.addEventListener("click", () => {
      window.__hiddenLink = true;
    });
    document.querySelector("main")?.append(hiddenButton, hiddenLink);
  });
  const hiddenInspection = await call({ operation: "inspect" });
  assert.equal(
    hiddenInspection.elements.some((element) => element.name === "Hidden action"),
    false,
  );
  assert.equal(
    hiddenInspection.elements.some((element) => element.name === "Hidden link"),
    false,
  );
  const linkPending = call({
    operation: "click",
    ref: await ref("link", "Gateway link with secret"),
  });
  const linkRejected = assert.rejects(linkPending, /declined/);
  await popup
    .locator("#target")
    .filter({ hasText: /Gateway link with secret/ })
    .waitFor();
  const linkPrompt = await popup.locator("#target").innerText();
  assert.ok(linkPrompt.includes("It would open "), linkPrompt);
  assert.ok(linkPrompt.includes(site + "/gateway?view=exact&token=[hidden]#[hidden]"), linkPrompt);
  assert.ok(!linkPrompt.includes("link-secret-token"));
  assert.ok(!linkPrompt.includes("secret-link-fragment"));
  assert.equal(await popup.locator("#decline").isVisible(), true);
  assert.equal(
    await popup.getByRole("button", { name: "Open in separate window" }).isVisible(),
    true,
  );
  if (process.env.COX_APPROVAL_SCREENSHOT) {
    await popup.bringToFront();
    const viewport = popup.viewportSize();
    await popup.setViewportSize({ width: 370, height: 720 });
    await mkdir(dirname(process.env.COX_APPROVAL_SCREENSHOT), { recursive: true });
    await popup.locator("#approval").screenshot({ path: process.env.COX_APPROVAL_SCREENSHOT });
    if (viewport) await popup.setViewportSize(viewport);
  }
  await popup.locator("#language").click();
  await popup
    .locator("#target")
    .filter({ hasText: /将打开 / })
    .waitFor();
  assert.equal(await popup.getByRole("button", { name: "在单独窗口打开" }).isVisible(), true);
  const zhLinkPrompt = await popup.locator("#target").innerText();
  assert.ok(zhLinkPrompt.includes("将打开 "), zhLinkPrompt);
  assert.ok(
    zhLinkPrompt.includes(site + "/gateway?view=exact&token=[hidden]#[hidden]"),
    zhLinkPrompt,
  );
  await popup.locator("#language").click();
  await popup
    .locator("#target")
    .filter({ hasText: /It would open / })
    .waitFor();
  const requestId = await popup.evaluate(async () => {
    const result = await chrome.runtime.sendMessage({ kind: "status", action: "status" });
    return result?.request?.id ?? null;
  });
  assert.ok(requestId, "The inline request must expose an id for stale-id checks.");
  for (const action of ["acceptClick", "decline"]) {
    const stale = await popup.evaluate(
      async ({ action, id }) =>
        chrome.runtime.sendMessage({ kind: action, action, id: id + "-stale" }),
      { action, id: requestId },
    );
    assert.match(stale.error, /no longer active/);
  }
  await popup.locator("#acceptClick").evaluate((element) => element.click());
  await popup.locator("#decline").evaluate((element) => element.click());
  await setTimeout(150);
  assert.equal(await popup.locator("#acceptClick").isVisible(), true);
  assert.equal(await popup.locator("#decline").isVisible(), true);
  assert.equal(broker.status("fixture").origin, site);
  assert.equal(await destination.evaluate(() => window.__hiddenAction), undefined);
  assert.equal(await popup.locator("#pair").isVisible(), false);
  assert.equal(await popup.locator("#share").isVisible(), false);
  assert.equal(await popup.locator("#reset").isVisible(), false);
  await popup.locator("#reset").evaluate((element) => element.click());
  await setTimeout(150);
  assert.equal(broker.status("fixture").origin, site);
  const linkPages = context.pages().length;
  await popup.locator("#decline").click();
  await linkRejected;
  assert.equal(context.pages().length, linkPages);

  const formPending = call({
    operation: "click",
    ref: await ref("button", "Gateway form with secret"),
  });
  const formRejected = assert.rejects(formPending, /declined/);
  await popup
    .locator("#target")
    .filter({ hasText: /Gateway form with secret/ })
    .waitFor();
  await setTimeout(900);
  const formPrompt = await popup.locator("#target").innerText();
  assert.ok(formPrompt.includes("It would submit the form to "), formPrompt);
  assert.ok(formPrompt.includes(site + "/binding?mode=exact&access_token=[hidden]"), formPrompt);
  assert.ok(!formPrompt.includes("form-secret-token"));
  const formPages = context.pages().length;
  await popup.locator("#decline").click();
  await formRejected;
  assert.equal(context.pages().length, formPages);
  await popup.locator("#decline").waitFor({ state: "hidden" });
  console.log("Exact sanitized form and link destinations shown and declined.");

  await destination.evaluate(() => history.pushState(null, "", "/document?stale=1"));
  await assert.rejects(
    call({ operation: "inspect" }),
    /unshared or navigated|shared page changed|No Chrome tab/,
  );
  await popup.getByText("Paired; no tab shared", { exact: true }).waitFor();
  assert.equal(broker.status("fixture").origin, null);
  await destination.evaluate(() => history.back());
  await destination.waitForURL(site + "/document");
  await shareGuide();
  console.log("A changed document URL cleared the stale shared document.");

  const pending = track(call({ operation: "click", ref: await ref("button", "Insert image") }));
  await popup.getByRole("button", { name: "Allow click" }).waitFor();
  await destination.goto(site + "/gateway");
  await assert.rejects(resolveTracked(pending), /unshared or navigated/);
  assert.equal(broker.status("fixture").origin, null);
  console.log(
    "Chrome activeTab, both configuration screenshots, no duplicate after uncertain read-back and revocation passed.",
  );

  console.log(
    "Validating select, scrolling, key, hover, drag, iframe, shadow, download and artifacts.",
  );
  await destination.goto(site + "/document");
  await destination.waitForURL(site + "/document");
  await shareGuide();
  const frame = destination.frameLocator('iframe[title="Same-origin frame"]');
  await frame.locator("#frame-action").waitFor();
  await destination.locator("#shadow-action").waitFor();

  assert.deepEqual(
    await call({
      operation: "select",
      ref: await refNamed("Image marker"),
      value: "screenshot-one",
    }),
    { selected: true, value: "screenshot-one" },
  );
  assert.equal(await destination.locator("#marker").inputValue(), "screenshot-one");
  assert.equal(await destination.locator("#marker-output").innerText(), "screenshot-one");

  assert.deepEqual(await call({ operation: "scroll", x: 0, y: 320 }), {
    scrolled: true,
    x: 0,
    y: 320,
  });
  await destination.waitForFunction(() => window.scrollY > 0);
  const scrolledPosition = await destination.evaluate(() => window.scrollY);
  assert.ok(scrolledPosition > 0);
  await destination.evaluate(() => window.scrollTo(0, 0));

  const keyPending = track(
    call({
      operation: "key",
      ref: await refNamed("Key field"),
      key: "Enter",
    }),
  );
  await clickInline("Allow key press");
  assert.deepEqual(await resolveTracked(keyPending), { dispatched: true, key: "Enter" });
  assert.equal(await destination.locator("#key-output").innerText(), "Key Enter");

  assert.deepEqual(await call({ operation: "hover", ref: await refNamed("Hover target") }), {
    hovered: true,
    target: "Hover target",
    name: "Hover target",
    role: "button",
  });
  assert.equal(await destination.locator("#hover-output").innerText(), "Hovered target");

  const [dragRef, dropRef] = await refsNamed("Drag card", "Drop zone");
  const dragPending = track(
    call({
      operation: "drag",
      ref: dragRef,
      to: dropRef,
    }),
  );
  await review("Allow drag");
  assert.match(await popup.locator("#target").innerText(), /Drag card.*Drop zone/);
  await clickInline("Allow drag");
  assert.deepEqual(await resolveTracked(dragPending), {
    dragged: true,
    target: "Drag card",
    to: "Drop zone",
  });
  assert.equal(await destination.locator("#drag-output").innerText(), "Dropped card");

  const deniedDownload = call({ operation: "download", ref: await refNamed("Download guide") });
  const deniedRejected = assert.rejects(deniedDownload, /declined/);
  await review("Allow download");
  assert.match(await popup.locator("#target").innerText(), /Download guide/);
  await popup.locator("#decline").click();
  await deniedRejected;
  await popup.locator("#acceptClick").waitFor({ state: "hidden" });
  await popup.locator("#decline").waitFor({ state: "hidden" });
  await popup.locator("#target").waitFor({ state: "hidden" });
  assert.equal(broker.status("fixture").origin, site);
  assert.deepEqual(
    await destination.evaluate(() => fetch("/api/downloads").then((response) => response.json())),
    [],
  );

  const expiredDownload = call({ operation: "download", ref: await refNamed("Download guide") });
  const expiredRejected = assert.rejects(expiredDownload, /expired/);
  await review("Allow download");
  await worker.evaluate(() => {
    if (pickup) expirePickup(pickup);
  });
  await expiredRejected;
  await popup.locator("#acceptClick").waitFor({ state: "hidden" });
  await popup.locator("#decline").waitFor({ state: "hidden" });
  await popup.locator("#target").waitFor({ state: "hidden" });
  assert.equal(broker.status("fixture").origin, site);
  assert.deepEqual(
    await destination.evaluate(() => fetch("/api/downloads").then((response) => response.json())),
    [],
  );

  const downloadEvent = track(destination.waitForEvent("download", { timeout: 10_000 }));
  const approvedDownload = track(
    call({ operation: "download", ref: await refNamed("Download guide") }),
  );
  await popup
    .locator("#target")
    .filter({ hasText: /Download guide/ })
    .waitFor();
  assert.match(await popup.locator("#target").innerText(), /It downloads from /);
  assert.ok((await popup.locator("#target").innerText()).includes(site + "/download/guide.txt"));
  await clickInline("Allow download");
  assert.deepEqual(await resolveTracked(approvedDownload), {
    downloaded: true,
    target: "Download guide",
    destination: site + "/download/guide.txt",
  });
  const downloaded = await resolveTracked(downloadEvent);
  assert.equal(downloaded.suggestedFilename(), "cox-guide.txt");
  const downloadedPath = await downloaded.path();
  assert.ok(downloadedPath);
  assert.match(await readFile(downloadedPath, "utf8"), /signed-in session/);
  assert.deepEqual(
    await destination.evaluate(() => fetch("/api/downloads").then((response) => response.json())),
    [{ path: "/download/guide.txt", signedIn: true }],
  );
  assert.equal(broker.status("fixture").origin, site);

  const frameInspection = await call({ operation: "inspect", query: "Frame button" });
  assert.ok(
    frameInspection.elements.some(
      (element) => element.role === "button" && element.name === "Frame button",
    ),
  );
  const shadowInspection = await call({ operation: "inspect", query: "Shadow button" });
  assert.ok(
    shadowInspection.elements.some(
      (element) => element.role === "button" && element.name === "Shadow button",
    ),
  );

  const capture = async (viaApprovalWindow = false) => {
    const shotPending = track(call({ operation: "screenshot" }));
    let button;
    let fallbackWindow;
    if (viaApprovalWindow) {
      await popup.locator("#target").waitFor();
      const fallbackOpened = track(context.waitForEvent("page"));
      await popup.locator("#openApproval").click();
      fallbackWindow = await resolveTracked(fallbackOpened);
      await fallbackWindow.locator("#target").waitFor();
      assert.match(await fallbackWindow.locator("#target").innerText(), /screenshot/i);
      button = fallbackWindow.locator("#acceptClick");
    } else {
      button = await review("Allow screenshot");
      assert.match(await popup.locator("#target").innerText(), /screenshot/i);
    }
    await button.click();
    const result = await resolveTracked(shotPending);
    assert.equal(typeof result.pngBase64, "string");
    const bytes = Buffer.from(result.pngBase64, "base64");
    assert.ok(bytes.subarray(0, 8).equals(pngHeader));
    assert.equal(bytes.toString("ascii", 12, 16), "IHDR");
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    const ratio = await destination.evaluate(() => window.devicePixelRatio);
    assert.ok(result.width === width || Math.round(result.width * ratio) === width);
    assert.ok(result.height === height || Math.round(result.height * ratio) === height);
    await popup.locator("#acceptClick").waitFor({ state: "hidden" });
    if (fallbackWindow) await fallbackWindow.close();
    return bytes;
  };
  const firstScreenshot = await capture(true);
  await call({ operation: "scroll", x: 0, y: 320 });
  await destination.waitForFunction(() => window.scrollY > 0);
  const secondScreenshot = await capture();
  assert.notEqual(
    createHash("sha256").update(firstScreenshot).digest("hex"),
    createHash("sha256").update(secondScreenshot).digest("hex"),
  );
  await destination.evaluate(() => window.scrollTo(0, 0));
  console.log("Screenshots captured.");

  const artifactDocument = "guide-" + "a".repeat(80);
  const artifactTarget = (marker) => "target-" + marker + "-" + "0".repeat(80);
  const insertArtifact = async (marker, bytes, artifactId) => {
    const target = artifactTarget(marker);
    await call({
      operation: "select",
      ref: await refNamed("Image marker"),
      value: marker,
    });
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const artifactPending = track(
      broker.execute(
        "fixture",
        {
          operation: "upload_artifact",
          ref: await refNamed("Guide image"),
          artifactId,
          document: artifactDocument,
          target,
        },
        undefined,
        bytes.toString("base64"),
      ),
    );
    const insertButton = await review("Allow insert");
    assert.equal(await popup.locator("#upload").isVisible(), false);
    const prompt = await popup.locator("#target").innerText();
    assert.match(prompt, /Guide image/);
    assert.ok(prompt.includes(target));
    assert.ok(prompt.includes(artifactDocument));
    await insertButton.click();
    const injected = await resolveTracked(artifactPending);
    assert.deepEqual(injected, {
      inserted: true,
      attachment: artifactDocument + ".png",
    });
    const clickPending = track(
      call({ operation: "click", ref: await ref("button", "Insert image") }),
    );
    await clickInline("Allow click");
    assert.deepEqual(await resolveTracked(clickPending), { dispatched: true });
    await verifyFigure(marker, checksum);
    const verification = await call({
      operation: "verify_artifact",
      artifactId,
      document: artifactDocument,
      target,
      text: `${marker} ${checksum}`,
    });
    assert.equal(verification.verified, true);
    assert.equal(verification.matches, 1);
    assert.equal(verification.role, "listitem");
    assert.equal(verification.text, `${marker} ${checksum}`);
    const wrong = await call({
      operation: "verify_artifact",
      artifactId,
      document: artifactDocument,
      target,
      text: `${marker} unexpected`,
    });
    assert.equal(wrong.verified, false);
    assert.equal(wrong.matches, 0);
    assert.equal(wrong.role, undefined);
    assert.equal(wrong.text, undefined);
    assert.equal(await destination.locator(`li[data-marker="${marker}"]`).count(), 1);
  };
  await insertArtifact("screenshot-one", firstScreenshot, "11111111-1111-4111-8111-111111111111");
  await insertArtifact("screenshot-two", secondScreenshot, "22222222-2222-4222-8222-222222222222");
  const storedFigures = await destination.evaluate(() =>
    fetch("/api/figures").then((response) => response.json()),
  );
  assert.equal(storedFigures.filter((figure) => figure.marker === "screenshot-one").length, 1);
  assert.equal(storedFigures.filter((figure) => figure.marker === "screenshot-two").length, 1);
  assert.equal(await destination.locator('li[data-marker="screenshot-one"]').count(), 1);
  assert.equal(await destination.locator('li[data-marker="screenshot-two"]').count(), 1);
  console.log("Artifacts inserted after approval and verified.");

  await destination.evaluate(() => location.assign("/other"));
  await popup.getByText("Paired; no tab shared", { exact: true }).waitFor({ timeout: 10_000 });
  assert.equal(broker.status("fixture").origin, null);
  await assert.rejects(
    call({ operation: "inspect" }),
    /No Chrome tab|unshared|shared page changed/,
  );

  await destination.goto(site + "/document");
  await destination.waitForURL(site + "/document");
  await shareGuide(true);
  await destination.evaluate(() => location.assign("/other"));
  await destination.waitForURL(site + "/other");
  let revalidated = false;
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const href = await worker.evaluate(() => {
      const link = [...links.values()][0];
      const record = link?.tabs?.find((entry) => entry.shareId === link.active);
      return record?.href ?? null;
    });
    if (href === site + "/other") {
      revalidated = true;
      break;
    }
    await setTimeout(100);
  }
  assert.ok(revalidated, "The same-origin page must remain attached after navigation.");
  let otherInspection = null;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const inspection = await call({ operation: "inspect" });
      if (inspection.elements.some((element) => element.name === "Other field")) {
        otherInspection = inspection;
        break;
      }
    } catch {}
    await setTimeout(100);
  }
  assert.ok(otherInspection, "The opted-in same-origin page must stay shared.");
  assert.equal(broker.status("fixture").origin, site);
  await popup.getByText("Shared: " + site, { exact: true }).waitFor();

  const alternateOrigin = site.replace("127.0.0.1", "localhost");
  await destination.evaluate((url) => location.assign(url), alternateOrigin + "/document");
  await popup.getByText("Paired; no tab shared", { exact: true }).waitFor({ timeout: 10_000 });
  assert.equal(broker.status("fixture").origin, null);
  await assert.rejects(
    call({ operation: "inspect" }),
    /No Chrome tab|unshared|shared page changed/,
  );

  await destination.goto(site + "/document");
  await destination.waitForURL(site + "/document");
  await shareGuide(true);
  await popup.locator("#unshare").click();
  await popup.getByText("Paired; no tab shared", { exact: true }).waitFor();
  assert.equal(broker.status("fixture").origin, null);
  await assert.rejects(
    call({ operation: "inspect" }),
    /No Chrome tab|unshared|shared page changed/,
  );
  console.log("Extended actions, artifacts, same-origin opt-in and revocation passed.");
  if (approval && !approval.isClosed()) await approval.close();

  console.log("Validating pair selection and background tab sharing.");
  const secondSetup = await broker.start({ threadId: "fixture-two" });
  await popup.getByRole("button", { name: "Pair another thread" }).click();
  assert.equal(await popup.locator("#pair").isVisible(), true);
  await popup.locator("#endpoint").fill(secondSetup.endpoint);
  await popup.locator("#code").fill(secondSetup.pairingCode);
  await popup.getByRole("button", { name: "Pair with Cox" }).click();
  await popup.waitForFunction(() => document.querySelector("#pairs")?.options.length === 2);
  const firstLabel = "Cox " + new URL(setup.endpoint).host;
  const secondLabel = "Cox " + new URL(secondSetup.endpoint).host;
  await popup.getByText("Selected: " + secondLabel, { exact: true }).waitFor();
  assert.equal(await popup.locator("#pair").isVisible(), false);
  assert.equal(await popup.locator("#pairAnother").isVisible(), true);

  await popup.bringToFront();
  await popup.locator("#pairs").focus();
  await popup.keyboard.press("ArrowUp");
  await popup.getByText("Selected: " + firstLabel, { exact: true }).waitFor();
  await shareGuide();
  assert.equal(broker.status("fixture").origin, site);
  assert.equal(broker.status("fixture-two").origin, null);
  await popup.locator("#unshare").click();
  await popup.getByText("Paired; no tab shared", { exact: true }).waitFor();

  await popup.bringToFront();
  await popup.locator("#pairs").focus();
  await popup.keyboard.press("ArrowDown");
  await popup.getByText("Selected: " + secondLabel, { exact: true }).waitFor();
  await shareGuide();
  assert.equal(broker.status("fixture-two").origin, site);
  assert.equal(broker.status("fixture").origin, null);
  const secondInspection = await broker.execute("fixture-two", { operation: "inspect" });
  assert.ok(secondInspection.elements.some((element) => element.name === "Image marker"));
  await popup.locator("#unshare").click();
  await popup.getByText("Paired; no tab shared", { exact: true }).waitFor();
  console.log("Pair selection passed; requesting background origin permission.");

  const secureUrl = secureSite + "/document";
  const grantedOrigins = () =>
    worker.evaluate(async () => (await chrome.permissions.getAll()).origins ?? []);
  assert.deepEqual(await grantedOrigins(), []);
  await popup.bringToFront();
  await popup.locator("#backgroundUrl").fill(secureUrl);
  assert.equal(await popup.locator("#sameOrigin").isChecked(), false);
  await worker.evaluate(() => {
    self.activatedTabs = [];
    chrome.tabs.onActivated.addListener(({ tabId }) => self.activatedTabs.push(tabId));
  });
  await popup.locator("#background").click();
  await setTimeout(800);
  await run("xdotool", ["windowfocus", "--sync", window], { timeout: 5_000 });
  await run("xdotool", ["key", "Tab"], { timeout: 5_000 });
  await run("xdotool", ["key", "Return"], { timeout: 5_000 });
  await popup.getByText("Shared: " + secureSite, { exact: true }).waitFor({ timeout: 15_000 });
  assert.equal(broker.status("fixture-two").origin, secureSite);
  assert.deepEqual(await grantedOrigins(), [secureSite + "/*"]);
  assert.equal(broker.status("fixture").origin, null);
  const secureTabs = await worker.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    return tabs.filter((tab) => tab.url === url).map((tab) => ({ active: tab.active }));
  }, secureUrl);
  assert.deepEqual(secureTabs, [{ active: false }]);
  const backgroundPage = context.pages().find((page) => page.url() === secureUrl);
  assert(backgroundPage);
  // Playwright forces document.hasFocus() even for inactive tabs by default.
  const session = await context.newCDPSession(backgroundPage);
  await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  await backgroundPage.evaluate(() => {
    window.wasFocused = document.hasFocus();
    window.addEventListener("focus", () => {
      window.wasFocused = true;
    });
  });
  const backgroundCall = (action) => broker.execute("fixture-two", action);
  const backgroundRef = async (name) => {
    const { elements } = await backgroundCall({ operation: "inspect" });
    const matches = elements.filter((element) => element.name === name);
    assert.equal(matches.length, 1, name);
    return matches[0].ref;
  };
  const inactive = async () => {
    assert.equal(
      await backgroundPage.evaluate(() => document.hasFocus() || window.wasFocused),
      false,
    );
    assert.equal(
      await worker.evaluate(async (url) => {
        const tabs = await chrome.tabs.query({});
        const target = tabs.find((tab) => tab.url === url);
        return !target || target.active || self.activatedTabs.includes(target.id);
      }, secureUrl),
      false,
    );
  };
  await inactive();
  const secureInspection = await backgroundCall({ operation: "inspect" });
  assert.ok(secureInspection.elements.some((element) => element.name === "Secure action"));
  await inactive();
  for (const [name, value] of [
    ["Item", "Alpha"],
    ["City", "Paris"],
  ]) {
    const filled = await backgroundCall({
      operation: "fill",
      ref: await backgroundRef(name),
      value,
    });
    assert.equal(filled.matched, true);
    await inactive();
  }
  for (const [name, count] of [
    ["Review", 1],
    ["Details", 2],
    ["Confirm", 0],
  ]) {
    const pendingClick = track(
      backgroundCall({ operation: "click", ref: await backgroundRef(name) }),
    );
    await clickInline("Allow click");
    assert.deepEqual(await resolveTracked(pendingClick), { dispatched: true });
    assert.equal(await backgroundPage.locator("dialog[open]").count(), count);
    await inactive();
  }
  assert.equal(await backgroundPage.locator("#result").innerText(), "Alpha / Paris");
  await backgroundCall({ operation: "scroll", x: 0, y: 600 });
  await backgroundPage.waitForFunction(() => window.scrollY > 0, undefined, {
    polling: 100,
    timeout: 5000,
  });
  await inactive();
  console.log(
    "Shared background form, nested dialogs and scrolling passed without activating the tab.",
  );
  const revokeStatus = Promise.withResolvers();
  let interceptedRevoke = false;
  const revokeRoute = async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    assert.equal(interceptedRevoke, false, "Only one revocation POST should be intercepted.");
    interceptedRevoke = true;
    let continued = false;
    try {
      const status = await popup.evaluate(() =>
        chrome.runtime.sendMessage({ kind: "status", action: "status" }),
      );
      assert.equal(broker.status("fixture-two").origin, secureSite);
      assert.equal(await popup.locator("#status").innerText(), "Shared: " + secureSite);
      assert.equal(
        await popup.getByText("Paired; no tab shared", { exact: true }).isVisible(),
        false,
      );
      await route.continue();
      continued = true;
      revokeStatus.resolve(status);
    } catch (error) {
      revokeStatus.reject(error);
      if (!continued) await route.continue().catch(() => {});
    }
  };
  await context.route("**/cox-browser-link/revoke", revokeRoute);
  try {
    await popup.locator("#unshare").click();
    const statusDuringRevoke = await Promise.race([
      revokeStatus.promise,
      setTimeout(10_000, undefined, { ref: false }).then(() => {
        throw new Error("Timed out waiting for revocation status.");
      }),
    ]);
    assert.equal(interceptedRevoke, true);
    assert.equal(statusDuringRevoke.paired, true);
    assert.equal(statusDuringRevoke.origin, secureSite);
    await popup.getByText("Paired; no tab shared", { exact: true }).waitFor({ timeout: 10_000 });
    const statusAfterRevoke = await popup.evaluate(() =>
      chrome.runtime.sendMessage({ kind: "status", action: "status" }),
    );
    assert.equal(statusAfterRevoke.origin, null);
    assert.equal(broker.status("fixture-two").origin, null);
    await assert.rejects(
      broker.execute("fixture-two", { operation: "inspect" }),
      /No Chrome tab|unshared|shared page changed/,
    );
  } finally {
    await context.unroute("**/cox-browser-link/revoke", revokeRoute);
  }
  console.log("Pair selection and background tab sharing passed.");
} finally {
  await context?.close();
  broker.revoke();
  fixture.close();
  if (secureServer?.listening) secureServer.close();
  await rm(profile, { recursive: true, force: true });
}
