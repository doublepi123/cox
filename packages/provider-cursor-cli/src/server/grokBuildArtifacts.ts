// Artifact names, stable pointers and publisher follow the official unified installers:
// https://x.ai/cli/unified/install.sh and https://x.ai/cli/unified/install.ps1.
export const GROK_BUILD_STABLE_FEEDS = [
  "https://x.ai/cli/unified",
  "https://storage.googleapis.com/grok-build-public-artifacts/cli/unified",
] as const;

const STABLE_VERSION = /^2\.(0|[1-9][0-9]{0,7})\.(0|[1-9][0-9]{0,7})$/u;

export function parseGrokBuildStableVersion(pointer: string): string | undefined {
  const value = pointer.trim();
  return STABLE_VERSION.test(value) ? value : undefined;
}

export function parseGrokBuildVersion(output: string): string | undefined {
  // The unified build also accepts an invocation as agent-host. Some releases include
  // a separate public version after the commit; never use it for binary verification.
  const line = output.trim().split(/\r?\n/u, 1)[0] ?? "";
  const match = /^(?:grok|agent-host)\s+(2\.[0-9]+\.[0-9]+)(?=\s|$)/u.exec(line);
  return match?.[1] === undefined ? undefined : parseGrokBuildStableVersion(match[1]);
}

export function compareGrokBuildVersions(current: string, latest: string): number {
  if (current === latest) return 0;
  if (!parseGrokBuildStableVersion(current)) return -1;
  if (!parseGrokBuildStableVersion(latest)) return 1;
  for (const [index, part] of current.split(".").entries()) {
    const difference = Number(part) - Number(latest.split(".")[index]);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

export function grokBuildArtifactNames(
  version: string,
  platform: NodeJS.Platform,
  arch: NodeJS.Architecture,
): ReadonlyArray<string> {
  if (!parseGrokBuildStableVersion(version) || version !== version.trim()) return [];
  const os = platform === "darwin" ? "macos" : platform === "win32" ? "windows" : platform;
  if (os !== "macos" && os !== "windows" && os !== "linux") return [];
  const cpu = arch === "x64" ? "x86_64" : arch === "arm64" ? "aarch64" : undefined;
  if (!cpu) return [];
  const native = `agent-host-${version}-${os}-${cpu}${os === "windows" ? ".exe" : ""}`;
  // As documented by install.ps1, Windows ARM64 can run the x64 build under emulation.
  return os === "windows" && arch === "arm64"
    ? [native, `agent-host-${version}-windows-x86_64.exe`]
    : [native];
}

export function parseGrokBuildSha256(checksum: string): string | undefined {
  return /^([a-fA-F0-9]{64})(?:\s|$)/u.exec(checksum.trim())?.[1]?.toLowerCase();
}

export function windowsGrokBuildSignatureAccepted(report: string): boolean {
  const [status, timestamp, subject, ...rest] = report.trim().split(/\r?\n/u);
  return (
    status === "Valid" &&
    timestamp === "True" &&
    rest.length === 0 &&
    subject
      ?.split(/,\s*/u)
      .map((entry) => entry.replace(/^S=/u, "ST="))
      .sort()
      .join(",") === "C=US,CN=X Corp.,L=Bastrop,O=X Corp.,ST=Texas"
  );
}
