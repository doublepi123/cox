import { execFile } from "node:child_process";
import { basename, join } from "node:path";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";
import type { ComputerAppIdentity } from "./executor.ts";

const output = (file: string, args: readonly string[]) =>
  new Promise<string>((resolve, reject) =>
    execFile(file, args, (error, stdout) => (error ? reject(error) : resolve(stdout))),
  );

async function readAppIdentity(pid: number): Promise<ComputerAppIdentity | null> {
  const executable = (await output("ps", ["-o", "comm=", "-p", String(pid)])).trim();
  const bundleEnd = executable.lastIndexOf(".app/");
  if (bundleEnd < 0) return null;
  const bundle = executable.slice(0, bundleEnd + 4);
  const bundleId = await output("plutil", [
    "-extract",
    "CFBundleIdentifier",
    "raw",
    "-o",
    "-",
    join(bundle, "Contents", "Info.plist"),
  ]).then(
    (value) => value.trim(),
    () => "",
  );
  return { bundleId: bundleId || null, name: basename(bundle, ".app") };
}

export function macAppIdentityResolver() {
  const identities = new Map<number, Promise<ComputerAppIdentity | null>>();
  return (pid: number) => {
    const known = identities.get(pid);
    if (known) return known;
    if (identities.size > 256) identities.clear();
    const identity = readAppIdentity(pid);
    identities.set(pid, identity);
    identity.catch(() => identities.delete(pid));
    return identity;
  };
}

export type ProcessStartReader = (pids: readonly number[]) => Promise<ReadonlyMap<number, number>>;

export const validProcessId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff;

export async function readWindowsProcessStarts(
  pids: readonly number[],
): Promise<ReadonlyMap<number, number>> {
  const ids = [...new Set(pids.filter(validProcessId))].slice(0, 64);
  if (ids.length === 0) return new Map();
  const script =
    `Get-Process -Id @(${ids.join(",")}) -ErrorAction SilentlyContinue | ForEach-Object { ` +
    'try { [Console]::WriteLine("{0}:{1}", $_.Id, ([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds()) } catch {} }';
  const result = await new Promise<string>((resolve, reject) =>
    execFile(
      windowsPowerShellPath(process.env),
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { windowsHide: true, timeout: 2500, maxBuffer: 32_768 },
      (error, stdout) => (error && !stdout.trim() ? reject(error) : resolve(stdout)),
    ),
  ).catch(() => "");
  return parseWindowsProcessStarts(result, ids);
}

export function parseWindowsProcessStarts(output: string, requested: readonly number[]) {
  const starts = new Map<number, number>();
  const accepted = new Set(requested);
  const conflicting = new Set<number>();
  for (const line of output.trim().split(/\r?\n/u)) {
    const match = /^(\d+):(\d{1,16})$/u.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const start = Number(match[2]);
    if (!accepted.has(pid) || !Number.isSafeInteger(start) || start <= 0 || conflicting.has(pid))
      continue;
    if (starts.has(pid) && starts.get(pid) !== start) {
      starts.delete(pid);
      conflicting.add(pid);
    } else starts.set(pid, start);
  }
  return starts;
}
