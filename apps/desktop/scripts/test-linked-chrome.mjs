import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
const profile = await mkdtemp(join(tmpdir(), "cox-linked-chrome-"));
const broker = new BrowserLink();
const fixture = createComputerWorkflowFixture();
let context;

try {
  await new Promise((resolve) => fixture.listen(0, "127.0.0.1", resolve));
  const site = `http://127.0.0.1:${fixture.address().port}`;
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
  const shareGuide = async () => {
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
      await popup.getByRole("button", { name: "Share this tab" }).click();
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
  const ref = async (role, name) => {
    const { elements } = await call({ operation: "inspect" });
    const match = elements.find((element) => element.role === role && element.name === name);
    assert(match, `No visible ${role} named ${name}`);
    return match.ref;
  };

  let operation = call({ operation: "upload", ref: await ref("file", "Guide image") });
  await popup.getByRole("button", { name: "Review Chrome request" }).waitFor();
  assert.equal(await popup.locator("#acceptClick").isVisible(), false);
  assert.equal(await popup.locator("#upload").isVisible(), false);
  assert.equal(await popup.locator("#decline").isVisible(), false);
  assert.equal(await destination.locator("#image").evaluate((input) => input.files.length), 0);
  const opened = context.waitForEvent("page");
  await popup.getByRole("button", { name: "Review Chrome request" }).click();
  let approval = await opened;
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
  assert.deepEqual(await operation, { selected: true, verified: false });
  console.log("Gateway screenshot selected.");

  operation = call({
    operation: "click",
    ref: await ref("checkbox", "Simulate interruption after insert"),
  });
  await approval.getByRole("button", { name: "Allow click" }).click();
  assert.deepEqual(await operation, { dispatched: true });
  operation = call({ operation: "click", ref: await ref("button", "Insert image") });
  await approval.getByText(/Insert image.*the webpage/).waitFor();
  await approval.getByRole("button", { name: "Allow click" }).click();
  assert.deepEqual(await operation, { dispatched: true });
  await destination.getByText(/Outcome unknown/).waitFor();
  console.log("Gateway insert acknowledgement lost; reopening guide.");
  await approval.close();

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
  operation = call({ operation: "upload", ref: await ref("file", "Guide image") });
  const bindingApproval = context.waitForEvent("page");
  await popup.getByRole("button", { name: "Review Chrome request" }).click();
  approval = await bindingApproval;
  const bindingPicker = approval.getByLabel("Choose one file (4 MB max)");
  await bindingPicker.waitFor();
  await bindingPicker.setInputFiles({
    name: "binding.png",
    mimeType: "image/png",
    buffer: bindingPng,
  });
  await approval.getByRole("button", { name: "Send selected file" }).click();
  assert.deepEqual(await operation, { selected: true, verified: false });
  console.log("Binding screenshot selected after approval appeared.");
  operation = call({ operation: "click", ref: await ref("button", "Insert image") });
  await approval.getByRole("button", { name: "Allow click" }).click();
  assert.deepEqual(await operation, { dispatched: true });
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
  await approval.getByText(/Gateway link with secret/).waitFor();
  const linkPrompt = await approval.locator("#target").innerText();
  assert.ok(linkPrompt.includes("It would open "), linkPrompt);
  assert.ok(linkPrompt.includes(site + "/gateway?view=exact&token=[hidden]#[hidden]"), linkPrompt);
  assert.ok(!linkPrompt.includes("link-secret-token"));
  assert.ok(!linkPrompt.includes("secret-link-fragment"));
  await approval.locator("#language").click();
  const zhLinkPrompt = await approval.locator("#target").innerText();
  assert.ok(zhLinkPrompt.includes("将打开 "), zhLinkPrompt);
  assert.ok(
    zhLinkPrompt.includes(site + "/gateway?view=exact&token=[hidden]#[hidden]"),
    zhLinkPrompt,
  );
  await approval.locator("#language").click();
  assert.equal(await approval.locator("#pair").isVisible(), false);
  assert.equal(await approval.locator("#sharing").isVisible(), false);
  assert.equal(await approval.locator("#reset").isVisible(), false);
  await approval.locator("#reset").evaluate((element) => element.click());
  await setTimeout(150);
  assert.equal(broker.status("fixture").origin, site);
  assert.equal(await destination.evaluate(() => window.__hiddenAction), undefined);
  await approval.getByRole("button", { name: "Decline" }).click();
  await assert.rejects(linkPending, /declined/);

  const formPending = call({
    operation: "click",
    ref: await ref("button", "Gateway form with secret"),
  });
  await approval.getByText(/Gateway form with secret/).waitFor();
  await setTimeout(900);
  const formPrompt = await approval.locator("#target").innerText();
  assert.ok(formPrompt.includes("It would submit the form to "), formPrompt);
  assert.ok(formPrompt.includes(site + "/binding?mode=exact&access_token=[hidden]"), formPrompt);
  assert.ok(!formPrompt.includes("form-secret-token"));
  await approval.getByRole("button", { name: "Decline" }).click();
  await assert.rejects(formPending, /declined/);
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

  const pending = call({ operation: "click", ref: await ref("button", "Insert image") });
  const rejected = assert.rejects(pending, /unshared or navigated/);
  await approval.getByRole("button", { name: "Allow click" }).waitFor();
  await destination.goto(site + "/gateway");
  await rejected;
  assert.equal(broker.status("fixture").origin, null);
  console.log(
    "Chrome activeTab, both configuration screenshots, no duplicate after uncertain read-back and revocation passed.",
  );
} finally {
  await context?.close();
  broker.revoke();
  fixture.close();
  await rm(profile, { recursive: true, force: true });
}
