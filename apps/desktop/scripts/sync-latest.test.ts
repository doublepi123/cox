import { inspect } from "node:util";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  createGitHubApi,
  desktopLatestNotes,
  desktopLatestTag,
  githubApiErrorDiagnostics,
  resolveDesktopLatestBundle,
  syncDesktopLatest,
} from "./sync-latest.ts";
import { parseClientUpdateFeed } from "../src/client-updates.ts";

const commit = "1234567890abcdef1234567890abcdef12345678";
const previousCommit = "abcdef1234567890abcdef1234567890abcdef12";
const release = (version = "0.2.3", backend = "0.1.42", clientOnly = true) => {
  const names = [
    `DESKTOP-SHA256SUMS-client-${version}-cox-${backend}.txt`,
    `desktop-update-${version}.json`,
  ];
  for (const suffix of ["mac-arm64.dmg", "mac-x64.dmg", "win-x64.exe"]) {
    for (const flavor of clientOnly ? [`cox-${backend}`, "client-only"] : [`cox-${backend}`]) {
      const installer = `cox-desktop-${version}-${flavor}-${suffix}`;
      names.push(installer, installer + ".sha256");
    }
  }
  return {
    tag_name: `desktop-v${version}`,
    draft: false,
    prerelease: false,
    assets: names.map((name) => ({ name, size: 100 })),
  };
};

function feed(source = release()) {
  const version = source.tag_name.slice(9);
  return parseClientUpdateFeed({
    schema: 1,
    version,
    tag: source.tag_name,
    artifacts: source.assets
      .filter(({ name }) => /\.(?:dmg|exe)$/.test(name))
      .map(({ name, size }) => ({
        filename: name,
        url: `https://github.com/doublepi123/cox/releases/download/${source.tag_name}/${name}`,
        platform: name.endsWith(".dmg") ? "darwin" : "win32",
        architecture: name.includes("-arm64.") ? "arm64" : "x64",
        flavor: name.includes("-client-only-") ? "client-only" : "bundled",
        backendVersion: name.includes("-client-only-")
          ? null
          : name.match(/-cox-([0-9]+\.[0-9]+\.[0-9]+)-/)![1],
        size,
        sha256: "a".repeat(64),
        sha512: Buffer.alloc(64).toString("base64"),
        installMode: "manual",
      })),
  });
}

const rollingRelease = (overrides: Record<string, unknown> = {}) => ({
  id: 99,
  tag_name: desktopLatestTag,
  target_commitish: commit,
  name: "Cox Desktop — latest stable",
  body: "",
  draft: false,
  prerelease: false,
  immutable: false,
  author: { login: "github-actions[bot]" },
  assets: [],
  ...overrides,
});

function fixture(existing = false) {
  const source = release();
  const api = vi.fn(
    async (path: string, method = "GET", _body?: Readonly<Record<string, unknown>>) => {
      if (method !== "GET") return { id: 99 };
      if (path.startsWith("releases?"))
        return [
          release("0.2.2"),
          source,
          { tag_name: "v9.0.0" },
          { tag_name: desktopLatestTag },
          { ...release("0.3.0"), draft: true },
          { ...release("0.4.0"), prerelease: true },
        ];
      if (path === `releases/tags/${source.tag_name}`) return source;
      if (path === `commits/${source.tag_name}`) return { sha: commit };
      if (path === `git/ref/tags/${desktopLatestTag}`)
        return existing ? { object: { sha: previousCommit } } : null;
      if (path === `releases/tags/${desktopLatestTag}`) return existing ? rollingRelease() : null;
      throw new Error("Unexpected request: " + path);
    },
  );
  const options = { readFeed: vi.fn(async () => feed(source)), publishFeed: vi.fn(async () => {}) };
  return { api, source, options };
}

const coxCombinationRelease = (version: string, backend: string) => ({
  ...release(version, backend, false),
  tag_name: `v${backend}`,
});

