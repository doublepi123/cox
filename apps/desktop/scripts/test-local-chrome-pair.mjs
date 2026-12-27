// Interactive macOS regression. Requires Playwright's full Chromium build.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { BrowserLink } from "../src/browser-link/broker.ts";
import { offerLocalPair } from "../src/browser-link/local-pair.ts";

if (process.platform !== "darwin") throw new Error("Local Chrome pairing requires macOS.");
const root = fileURLToPath(new URL("../", import.meta.url));
const extension = join(root, "browser-link-extension");
const home = mkdtempSync(join(tmpdir(), "cox-pair-test-"));
const broker = new BrowserLink();
let context, close;
try {
  mkdirSync(join(home, "runtime/bin"), { recursive: true });
  symlinkSync(process.execPath, join(home, "runtime/bin/node"));
  symlinkSync(join(root, "chrome-pair.cjs"), join(home, "chrome-pair.cjs"));
  const threadId = "disposable";
  const setup = await broker.start({ threadId });
  close = await offerLocalPair({
    home,
    resources: home,
    temporary: tmpdir(),
    current: () => (broker.pending(threadId, setup) ? setup : null),
  });
  context = await chromium.launchPersistentContext(
    join(home, "Library/Application Support/Google/Chrome"),
    {
      channel: "chromium",
      headless: false,
      env: { ...process.env, HOME: home },
      args: ["--disable-extensions-except=" + extension, "--load-extension=" + extension],
    },
  );
  const original = context.pages()[0];
  await original.bringToFront();
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  assert.equal(
    await worker.evaluate(() => chrome.permissions.contains({ permissions: ["nativeMessaging"] })),
    false,
  );
  console.log(
    "In Chrome for Testing press Command+Shift+Y, choose Trust and pair with local Cox and allow local communication once.",
  );
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (
      broker.status(threadId).paired &&
      context.pages().length === 1 &&
      (await worker.evaluate(async () =>
        Boolean((await chrome.storage.local.get("trustLocalCox")).trustLocalCox),
      ))
    )
      break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.deepEqual(broker.status(threadId), { paired: true, origin: null, connected: false });
  assert.deepEqual(
    context.pages().map((page) => page.url()),
    [original.url()],
  );
  assert.equal(
    await worker.evaluate(
      async () => (await chrome.storage.local.get("trustLocalCox")).trustLocalCox,
    ),
    true,
  );
  assert.deepEqual(
    await worker.evaluate(async () => (await chrome.permissions.getAll()).origins),
    [],
  );
  console.log("PASS: first grant, popup closed, local pairing confirmed, no tab or origin shared.");
} finally {
  close?.();
  broker.revoke();
  await context?.close();
  rmSync(home, { recursive: true, force: true });
}
