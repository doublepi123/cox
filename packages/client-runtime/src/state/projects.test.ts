import { describe, expect, it } from "vite-plus/test";

import {
  inferProjectTitleFromPath,
  isScratchProject,
  resolveProjectPathForDispatch,
} from "./projects.ts";

describe("isScratchProject", () => {
  it.each([null, undefined])(
    "recognises a loaded scratch project when its environment offers no available root (%s)",
    (scratchWorkspaceRoot) => {
      const project = { workspaceRoot: "/remote/scratch", isScratch: true as const };

      expect(isScratchProject(project, scratchWorkspaceRoot)).toBe(true);
    },
  );
});

describe("resolveProjectPathForDispatch", () => {
  it("resolves double-slash paths against the root of the target platform", () => {
    expect(resolveProjectPathForDispatch("//tmp/scout-first/../scout-target", null, "Linux")).toBe(
      "/tmp/scout-target",
    );
    expect(resolveProjectPathForDispatch("//server/share/../../other", null, "Win32")).toBe(
      "//server/share/other",
    );
  });
  it("collapses dot segments in a typed home path so the project is not named ..", () => {
    const path = resolveProjectPathForDispatch("~/code/app/..", null);
    expect(path).toBe("~/code");
    expect(inferProjectTitleFromPath(path)).toBe("code");
    expect(resolveProjectPathForDispatch("~/code/./app/../lib/", null)).toBe("~/code/lib");
    expect(resolveProjectPathForDispatch("~/../shared", null)).toBe("~/../shared");
  });

  it("keeps literal backslashes in relative POSIX project paths", () => {
    expect(resolveProjectPathForDispatch("./docs\\archive", "/workspace/app")).toBe(
      "/workspace/app/docs\\archive",
    );
    expect(resolveProjectPathForDispatch("./docs\\archive/../other", "/workspace/app")).toBe(
      "/workspace/app/other",
    );
  });

  it("splits relative paths on both slashes and backslashes for Windows bases", () => {
    expect(resolveProjectPathForDispatch("..\\sibling\\sub", "C:\\workspace\\app")).toBe(
      "C:\\workspace\\sibling\\sub",
    );
    expect(resolveProjectPathForDispatch("./docs/archive", "\\\\server\\share\\app")).toBe(
      "\\\\server\\share\\app\\docs\\archive",
    );
  });

  it("collapses dot segments in a typed absolute path so the project is not named ..", () => {
    const path = resolveProjectPathForDispatch("/home/me/code/app/..", null);
    expect(path).toBe("/home/me/code");
    expect(inferProjectTitleFromPath(path)).toBe("code");
    expect(resolveProjectPathForDispatch("/home/me/./code/../app/", "/workspace")).toBe(
      "/home/me/app",
    );
    expect(resolveProjectPathForDispatch("C:\\Users\\me\\app\\..", null)).toBe("C:\\Users\\me");
    expect(resolveProjectPathForDispatch("//server/share/app/..", null)).toBe("//server/share");
    expect(inferProjectTitleFromPath("//server/share")).toBe("share");
    expect(resolveProjectPathForDispatch("///home/me/../other", null)).toBe("/home/other");

    expect(resolveProjectPathForDispatch("///home/me/../other", null, "Linux")).toBe("/home/other");
  });

  it("collapses dot segments in a typed home path so the project is not named ..", () => {
    const path = resolveProjectPathForDispatch("~/code/app/..", null, "Linux");
    expect(path).toBe("~/code");
    expect(inferProjectTitleFromPath(path)).toBe("code");
    expect(resolveProjectPathForDispatch("~/code/./app/../lib/", null, "Linux")).toBe("~/code/lib");
    expect(resolveProjectPathForDispatch("~/../shared", null, "Linux")).toBe("~/../shared");
  });

  it("names a Windows share-root project after its share", () => {
    expect(inferProjectTitleFromPath("\\\\server\\share")).toBe("share");
    expect(inferProjectTitleFromPath("\\\\server\\share\\")).toBe("share");
    expect(inferProjectTitleFromPath("\\\\server/share")).toBe("share");
    expect(inferProjectTitleFromPath("C:\\")).toBe("C:\\");
  });

  it("resolves double-slash paths from the POSIX root on POSIX and from the share on Windows", () => {
    expect(resolveProjectPathForDispatch("//tmp/scout-first/../scout-target", null, "linux")).toBe(
      "/tmp/scout-target",
    );
    expect(resolveProjectPathForDispatch("//server/share/../../other", null, "windows")).toBe(
      "//server/share/other",
    );
  });
});