describe("rolling desktop download release", () => {
  it("replays 0.2.52 + Cox 0.2.94 to 0.2.95 while keeping the equivalent update feed untouched", async () => {
    const source = release("0.2.52", "0.2.94");
    const coxRelease = coxCombinationRelease("0.2.52", "0.2.95");
    const originalFeed = feed(source);
    const api = vi.fn(
      async (path: string, method = "GET", _body?: Readonly<Record<string, unknown>>) => {
        if (method !== "GET") return { id: 99 };
        if (path.startsWith("releases?"))
          return [source, coxRelease, { tag_name: desktopLatestTag }];
        if (path === `releases/tags/${source.tag_name}`) return source;
        if (path === `commits/${source.tag_name}`) return { sha: commit };
        if (path === `releases/tags/${desktopLatestTag}`)
          return rollingRelease({
            body: "https://github.com/doublepi123/cox/releases/tag/desktop-v0.2.52\n\nClient / 客户端: **0.2.52** · Bundled Cox / 内置后端: **0.2.95**",
            assets: [{ name: "desktop-update.json" }],
          });
        if (path === `git/ref/tags/${desktopLatestTag}`) return { object: { sha: previousCommit } };
        throw new Error("Unexpected request: " + path);
      },
    );
    const options = {
      readFeed: vi.fn(async () => originalFeed),
      publishFeed: vi.fn(async () => {}),
      publishRollingAssets: vi.fn(async () => {}),
    };
    await expect(syncDesktopLatest(api, options)).resolves.toBe("desktop-v0.2.52");
    expect(options.publishFeed).not.toHaveBeenCalled();
    expect(options.publishRollingAssets).toHaveBeenCalledWith([
      {
        releaseTag: "v0.2.95",
        sourceName: "cox-desktop-0.2.52-cox-0.2.95-mac-arm64.dmg",
        targetName: "Cox-Desktop-mac-arm64.dmg",
      },
      {
        releaseTag: "v0.2.95",
        sourceName: "cox-desktop-0.2.52-cox-0.2.95-mac-x64.dmg",
        targetName: "Cox-Desktop-mac-x64.dmg",
      },
      {
        releaseTag: "v0.2.95",
        sourceName: "cox-desktop-0.2.52-cox-0.2.95-win-x64.exe",
        targetName: "Cox-Desktop-win-x64.exe",
      },
      {
        releaseTag: "desktop-v0.2.52",
        sourceName: "cox-desktop-0.2.52-client-only-mac-arm64.dmg",
        targetName: "Cox-Desktop-client-only-mac-arm64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.52",
        sourceName: "cox-desktop-0.2.52-client-only-mac-x64.dmg",
        targetName: "Cox-Desktop-client-only-mac-x64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.52",
        sourceName: "cox-desktop-0.2.52-client-only-win-x64.exe",
        targetName: "Cox-Desktop-client-only-win-x64.exe",
      },
    ]);
    const body = api.mock.calls.find(([path]) => path === "releases/99")?.[2]?.body as string;
    expect(body).toContain("releases/download/v0.2.95/cox-desktop-0.2.52-cox-0.2.95-mac-arm64.dmg");
    expect(body).toContain(
      "Automatic update feed / 自动更新源: **desktop-v0.2.52** · bundled Cox / 内置后端: **0.2.94**",
    );
    expect(body).toContain("publish a new complete `desktop-v*` client release");
    expect(api.mock.calls.filter(([, method]) => method && method !== "GET")).toHaveLength(2);
  });

  it("advances both download and automatic update channels for a complete new desktop-v release", async () => {
    const previousSource = release("0.2.52", "0.2.94");
    const source = release("0.2.53", "0.2.95");
    const previousFeed = feed(previousSource);
    const nextFeed = feed(source);
    const api = vi.fn(
      async (path: string, method = "GET", _body?: Readonly<Record<string, unknown>>) => {
        if (method !== "GET") return { id: 99 };
        if (path.startsWith("releases?"))
          return [previousSource, source, { tag_name: desktopLatestTag }];
        if (path === `releases/tags/${source.tag_name}`) return source;
        if (path === `commits/${source.tag_name}`) return { sha: commit };
        if (path === `releases/tags/${desktopLatestTag}`)
          return rollingRelease({
            body: "https://github.com/doublepi123/cox/releases/tag/desktop-v0.2.52\n\nClient / 客户端: **0.2.52** · Bundled Cox / 内置后端: **0.2.94**",
            assets: [{ name: "desktop-update.json" }],
          });
        if (path === `git/ref/tags/${desktopLatestTag}`) return { object: { sha: previousCommit } };
        throw new Error("Unexpected request: " + path);
      },
    );
    const options = {
      readFeed: vi.fn(async (url: string) =>
        url.includes("desktop-v0.2.53") ? nextFeed : previousFeed,
      ),
      publishFeed: vi.fn(async () => {}),
      publishRollingAssets: vi.fn(async () => {}),
    };
    await expect(syncDesktopLatest(api, options)).resolves.toBe("desktop-v0.2.53");
    expect(options.publishFeed).toHaveBeenCalledWith(nextFeed);
    expect(options.publishRollingAssets).toHaveBeenCalledWith([
      {
        releaseTag: "desktop-v0.2.53",
        sourceName: "cox-desktop-0.2.53-cox-0.2.95-mac-arm64.dmg",
        targetName: "Cox-Desktop-mac-arm64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.53",
        sourceName: "cox-desktop-0.2.53-cox-0.2.95-mac-x64.dmg",
        targetName: "Cox-Desktop-mac-x64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.53",
        sourceName: "cox-desktop-0.2.53-cox-0.2.95-win-x64.exe",
        targetName: "Cox-Desktop-win-x64.exe",
      },
      {
        releaseTag: "desktop-v0.2.53",
        sourceName: "cox-desktop-0.2.53-client-only-mac-arm64.dmg",
        targetName: "Cox-Desktop-client-only-mac-arm64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.53",
        sourceName: "cox-desktop-0.2.53-client-only-mac-x64.dmg",
        targetName: "Cox-Desktop-client-only-mac-x64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.53",
        sourceName: "cox-desktop-0.2.53-client-only-win-x64.exe",
        targetName: "Cox-Desktop-client-only-win-x64.exe",
      },
    ]);
    const body = api.mock.calls.find(([path]) => path === "releases/99")?.[2]?.body as string;
    expect(body).toContain(
      "releases/download/desktop-v0.2.53/cox-desktop-0.2.53-cox-0.2.95-mac-arm64.dmg",
    );
    expect(body).toContain(
      "Automatic update feed / 自动更新源: **desktop-v0.2.53** · bundled Cox / 内置后端: **0.2.95**",
    );
    expect(body).not.toContain("publish a new complete `desktop-v*` client release");
  });

  it("keeps updating downloads when the rolling tag already resolves to the latest desktop commit", async () => {
    const targetCommit = "a8bd41dafde02dc53b8a126fb59eed067a0ccdd6";
    const source = release("0.2.53", "0.2.95");
    const coxRelease = coxCombinationRelease("0.2.53", "0.2.96");
    const currentFeed = feed(source);
    let tagPatchAttempts = 0;
    const api = vi.fn(
      async (path: string, method = "GET", _body?: Readonly<Record<string, unknown>>) => {
        if (method === "PATCH" && path === `git/refs/tags/${desktopLatestTag}`) {
          tagPatchAttempts += 1;
          throw new Error(`GitHub PATCH ${path} failed: HTTP 403`);
        }
        if (method !== "GET") return { id: 99 };
        if (path.startsWith("releases?"))
          return [source, coxRelease, { tag_name: desktopLatestTag }];
        if (path === `releases/tags/${source.tag_name}`) return source;
        if (path === `commits/${source.tag_name}`) return { sha: targetCommit };
        if (path === `releases/tags/${desktopLatestTag}`)
          return rollingRelease({
            id: 436199248,
            target_commitish: targetCommit,
            body: "https://github.com/doublepi123/cox/releases/tag/desktop-v0.2.53\n\nClient / 客户端: **0.2.53** · Bundled Cox / 内置后端: **0.2.95**\n\nAutomatic update feed / 自动更新源: **desktop-v0.2.53** · bundled Cox / 内置后端: **0.2.95**",
            assets: [{ name: "desktop-update.json" }],
          });
        if (path === `git/ref/tags/${desktopLatestTag}`)
          return {
            ref: `refs/tags/${desktopLatestTag}`,
            object: { sha: targetCommit, type: "commit" },
          };
        throw new Error("Unexpected request: " + path);
      },
    );
    const options = {
      readFeed: vi.fn(async () => currentFeed),
      publishFeed: vi.fn(async () => {}),
      publishRollingAssets: vi.fn(async () => {}),
    };
    await expect(syncDesktopLatest(api, options)).resolves.toBe("desktop-v0.2.53");
    expect(tagPatchAttempts).toBe(0);
    expect(api).not.toHaveBeenCalledWith(
      `git/refs/tags/${desktopLatestTag}`,
      "PATCH",
      expect.anything(),
    );
    const update = api.mock.calls.find(([path]) => path === "releases/436199248")?.[2];
    expect(update).toEqual({
      body: expect.stringContaining(
        "releases/download/v0.2.96/cox-desktop-0.2.53-cox-0.2.96-mac-arm64.dmg",
      ),
    });
    expect(Object.keys(update ?? {})).toEqual(["body"]);
    const body = update?.body as string;
    expect(body).toContain("releases/download/v0.2.96/cox-desktop-0.2.53-cox-0.2.96-mac-arm64.dmg");
    expect(body).toContain(
      "Automatic update feed / 自动更新源: **desktop-v0.2.53** · bundled Cox / 内置后端: **0.2.95**",
    );
    expect(body).toContain("publish a new complete `desktop-v*` client release");
    expect(options.publishFeed).not.toHaveBeenCalled();
    expect(options.publishRollingAssets).toHaveBeenCalledWith([
      {
        releaseTag: "v0.2.96",
        sourceName: "cox-desktop-0.2.53-cox-0.2.96-mac-arm64.dmg",
        targetName: "Cox-Desktop-mac-arm64.dmg",
      },
      {
        releaseTag: "v0.2.96",
        sourceName: "cox-desktop-0.2.53-cox-0.2.96-mac-x64.dmg",
        targetName: "Cox-Desktop-mac-x64.dmg",
      },
      {
        releaseTag: "v0.2.96",
        sourceName: "cox-desktop-0.2.53-cox-0.2.96-win-x64.exe",
        targetName: "Cox-Desktop-win-x64.exe",
      },
      {
        releaseTag: "desktop-v0.2.53",
        sourceName: "cox-desktop-0.2.53-client-only-mac-arm64.dmg",
        targetName: "Cox-Desktop-client-only-mac-arm64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.53",
        sourceName: "cox-desktop-0.2.53-client-only-mac-x64.dmg",
        targetName: "Cox-Desktop-client-only-mac-x64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.53",
        sourceName: "cox-desktop-0.2.53-client-only-win-x64.exe",
        targetName: "Cox-Desktop-client-only-win-x64.exe",
      },
    ]);
  });

  it("surfaces a rolling tag update failure when the tag points at a different commit", async () => {
    const { api, options: fixtureOptions } = fixture(true);
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) => {
      if (method === "PATCH" && path === `git/refs/tags/${desktopLatestTag}`)
        throw new Error(`GitHub PATCH ${path} failed: HTTP 403`);
      return original(path, method, body);
    });
    const options = { ...fixtureOptions, publishRollingAssets: vi.fn(async () => {}) };
    await expect(syncDesktopLatest(api, options)).rejects.toThrow(
      `GitHub PATCH git/refs/tags/${desktopLatestTag} failed: HTTP 403`,
    );
    expect(api).toHaveBeenCalledWith(`git/refs/tags/${desktopLatestTag}`, "PATCH", {
      sha: commit,
      force: true,
    });
    expect(options.publishFeed).not.toHaveBeenCalled();
    expect(options.publishRollingAssets).not.toHaveBeenCalled();
    expect(api.mock.calls.filter(([path]) => path === "releases/99")).toHaveLength(0);
  });

  it("rejects an invalid rolling tag reference before mutating the release", async () => {
    const { api, options } = fixture(true);
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) =>
      path === `git/ref/tags/${desktopLatestTag}`
        ? { ref: `refs/tags/${desktopLatestTag}`, object: { sha: "not-a-commit" } }
        : original(path, method, body),
    );
    await expect(syncDesktopLatest(api, options)).rejects.toThrow(
      "Invalid rolling desktop tag reference.",
    );
    expect(options.publishFeed).not.toHaveBeenCalled();
    expect(api.mock.calls.filter(([, method]) => method && method !== "GET")).toHaveLength(0);
  });

  it("surfaces a release update 403 without publishing the feed or rolling assets", async () => {
    const { api, options: fixtureOptions } = fixture(true);
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) => {
      if (method === "PATCH" && path === "releases/99")
        throw new Error(`GitHub PATCH ${path} failed: HTTP 403`);
      return original(path, method, body);
    });
    const options = { ...fixtureOptions, publishRollingAssets: vi.fn(async () => {}) };
    await expect(syncDesktopLatest(api, options)).rejects.toThrow(
      "GitHub PATCH releases/99 failed: HTTP 403",
    );
    expect(options.publishFeed).not.toHaveBeenCalled();
    expect(options.publishRollingAssets).not.toHaveBeenCalled();
  });

  it("updates only changed managed release metadata and never re-sends tag or release state", async () => {
    const { api, source, options } = fixture(true);
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) =>
      path === `releases/tags/${desktopLatestTag}`
        ? rollingRelease({
            name: "Old rolling title",
            body: "https://github.com/doublepi123/cox/releases/tag/desktop-v0.2.2",
          })
        : original(path, method, body),
    );
    await syncDesktopLatest(api, options);
    const update = api.mock.calls.find(([path]) => path === "releases/99")?.[2];
    expect(update).toEqual({
      name: "Cox Desktop — latest stable",
      body: desktopLatestNotes(source, [source]),
    });
    expect(Object.keys(update ?? {})).toEqual(["name", "body"]);
    expect(update).not.toHaveProperty("tag_name");
    expect(update).not.toHaveProperty("target_commitish");
    expect(update).not.toHaveProperty("draft");
    expect(update).not.toHaveProperty("prerelease");
    expect(update).not.toHaveProperty("make_latest");
  });

  it("skips the release PATCH when managed metadata already matches", async () => {
    const { api, source, options } = fixture(true);
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) =>
      path === `releases/tags/${desktopLatestTag}`
        ? rollingRelease({ body: desktopLatestNotes(source, [source]) })
        : original(path, method, body),
    );
    await syncDesktopLatest(api, options);
    expect(api).not.toHaveBeenCalledWith("releases/99", "PATCH", expect.anything());
  });

  it("rejects unsafe rolling release states before any mutation", async () => {
    const cases: ReadonlyArray<readonly [Record<string, unknown>, string]> = [
      [{ draft: true }, "published and stable"],
      [{ prerelease: true }, "published and stable"],
      [{ immutable: true }, "immutable"],
      [{ tag_name: "desktop-v0.2.3" }, "Invalid rolling desktop release tag."],
      [{ author: { login: "doublepi123" } }, "unexpected account"],
      [{ id: 0 }, "Invalid rolling desktop release ID."],
      [{ name: 42 }, "Invalid rolling desktop release metadata."],
    ];
    for (const [overrides, message] of cases) {
      const { api, options } = fixture(true);
      const original = api.getMockImplementation()!;
      api.mockImplementation(async (path, method, body) =>
        path === `releases/tags/${desktopLatestTag}`
          ? rollingRelease(overrides)
          : original(path, method, body),
      );
      await expect(syncDesktopLatest(api, options)).rejects.toThrow(message);
      expect(api.mock.calls.every(([, method]) => !method || method === "GET")).toBe(true);
      expect(options.publishFeed).not.toHaveBeenCalled();
    }
  });

  it("rejects a newer bundled backend that is not from an independent Cox v* release", async () => {
    const { api, source, options } = fixture(true);
    const originalFeed = feed(source);
    options.readFeed.mockResolvedValue(originalFeed);
    const additional = release("0.2.3", "0.1.99", false).assets.filter(
      (asset) => !source.assets.some((existing) => existing.name === asset.name),
    );
    source.assets.push(...additional);
    await expect(syncDesktopLatest(api, options)).rejects.toThrow("independent v0.1.99 release");
    expect(options.publishFeed).not.toHaveBeenCalled();
    expect(api.mock.calls.every(([, method]) => !method || method === "GET")).toBe(true);
  });

  it("rejects a Cox release whose tag does not match its bundled backend", async () => {
    const source = release();
    const mismatched = { ...release("0.2.3", "0.2.66", false), tag_name: "v9.0.0" };
    const api = vi.fn(
      async (path: string, method = "GET", _body?: Readonly<Record<string, unknown>>) => {
        if (method !== "GET") return { id: 99 };
        if (path.startsWith("releases?")) return [source, mismatched];
        if (path === `releases/tags/${source.tag_name}`) return source;
        throw new Error("Unexpected request: " + path);
      },
    );
    await expect(
      syncDesktopLatest(api, {
        readFeed: vi.fn(async () => feed(source)),
        publishFeed: vi.fn(async () => {}),
      }),
    ).rejects.toThrow("Cox release tag does not match its bundled backend");
    expect(api.mock.calls.every(([, method]) => !method || method === "GET")).toBe(true);
  });

  it("refuses to roll the rolling downloads back to an older bundled Cox", async () => {
    const { api, options } = fixture(true);
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) =>
      path === `releases/tags/${desktopLatestTag}`
        ? rollingRelease({
            body: "https://github.com/doublepi123/cox/releases/tag/desktop-v0.2.3\n\nClient / 客户端: **0.2.3** · Bundled Cox / 内置后端: **0.1.99**",
          })
        : original(path, method, body),
    );
    await expect(syncDesktopLatest(api, options)).rejects.toThrow(
      "desktop downloads back to an older bundled Cox version",
    );
    expect(options.publishFeed).not.toHaveBeenCalled();
    expect(api.mock.calls.every(([, method]) => !method || method === "GET")).toBe(true);
  });

  it("creates only the rolling tag and release without changing server latest or copying assets", async () => {
    const { api, options } = fixture();
    expect(await syncDesktopLatest(api, options)).toBe("desktop-v0.2.3");
    expect(options.publishFeed).toHaveBeenCalledWith(
      expect.objectContaining({ version: "0.2.3", artifacts: expect.any(Array) }),
    );
    expect(api).toHaveBeenCalledWith("git/refs", "POST", {
      ref: "refs/tags/cox-desktop-latest",
      sha: commit,
    });
    expect(api).toHaveBeenCalledWith(
      "releases",
      "POST",
      expect.objectContaining({
        tag_name: desktopLatestTag,
        target_commitish: commit,
        name: "Cox Desktop — latest stable",
        draft: false,
        prerelease: false,
        make_latest: "false",
      }),
    );
    const mutations = api.mock.calls.filter(([, method]) => method && method !== "GET");
    expect(mutations).toHaveLength(2);
  });

  it("updates an existing alias and always resolves the newest stable client instead of event order", async () => {
    const { api, options } = fixture(true);
    await syncDesktopLatest(api, options);
    expect(api).toHaveBeenCalledWith(`git/refs/tags/${desktopLatestTag}`, "PATCH", {
      sha: commit,
      force: true,
    });
    expect(api).toHaveBeenCalledWith(
      "releases/99",
      "PATCH",
      expect.objectContaining({ body: expect.stringContaining("releases/tag/desktop-v0.2.3") }),
    );
  });

  it("follows pagination rather than assuming the newest desktop release is on the first page", async () => {
    const { api, options } = fixture();
    api.mockImplementationOnce(async () =>
      Array.from({ length: 100 }, () => ({ tag_name: "v1.0.0" })),
    );
    await syncDesktopLatest(api, options);
    expect(api).toHaveBeenCalledWith("releases?per_page=100&page=2");
  });

  it("links three platforms, optional client-only packages and original checksum files", () => {
    const notes = desktopLatestNotes(release());
    for (const suffix of ["mac-arm64.dmg", "mac-x64.dmg", "win-x64.exe"]) {
      expect(notes).toContain(
        `releases/download/desktop-v0.2.3/cox-desktop-0.2.3-cox-0.1.42-${suffix}`,
      );
      expect(notes).toContain(`cox-desktop-0.2.3-client-only-${suffix}.sha256`);
    }
    expect(notes).toContain("DESKTOP-SHA256SUMS-client-0.2.3-cox-0.1.42.txt");
    expect(desktopLatestNotes(release("0.2.3", "0.1.42", false))).not.toContain(
      "cox-desktop-0.2.3-client-only-",
    );
  });

  it("annotates the automatic update channel when a Cox vX.Y.Z release advances downloads only", () => {
    const source = release("0.2.52", "0.2.94");
    const coxRelease = coxCombinationRelease("0.2.52", "0.2.95");
    const notes = desktopLatestNotes(source, [source, coxRelease], "0.2.94");
    expect(notes).toContain(
      "releases/download/v0.2.95/cox-desktop-0.2.52-cox-0.2.95-mac-arm64.dmg",
    );
    expect(notes).toContain(
      "Automatic update feed / 自动更新源: **desktop-v0.2.52** · bundled Cox / 内置后端: **0.2.94**",
    );
    expect(notes).toContain("publish a new complete `desktop-v*` client release");
    expect(desktopLatestNotes(source, [source, coxRelease], "0.2.95")).not.toContain(
      "publish a new complete `desktop-v*` client release",
    );
  });

  it("selects the latest bundled backend numerically while keeping old assets intact", () => {
    const source = release("0.2.3", "0.1.9");
    source.assets.push(...release("0.2.3", "0.1.10").assets);
    const notes = desktopLatestNotes(source);
    expect(notes).toContain("**0.1.10**");
    expect(notes).not.toContain("cox-0.1.9-");
    expect(source.assets.some(({ name }) => name.includes("cox-0.1.9-"))).toBe(true);
  });

  it("rejects incomplete downloads before mutating the alias", async () => {
    const { api, source, options } = fixture();
    source.assets = source.assets.filter(({ name }) => !name.endsWith("win-x64.exe.sha256"));
    await expect(syncDesktopLatest(api, options)).rejects.toThrow("Missing desktop release asset");
    expect(options.publishFeed).not.toHaveBeenCalled();
    expect(api.mock.calls.every(([, method]) => !method || method === "GET")).toBe(true);
  });

  it("rejects unpublished, prerelease, server and empty releases", () => {
    for (const source of [
      { ...release(), draft: true },
      { ...release(), prerelease: true },
      { ...release(), tag_name: "v1.0.0" },
      { ...release(), tag_name: desktopLatestTag },
      { ...release(), assets: [] },
    ]) {
      expect(() => desktopLatestNotes(source)).toThrow();
    }
  });

  it("rejects a missing source commit before any mutation", async () => {
    const { api, options } = fixture();
    api.mockImplementationOnce(async () => [release()]);
    api.mockImplementationOnce(async () => release());
    api.mockImplementationOnce(async () => ({ sha: "not-a-commit" }));
    await expect(syncDesktopLatest(api, options)).rejects.toThrow("Invalid desktop source commit");
    expect(api.mock.calls.every(([, method]) => !method || method === "GET")).toBe(true);
  });

  it("rejects a release without update metadata before mutating the alias", async () => {
    const { api, source, options } = fixture();
    source.assets = source.assets.filter(({ name }) => !name.startsWith("desktop-update-"));
    await expect(syncDesktopLatest(api, options)).rejects.toThrow(
      "missing its complete update feed",
    );
    expect(api.mock.calls.every(([, method]) => !method || method === "GET")).toBe(true);
  });

  it("rejects update metadata that disagrees with GitHub sizes and digests", async () => {
    const { api, source, options } = fixture();
    const manifest = feed(source);
    options.readFeed.mockResolvedValue(manifest);
    source.assets.find(({ name }) => name.endsWith(".exe"))!.size = 99;
    await expect(syncDesktopLatest(api, options)).rejects.toThrow("published target set");
    expect(options.publishFeed).not.toHaveBeenCalled();
  });

  it("never rolls back an existing newer rolling release when source releases disappear", async () => {
    const { api, options } = fixture(true);
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) =>
      path === `releases/tags/${desktopLatestTag}`
        ? rollingRelease({ body: "https://github.com/doublepi123/cox/releases/tag/desktop-v0.9.0" })
        : original(path, method, body),
    );
    await expect(syncDesktopLatest(api, options)).rejects.toThrow(
      "roll the desktop update feed back",
    );
    expect(api.mock.calls.every(([, method]) => !method || method === "GET")).toBe(true);
    expect(options.publishFeed).not.toHaveBeenCalled();
  });

  it("also uses the existing machine-readable feed as a version floor", async () => {
    const { api, options } = fixture(true);
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) =>
      path === `releases/tags/${desktopLatestTag}`
        ? rollingRelease({ assets: [{ name: "desktop-update.json" }] })
        : original(path, method, body),
    );
    options.readFeed.mockImplementation(async (url?: string) =>
      feed(release(url?.includes("cox-desktop-latest") ? "0.9.0" : "0.2.3")),
    );
    await expect(syncDesktopLatest(api, options)).rejects.toThrow(
      "roll the desktop update feed back",
    );
    expect(options.publishFeed).not.toHaveBeenCalled();
  });

  it("also refuses to roll back the bundled Cox version while keeping the same client version", async () => {
    const { api, options } = fixture(true);
    const original = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) =>
      path === `releases/tags/${desktopLatestTag}`
        ? rollingRelease({ assets: [{ name: "desktop-update.json" }] })
        : original(path, method, body),
    );
    options.readFeed.mockImplementation(async (url?: string) =>
      feed(
        url?.includes("cox-desktop-latest")
          ? release("0.2.3", "0.1.99")
          : release("0.2.3", "0.1.42"),
      ),
    );
    await expect(syncDesktopLatest(api, options)).rejects.toThrow("older bundled Cox version");
    expect(options.publishFeed).not.toHaveBeenCalled();
  });

  it("selects newer combination installers published on a Cox vX.Y.Z release and maps rolling alias filenames", async () => {
    const { api, source, options } = fixture(true);
    const publishRollingAssets = vi.fn(async () => {});
    const coxRelease = {
      tag_name: "v0.2.66",
      draft: false,
      prerelease: false,
      assets: [
        "DESKTOP-SHA256SUMS-client-0.2.3-cox-0.2.66.txt",
        "cox-desktop-0.2.3-cox-0.2.66-mac-arm64.dmg",
        "cox-desktop-0.2.3-cox-0.2.66-mac-arm64.dmg.sha256",
        "cox-desktop-0.2.3-cox-0.2.66-mac-x64.dmg",
        "cox-desktop-0.2.3-cox-0.2.66-mac-x64.dmg.sha256",
        "cox-desktop-0.2.3-cox-0.2.66-win-x64.exe",
        "cox-desktop-0.2.3-cox-0.2.66-win-x64.exe.sha256",
      ].map((name) => ({ name, size: 120 })),
    };
    const originalApi = api.getMockImplementation()!;
    api.mockImplementation(async (path, method, body) => {
      if (path === `releases/tags/${desktopLatestTag}`)
        return rollingRelease({
          body: "https://github.com/doublepi123/cox/releases/tag/desktop-v0.2.3\n\nClient / 客户端: **0.2.3** · Bundled Cox / 内置后端: **0.1.42**",
          assets: [{ name: "desktop-update.json" }],
        });
      if (path.startsWith("releases?")) return [source, coxRelease, { tag_name: desktopLatestTag }];
      return originalApi(path, method, body);
    });
    options.readFeed.mockImplementation(async () => feed(source));
    const resolved = resolveDesktopLatestBundle(source, [source, coxRelease]);
    expect(resolved.bundledTag).toBe("v0.2.66");
    expect(resolved.backendVersion).toBe("0.2.66");
    await syncDesktopLatest(api, { ...options, publishRollingAssets });
    expect(api.mock.calls.find(([path]) => path === "releases/99")?.[2]?.body).toContain(
      "releases/download/v0.2.66/cox-desktop-0.2.3-cox-0.2.66-mac-arm64.dmg",
    );
    expect(options.publishFeed).not.toHaveBeenCalled();
    expect(publishRollingAssets).toHaveBeenCalledWith([
      {
        releaseTag: "v0.2.66",
        sourceName: "cox-desktop-0.2.3-cox-0.2.66-mac-arm64.dmg",
        targetName: "Cox-Desktop-mac-arm64.dmg",
      },
      {
        releaseTag: "v0.2.66",
        sourceName: "cox-desktop-0.2.3-cox-0.2.66-mac-x64.dmg",
        targetName: "Cox-Desktop-mac-x64.dmg",
      },
      {
        releaseTag: "v0.2.66",
        sourceName: "cox-desktop-0.2.3-cox-0.2.66-win-x64.exe",
        targetName: "Cox-Desktop-win-x64.exe",
      },
      {
        releaseTag: "desktop-v0.2.3",
        sourceName: "cox-desktop-0.2.3-client-only-mac-arm64.dmg",
        targetName: "Cox-Desktop-client-only-mac-arm64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.3",
        sourceName: "cox-desktop-0.2.3-client-only-mac-x64.dmg",
        targetName: "Cox-Desktop-client-only-mac-x64.dmg",
      },
      {
        releaseTag: "desktop-v0.2.3",
        sourceName: "cox-desktop-0.2.3-client-only-win-x64.exe",
        targetName: "Cox-Desktop-client-only-win-x64.exe",
      },
    ]);
  });
});

