import {
  EnvironmentId,
  ProjectId,
  type PullRequestRef,
  type PullRequestReviewGuide,
} from "@t3tools/contracts";
import type { FileDiffMetadata } from "@pierre/diffs";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

vi.mock(import("./guide/useReviewGuideWriter"), () => ({ useReviewGuideWriter: vi.fn() }));

const guideDiffFiles = vi.hoisted(() => new Map<string, FileDiffMetadata>());
vi.mock(import("./guide/useGuideDiffFiles"), () => ({
  useGuideDiffFiles: () => ({
    files: guideDiffFiles,
    loading: false,
    error: null,
    retry: () => {},
  }),
}));

import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { getRenderablePatch } from "~/lib/diffRendering";
import { render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { RightPanelSheet } from "../RightPanelSheet";
import { GuideTour } from "./guide/GuideTour";
import { useReviewGuideWriter } from "./guide/useReviewGuideWriter";
import { PullRequestGuideTab } from "./PullRequestGuideTab";

const reference: PullRequestRef = {
  projectId: ProjectId.make("project"),
  repository: "owner/repo",
  number: 1,
};

const getShortcutContext = () => ({
  terminalFocus: false,
  terminalOpen: false,
  previewFocus: false,
  previewOpen: false,
  rightPanelOpen: false,
  isWeb: true,
  isDesktop: false,
  modelPickerOpen: false,
});

const verboseFailure = [
  "Codex CLI command failed: OpenAI Codex v0.164.0",
  ...Array.from({ length: 200 }, (_, line) => `prompt line ${line}: read the change in order`),
  "ERROR: provider auth command `sh` timed out after 5000 ms",
].join("\n");

it("keeps Try again inside a short panel when a failed guide has long diagnostics", async () => {
  const write = vi.fn(async () => {});
  vi.mocked(useReviewGuideWriter).mockReturnValue({
    query: { isPending: false, error: null } as never,
    data: {
      guide: null,
      run: {
        _tag: "Failed",
        headSha: "head",
        failedAt: "2026-10-27T16:37:47.661Z",
        detail: verboseFailure,
      },
      currentHeadSha: "head",
    },
    running: false,
    canWrite: true,
    write,
  });
  const panel = document.createElement("div");
  panel.style.cssText = "position: relative; width: 480px; height: 360px; overflow: hidden";
  const tab = document.createElement("div");
  tab.style.cssText = "position: absolute; inset: 0";
  panel.append(tab);
  document.body.append(panel);
  using _panel = { [Symbol.dispose]: () => panel.remove() };

  await using screen = await render(
    <PullRequestGuideTab
      environmentId={EnvironmentId.make("environment")}
      reference={reference}
      title="Test pull request"
      workspaceRoot="/workspace"
      active
      getShortcutContext={getShortcutContext}
      canComment={false}
      rangeComments={false}
      completionScope={null}
      onAskAboutLines={null}
      onAskAboutStop={null}
      onFinishReview={null}
      onOpenFile={() => {}}
    />,
    { container: tab },
  );

  const retry = screen.getByRole("button", { name: "Try again" });
  await expect.element(retry).toBeVisible();
  const panelBox = panel.getBoundingClientRect();
  const retryBox = retry.element().getBoundingClientRect();
  expect(retryBox.top).toBeGreaterThanOrEqual(panelBox.top);
  expect(retryBox.bottom).toBeLessThanOrEqual(panelBox.bottom);

  await userEvent.click(retry);
  expect(write).toHaveBeenCalledOnce();
});

it("shows a failed guide read instead of the last running status", async () => {
  const unavailable = "Pull request operation detail failed: GitLab CLI command failed.";
  vi.mocked(useReviewGuideWriter).mockReturnValue({
    query: { isPending: false, error: unavailable } as never,
    data: {
      guide: null,
      run: { _tag: "Running", headSha: "head", startedAt: "2026-11-29T08:52:56.000Z" },
      currentHeadSha: "head",
    },
    running: true,
    canWrite: true,
    write: async () => {},
  });

  await using screen = await render(
    <PullRequestGuideTab
      environmentId={EnvironmentId.make("environment")}
      reference={reference}
      title="Test pull request"
      workspaceRoot="/workspace"
      active
      getShortcutContext={getShortcutContext}
      canComment={false}
      rangeComments={false}
      completionScope={null}
      onAskAboutLines={null}
      onAskAboutStop={null}
      onFinishReview={null}
      onOpenFile={() => {}}
    />,
  );

  await expect.element(screen.getByText(unavailable)).toBeVisible();
});

const threeStopGuide: PullRequestReviewGuide = {
  headSha: "head",
  generatedAt: "2026-11-07T00:00:00.000Z",
  modelSelection: { instanceId: "codex", model: "gpt-6.1-sol" } as never,
  stops: ["First", "Second", "Third"].map((title) => ({
    title,
    summary: `Prose for the ${title.toLowerCase()} stop.`,
    attention: null,
    excerpts: [],
    files: [],
    notes: [],
    questions: [],
  })),
};

it("leaves J and K to floating layers, side chats, and IME while stepping inside a panel sheet", async () => {
  await using _screen = await render(
    <RightPanelSheet open animationDurationMs={0} onClose={() => {}}>
      <GuideTour
        environmentId={EnvironmentId.make("environment")}
        reference={{ ...reference, number: 2 }}
        guide={threeStopGuide}
        banner={null}
        active
        getShortcutContext={getShortcutContext}
        commenting={null}
        onAsk={null}
        onFinish={null}
        onOpenFile={() => {}}
      />
      <div role="dialog">
        <button>Dialog action</button>
      </div>
      <div role="menu">
        <button role="menuitem">Menu action</button>
      </div>
      <div data-slot="select-popup">
        <button>Popup action</button>
      </div>
      <div data-side-chat-pane>
        <button>Side chat action</button>
      </div>
      <button>IME action</button>
    </RightPanelSheet>,
  );
  await expect.element(page.getByRole("dialog", { name: "Workspace panel" })).toBeVisible();
  page.getByRole("button", { name: "Next stop" }).element().focus();
  await userEvent.keyboard("j");
  await expect.element(page.getByText("Prose for the second stop.")).toBeVisible();

  for (const [name, role, keyCode] of [
    ["Dialog action", "button", 0],
    ["Menu action", "menuitem", 0],
    ["Popup action", "button", 0],
    ["Side chat action", "button", 0],
    ["IME action", "button", 229],
  ] as const) {
    const target = page.getByRole(role, { name }).element();
    target.focus();
    for (const key of ["j", "k"]) {
      const event = new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      expect(event.defaultPrevented, `${name}: ${key}`).toBe(false);
    }
  }
  page.getByRole("button", { name: "Next stop" }).element().focus();
  await userEvent.keyboard("j");
  await expect.element(page.getByText("Prose for the third stop.")).toBeVisible();
});

it("counts a one-line excerpt as one diff line", async () => {
  using _files = { [Symbol.dispose]: () => guideDiffFiles.clear() };
  for (const [path, patch] of [
    [
      "hello.txt",
      "diff --git a/hello.txt b/hello.txt\nnew file mode 100644\n--- /dev/null\n+++ b/hello.txt\n@@ -0,0 +1 @@\n+hello\n",
    ],
    [
      "bye.txt",
      "diff --git a/bye.txt b/bye.txt\ndeleted file mode 100644\n--- a/bye.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n",
    ],
  ] as const) {
    const parsed = getRenderablePatch(patch, `guide-${path}`);
    if (parsed?.kind !== "files") throw new Error("Expected a parsed patch.");
    guideDiffFiles.set(path, parsed.files[0]!);
  }
  const stop = threeStopGuide.stops[0]!;
  await using screen = await render(
    <GuideTour
      environmentId={EnvironmentId.make("environment")}
      reference={{ ...reference, number: 3 }}
      guide={{
        ...threeStopGuide,
        stops: [
          {
            ...stop,
            excerpts: [
              { path: "hello.txt", side: "new", start: 1, end: 1, caption: "" },
              { path: "bye.txt", side: "old", start: 1, end: 1, caption: "" },
            ],
          },
        ],
      }}
      banner={null}
      active
      getShortcutContext={getShortcutContext}
      commenting={null}
      onAsk={null}
      onFinish={null}
      onOpenFile={() => {}}
    />,
  );

  for (const [prefix, expected] of [
    [/^showing 1 of 1 diff/, "showing 1 of 1 diff line"],
    [/^removed code, showing 1 of 1 diff/, "removed code, showing 1 of 1 diff line"],
  ] as const) {
    const header = screen.getByText(prefix);
    await expect.element(header).toBeVisible();
    expect(header.element().textContent).toBe(expected);
  }
});

it("steps with a non-Latin K key unless a shortcut is configured on it", async () => {
  vi.mocked(useReviewGuideWriter).mockReturnValue({
    query: { isPending: false, error: null } as never,
    data: { guide: threeStopGuide, run: null, currentHeadSha: "head" },
    running: false,
    canWrite: false,
    write: async () => {},
  });
  await using screen = await render(
    <GuideTour
      environmentId={EnvironmentId.make("environment")}
      reference={{ ...reference, number: 5 }}
      guide={threeStopGuide}
      banner={null}
      active
      getShortcutContext={() => ({ ...getShortcutContext(), rightPanelOpen: true })}
      commenting={null}
      onAsk={null}
      onFinish={null}
      onOpenFile={() => {}}
    />,
  );
  await expect.element(screen.getByText("Prose for the first stop.")).toBeVisible();
  const press = (key: string, code: string) => {
    const event = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true });
    (document.activeElement ?? document.body).dispatchEvent(event);
    return event;
  };
  const russianJStep = press("о", "KeyJ");
  expect(russianJStep.defaultPrevented).toBe(true);
  await expect.element(screen.getByText("Prose for the second stop.")).toBeVisible();

  const keybindings = compileResolvedKeybindingsConfig([
    { key: "j", command: "thread.jump.1", when: "rightPanelOpen" },
  ]);
  const get = appAtomRegistry.get.bind(appAtomRegistry);
  using _keybindings = vi
    .spyOn(appAtomRegistry, "get")
    .mockImplementation(((atom: Parameters<typeof get>[0]) =>
      atom === primaryServerKeybindingsAtom ? keybindings : get(atom)) as typeof get);
  const russianJ = press("о", "KeyJ");
  expect(russianJ.defaultPrevented).toBe(false);
  await expect.element(screen.getByText("Prose for the second stop.")).toBeVisible();
});
