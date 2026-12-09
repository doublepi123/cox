import * as Schema from "effect/Schema";

const MANIFEST_ORIGIN =
  "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests";
const DOWNLOAD_PREFIX = "https://storage.googleapis.com/antigravity-public/antigravity-cli/";

const manifestTargets = new Map<string, string>([
  ["darwin-arm64", "darwin_arm64"],
  ["darwin-x64", "darwin_amd64"],
  ["linux-arm64", "linux_arm64"],
  ["linux-x64", "linux_amd64"],
  ["win32-arm64", "windows_arm64"],
  ["win32-x64", "windows_amd64"],
]);

export const AntigravityCliManifest = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/u)),
  url: Schema.String,
  sha512: Schema.String.check(Schema.isPattern(/^[a-f0-9]{128}$/u)),
});
export type AntigravityCliManifest = typeof AntigravityCliManifest.Type;

export interface AntigravityCliRelease {
  readonly version: string;
  readonly url: string;
  readonly sha512: string;
  readonly packaging: "tar.gz" | "executable";
}

export function antigravityCliManifestUrl(platform: NodeJS.Platform, arch: string): string | null {
  const target = manifestTargets.get(`${platform}-${arch}`);
  return target === undefined ? null : `${MANIFEST_ORIGIN}/${target}.json`;
}

export function antigravityCliRelease(
  manifest: AntigravityCliManifest,
  platform: NodeJS.Platform,
): AntigravityCliRelease | null {
  if (!manifest.url.startsWith(DOWNLOAD_PREFIX) || /[?#\\]|\/\.\.?\//u.test(manifest.url)) {
    return null;
  }
  const packaging =
    platform === "win32"
      ? manifest.url.endsWith(".exe")
        ? "executable"
        : null
      : manifest.url.endsWith(".tar.gz")
        ? "tar.gz"
        : null;
  return packaging === null ? null : { ...manifest, packaging };
}
