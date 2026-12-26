import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { resolveFileContextMenuAbsolutePath, useFileContextMenu } from "./fileContextMenu";

const BASE_TARGET = {
  environmentId: EnvironmentId.make("environment-local"),
  filePath: "src/index.ts",
  workspaceRoot: "/workspace/project",
};

const menuState = vi.hoisted(() => ({
  config: {
    availableEditors: ["cursor", "file-manager"],
    shellRevealInFileManager: true,
    shellRevealInFileManagerKind: "xdg-open",
    environment: { platform: { os: "linux" } },
  },
  allowed: true,
  copyFile: vi.fn(async () => {}),
  desktop: false,
  open: vi.fn(async () => ({ _tag: "Success" })),
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (_atom: unknown, select: (config: typeof menuState.config) => unknown) =>
    select(menuState.config),
}));
vi.mock(import("./state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => menuState.allowed,
}));
vi.mock("./state/use-atom-command", () => ({ useAtomCommand: () => menuState.open }));
vi.mock("./components/files/useFileCopy", () => ({
  useFileCopy: () => (menuState.desktop ? menuState.copyFile : null),
}));

it("offers native copy for files but never directories", async () => {
  menuState.desktop = true;
  try {
    const menu = useFileContextMenu(BASE_TARGET.environmentId);
    const directory = { ...BASE_TARGET, isDirectory: true };
    expect(menu.buildItems(BASE_TARGET).map((item) => item.id)).toContain("copy-file");
    expect(menu.buildItems(directory).map((item) => item.id)).not.toContain("copy-file");
    await menu.activate("copy-file", directory);
    await menu.activate("copy-file", BASE_TARGET);
    expect(menuState.copyFile.mock.calls).toEqual([
      ["/workspace/project", "/workspace/project/src/index.ts"],
    ]);
  } finally {
    menuState.desktop = false;
  }
});

it.each([true, false])(
  "only offers and runs host editor commands with operate access (%s)",
  async (allowed) => {
    menuState.allowed = allowed;
    menuState.open.mockClear();
    const menu = useFileContextMenu(BASE_TARGET.environmentId);
    expect(menu.buildItems(BASE_TARGET).map((item) => item.id)).toEqual(
      allowed ? ["open", "reveal-in-folder", "open-with"] : [],
    );
    await menu.activate("open", BASE_TARGET);
    await menu.activate("editor:cursor", BASE_TARGET);
    expect(menuState.open).toHaveBeenCalledTimes(allowed ? 2 : 0);
  },
);

describe("resolveFileContextMenuAbsolutePath", () => {
  it("keeps a literal tilde folder inside the repository", () => {
    expect(
      resolveFileContextMenuAbsolutePath({
        ...BASE_TARGET,
        filePath: "~/notes.txt",
        workspaceRoot: "/home/alex/repo",
      }),
    ).toBe("/home/alex/repo/~/notes.txt");
  });

  it("strips the repository prefix when the repo root is nested in the workspace", () => {
    expect(
      resolveFileContextMenuAbsolutePath({
        ...BASE_TARGET,
        workspaceRoot: "/workspace/project/packages/app",
        repositoryRoot: "/workspace/project",
        filePath: "packages/app/src/index.ts",
      }),
    ).toBe("/workspace/project/packages/app/src/index.ts");
  });

  it("returns null for paths outside the workspace when a repository root is set", () => {
    expect(
      resolveFileContextMenuAbsolutePath({
        ...BASE_TARGET,
        workspaceRoot: "/workspace/project/packages/app",
        repositoryRoot: "/workspace/project",
        filePath: "other/src/index.ts",
      }),
    ).toBeNull();
  });

  it("rejects absolute paths without a workspace root, matching diff path resolution", () => {
    expect(
      resolveFileContextMenuAbsolutePath({
        ...BASE_TARGET,
        workspaceRoot: undefined,
        filePath: "/absolute/src/index.ts",
      }),
    ).toBeNull();
  });

  it("opens files with numeric suffixes at the literal path", async () => {
    menuState.allowed = true;
    menuState.open.mockClear();
    const menu = useFileContextMenu(BASE_TARGET.environmentId);
    expect(menu.buildItems(BASE_TARGET).map((item) => item.id)).toEqual([
      "open",
      "reveal-in-folder",
      "open-with",
    ]);
    await menu.activate("open", BASE_TARGET);
    await menu.activate("editor:cursor", { ...BASE_TARGET, filePath: "report.txt:12" });
    expect(menuState.open.mock.calls).toEqual([
      [
        {
          environmentId: BASE_TARGET.environmentId,
          input: { cwd: "/workspace/project/src/index.ts", editor: "file-manager" },
        },
      ],
      [
        {
          environmentId: BASE_TARGET.environmentId,
          input: { cwd: "/workspace/project/report.txt:12", editor: "cursor" },
        },
      ],
    ]);
  });
});
