import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compareBackendVersions, isBackendVersion, record } from "../src/backend-install.ts";
import {
  fetchClientUpdateFeed,
  parseClientUpdateFeed,
  type ClientUpdateFeed,
} from "../src/client-updates.ts";
import { latestDesktopTag } from "./release-plan.ts";

export const desktopLatestTag = "cox-desktop-latest";
const repository = "doublepi123/cox";
const rollingReleaseName = "Cox Desktop — latest stable";
const rollingReleaseOwner = "github-actions[bot]";
const githubErrorTypes: ReadonlyArray<readonly [string, string]> = [
  ["Bad credentials", "bad_credentials"],
  ["Requires authentication", "requires_authentication"],
  ["Resource not accessible by integration", "resource_not_accessible_by_integration"],
  ["refusing to allow a GitHub App to create or update workflow", "workflow_permission_required"],
  ["API rate limit exceeded", "rate_limit_exceeded"],
  ["You have exceeded a secondary rate limit", "secondary_rate_limit"],
  ["Validation Failed", "validation_failed"],
  ["Not Found", "not_found"],
  ["Already exists", "already_exists"],
  ["Unprocessable Entity", "unprocessable_entity"],
];
type GitHubApi = (
  path: string,
  method?: "GET" | "POST" | "PATCH",
  body?: Readonly<Record<string, unknown>>,
) => Promise<unknown>;
type GitHubFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface DesktopRollingAsset {
  readonly releaseTag: string;
  readonly sourceName: string;
  readonly targetName: string;
}

interface ResolvedDesktopBundle {
  readonly clientTag: string;
  readonly clientVersion: string;
  readonly bundledTag: string;
  readonly backendVersion: string;
  readonly clientOnly: boolean;
  readonly rollingAssets: ReadonlyArray<DesktopRollingAsset>;
}

function validAssetNames(value: unknown): ReadonlySet<string> {
  const release = record(value);
  if (!Array.isArray(release.assets)) throw new Error("Desktop release assets are required.");
  return new Set(
    release.assets.map((entry) => {
      const asset = record(entry);
      if (typeof asset.name !== "string" || typeof asset.size !== "number" || asset.size <= 0)
        throw new Error("Invalid desktop release asset.");
      return asset.name;
    }),
  );
}

function bundledFeedVersion(feed: ClientUpdateFeed): string {
  const versions = new Set(
    feed.artifacts
      .filter((artifact) => artifact.flavor === "bundled")
      .map((artifact) => artifact.backendVersion),
  );
  const [version] = versions;
  if (versions.size !== 1 || !isBackendVersion(version))
    throw new Error("Invalid desktop update feed.");
  return version;
}

function sameClientUpdateFeed(left: ClientUpdateFeed, right: ClientUpdateFeed): boolean {
  if (
    left.schema !== right.schema ||
    left.version !== right.version ||
    left.tag !== right.tag ||
    left.artifacts.length !== right.artifacts.length
  )
    return false;
  return left.artifacts.every((artifact) => {
    const other = right.artifacts.find(
      (candidate) =>
        candidate.platform === artifact.platform &&
        candidate.architecture === artifact.architecture &&
        candidate.flavor === artifact.flavor,
    );
    return (
      other !== undefined &&
      other.backendVersion === artifact.backendVersion &&
      other.filename === artifact.filename &&
      other.url === artifact.url &&
      other.size === artifact.size &&
      other.sha256 === artifact.sha256 &&
      other.sha512 === artifact.sha512 &&
      other.installMode === artifact.installMode &&
      other.macUpdateProtocol === artifact.macUpdateProtocol
    );
  });
}