describe("GitHub API error diagnostics", () => {
  it("includes allowlisted request context and known error type without leaking body or token", async () => {
    const secret = "private-body-detail-and-secret-token";
    const api = createGitHubApi(
      "secret-token-value",
      async () =>
        new Response(
          JSON.stringify({
            message: "Resource not accessible by integration",
            extra: secret,
            documentation_url: "https://docs.github.com/rest",
          }),
          {
            status: 403,
            headers: {
              "content-type": "application/json; charset=utf-8",
              "x-github-request-id": "ABCD:1234:EFGH",
              "x-ratelimit-limit": "5000",
              "x-ratelimit-remaining": "0",
              "x-ratelimit-used": "5000",
              "x-ratelimit-reset": "1766221200",
              "retry-after": "60",
            },
          },
        ),
    );
    let message = "";
    try {
      await api("releases/436199248", "PATCH", { body: "updated" });
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe(
      "GitHub PATCH releases/436199248 failed: HTTP 403 (request_id=ABCD:1234:EFGH rate_limit_limit=5000 rate_limit_remaining=0 rate_limit_used=5000 rate_limit_reset=1766221200 retry_after=60 error_type=resource_not_accessible_by_integration)",
    );
    expect(message).not.toContain(secret);
    expect(message).not.toContain("secret-token-value");
    expect(message).not.toContain("documentation_url");
  });

  it("drops unknown messages and non-JSON response bodies", async () => {
    const unknown = await githubApiErrorDiagnostics(
      new Response(JSON.stringify({ message: "Unrecognized private detail: token=abc" }), {
        status: 403,
        headers: {
          "content-type": "application/json",
          "x-github-request-id": "REQ-1",
        },
      }),
    );
    expect(unknown).toBe("HTTP 403 (request_id=REQ-1)");
    expect(unknown).not.toContain("Unrecognized");
    expect(unknown).not.toContain("token=abc");
    const plain = await githubApiErrorDiagnostics(
      new Response("internal stack trace and secret value", {
        status: 500,
        headers: { "content-type": "text/plain", "x-ratelimit-remaining": "0" },
      }),
    );
    expect(plain).toBe("HTTP 500 (rate_limit_remaining=0)");
    expect(plain).not.toContain("internal stack trace");
  });

  it("recognizes a workflow permission error without printing the response text", async () => {
    const diagnostics = await githubApiErrorDiagnostics(
      new Response(
        JSON.stringify({
          message:
            "refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission",
        }),
        { status: 403, headers: { "content-type": "application/json" } },
      ),
    );
    expect(diagnostics).toBe("HTTP 403 (error_type=workflow_permission_required)");
    expect(diagnostics).not.toContain(".github/workflows/ci.yml");
  });

  it("does not retain network or JSON parse causes with private contents", async () => {
    const networkMarker = "PRIVATE-NETWORK-DETAIL-12345";
    const networkApi = createGitHubApi("secret-token", async () => {
      throw new Error(`network failure ${networkMarker}`);
    });
    let networkError: unknown;
    try {
      await networkApi("releases/tags/missing");
    } catch (error) {
      networkError = error;
    }
    expect(networkError).toBeInstanceOf(Error);
    expect((networkError as Error).message).toBe(
      "GitHub GET releases/tags/missing request failed: error_type=Error",
    );
    expect(inspect(networkError, { depth: null, showHidden: true })).not.toContain(networkMarker);

    const jsonMarker = "PRIVATE-JSON-DETAIL-67890";
    const jsonApi = createGitHubApi(
      "secret-token",
      async () =>
        new Response(`{invalid ${jsonMarker}`, {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    let jsonError: unknown;
    try {
      await jsonApi("releases/tags/missing");
    } catch (error) {
      jsonError = error;
    }
    expect(jsonError).toBeInstanceOf(Error);
    expect((jsonError as Error).message).toBe(
      "GitHub GET releases/tags/missing response failed: error_type=SyntaxError",
    );
    expect(inspect(jsonError, { depth: null, showHidden: true })).not.toContain(jsonMarker);
  });

  it("keeps 404 GET lookups as null", async () => {
    const api = createGitHubApi("token", async () => new Response("{}", { status: 404 }));
    await expect(api("releases/tags/missing")).resolves.toBeNull();
  });
});
