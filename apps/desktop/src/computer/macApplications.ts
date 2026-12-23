import { execFile } from "node:child_process";
import { asComputerRecord } from "./workflow.ts";
import type {
  DiscoveredApplication,
  FilePickerRequest,
  ProcessResult,
  ProcessRunner,
  WindowActionRequest,
} from "./applications.ts";

const CONTROL = /[\u0000-\u001f\u007f]/u;
const OSASCRIPT = "/usr/bin/osascript";
const OPEN = "/usr/bin/open";

function scriptError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

const defaultRunner: ProcessRunner = (file, args, options) => {
  const { promise, resolve } = Promise.withResolvers<ProcessResult>();
  execFile(
    file,
    [...args],
    {
      timeout: options.timeout,
      maxBuffer: 512 * 1024,
      encoding: "utf8",
      env: options.env,
      ...(options.windowsHide === true ? { windowsHide: true } : {}),
    },
    (error, stdout, stderr) => {
      resolve({
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
        error: error
          ? {
              message: error.message,
              ...(typeof error.code === "string" ? { code: error.code } : {}),
            }
          : null,
      });
    },
  );
  return promise;
};

async function runMac(
  file: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeout: number,
  runner: ProcessRunner | undefined,
): Promise<string> {
  const result = await (runner ?? defaultRunner)(file, args, { timeout, env });
  if (!result.error) return result.stdout;
  const text = `${result.stderr}\n${result.stdout}\n${result.error.message}`;
  if (text.includes("COX_WINDOW_NOT_FOUND"))
    throw scriptError("not-found", "The target window was not found.");
  if (text.includes("COX_UNSUPPORTED_ACTION"))
    throw scriptError("unsupported", "That window action is not supported by the macOS helper.");
  if (result.error.code === "ETIMEDOUT")
    throw scriptError("timeout", "The macOS native command timed out.");
  throw scriptError("failed", text.trim().slice(0, 400) || "The macOS native command failed.");
}

function macEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return env;
}

const MAC_DISCOVER_SCRIPT = `ObjC.import("Foundation");
ObjC.import("AppKit");
function run() {
  var fm = $.NSFileManager.defaultManager;
  var home = ObjC.unwrap($.NSHomeDirectory());
  var roots = ["/Applications", "/System/Applications", home + "/Applications"];
  var seen = {};
  var apps = [];
  function scan(dir, depth) {
    if (depth > 4 || apps.length >= 400) return;
    var names = fm.contentsOfDirectoryAtPathError(dir, null);
    if (!names) return;
    var list = ObjC.deepUnwrap(names);
    if (!list) return;
    if (typeof list === "string") list = [list];
    for (var i = 0; i < list.length; i++) {
      var name = list[i];
      if (typeof name !== "string" || name.length === 0 || name.charAt(0) === ".") continue;
      var full = dir + "/" + name;
      if (name.slice(-4) === ".app") {
        var dict = $.NSDictionary.dictionaryWithContentsOfFile(full + "/Contents/Info.plist");
        if (!dict) continue;
        var info = ObjC.deepUnwrap(dict);
        if (!info) continue;
        var id = typeof info.CFBundleIdentifier === "string" ? info.CFBundleIdentifier : "";
        if (!id) continue;
        var nameValue = info.CFBundleDisplayName || info.CFBundleName;
        var local = typeof nameValue === "string" && nameValue.length > 0 ? nameValue : name.slice(0, -4);
        if (!seen[full]) {
          seen[full] = true;
          apps.push({ id: id, name: local, path: full });
        }
        continue;
      }
      if (depth < 4) scan(full, depth + 1);
    }
  }
  for (var r = 0; r < roots.length; r++) scan(roots[r], 0);
  return JSON.stringify(apps);
}`;

const MAC_WINDOW_SCRIPT = `on run
  set actionName to system attribute "COX_WINDOW_ACTION"
  set targetPid to (system attribute "COX_WINDOW_PID") as integer
  set targetTitle to system attribute "COX_WINDOW_TITLE"
  set targetX to (system attribute "COX_WINDOW_X") as integer
  set targetY to (system attribute "COX_WINDOW_Y") as integer
  set targetW to (system attribute "COX_WINDOW_WIDTH") as integer
  set targetH to (system attribute "COX_WINDOW_HEIGHT") as integer
  set newX to (system attribute "COX_WINDOW_TARGET_X") as integer
  set newY to (system attribute "COX_WINDOW_TARGET_Y") as integer
  set newW to (system attribute "COX_WINDOW_TARGET_WIDTH") as integer
  set newH to (system attribute "COX_WINDOW_TARGET_HEIGHT") as integer
  tell application "System Events"
    set targetProcess to first application process whose unix id is targetPid
    set windowCount to count of windows of targetProcess
    set matchCount to 0
    set matchedIndex to 0
    repeat with i from 1 to windowCount
      set candidate to window i of targetProcess
      try
        set candidateName to name of candidate
        set candidatePosition to position of candidate
        set candidateSize to size of candidate
        if candidateName is targetTitle and ((item 1 of candidatePosition) as integer) is targetX and ((item 2 of candidatePosition) as integer) is targetY and ((item 1 of candidateSize) as integer) is targetW and ((item 2 of candidateSize) as integer) is targetH then
          set matchCount to matchCount + 1
          set matchedIndex to i
        end if
      end try
    end repeat
    if matchCount is not 1 then error "COX_WINDOW_NOT_FOUND" number 1001
    set targetWindow to window (matchedIndex as integer) of targetProcess
    if actionName is "minimize" then
      set value of attribute "AXMinimized" of targetWindow to true
    else if actionName is "restore" then
      try
        set value of attribute "AXMinimized" of targetWindow to false
      end try
      try
        set value of attribute "AXFullScreen" of targetWindow to false
      end try
    else if actionName is "maximize" then
      try
        set value of attribute "AXFullScreen" of targetWindow to true
      on error
        try
          click (first button of targetWindow whose subrole is "AXZoomButton")
        end try
      end try
    else if actionName is "move" then
      set position of targetWindow to {newX, newY}
    else if actionName is "resize" then
      set size of targetWindow to {newW, newH}
    else if actionName is "close" then
      click (first button of targetWindow whose subrole is "AXCloseButton")
    else
      error "COX_UNSUPPORTED_ACTION" number 1002
    end if
  end tell
  return "ok"
end run`;