export function resolveDesktopLatestBundle(
  value: unknown,
  releases: readonly unknown[] = [value],
): ResolvedDesktopBundle {
  const release = record(value);
  const rawTag = release.tag_name;
  const clientTag = typeof rawTag === "string" ? rawTag : "";
  const clientVersion = clientTag.startsWith("desktop-v") ? clientTag.slice(9) : "";
  if (!isBackendVersion(clientVersion) || release.draft || release.prerelease)
    throw new Error("A published stable desktop release is required.");
  const clientNames = validAssetNames(value);
  const prefix = `cox-desktop-${clientVersion}-cox-`;
  const candidates: Array<{ backend: string; tag: string; names: ReadonlySet<string> }> = [];

  const collectFrom = (candidate: unknown, requireAllBundledFiles: boolean) => {
    const entry = record(candidate);
    const tag = entry.tag_name;
    if (typeof tag !== "string" || entry.draft || entry.prerelease) return;
    if (tag !== clientTag && !(tag.startsWith("v") && isBackendVersion(tag.slice(1)))) return;
    if (!Array.isArray(entry.assets)) return;
    const names = requireAllBundledFiles
      ? new Set(
          entry.assets.flatMap((item) => {
            const asset = record(item);
            return typeof asset.name === "string" &&
              typeof asset.size === "number" &&
              asset.size > 0
              ? [asset.name]
              : [];
          }),
        )
      : clientNames;
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith("-mac-arm64.dmg")) continue;
      const backend = name.slice(prefix.length, -"-mac-arm64.dmg".length);
      if (!isBackendVersion(backend)) continue;
      if (tag !== clientTag && tag !== `v${backend}`)
        throw new Error("The Cox release tag does not match its bundled backend.");
      if (requireAllBundledFiles) {
        const required = [
          `DESKTOP-SHA256SUMS-client-${clientVersion}-cox-${backend}.txt`,
          ...["mac-arm64.dmg", "mac-x64.dmg", "win-x64.exe"].flatMap((suffix) => [
            `cox-desktop-${clientVersion}-cox-${backend}-${suffix}`,
            `cox-desktop-${clientVersion}-cox-${backend}-${suffix}.sha256`,
          ]),
        ];
        if (!required.every((file) => names.has(file))) continue;
      }
      candidates.push({ backend, tag, names });
    }
  };

  collectFrom(value, false);
  for (const item of releases) {
    if (record(item).tag_name !== clientTag) collectFrom(item, true);
  }
  candidates.sort((left, right) => compareBackendVersions(right.backend, left.backend));
  const selected = candidates[0];
  if (!selected) throw new Error("Bundled desktop installers are required.");

  const requireAsset = (names: ReadonlySet<string>, name: string) => {
    if (!names.has(name)) throw new Error("Missing desktop release asset: " + name);
  };
  for (const suffix of ["mac-arm64.dmg", "mac-x64.dmg", "win-x64.exe"]) {
    const bundled = `cox-desktop-${clientVersion}-cox-${selected.backend}-${suffix}`;
    requireAsset(selected.names, bundled);
    requireAsset(selected.names, bundled + ".sha256");
  }
  requireAsset(
    selected.names,
    `DESKTOP-SHA256SUMS-client-${clientVersion}-cox-${selected.backend}.txt`,
  );

  const clientOnly = [...clientNames].some((name) =>
    name.startsWith(`cox-desktop-${clientVersion}-client-only-`),
  );
  if (clientOnly) {
    for (const suffix of ["mac-arm64.dmg", "mac-x64.dmg", "win-x64.exe"]) {
      const installer = `cox-desktop-${clientVersion}-client-only-${suffix}`;
      requireAsset(clientNames, installer);
      requireAsset(clientNames, installer + ".sha256");
    }
  }

  const rollingAssets: DesktopRollingAsset[] = (
    [
      ["mac-arm64.dmg", "Cox-Desktop-mac-arm64.dmg"],
      ["mac-x64.dmg", "Cox-Desktop-mac-x64.dmg"],
      ["win-x64.exe", "Cox-Desktop-win-x64.exe"],
    ] as const
  ).map(([suffix, targetName]) => ({
    releaseTag: selected.tag,
    sourceName: `cox-desktop-${clientVersion}-cox-${selected.backend}-${suffix}`,
    targetName,
  }));

  if (clientOnly) {
    for (const [suffix, targetName] of [
      ["mac-arm64.dmg", "Cox-Desktop-client-only-mac-arm64.dmg"],
      ["mac-x64.dmg", "Cox-Desktop-client-only-mac-x64.dmg"],
      ["win-x64.exe", "Cox-Desktop-client-only-win-x64.exe"],
    ] as const) {
      rollingAssets.push({
        releaseTag: clientTag,
        sourceName: `cox-desktop-${clientVersion}-client-only-${suffix}`,
        targetName,
      });
    }
  }

  return {
    clientTag,
    clientVersion,
    bundledTag: selected.tag,
    backendVersion: selected.backend,
    clientOnly,
    rollingAssets,
  };
}

