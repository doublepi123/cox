const COX_RELEASE_REPOSITORY = "doublepi123/cox";
const DEFAULT_DOWNLOAD_BASE = `https://github.com/${COX_RELEASE_REPOSITORY}/releases/download`;
export const CLI_RELEASE_CHECKSUMS_FILE = "SHA256SUMS";
export type CliArchivePlatformKey =
  | "darwin-arm64"
  | "linux-arm64"
  | "linux-x64"
  | "win32-arm64"
  | "win32-x64";

export function cliArchivePlatformKey(
  platform: NodeJS.Platform,
  arch: string,
): CliArchivePlatformKey | undefined {
  const key = `${platform}-${arch}`;
  return (["darwin-arm64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"] as const).find(
    (candidate) => candidate === key,
  );
}

export function cliArchiveTarCommand(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
): string {
  if (platform !== "win32") return "tar";
  const systemRoot = env.SystemRoot ?? env.windir ?? "C:\\Windows";
  return `${systemRoot}\\System32\\tar.exe`;
}

export function cliArchiveFileName(version: string, platform: CliArchivePlatformKey): string {
  return `cox-${version}-${platform}.${platform.startsWith("win32") ? "zip" : "tar.gz"}`;
}

export function cliReleaseAssetUrl(version: string, fileName: string, baseUrl?: string): string {
  const url = new URL(baseUrl?.trim() || DEFAULT_DOWNLOAD_BASE);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/${encodeURIComponent(`v${version}`)}/${encodeURIComponent(fileName)}`;
  return url.toString();
}

export function parseChecksums(text: string): ReadonlyMap<string, string> {
  const checksums = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(\S.*)$/.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) {
      checksums.set(match[2], match[1].toLowerCase());
    }
  }
  return checksums;
}

export function cliReleaseChannelOf(version: string): "stable" | "nightly" | "preview" {
  const channel = /^[^-+]+-(nightly|preview)\.\d{8}\.\d+$/.exec(version)?.[1];
  return channel === "nightly" || channel === "preview" ? channel : "stable";
}

export function cliReleaseIndexPageUrl(page: number): string {
  return `https://api.github.com/repos/${COX_RELEASE_REPOSITORY}/releases?per_page=100&page=${page}`;
}
