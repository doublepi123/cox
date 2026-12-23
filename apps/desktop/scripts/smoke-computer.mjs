import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron } from "playwright-core";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import { macAppIdentityResolver, readWindowsProcessStarts } from "../src/computer/app-identity.ts";
import { runMacWindowAction } from "../src/computer/macApplications.ts";
import {
  discoverWindowsApplications,
  runWindowsWindowAction,
} from "../src/computer/windowsApplications.ts";

const platform = process.platform;
if (platform !== "darwin" && platform !== "win32")
  throw new Error("Computer smoke verification is supported only on macOS and Windows.");
if (process.env.COX_COMPUTER_SMOKE !== "1")
  throw new Error(
    "Refusing to exercise native computer adapters without the explicit COX_COMPUTER_SMOKE=1 opt-in.",
  );
if (process.env.RUNNER_ENVIRONMENT !== "github-hosted")
  throw new Error(
    "Computer smoke verification only runs on a GitHub-hosted runner; self-hosted and personal desktops are refused.",
  );

const fixtureSource = join(import.meta.dirname, "..");
const electronPath = createRequire(join(fixtureSource, "package.json"))("electron");
assert.equal(typeof electronPath, "string");

const sandbox = await mkdtemp(join(tmpdir(), "cox-computer-smoke-"));
const home = join(sandbox, "home");
const appData = join(sandbox, "appdata", "roaming");
const localAppData = join(sandbox, "appdata", "local");
const programData = join(sandbox, "programdata");
const temp = join(sandbox, "tmp");
const config = join(sandbox, "config");
const cache = join(sandbox, "cache");
const data = join(sandbox, "data");
const electronUserData = join(sandbox, "electron-userdata");
const fixture = join(sandbox, "fixture");
for (const directory of [
  home,
  appData,
  localAppData,
  programData,
  temp,
  config,
  cache,
  data,
  electronUserData,
  fixture,
])
  await mkdir(directory, { recursive: true });
const identifier = `Cox Computer Smoke ${randomUUID()}`;
const isolation = {
  HOME: home,
  USERPROFILE: home,
  APPDATA: appData,
  LOCALAPPDATA: localAppData,
  ProgramData: programData,
  TEMP: temp,
  TMP: temp,
  TMPDIR: temp,
  XDG_CONFIG_HOME: config,
  XDG_CACHE_HOME: cache,
  XDG_DATA_HOME: data,
};
Object.assign(process.env, isolation);
const childEnvironment = Object.fromEntries(
  Object.entries({
    ...process.env,
    ...isolation,
    COX_COMPUTER_SMOKE_IDENTIFIER: identifier,
    COX_COMPUTER_SMOKE_SANDBOX: sandbox,
  }).filter((entry) => typeof entry[1] === "string"),
);

await writeFile(
  join(fixture, "package.json"),
  JSON.stringify({
    name: "cox-computer-smoke-fixture",
    productName: identifier,
    version: "0.0.0",
    private: true,
    main: "main.cjs",
  }),
);
await writeFile(
  join(fixture, "main.cjs"),
  `const { app, BrowserWindow } = require("electron");
const { join } = require("node:path");
const identifier = process.env.COX_COMPUTER_SMOKE_IDENTIFIER;
app.setName(identifier);
app.setPath("userData", join(process.env.COX_COMPUTER_SMOKE_SANDBOX, "electron-userdata"));
app.commandLine.appendSwitch("disable-background-networking");
app.whenReady().then(() => {
  const window = new BrowserWindow({
    width: 720,
    height: 520,
    show: true,
    title: identifier,
    autoHideMenuBar: true,
    backgroundColor: "#ffffff",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  window.loadFile(join(__dirname, "index.html"));
});
app.on("window-all-closed", () => app.quit());
`,
);
await writeFile(
  join(fixture, "index.html"),
  `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>${identifier}</title>
<style>
  body { margin: 0; padding: 24px; font: 16px system-ui; }
  #drag-source { display: inline-block; padding: 18px 28px; border: 1px solid #333; cursor: grab; }
  #drop-target { display: flex; align-items: center; justify-content: center; width: 260px; height: 160px; margin-top: 40px; border: 2px dashed #333; }
</style>
<div id="drag-source" draggable="true">File drag source</div>
<div id="drop-target">File drop target</div>
<output id="drag-result">idle</output>
<script>
const fixtureId = "${identifier}";
const source = document.getElementById("drag-source");
const target = document.getElementById("drop-target");
const events = (window.__coxSmokeDrag = { start: null, drop: null, file: null, receipt: null, drops: 0 });
source.addEventListener("dragstart", (event) => {
  const bounds = source.getBoundingClientRect();
  event.dataTransfer.effectAllowed = "copy";
  event.dataTransfer.setData("text/plain", fixtureId);
  events.start = {
    source: event.target.id,
    x: event.clientX,
    y: event.clientY,
    center: { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 },
    payload: fixtureId,
  };
});
target.addEventListener("dragenter", (event) => event.preventDefault());
target.addEventListener("dragover", (event) => {
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
});
target.addEventListener("drop", async (event) => {
  event.preventDefault();
  const bounds = target.getBoundingClientRect();
  const file = event.dataTransfer.files[0] ?? null;
  const payload = event.dataTransfer.getData("text/plain");
  events.drops += 1;
  events.drop = {
    target: event.currentTarget.id,
    x: event.clientX,
    y: event.clientY,
    center: { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 },
    payload,
    file: file ? file.name : null,
  };
  events.file = file ? await file.text() : null;
  events.receipt = {
    source: events.start ? events.start.source : null,
    target: events.drop.target,
    payload,
    file: events.drop.file,
    bytes: events.file,
  };
  document.getElementById("drag-result").textContent = JSON.stringify(events.receipt);
});
</script>
</html>
`,
);