export function desktopLatestNotes(
  value: unknown,
  releases: readonly unknown[] = [value],
  autoUpdateBackendVersion?: string,
): string {
  const resolved = resolveDesktopLatestBundle(value, releases);
  const feedBackendVersion = autoUpdateBackendVersion ?? resolved.backendVersion;
  if (!isBackendVersion(feedBackendVersion))
    throw new Error("A stable automatic update backend version is required.");
  const downloadOnly = compareBackendVersions(resolved.backendVersion, feedBackendVersion) > 0;
  const download = (tag: string, name: string) =>
    `https://github.com/${repository}/releases/download/${tag}/${name}`;
  const rolling = (name: string) => download(desktopLatestTag, name);
  const lines = [
    "# Cox Desktop — latest stable / 最新稳定版",
    "",
    `Client / 客户端: **${resolved.clientVersion}** · Bundled Cox / 内置后端: **${resolved.backendVersion}**`,
    "",
    `Versioned release / 版本发布: https://github.com/${repository}/releases/tag/${resolved.clientTag}`,
    "",
    `Automatic update feed / 自动更新源: **desktop-v${resolved.clientVersion}** · bundled Cox / 内置后端: **${feedBackendVersion}**${downloadOnly ? " — automatic updates remain bound to this released client version; publish a new complete `desktop-v*` client release to advance automatic updates. / 客户端自动更新仍绑定此已发布的独立客户端版本；如需自动更新到更高内置后端，请发布新的完整 `desktop-v*` 客户端版本。" : ""}`,
    "",
    "This rolling tag follows the latest stable desktop release. Versioned links point to the immutable release assets; stable alias filenames on `cox-desktop-latest` power one-click website downloads.",
    "此滚动标签始终指向最新稳定客户端。带版本号链接指向对应原始发布资产；固定文件名别名供官网按系统一键直连下载。",
    "",
    "| Platform / 平台 | Bundled Cox / 含后端 | Client only / 首次启动安装后端 |",
    "| --- | --- | --- |",
  ];
  for (const [platform, suffix] of [
    ["macOS Apple Silicon", "mac-arm64.dmg"],
    ["macOS Intel", "mac-x64.dmg"],
    ["Windows x64", "win-x64.exe"],
  ] as const) {
    const bundled = `cox-desktop-${resolved.clientVersion}-cox-${resolved.backendVersion}-${suffix}`;
    const client = `cox-desktop-${resolved.clientVersion}-client-only-${suffix}`;
    const link = (tag: string, name: string) =>
      `[Download / 下载](${download(tag, name)}) · [SHA256](${download(tag, name + ".sha256")})`;
    lines.push(
      `| ${platform} | ${link(resolved.bundledTag, bundled)} | ${resolved.clientOnly ? link(resolved.clientTag, client) : "—"} |`,
    );
  }
  const checksums = `DESKTOP-SHA256SUMS-client-${resolved.clientVersion}-cox-${resolved.backendVersion}.txt`;
  lines.push(
    "",
    `[All checksums / 完整校验清单](${download(resolved.bundledTag, checksums)}) · [Rolling alias checksums / 固定直链校验](${rolling("DESKTOP-SHA256SUMS.txt")})`,
    "",
    "Client-only packages install Cox from the official npm registry on first launch. Agent accounts and model subscriptions are configured separately.",
    "客户端精简包会在首次启动时从官方 npm 源安装 Cox。智能体账号及模型订阅需另行配置。",
    "",
    "Signing, notarization and platform acceptance limitations are documented in the versioned release and desktop README; this alias does not change them.",
    "签名、公证及平台验收限制以版本发布和桌面版 README 为准；滚动入口不改变这些限制。",
  );
  return lines.join("\n") + "\n";
}

