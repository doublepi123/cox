import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

function assetName(input: string, origin: string) {
  const url = URL.parse(input);
  if (!url || url.origin !== origin || url.username || url.password || url.search || url.hash)
    return null;
  const match = /^\/api\/assets\/[\w-]+\.[\w-]+\/([^/]+)$/.exec(url.pathname);
  if (!match) return null;
  const name = decodeURIComponent(match[1]!)
    .replace(/[<>:"/\\|?*\p{Cc}]/gu, "_")
    .replace(/[. ]+$/, "")
    .replace(/^(?=(?:con|prn|aux|nul|(?:com|lpt)[\d¹²³]) *(?:\.|$))/i, "_");
  return name && Buffer.byteLength(name) <= 255 ? name : null;
}

async function markDownloaded(file: string) {
  if (process.platform === "win32") {
    await writeFile(`${file}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
  } else if (process.platform === "darwin") {
    const seconds = Math.floor((await stat(file)).mtimeMs / 1000);
    const flags = `0081;${seconds.toString(16)};Cox;`;
    await promisify(execFile)("/usr/bin/xattr", ["-w", "com.apple.quarantine", flags, file]);
  }
}

const removeCopy = (directory: string) =>
  rm(directory, { recursive: true, force: true }).catch(() => undefined);

export function createFileCopier(root: string, writeClipboard: (uri: string) => Promise<void>) {
  let active: AbortController | undefined;
  return async (
    input: unknown,
    origin: string,
    fetchAsset: (url: string, options: RequestInit) => Promise<Response>,
    stillTrusted: () => boolean,
  ) => {
    const request = new AbortController();
    active?.abort();
    active = request;
    let directory: string | undefined;
    try {
      if (typeof input !== "string") return false;
      const name = assetName(input, origin);
      if (!name) return false;
      const response = await fetchAsset(input, {
        credentials: "include",
        redirect: "error",
        signal: request.signal,
      });
      if (
        !response.ok ||
        !response.body ||
        /^text\/html\b/i.test(response.headers.get("content-type") ?? "")
      )
        return false;
      await mkdir(root, { recursive: true, mode: 0o700 });
      const previous = (await readdir(root)).filter((entry) => /^copy-\w{6}$/.test(entry));
      directory = await mkdtemp(join(root, "copy-"));
      const file = join(directory, name);
      await writeFile(file, response.body, { flag: "wx", mode: 0o600, signal: request.signal });
      await markDownloaded(file);
      if (active !== request || !stillTrusted()) return false;
      await writeClipboard(pathToFileURL(file).href);
      directory = undefined;
      await Promise.all(previous.map((entry) => removeCopy(join(root, entry))));
      return true;
    } catch {
      return false;
    } finally {
      request.abort();
      if (active === request) active = undefined;
      if (directory) await removeCopy(directory);
    }
  };
}