const MAC_PICKER_SCRIPT = `on run
  set modeName to system attribute "COX_FILE_MODE"
  set defaultName to system attribute "COX_FILE_NAME"
  try
    if modeName is "save" then
      if defaultName is "" then
        set chosen to choose file name with prompt "Choose where to save"
      else
        set chosen to choose file name with prompt "Choose where to save" default name defaultName
      end if
    else if modeName is "folder" then
      set chosen to choose folder with prompt "Choose a folder"
    else
      set chosen to choose file with prompt "Choose a file"
    end if
    return POSIX path of chosen
  on error number -128
    return ""
  end try
end run`;

export function parseMacApplications(stdout: string): DiscoveredApplication[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw scriptError("failed", "macOS application discovery returned invalid data.");
  }
  if (!Array.isArray(parsed))
    throw scriptError("failed", "macOS application discovery returned invalid data.");
  const apps: DiscoveredApplication[] = [];
  const seen = new Set<string>();
  for (const value of parsed) {
    const item = asComputerRecord(value);
    if (!item) continue;
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.path !== "string"
    )
      continue;
    const id = item.id.trim();
    const name = item.name.trim();
    const path = item.path;
    if (!id || id.length > 256 || CONTROL.test(id)) continue;
    if (!name || name.length > 160 || CONTROL.test(name)) continue;
    if (
      !path.startsWith("/") ||
      !path.endsWith(".app") ||
      path.length > 4096 ||
      CONTROL.test(path) ||
      path.includes("/../") ||
      path.includes("/./") ||
      path.includes("//")
    )
      continue;
    if (seen.has(path)) continue;
    seen.add(path);
    apps.push({ id, name, path });
    if (apps.length >= 400) break;
  }
  return apps;
}

export async function discoverMacApplications(
  runner?: ProcessRunner,
): Promise<DiscoveredApplication[]> {
  const stdout = await runMac(
    OSASCRIPT,
    ["-l", "JavaScript", "-e", MAC_DISCOVER_SCRIPT],
    process.env,
    15_000,
    runner,
  );
  return parseMacApplications(stdout);
}

export async function launchMacApplication(path: string, runner?: ProcessRunner): Promise<void> {
  await runMac(OPEN, ["-a", path], process.env, 10_000, runner);
}

export async function runMacWindowAction(
  request: WindowActionRequest,
  runner?: ProcessRunner,
): Promise<void> {
  const env = macEnv({
    COX_WINDOW_ACTION: request.action,
    COX_WINDOW_PID: String(request.pid),
    COX_WINDOW_TITLE: request.title,
    COX_WINDOW_X: String(Math.round(request.x)),
    COX_WINDOW_Y: String(Math.round(request.y)),
    COX_WINDOW_WIDTH: String(Math.round(request.width)),
    COX_WINDOW_HEIGHT: String(Math.round(request.height)),
    COX_WINDOW_TARGET_X: String(Math.round(request.targetX)),
    COX_WINDOW_TARGET_Y: String(Math.round(request.targetY)),
    COX_WINDOW_TARGET_WIDTH: String(Math.round(request.targetWidth)),
    COX_WINDOW_TARGET_HEIGHT: String(Math.round(request.targetHeight)),
  });
  await runMac(OSASCRIPT, ["-e", MAC_WINDOW_SCRIPT], env, 8_000, runner);
}

export async function pickMacFile(
  request: FilePickerRequest,
  runner?: ProcessRunner,
): Promise<string | null> {
  const env = macEnv({
    COX_FILE_MODE: request.mode,
    COX_FILE_NAME: request.name ?? "",
  });
  const stdout = await runMac(OSASCRIPT, ["-e", MAC_PICKER_SCRIPT], env, 120_000, runner);
  const value = stdout.replace(/\r?\n$/u, "");
  return value.length > 0 ? value : null;
}