export interface SyncDesktopLatestOptions {
  readonly readFeed: (url: string) => Promise<unknown>;
  readonly publishFeed: (feed: ClientUpdateFeed) => Promise<void>;
  readonly publishRollingAssets?: (assets: ReadonlyArray<DesktopRollingAsset>) => Promise<void>;
}

export async function syncDesktopLatest(
  api: GitHubApi,
  options: SyncDesktopLatestOptions,
): Promise<string> {
  const releases: unknown[] = [];
  for (let page = 1; ; page++) {
    const result = await api(`releases?per_page=100&page=${page}`);
    if (!Array.isArray(result)) throw new Error("Invalid GitHub releases response.");
    releases.push(...result);
    if (result.length < 100) break;
  }
  const tag = latestDesktopTag(releases);
  const source = await api(`releases/tags/${tag}`);
  const resolved = resolveDesktopLatestBundle(source, releases);
  const version = tag.slice(9);
  const assets = record(source).assets as unknown[];
  const feedName = `desktop-update-${version}.json`;
  if (!assets.some((asset) => record(asset).name === feedName))
    throw new Error("The desktop release is missing its complete update feed.");
  const feed = parseClientUpdateFeed(
    await options.readFeed(`https://github.com/${repository}/releases/download/${tag}/${feedName}`),
  );
  if (feed.tag !== tag) throw new Error("The desktop update feed belongs to a different release.");
  const feedBackendVersion = bundledFeedVersion(feed);
  const backendComparison = compareBackendVersions(resolved.backendVersion, feedBackendVersion);
  if (backendComparison < 0)
    throw new Error(
      `The latest published combination uses older bundled Cox ${resolved.backendVersion} than the immutable update feed ${feedBackendVersion}.`,
    );
  if (backendComparison > 0 && resolved.bundledTag !== `v${resolved.backendVersion}`)
    throw new Error(
      `The desktop update feed for ${tag} describes bundled Cox ${feedBackendVersion}, but bundled Cox ${resolved.backendVersion} is not published by an independent v${resolved.backendVersion} release.`,
    );
  const body = desktopLatestNotes(source, releases, feedBackendVersion);
  for (const artifact of feed.artifacts) {
    const asset = assets.find((value) => record(value).name === artifact.filename);
    if (
      !asset ||
      record(asset).size !== artifact.size ||
      (record(asset).digest != null && record(asset).digest !== "sha256:" + artifact.sha256)
    )
      throw new Error("The desktop update feed does not match the published target set.");
  }
  const commit = record(await api(`commits/${tag}`)).sha;
  if (typeof commit !== "string" || !/^[a-f0-9]{40}$/.test(commit))
    throw new Error("Invalid desktop source commit.");
  let previousFeed: ClientUpdateFeed | undefined;
  let existingId: number | undefined;
  let existingName: string | null = null;
  let existingBody: string | null = null;
  const existing = await api(`releases/tags/${desktopLatestTag}`);
  if (existing !== null) {
    const previous = record(existing);
    const id = previous.id;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)
      throw new Error("Invalid rolling desktop release ID.");
    if (previous.tag_name !== desktopLatestTag)
      throw new Error("Invalid rolling desktop release tag.");
    if (previous.draft !== false || previous.prerelease !== false)
      throw new Error("The rolling desktop release must be published and stable.");
    if (previous.immutable !== undefined && previous.immutable !== false)
      throw new Error("The rolling desktop release is immutable.");
    const author = record(previous.author);
    if (author.login !== rollingReleaseOwner)
      throw new Error("The rolling desktop release is owned by an unexpected account.");
    if (
      (previous.name !== null && typeof previous.name !== "string") ||
      (previous.body !== null && typeof previous.body !== "string")
    )
      throw new Error("Invalid rolling desktop release metadata.");
    existingId = id;
    existingName = typeof previous.name === "string" ? previous.name : null;
    existingBody = typeof previous.body === "string" ? previous.body : null;
    const previousBody = existingBody ?? "";
    const previousVersion = previousBody.match(
      /releases\/tag\/desktop-v([0-9]+\.[0-9]+\.[0-9]+)/,
    )?.[1];
    if (previousVersion && compareBackendVersions(version, previousVersion) < 0)
      throw new Error("Refusing to roll the desktop update feed back to an older version.");
    const previousDownloadBackend = previousBody.match(
      /Bundled Cox \/ 内置后端: \*\*([0-9]+\.[0-9]+\.[0-9]+)\*\*/,
    )?.[1];
    if (
      isBackendVersion(previousDownloadBackend) &&
      compareBackendVersions(resolved.backendVersion, previousDownloadBackend) < 0
    )
      throw new Error(
        "Refusing to roll the desktop downloads back to an older bundled Cox version.",
      );
    if (
      Array.isArray(previous.assets) &&
      previous.assets.some((asset) => record(asset).name === "desktop-update.json")
    ) {
      previousFeed = parseClientUpdateFeed(
        await options.readFeed(
          `https://github.com/${repository}/releases/download/${desktopLatestTag}/desktop-update.json`,
        ),
      );
      if (compareBackendVersions(version, previousFeed.version) < 0)
        throw new Error("Refusing to roll the desktop update feed back to an older version.");
      if (
        compareBackendVersions(version, previousFeed.version) === 0 &&
        compareBackendVersions(feedBackendVersion, bundledFeedVersion(previousFeed)) < 0
      )
        throw new Error(
          "Refusing to roll the desktop update feed back to an older bundled Cox version.",
        );
    }
  }
  const updateFeed = previousFeed === undefined || !sameClientUpdateFeed(previousFeed, feed);
  const reference = await api(`git/ref/tags/${desktopLatestTag}`);
  if (reference === null) {
    await api("git/refs", "POST", { ref: `refs/tags/${desktopLatestTag}`, sha: commit });
  } else {
    const current = record(record(reference).object);
    if (typeof current.sha !== "string" || !/^[a-f0-9]{40}$/.test(current.sha))
      throw new Error("Invalid rolling desktop tag reference.");
    if (current.sha !== commit)
      await api(`git/refs/tags/${desktopLatestTag}`, "PATCH", { sha: commit, force: true });
  }
  const release = {
    tag_name: desktopLatestTag,
    target_commitish: commit,
    name: rollingReleaseName,
    body,
    draft: false,
    prerelease: false,
    make_latest: "false",
  };
  if (existing === null) {
    await api("releases", "POST", release);
  } else {
    if (existingId === undefined) throw new Error("Invalid rolling desktop release ID.");
    const update: Record<string, string> = {};
    if (existingName !== rollingReleaseName) update.name = rollingReleaseName;
    if (existingBody !== body) update.body = body;
    if (Object.keys(update).length > 0) await api(`releases/${existingId}`, "PATCH", update);
  }
  if (updateFeed) await options.publishFeed(feed);
  await options.publishRollingAssets?.(resolved.rollingAssets);
  return tag;
}