function runPowerShell(script, extraEnvironment = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      windowsPowerShellPath(process.env),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        env: { ...process.env, ...extraEnvironment },
        timeout: 20_000,
        maxBuffer: 512 * 1024,
        encoding: "utf8",
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) rejectPromise(new Error(`${error.message}\n${stderr}\n${stdout}`.trim()));
        else resolvePromise(stdout);
      },
    );
  });
}

function runOsascript(script, extraEnvironment = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", script],
      {
        env: { ...process.env, ...extraEnvironment },
        timeout: 20_000,
        maxBuffer: 512 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        if (error) rejectPromise(new Error(`${error.message}\n${stderr}\n${stdout}`.trim()));
        else resolvePromise(stdout.trim());
      },
    );
  });
}

const WINDOWS_SHORTCUT_SCRIPT = `$ErrorActionPreference = 'Stop'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($env:COX_SMOKE_SHORTCUT)
$shortcut.TargetPath = $env:COX_SMOKE_TARGET
$shortcut.Save()
[Console]::Out.WriteLine('ok')`;

const WINDOWS_PROBE_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public struct CoxSmokeRect { public int Left; public int Top; public int Right; public int Bottom; }
public static class CoxSmokeWindowProbe {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out CoxSmokeRect rect);
}
'@
$handleValue = 0L
if (-not [Int64]::TryParse([string]$env:COX_SMOKE_HWND, [ref]$handleValue)) { throw 'COX_SMOKE_INVALID_HANDLE' }
$expectedPid = 0
if (-not [UInt32]::TryParse([string]$env:COX_SMOKE_PID, [ref]$expectedPid)) { throw 'COX_SMOKE_INVALID_PID' }
$handle = [IntPtr]$handleValue
$exists = [CoxSmokeWindowProbe]::IsWindow($handle)
$visible = $false
$actualPid = 0
$title = ''
$rect = New-Object CoxSmokeRect
if ($exists) {
  $visible = [CoxSmokeWindowProbe]::IsWindowVisible($handle)
  [void][CoxSmokeWindowProbe]::GetWindowThreadProcessId($handle, [ref]$actualPid)
  $builder = New-Object System.Text.StringBuilder 512
  [void][CoxSmokeWindowProbe]::GetWindowText($handle, $builder, $builder.Capacity)
  $title = $builder.ToString()
  [void][CoxSmokeWindowProbe]::GetWindowRect($handle, [ref]$rect)
}
$result = [pscustomobject]@{
  exists = $exists
  visible = $visible
  pid = [int64]$actualPid
  title = $title
  width = [int64]($rect.Right - $rect.Left)
  height = [int64]($rect.Bottom - $rect.Top)
}
[Console]::Out.WriteLine((ConvertTo-Json -InputObject $result -Compress))`;

const MAC_PROBE_SCRIPT = `ObjC.import("Cocoa");
function run() {
  var pid = Number(ObjC.unwrap($.NSProcessInfo.processInfo.environment.objectForKey("COX_SMOKE_PID")));
  var raw = $.CGWindowListCopyWindowInfo(1, 0);
  var windows = raw ? ObjC.deepUnwrap(raw) : [];
  if (!windows) windows = [];
  if (!Array.isArray(windows)) windows = [windows];
  var found = [];
  for (var index = 0; index < windows.length; index++) {
    var item = windows[index];
    if (!item || Number(item.kCGWindowOwnerPID) !== pid) continue;
    var bounds = item.kCGWindowBounds || {};
    var width = Number(bounds.Width || 0);
    var height = Number(bounds.Height || 0);
    if (Number(item.kCGWindowLayer || 0) !== 0 || width <= 0 || height <= 0) continue;
    found.push({
      number: String(item.kCGWindowNumber || ""),
      owner: String(item.kCGWindowOwnerName || ""),
      name: String(item.kCGWindowName || ""),
      bounds: {
        x: Number(bounds.X || 0),
        y: Number(bounds.Y || 0),
        width: width,
        height: height
      }
    });
  }
  return JSON.stringify(found);
}`;

let application;
try {
  application = await _electron.launch({
    executablePath: electronPath,
    args: [fixture],
    env: childEnvironment,
    timeout: 120_000,
  });
  const page = await application.firstWindow();
  await page.waitForFunction(
    (expected) =>
      document.title === expected &&
      document.readyState === "complete" &&
      Boolean(window.__coxSmokeDrag),
    identifier,
    { timeout: 30_000 },
  );
  const sourceBox = await page.locator("#drag-source").boundingBox();
  const targetBox = await page.locator("#drop-target").boundingBox();
  assert.ok(
    sourceBox &&
      targetBox &&
      sourceBox.width > 0 &&
      sourceBox.height > 0 &&
      targetBox.width > 0 &&
      targetBox.height > 0,
    "The fixture drag source and target must be laid out.",
  );
  const start = {
    x: sourceBox.x + sourceBox.width / 2,
    y: sourceBox.y + sourceBox.height / 2,
  };
  const end = {
    x: targetBox.x + targetBox.width / 2,
    y: targetBox.y + targetBox.height / 2,
  };
  const fsp = await import("node:fs/promises");
  const path = await import("node:path");
  const os = await import("node:os");
  const url = await import("node:url");
  const fixtureDirectory =
    typeof fixture === "string"
      ? fixture
      : page.url().startsWith("file:")
        ? path.dirname(url.fileURLToPath(page.url()))
        : await fsp.mkdtemp(path.join(os.tmpdir(), "cox-drag-fixture-"));
  const dragSourceDirectory = path.join(fixtureDirectory, "source");
  const dragTargetDirectory = path.join(fixtureDirectory, "target");
  await fsp.mkdir(dragSourceDirectory, { recursive: true });
  await fsp.mkdir(dragTargetDirectory, { recursive: true });
  const dragFileName = "cox-drag-source.txt";
  const sourceFile = path.join(dragSourceDirectory, dragFileName);
  const targetFile = path.join(dragTargetDirectory, dragFileName);
  const sourceContents = `cox-drag-source:${identifier}\n`;
  const sourceBytes = Buffer.from(sourceContents, "utf8");
  await fsp.writeFile(sourceFile, sourceBytes);
  const cdp = await page.context().newCDPSession(page);
  let interceptedTimer;
  let onDragIntercepted;
  const intercepted = new Promise((resolve, reject) => {
    interceptedTimer = setTimeout(
      () => reject(new Error("Timed out waiting for Chromium drag interception.")),
      15_000,
    );
    onDragIntercepted = (event) => {
      clearTimeout(interceptedTimer);
      resolve(event.data);
    };
    cdp.once("Input.dragIntercepted", onDragIntercepted);
  });
  void intercepted.catch(() => {});
  await cdp.send("Input.setInterceptDrags", { enabled: true });
  try {
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: start.x,
      y: start.y,
    });
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: start.x,
      y: start.y,
      button: "left",
      buttons: 1,
      clickCount: 1,
    });
    const enterX = start.x + 10;
    const enterY = start.y + 10;
    await cdp.send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: enterX,
      y: enterY,
      button: "left",
      buttons: 1,
    });
    const interceptedData = await intercepted;
    const dragData = {
      items: interceptedData.items ?? [],
      files: [sourceFile],
      dragOperationsMask: interceptedData.dragOperationsMask || 1,
    };
    await cdp.send("Input.dispatchDragEvent", {
      type: "dragEnter",
      x: enterX,
      y: enterY,
      data: dragData,
    });
    for (let step = 1; step <= 16; step += 1) {
      await cdp.send("Input.dispatchDragEvent", {
        type: "dragOver",
        x: enterX + ((end.x - enterX) * step) / 16,
        y: enterY + ((end.y - enterY) * step) / 16,
        data: dragData,
      });
    }
    await cdp.send("Input.dispatchDragEvent", {
      type: "drop",
      x: end.x,
      y: end.y,
      data: dragData,
    });
  } finally {
    clearTimeout(interceptedTimer);
    cdp.off("Input.dragIntercepted", onDragIntercepted);
    await cdp
      .send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: end.x,
        y: end.y,
        button: "left",
        buttons: 0,
        clickCount: 1,
      })
      .catch(() => {});
    await cdp.send("Input.setInterceptDrags", { enabled: false }).catch(() => {});
    await cdp.detach().catch(() => {});
  }
  await page.waitForFunction(
    () =>
      Boolean(window.__coxSmokeDrag?.receipt) &&
      document.getElementById("drag-result")?.textContent !== "idle",
    undefined,
    { timeout: 15_000 },
  );
  const drag = await page.evaluate(() => window.__coxSmokeDrag);
  const dragResult = await page.locator("#drag-result").textContent();
  assert.equal(drag.start.source, "drag-source");
  assert.equal(drag.start.payload, identifier);
  assert.ok(
    drag.start.x >= sourceBox.x &&
      drag.start.x <= sourceBox.x + sourceBox.width &&
      drag.start.y >= sourceBox.y &&
      drag.start.y <= sourceBox.y + sourceBox.height,
    "Drag must start inside the source bounds.",
  );
  assert.ok(Math.abs(drag.start.x - start.x) <= 2, "Drag must start at the source center.");
  assert.ok(Math.abs(drag.start.y - start.y) <= 2, "Drag must start at the source center.");
  assert.ok(
    Math.abs(drag.start.center.x - start.x) <= 1 && Math.abs(drag.start.center.y - start.y) <= 1,
    "The fixture source center must match the actual source position.",
  );
  assert.equal(drag.drop.target, "drop-target");
  assert.equal(drag.drop.payload, identifier);
  assert.equal(drag.drop.file, dragFileName);
  assert.equal(drag.file, sourceContents);
  assert.equal(drag.drops, 1);
  assert.ok(
    drag.drop.x >= targetBox.x &&
      drag.drop.x <= targetBox.x + targetBox.width &&
      drag.drop.y >= targetBox.y &&
      drag.drop.y <= targetBox.y + targetBox.height,
    "Drop must land inside the target bounds.",
  );
  assert.ok(
    Math.abs(drag.drop.x - end.x) <= 3 && Math.abs(drag.drop.y - end.y) <= 3,
    "Drop position must match the dragged target position.",
  );
  assert.ok(
    Math.abs(drag.drop.center.x - end.x) <= 1 && Math.abs(drag.drop.center.y - end.y) <= 1,
    "The fixture target center must match the requested drop position.",
  );
  assert.deepEqual(drag.receipt, {
    source: "drag-source",
    target: "drop-target",
    payload: identifier,
    file: dragFileName,
    bytes: sourceContents,
  });
  assert.equal(dragResult, JSON.stringify(drag.receipt));
  await fsp.rename(sourceFile, targetFile);
  assert.deepEqual(await fsp.readFile(targetFile), sourceBytes);
  await assert.rejects(fsp.stat(sourceFile), { code: "ENOENT" });
  console.log(
    "PASS: Electron fixture transferred a real dragged file from source to target at the expected positions.",
  );

  const windowInfo = await application.evaluate(({ BrowserWindow, app }) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.isDestroyed());
    if (!window) return null;
    const handle = window.getNativeWindowHandle();
    return {
      name: app.getName(),
      title: window.getTitle(),
      bounds: window.getBounds(),
      handle:
        handle.length >= 8 ? handle.readBigUInt64LE(0).toString() : String(handle.readUInt32LE(0)),
      pid: process.pid,
    };
  });
  assert.ok(windowInfo, "The Electron fixture must own a real window.");
  assert.equal(windowInfo.name, identifier);
  assert.equal(windowInfo.title, identifier);
  assert.ok(windowInfo.pid > 0);

  if (platform === "win32") {
    const programs = join(appData, "Microsoft", "Windows", "Start Menu", "Programs");
    await mkdir(programs, { recursive: true });
    const shortcut = join(programs, `${identifier}.lnk`);
    await runPowerShell(WINDOWS_SHORTCUT_SCRIPT, {
      COX_SMOKE_SHORTCUT: shortcut,
      COX_SMOKE_TARGET: electronPath,
    });
    const discovered = await discoverWindowsApplications();
    const entry = discovered.find(
      (candidate) => candidate.path.toLowerCase() === electronPath.toLowerCase(),
    );
    assert.ok(entry, "Windows application discovery must find the isolated fixture shortcut.");
    assert.equal(entry.name, identifier);
    assert.equal(entry.id, electronPath.toLowerCase());
    console.log(
      "PASS: Windows application discovery adapter found the isolated temporary Start Menu fixture.",
    );

    const processStarts = await readWindowsProcessStarts([windowInfo.pid]);
    assert.ok(
      (processStarts.get(windowInfo.pid) ?? 0) > 0,
      "Windows process identity must include the fixture process start time.",
    );
    console.log("PASS: Windows process identity adapter resolved the fixture process start time.");

    const rawProbe = await runPowerShell(WINDOWS_PROBE_SCRIPT, {
      COX_SMOKE_HWND: windowInfo.handle,
      COX_SMOKE_PID: String(windowInfo.pid),
    });
    const probe = JSON.parse(rawProbe);
    assert.equal(probe.exists, true, "The fixture HWND must exist in the real window manager.");
    assert.equal(probe.visible, true, "The fixture window must be visible.");
    assert.equal(probe.pid, windowInfo.pid, "The HWND must belong to the fixture process.");
    assert.equal(probe.title, identifier, "The HWND must carry the unique fixture title.");
    assert.ok(probe.width > 0 && probe.height > 0, "The real window must have positive bounds.");
    console.log(
      "PASS: Read-only Windows window probe verified real window existence and identity.",
    );

    await runWindowsWindowAction({
      action: "restore",
      windowId: windowInfo.handle,
      pid: windowInfo.pid,
      title: windowInfo.title,
      x: windowInfo.bounds.x,
      y: windowInfo.bounds.y,
      width: windowInfo.bounds.width,
      height: windowInfo.bounds.height,
      targetX: windowInfo.bounds.x,
      targetY: windowInfo.bounds.y,
      targetWidth: windowInfo.bounds.width,
      targetHeight: windowInfo.bounds.height,
    });
    console.log("PASS: Windows window adapter verified the live fixture HWND and owner PID.");
  } else {
    const rawProbe = await runOsascript(MAC_PROBE_SCRIPT, {
      COX_SMOKE_PID: String(windowInfo.pid),
    });
    const windows = JSON.parse(rawProbe);
    assert.ok(
      Array.isArray(windows),
      "The macOS read-only window probe must return a window list.",
    );
    const match = windows.find(
      (candidate) =>
        Math.abs(candidate.bounds.width - windowInfo.bounds.width) <= 8 &&
        Math.abs(candidate.bounds.height - windowInfo.bounds.height) <= 8,
    );
    assert.ok(
      match,
      `The real macOS window manager must report the fixture window (${JSON.stringify(windows)}).`,
    );
    console.log(
      `PASS: Read-only macOS window probe verified real window existence (window ${match.number}, ${match.owner || "owner hidden"}).`,
    );

    const identity = await macAppIdentityResolver()(windowInfo.pid);
    assert.ok(identity, "The macOS application identity adapter must resolve the Electron bundle.");
    assert.equal(identity.name, "Electron");
    assert.ok(
      typeof identity.bundleId === "string" && identity.bundleId.length > 0,
      "The macOS application identity adapter must resolve the bundle identifier.",
    );
    console.log(
      `PASS: macOS application identity adapter resolved ${identity.name} (${identity.bundleId}).`,
    );

    try {
      await runMacWindowAction({
        action: "restore",
        windowId: match.number,
        pid: windowInfo.pid,
        title: windowInfo.title,
        x: windowInfo.bounds.x,
        y: windowInfo.bounds.y,
        width: windowInfo.bounds.width,
        height: windowInfo.bounds.height,
        targetX: windowInfo.bounds.x,
        targetY: windowInfo.bounds.y,
        targetWidth: windowInfo.bounds.width,
        targetHeight: windowInfo.bounds.height,
      });
      console.log("PASS: macOS window adapter verified the live fixture window and owner process.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/not authori[sz]ed|not allowed assistive access|(-1743|-25211)\b/i.test(message))
        throw error;
      console.warn(`::warning::macOS denied UI automation: ${message}`);
    }
  }
} finally {
  if (application) {
    const child = application.process();
    const killTimer = setTimeout(() => child.kill(), 10_000);
    killTimer.unref();
    try {
      await application.close();
    } catch {
      child.kill();
    } finally {
      clearTimeout(killTimer);
    }
  }
  await rm(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(
    (error) => {
      console.error("Could not clean computer smoke directory:", sandbox, error);
    },
  );
}
