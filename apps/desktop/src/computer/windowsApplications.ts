import { execFile } from "node:child_process";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import { asComputerRecord } from "./workflow.ts";
import type {
  DiscoveredApplication,
  FilePickerRequest,
  ProcessResult,
  ProcessRunner,
  WindowActionRequest,
} from "./applications.ts";

const CONTROL = /[\u0000-\u001f\u007f]/u;
const POWERSHELL = windowsPowerShellPath(process.env);

function scriptError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code });
}

function windowsEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return env;
}

const defaultRunner: ProcessRunner = (file, args, options) => {
  const { promise, resolve } = Promise.withResolvers<ProcessResult>();
  execFile(
    file,
    [...args],
    {
      windowsHide: options.windowsHide === true,
      timeout: options.timeout,
      maxBuffer: 512 * 1024,
      encoding: "utf8",
      env: options.env,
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

async function runPowerShell(
  script: string,
  env: NodeJS.ProcessEnv,
  timeout: number,
  runner: ProcessRunner | undefined,
): Promise<string> {
  const result = await (runner ?? defaultRunner)(
    POWERSHELL,
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, timeout, env },
  );
  if (!result.error) return result.stdout;
  const text = `${result.stderr}\n${result.stdout}\n${result.error.message}`;
  if (text.includes("COX_WINDOW_NOT_FOUND"))
    throw scriptError("not-found", "The target window was not found.");
  if (text.includes("COX_APP_NOT_FOUND"))
    throw scriptError("not-found", "The discovered application executable was not found.");
  if (text.includes("COX_UNSUPPORTED_ACTION"))
    throw scriptError("unsupported", "That window action is not supported by the Windows helper.");
  if (result.error.code === "ETIMEDOUT")
    throw scriptError("timeout", "The Windows native command timed out.");
  throw scriptError("failed", text.trim().slice(0, 400) || "The Windows native command failed.");
}

const WINDOWS_DISCOVER_SCRIPT = `$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
$shell = New-Object -ComObject WScript.Shell
$seen = @{}
$apps = New-Object System.Collections.ArrayList
$roots = @("$env:ProgramData\\Microsoft\\Windows\\Start Menu\\Programs", "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs")
foreach ($root in $roots) {
  if (-not (Test-Path -LiteralPath $root -PathType Container)) { continue }
  $links = Get-ChildItem -LiteralPath $root -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 500
  foreach ($link in $links) {
    try {
      $shortcut = $shell.CreateShortcut($link.FullName)
      $target = [string]$shortcut.TargetPath
      if ($target -and $target.ToLowerInvariant().EndsWith('.exe') -and (Test-Path -LiteralPath $target -PathType Leaf)) {
        $key = $target.ToLowerInvariant()
        if (-not $seen.ContainsKey($key)) {
          $seen[$key] = $true
          $null = $apps.Add([pscustomobject]@{ id = $key; name = $link.BaseName; path = $target })
        }
      }
    } catch {}
  }
}
$out = @($apps)
if ($out.Count -eq 0) { [Console]::Out.WriteLine('[]') }
else { [Console]::Out.WriteLine((ConvertTo-Json -InputObject $out -Compress -Depth 3)) }`;

const WINDOWS_LAUNCH_SCRIPT = `$ErrorActionPreference = 'Stop'
$target = [string]$env:COX_APP_PATH
if (-not $target -or -not $target.ToLowerInvariant().EndsWith('.exe') -or -not (Test-Path -LiteralPath $target -PathType Leaf)) {
  [Console]::Error.WriteLine('COX_APP_NOT_FOUND')
  exit 3
}
$process = Start-Process -FilePath $target -PassThru
if ($null -eq $process) {
  [Console]::Error.WriteLine('COX_LAUNCH_FAILED')
  exit 4
}
[Console]::Out.WriteLine([string]$process.Id)`;

const WINDOWS_WINDOW_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CoxNativeWindow {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
}
'@
$action = [string]$env:COX_WINDOW_ACTION
$handleValue = 0L
if (-not [Int64]::TryParse([string]$env:COX_WINDOW_ID, [ref]$handleValue)) {
  [Console]::Error.WriteLine('COX_WINDOW_NOT_FOUND')
  exit 3
}
$expectedPid = 0
if (-not [UInt32]::TryParse([string]$env:COX_WINDOW_PID, [ref]$expectedPid)) {
  [Console]::Error.WriteLine('COX_WINDOW_NOT_FOUND')
  exit 3
}
$handle = [IntPtr]$handleValue
if ($handle -eq [IntPtr]::Zero -or -not [CoxNativeWindow]::IsWindow($handle)) {
  [Console]::Error.WriteLine('COX_WINDOW_NOT_FOUND')
  exit 3
}
[UInt32]$actualPid = 0
[void][CoxNativeWindow]::GetWindowThreadProcessId($handle, [ref]$actualPid)
if ($actualPid -ne $expectedPid) {
  [Console]::Error.WriteLine('COX_WINDOW_NOT_FOUND')
  exit 3
}
$ok = $false
if ($action -eq 'minimize') { $ok = [CoxNativeWindow]::ShowWindow($handle, 6) }
elseif ($action -eq 'maximize') { $ok = [CoxNativeWindow]::ShowWindow($handle, 3) }
elseif ($action -eq 'restore') { $ok = [CoxNativeWindow]::ShowWindow($handle, 9) }
elseif ($action -eq 'move' -or $action -eq 'resize') {
  $x = 0; $y = 0; $w = 0; $h = 0
  [void][Int32]::TryParse([string]$env:COX_WINDOW_X, [ref]$x)
  [void][Int32]::TryParse([string]$env:COX_WINDOW_Y, [ref]$y)
  [void][Int32]::TryParse([string]$env:COX_WINDOW_WIDTH, [ref]$w)
  [void][Int32]::TryParse([string]$env:COX_WINDOW_HEIGHT, [ref]$h)
  $flags = 0x0004 -bor 0x0010
  if ($action -eq 'move') { $flags = $flags -bor 0x0001 } else { $flags = $flags -bor 0x0002 }
  $ok = [CoxNativeWindow]::SetWindowPos($handle, [IntPtr]::Zero, $x, $y, $w, $h, [uint32]$flags)
}
elseif ($action -eq 'close') { $ok = [CoxNativeWindow]::PostMessage($handle, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero) }
else {
  [Console]::Error.WriteLine('COX_UNSUPPORTED_ACTION')
  exit 5
}
if (-not $ok) {
  [Console]::Error.WriteLine('COX_WINDOW_ACTION_FAILED')
  exit 6
}
[Console]::Out.WriteLine('ok')`;

const WINDOWS_PICKER_SCRIPT = `$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Windows.Forms;
public static class CoxDialogWindow {
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
}
public sealed class CoxDialogOwner : IWin32Window {
  public IntPtr Handle { get; private set; }
  public CoxDialogOwner(IntPtr handle) { Handle = handle; }
}
'@
$handleValue = 0L
if (-not [Int64]::TryParse([string]$env:COX_WINDOW_ID, [ref]$handleValue)) {
  [Console]::Error.WriteLine('COX_WINDOW_NOT_FOUND')
  exit 3
}
$expectedPid = 0
if (-not [UInt32]::TryParse([string]$env:COX_WINDOW_PID, [ref]$expectedPid)) {
  [Console]::Error.WriteLine('COX_WINDOW_NOT_FOUND')
  exit 3
}
$handle = [IntPtr]$handleValue
if ($handle -eq [IntPtr]::Zero -or -not [CoxDialogWindow]::IsWindow($handle)) {
  [Console]::Error.WriteLine('COX_WINDOW_NOT_FOUND')
  exit 3
}
[UInt32]$actualPid = 0
[void][CoxDialogWindow]::GetWindowThreadProcessId($handle, [ref]$actualPid)
if ($actualPid -ne $expectedPid) {
  [Console]::Error.WriteLine('COX_WINDOW_NOT_FOUND')
  exit 3
}
$owner = New-Object CoxDialogOwner -ArgumentList $handle
$mode = [string]$env:COX_FILE_MODE
$name = [string]$env:COX_FILE_NAME
if ($mode -eq 'folder') {
  $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
  $dialog.Description = 'Choose a folder'
  $result = $dialog.ShowDialog($owner)
  if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.WriteLine($dialog.SelectedPath) }
} elseif ($mode -eq 'save') {
  $dialog = New-Object System.Windows.Forms.SaveFileDialog
  $dialog.Title = 'Choose where to save'
  if ($name) { $dialog.FileName = $name }
  $result = $dialog.ShowDialog($owner)
  if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.WriteLine($dialog.FileName) }
} else {
  $dialog = New-Object System.Windows.Forms.OpenFileDialog
  $dialog.Title = 'Choose a file'
  $dialog.Multiselect = $false
  if ($name) { $dialog.FileName = $name }
  $result = $dialog.ShowDialog($owner)
  if ($result -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.WriteLine($dialog.FileName) }
}
$dialog.Dispose()`;

export function parseWindowsApplications(stdout: string): DiscoveredApplication[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    throw scriptError("failed", "Windows application discovery returned invalid data.");
  }
  const values = Array.isArray(parsed) ? parsed : [parsed];
  const apps: DiscoveredApplication[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const item = asComputerRecord(value);
    if (!item) continue;
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.path !== "string"
    )
      continue;
    const id = item.id.trim().toLowerCase();
    const name = item.name.trim();
    const path = item.path;
    if (!id || id.length > 512 || CONTROL.test(id)) continue;
    if (!name || name.length > 160 || CONTROL.test(name)) continue;
    if (path.length > 4096 || CONTROL.test(path) || !path.toLowerCase().endsWith(".exe")) continue;
    if (!/^[a-z]:[\\/]/iu.test(path) && !path.startsWith("\\\\")) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    apps.push({ id, name, path });
    if (apps.length >= 400) break;
  }
  return apps;
}

export async function discoverWindowsApplications(
  runner?: ProcessRunner,
): Promise<DiscoveredApplication[]> {
  const stdout = await runPowerShell(WINDOWS_DISCOVER_SCRIPT, process.env, 15_000, runner);
  return parseWindowsApplications(stdout);
}

export async function launchWindowsApplication(
  path: string,
  runner?: ProcessRunner,
): Promise<number> {
  const stdout = await runPowerShell(
    WINDOWS_LAUNCH_SCRIPT,
    windowsEnv({ COX_APP_PATH: path }),
    10_000,
    runner,
  );
  const raw = stdout.trim();
  const pid = /^\d{1,10}$/u.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0xffffffff)
    throw scriptError("failed", "Windows did not report a valid launched process id.");
  return pid;
}

export async function runWindowsWindowAction(
  request: WindowActionRequest,
  runner?: ProcessRunner,
): Promise<void> {
  await runPowerShell(
    WINDOWS_WINDOW_SCRIPT,
    windowsEnv({
      COX_WINDOW_ACTION: request.action,
      COX_WINDOW_ID: request.windowId,
      COX_WINDOW_PID: String(request.pid),
      COX_WINDOW_X: String(Math.round(request.targetX)),
      COX_WINDOW_Y: String(Math.round(request.targetY)),
      COX_WINDOW_WIDTH: String(Math.round(request.targetWidth)),
      COX_WINDOW_HEIGHT: String(Math.round(request.targetHeight)),
    }),
    8_000,
    runner,
  );
}

export async function pickWindowsFile(
  request: FilePickerRequest,
  runner?: ProcessRunner,
): Promise<string | null> {
  const stdout = await runPowerShell(
    WINDOWS_PICKER_SCRIPT,
    windowsEnv({
      COX_WINDOW_ID: request.windowId,
      COX_WINDOW_PID: String(request.pid),
      COX_FILE_MODE: request.mode,
      COX_FILE_NAME: request.name ?? "",
    }),
    120_000,
    runner,
  );
  const value = stdout.replace(/\r?\n$/u, "");
  return value.length > 0 ? value : null;
}