function safeHeader(response: Response, name: string, pattern: RegExp): string | undefined {
  const value = response.headers.get(name);
  return value !== null && pattern.test(value) ? value : undefined;
}

function safeRequestErrorType(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  return ["AbortError", "TimeoutError", "TypeError", "SyntaxError"].includes(name) ? name : "Error";
}

async function githubResponseErrorType(response: Response): Promise<string | undefined> {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) return undefined;
  try {
    const payload: unknown = await response.json();
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return undefined;
    const message = (payload as Record<string, unknown>).message;
    if (typeof message !== "string") return undefined;
    return githubErrorTypes.find(([prefix]) => message.startsWith(prefix))?.[1];
  } catch {
    return undefined;
  }
}

export async function githubApiErrorDiagnostics(response: Response): Promise<string> {
  const parts: string[] = [];
  const requestId = safeHeader(response, "x-github-request-id", /^[A-Za-z0-9:._-]{1,128}$/);
  if (requestId) parts.push(`request_id=${requestId}`);
  for (const [header, label] of [
    ["x-ratelimit-limit", "rate_limit_limit"],
    ["x-ratelimit-remaining", "rate_limit_remaining"],
    ["x-ratelimit-used", "rate_limit_used"],
    ["x-ratelimit-reset", "rate_limit_reset"],
    ["retry-after", "retry_after"],
  ] as const) {
    const value = safeHeader(response, header, /^\d{1,20}$/);
    if (value) parts.push(`${label}=${value}`);
  }
  const errorType = await githubResponseErrorType(response);
  if (errorType) parts.push(`error_type=${errorType}`);
  return parts.length > 0
    ? `HTTP ${response.status} (${parts.join(" ")})`
    : `HTTP ${response.status}`;
}

export function createGitHubApi(token: string, fetcher: GitHubFetch = fetch): GitHubApi {
  return async (path, method = "GET", body) => {
    let response: Response | undefined;
    let requestError: string | undefined;
    try {
      response = await fetcher(`https://api.github.com/repos/${repository}/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      requestError = safeRequestErrorType(error);
    }
    if (requestError !== undefined || response === undefined)
      throw new Error(
        `GitHub ${method} ${path} request failed: error_type=${requestError ?? "Error"}`,
      );
    if (response.status === 404 && method === "GET" && !path.includes("?")) return null;
    if (!response.ok)
      throw new Error(
        `GitHub ${method} ${path} failed: ${await githubApiErrorDiagnostics(response)}`,
      );
    let payload: unknown;
    let responseError: string | undefined;
    try {
      payload = await response.json();
    } catch (error) {
      responseError = safeRequestErrorType(error);
    }
    if (responseError !== undefined)
      throw new Error(`GitHub ${method} ${path} response failed: error_type=${responseError}`);
    return payload;
  };
}

async function main() {
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error("GitHub authentication is required to sync desktop releases.");
  const tag = await syncDesktopLatest(createGitHubApi(token), {
    readFeed: (url) => fetchClientUpdateFeed(url, AbortSignal.timeout(30_000)),
    publishFeed: async (feed) => {
      const temporary = await mkdtemp(join(tmpdir(), "cox-desktop-feed-"));
      try {
        const path = join(temporary, "desktop-update.json");
        await writeFile(path, JSON.stringify(feed, null, 2) + "\n");
        execFileSync(
          "gh",
          ["release", "upload", desktopLatestTag, "--repo", repository, "--clobber", path],
          { stdio: "inherit" },
        );
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },
    publishRollingAssets: async (assets) => {
      const temporary = await mkdtemp(join(tmpdir(), "cox-desktop-rolling-"));
      try {
        const { createHash } = await import("node:crypto");
        const { readFile, rename } = await import("node:fs/promises");
        const byTag = new Map<string, DesktopRollingAsset[]>();
        for (const item of assets) {
          const list = byTag.get(item.releaseTag) ?? [];
          list.push(item);
          byTag.set(item.releaseTag, list);
        }
        const uploadPaths: string[] = [];
        const summaryLines: string[] = [];
        for (const [releaseTag, group] of byTag) {
          execFileSync(
            "gh",
            [
              "release",
              "download",
              releaseTag,
              "--repo",
              repository,
              "--dir",
              temporary,
              ...group.flatMap((item) => ["-p", item.sourceName]),
            ],
            { stdio: "inherit" },
          );
          for (const item of group) {
            const targetPath = join(temporary, item.targetName);
            await rename(join(temporary, item.sourceName), targetPath);
            const digest = createHash("sha256")
              .update(await readFile(targetPath))
              .digest("hex");
            const line = `${digest}  ${item.targetName}\n`;
            const shaPath = `${targetPath}.sha256`;
            await writeFile(shaPath, line);
            summaryLines.push(line);
            uploadPaths.push(targetPath, shaPath);
          }
        }
        const sumsPath = join(temporary, "DESKTOP-SHA256SUMS.txt");
        await writeFile(sumsPath, summaryLines.join(""));
        uploadPaths.push(sumsPath);
        execFileSync(
          "gh",
          [
            "release",
            "upload",
            desktopLatestTag,
            "--repo",
            repository,
            "--clobber",
            ...uploadPaths,
          ],
          { stdio: "inherit" },
        );
      } finally {
        await rm(temporary, { recursive: true, force: true });
      }
    },
  });
  console.log(`${desktopLatestTag} -> ${tag}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
