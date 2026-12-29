import { ChunkedMarkdown } from "./files/ChunkedMarkdown";
import { markdownPieces } from "./files/markdownPieces";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { type ReactElement } from "react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../test/render";
import "../index.css";

import { filesystemEnvironment } from "../state/filesystem";
import { getRenderedAppearance, refreshTheme } from "../hooks/useTheme";
import { applyThemePalette, installCustomTheme, removeCustomTheme } from "../themePalette";
import { parseVsCodeThemeFile } from "../vscodeThemeImport";
import { hostRightPanel, useRightPanelStore } from "../rightPanelStore";
import { setMarkdownTaskChecked } from "@t3tools/shared/markdownTaskList";
import {
  chatMarkdownClipboardPayload,
  serializeRenderedMarkdownFragment,
  serializeTableElementForChat,
  serializeTableElementToCsv,
  serializeTableElementToHtml,
} from "../markdown-clipboard";
import { HostImageUrlContext } from "./chat/hostImageUrl";
import { markdownTree } from "../markdown/wordsHast";

const deniedVideoEnvironment = EnvironmentId.make("denied-video-environment");

vi.mock(import("../state/filesystem"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useFilesystemReadAccess: (environmentId: EnvironmentId | null) =>
      environmentId === deniedVideoEnvironment
        ? { canReadFiles: false, isPending: false, error: null }
        : actual.useFilesystemReadAccess(environmentId),
  };
});

const modelMentionScans = vi.hoisted(() => ({ count: 0 }));
vi.mock(import("@t3tools/client-runtime/composer-model-mentions"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    collectComposerModelMentions: (text) => {
      modelMentionScans.count += 1;
      return actual.collectComposerModelMentions(text);
    },
  };
});

const { workspaceSearch, filesystemMetadata } = vi.hoisted(() => ({
  workspaceSearch: vi.fn(),
  filesystemMetadata: vi.fn(),
}));
const contextMenuChoice = vi.hoisted(() => ({ value: null as string | null }));
vi.mock(import("../localApi"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    readLocalApi: (() =>
      contextMenuChoice.value === null
        ? actual.readLocalApi()
        : { contextMenu: { show: async () => contextMenuChoice.value } }) as never,
  };
});
const threadWorktrees = vi.hoisted(() => new Map<ThreadId, string>());
const threadProjects = vi.hoisted(() => new Map<ThreadId, ProjectId>());
const openKnowledge = vi.hoisted(() => vi.fn());
vi.mock(import("./knowledge/knowledgeEvents"), () => ({ openKnowledge }));
vi.mock(import("./knowledge/useProjectKnowledge"), () => ({
  useKnowledgeReadPermission: (environmentId: EnvironmentId) =>
    environmentId !== "denied-knowledge",
}));
vi.mock("../state/entities", async (original) => {
  const actual = await original<typeof import("../state/entities")>();
  return {
    ...actual,
    readThreadShell: (ref: Parameters<typeof actual.readThreadShell>[0]) => {
      const projectId = threadProjects.get(ref.threadId);
      if (projectId !== undefined) return { projectId };
      const worktreePath = threadWorktrees.get(ref.threadId);
      return worktreePath === undefined ? actual.readThreadShell(ref) : { worktreePath };
    },
  };
});
const parsedSources = vi.hoisted(() => [] as string[]);
const resolvedFaviconUrls = vi.hoisted(() => new Set<string>());
vi.mock(import("@t3tools/shared/favicon"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    faviconUrlForOrigin: (...args: Parameters<typeof actual.faviconUrlForOrigin>) => {
      const resolved = actual.faviconUrlForOrigin(...args);
      if (resolved === null) return null;
      resolvedFaviconUrls.add(resolved);
      return "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    },
  };
});
vi.mock(import("../markdown/wordsHast"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    wordsHast: (source, options) => {
      parsedSources.push(source);
      return actual.wordsHast(source, options);
    },
  };
});

vi.mock(import("../state/use-atom-query-runner"), async (original) => ({
  ...(await original()),
  useAtomQueryRunner: ((family: unknown) =>
    family === filesystemEnvironment.getMetadata ? filesystemMetadata : workspaceSearch) as never,
}));

// Atoms derived from the server config run in the real registry over a missing config.
vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const noConfig = Atom.make(null);
  const modelsConfig = Atom.make({
    environment: { platform: { os: "darwin" }, capabilities: {} },
    availableEditors: [],
    settings: { providerInstances: {} },
    providers: [
      {
        instanceId: "codex",
        driver: "codex",
        displayName: "Codex",
        models: [{ slug: "gpt-6.1", name: "GPT-6.1", isCustom: false, capabilities: {} }],
      },
    ],
  });
  const hostConfig = (os: string, windowsDrivePaths: boolean) =>
    Atom.make({
      environment: { platform: { os }, capabilities: { windowsDrivePaths } },
      availableEditors: [],
      settings: { providerInstances: {} },
      providers: [],
    });
  const hostConfigs: Record<string, ReturnType<typeof hostConfig>> = {
    "host-linux": hostConfig("linux", false),
    "host-windows": hostConfig("windows", true),
  };
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: ((environmentId: string) =>
        environmentId === "models"
          ? modelsConfig
          : (hostConfigs[environmentId] ?? noConfig)) as never,
    },
  };
});
vi.mock(import("../state/session"), async (original) => {
  const { AuthStandardClientScopes } = await import("@t3tools/contracts");
  const granted = new Set<string>(AuthStandardClientScopes);
  const hasScope = (environmentId: unknown, scope: string) =>
    environmentId !== null && granted.has(scope);
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
const { renderDiagram } = vi.hoisted(() => ({
  renderDiagram: vi.fn<(source: string) => Promise<string> | undefined>(),
}));
// Control rendering latency without running Mermaid layout.
vi.mock(import("./chat/MermaidDiagram"), async (original) => {
  const { use } = await import("react");
  return {
    ...(await original()),
    MermaidDiagram: ({ source }: { source: string }) => {
      const pending = renderDiagram(source);
      return <svg role="img" aria-label={pending ? use(pending) : "Diagram"} />;
    },
  };
});

const settingsOverrides = vi.hoisted(() => ({ mathRenderingEnabled: false }));
vi.mock(import("../hooks/useSettings"), async (original) => {
  const actual = await original();
  type Settings = ReturnType<typeof actual.getClientSettings>;
  function useClientSettings<T = Settings>(select?: (settings: Settings) => T): T {
    const settings = { ...actual.getClientSettings(), ...settingsOverrides };
    return select ? select(settings) : (settings as T);
  }
  return { ...actual, useClientSettings };
});

import { AudioPreview } from "./files/AudioPreview";
import { createPortal } from "react-dom";
import ChatMarkdown from "./ChatMarkdown";

it("copies the Markdown selected in the reply's own document", async () => {
  const frame = document.body.appendChild(document.createElement("iframe"));
  using _frame = { [Symbol.dispose]: () => frame.remove() };
  const doc = frame.contentDocument!;
  await using _screen = await render(
    createPortal(<ChatMarkdown cwd={undefined} text="Selected **answer**." />, doc.body),
  );
  const paragraph = doc.querySelector("p")!;
  const range = doc.createRange();
  range.selectNodeContents(paragraph);
  doc.getSelection()!.addRange(range);
  const clipboardData = new DataTransfer();
  paragraph.dispatchEvent(
    new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }),
  );
  expect(clipboardData.getData("text/plain")).toBe("Selected **answer**.");
});

it("keeps selected text when a streamed reply completes", async () => {
  const reply = (isStreaming: boolean) => (
    <ChatMarkdown
      cwd={undefined}
      text={"First paragraph.\n\nSecond paragraph."}
      streamingId="reply"
      isStreaming={isStreaming}
    />
  );
  await using screen = await render(reply(true));
  const range = document.createRange();
  range.selectNodeContents(screen.container.querySelector("p")!);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  await screen.rerender(reply(false));
  expect(selection.toString()).toBe("First paragraph.");
});

it("keeps compact audio playback loaded across signed URL renewals", async () => {
  const original =
    "data:audio/wav;base64,UklGRiUAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQEAAACA";
  const renewed = `${original}#renewed`;
  const preview = (src: string, revision = "clip-v1") => (
    <AudioPreview compact name="clip.wav" src={src} revision={revision} />
  );
  await using screen = await render(preview(original));
  const audio = screen.container.querySelector("audio")!;
  await act(() => {
    audio.dispatchEvent(new Event("loadedmetadata"));
    audio.dispatchEvent(new Event("play"));
  });
  await screen.rerender(preview(renewed));
  expect(screen.container.querySelector("audio")).toBe(audio);
  expect(audio.getAttribute("src")).toBe(original);
  await expect.element(screen.getByRole("button", { name: "Pause clip.wav" })).toBeEnabled();
  await screen.rerender(preview(renewed, "clip-v2"));
  expect(screen.container.querySelector("audio")).not.toBe(audio);
  expect(screen.container.querySelector("audio")?.getAttribute("src")).toBe(renewed);
});

function setup() {
  parsedSources.length = 0;
  resolvedFaviconUrls.clear();
  settingsOverrides.mathRenderingEnabled = false;
  renderDiagram.mockReset();
  threadWorktrees.clear();
  threadProjects.clear();
  contextMenuChoice.value = null;
  openKnowledge.mockReset();
  workspaceSearch.mockReset().mockResolvedValue(AsyncResult.success({ entries: [] }));
  filesystemMetadata.mockReset().mockResolvedValue(AsyncResult.success({ entries: [null] }));
}

function renderText(text: string, props: Partial<Parameters<typeof ChatMarkdown>[0]> = {}) {
  return render(<ChatMarkdown cwd="/tmp/project" text={text} {...props} />);
}

it("typesets Words inline and display equations in chat", async () => {
  setup();
  settingsOverrides.mathRenderingEnabled = true;
  await using screen = await renderText("Inline $x^2$.\n\n$$\n\\frac{1}{2}\n$$");

  await expect.element(screen.getByRole("group", { name: "Inline equation" })).toBeVisible();
  await expect.element(screen.getByRole("group", { name: "Display equation" })).toBeVisible();
  await expect
    .poll(() => screen.container.querySelector('[data-markdown-math="inline"] .katex'))
    .not.toBeNull();
  await expect
    .poll(() => screen.container.querySelector('[data-markdown-math="display"] .katex-display'))
    .not.toBeNull();
});

it("explains why a host video cannot be played when file access is missing", async () => {
  setup();
  await using screen = await renderText("![Demo](/tmp/demo.mp4)", {
    threadRef: {
      environmentId: deniedVideoEnvironment,
      threadId: ThreadId.make("thread"),
    },
  });
  await vi.waitFor(() =>
    expect(screen.getByRole("alert").element().textContent).toContain(
      "This connection cannot read host files.",
    ),
  );
  await expect
    .element(screen.getByRole("button", { name: /retry video/i }))
    .not.toBeInTheDocument();
});

function buttonsLabelled(container: HTMLElement, label: string) {
  return [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.getAttribute("aria-label") === label,
  );
}

it("shows unavailable audio when a workspace embed has no thread", async () => {
  setup();
  await using screen = await renderText("![recording](clip.wav)");
  expect(screen.container.textContent).toContain("Audio unavailable");
  expect(screen.container.textContent).not.toContain("Loading audio");
  expect(screen.container.querySelector("audio")).toBeNull();
});

it("names a linked audio file by its decoded filename and plays the escaped URL", async () => {
  setup();
  // These URLs don't serve audio; a load error would swap each player for its failed chip.
  const stopLoadError = (event: Event) => event.stopPropagation();
  document.addEventListener("error", stopLoadError, true);
  onTestFinished(() => document.removeEventListener("error", stopLoadError, true));
  await using screen = await renderText(
    "![](https://example.com/My%20Song.mp3?v=1)\n\n![](https://example.com/bad%E0%A4%A.mp3)",
  );

  await vi.waitFor(() => {
    const audio = [...screen.container.querySelectorAll("audio")];
    expect(audio.map((element) => element.getAttribute("aria-label"))).toEqual([
      "My Song.mp3",
      "bad%E0%A4%A.mp3",
    ]);
    expect(audio[0]!.getAttribute("src")).toBe("https://example.com/My%20Song.mp3?v=1");
  });
});

it("loads a host image through the page's own route when there is no environment", async () => {
  setup();
  const pixel =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
  const hostImageUrl = vi.fn((_path: string) => pixel);
  await using screen = await render(
    <HostImageUrlContext value={hostImageUrl}>
      <ChatMarkdown cwd={undefined} text="![Shot](</work/my shot.png>)" />
    </HostImageUrlContext>,
  );
  await expect.element(screen.getByAltText("Shot")).toHaveAttribute("src", pixel);
  // Loaded images can be dragged out of the thread into other apps.
  await expect
    .poll(() => (screen.getByAltText("Shot").element() as HTMLImageElement).draggable)
    .toBe(true);
  expect(new Set(hostImageUrl.mock.calls.map(([path]) => path))).toEqual(
    new Set(["/work/my shot.png"]),
  );
});

it("keeps a frame for a failed standalone picture but not for an inline picture", async () => {
  setup();
  await using screen = await render(
    <HostImageUrlContext value={() => "data:image/png;base64,broken"}>
      <ChatMarkdown
        cwd={undefined}
        parseRawHtml
        text={[
          "## Preview",
          "",
          "<picture>",
          '<img src="/work/standalone.png" alt="Standalone">',
          "</picture>",
          "",
          'Inline <picture><img src="/work/inline.png" alt="Inline"></picture> caption.',
        ].join("\n")}
      />
    </HostImageUrlContext>,
  );
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Image unavailable · Standalone");
  await expect.element(screen.getByText("Image unavailable · Inline")).toBeVisible();
});

it("sizes a raw HTML image by width and height written with px units", async () => {
  setup();
  const largeImage = `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>',
  )}`;
  await using screen = await render(
    <HostImageUrlContext value={() => largeImage}>
      <ChatMarkdown
        cwd={undefined}
        parseRawHtml
        text={
          '### PR Review in progress <img src="/work/spinner.gif" alt="spinner" width="14px" height="7px" />'
        }
      />
    </HostImageUrlContext>,
  );
  const image = screen.getByAltText("spinner");
  await expect.element(image).toHaveAttribute("src", largeImage);
  const element = image.element() as HTMLImageElement;
  await element.decode();
  const { width, height } = element.getBoundingClientRect();
  expect({ width, height }).toEqual({ width: 14, height: 7 });
});

it.each([
  ["exponent dimensions", 'width="2e2px" height="5E1" viewBox="0 0 100 100"', 200, 50],
  ["a width and viewBox", 'width="48" viewBox="0 0 24 24"', 48, 48],
  ["a height and viewBox", 'height="100" viewBox="0 0 200 50"', 400, 100],
  ["a leading plus sign", 'width="+200px" height="80px"', 200, 80],
  ["a leading decimal point", 'width=".5e2px" height="80px"', 50, 80],
])("honors an SVG with %s", async (_, attributes, width, height) => {
  setup();
  const xml =
    '<svg xmlns="http://www.w3.org/2000/svg" ' +
    attributes +
    '><rect width="10" height="10"/></svg>';
  const src = "data:image/svg+xml," + encodeURIComponent(xml);
  await using screen = await render(
    <HostImageUrlContext value={() => src}>
      <ChatMarkdown cwd={undefined} text="![SVG image](/work/image.svg)" />
    </HostImageUrlContext>,
  );
  await expect.element(screen.getByAltText("SVG image")).toBeVisible();
  const image = screen.getByAltText("SVG image").element() as HTMLImageElement;
  await image.decode();
  const bounds = image.getBoundingClientRect();
  expect({ width: bounds.width, height: bounds.height }).toEqual({ width, height });
});

it("keeps an authored inline SVG data URL outside the chat image loader", async () => {
  setup();
  const xml = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="50"/>';
  const src = "data:image/svg+xml;base64," + btoa(xml) + "#demo";
  await using screen = await renderText("![SVG image](" + src + ")");
  await expect.element(screen.getByText("Image unavailable · SVG image")).toBeVisible();
  expect(screen.container.querySelector("img")).toBeNull();
});

it("fades a streaming reply's blocks in once, not again when it remounts", async () => {
  setup();
  const message = (
    <ChatMarkdown
      cwd="/tmp/project"
      text={"Finished block\n\nStill growing"}
      isStreaming
      streamingId="remounted-reply"
    />
  );
  {
    await using first = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        text={"Finished block\n\n"}
        isStreaming
        streamingId="remounted-reply"
      />,
    );
    expect(first.getByText("Finished block").element().closest("[data-streaming]")).not.toBeNull();
    await first.rerender(message);
    expect(first.getByText("Still growing").element().closest("[data-streaming]")).not.toBeNull();
  }
  await using screen = await render(message);
  await expect
    .element(screen.getByText("Still growing"))
    .toHaveStyle({ opacity: "1", transitionDuration: "0s" });
  expect(parsedSources.filter((source) => source.includes("Finished block"))).toHaveLength(1);
});

it("treats a thread link on the app's own origin as a thread, not a web page", async () => {
  setup();
  const origin = window.location.origin;
  const otherPort = new URL(origin);
  otherPort.port = String(Number(otherPort.port || 80) + 1);
  await using screen = await render(
    <ChatMarkdown
      cwd={undefined}
      text={[
        "- [Hosted](https://app.t3.codes/threads/env-1/thread-1)",
        `- [Short](${origin}/env-1/thread-1)`,
        `- [Canonical](${origin}/threads/env-1/thread-1)`,
        `- [Elsewhere](${otherPort.origin}/threads/env-1/thread-1)`,
      ].join("\n")}
    />,
  );
  await expect.element(screen.getByText("Elsewhere")).toBeVisible();
  const webLinks = [...screen.container.querySelectorAll("a[target=_blank]")].map(
    (anchor) => anchor.textContent,
  );
  expect(webLinks).toEqual(["Elsewhere"]);
});

describe("project knowledge links", () => {
  const threadRef = {
    environmentId: EnvironmentId.make("knowledge-env"),
    threadId: ThreadId.make("knowledge-thread"),
  };
  const projectId = ProjectId.make("knowledge-project");
  const entryId = "5dc8b032-054c-4370-8c82-9b359d4b0329";
  const text = `[Saved plan](cox:knowledge/${entryId})`;

  it("opens only on activation and resolves the thread's project at click time", async () => {
    setup();
    threadProjects.set(threadRef.threadId, ProjectId.make("previous-project"));
    await using screen = await renderText(text, { threadRef });
    const plan = screen.getByRole("button", { name: "Saved plan" });
    await userEvent.hover(plan);
    expect(openKnowledge).not.toHaveBeenCalled();
    expect(screen.container.querySelector("[href]")).toBeNull();
    threadProjects.set(threadRef.threadId, projectId);
    await userEvent.click(plan);
    expect(openKnowledge).toHaveBeenCalledExactlyOnceWith({
      environmentId: threadRef.environmentId,
      projectId,
      entryId,
    });
  });

  it("keeps links inert without a thread or permission to read knowledge", async () => {
    setup();
    threadProjects.set(threadRef.threadId, projectId);
    for (const props of [
      { environmentId: threadRef.environmentId },
      { threadRef: { ...threadRef, environmentId: EnvironmentId.make("denied-knowledge") } },
    ]) {
      await using screen = await renderText(text, props);
      await userEvent.click(screen.getByText("Saved plan"));
      expect(screen.container.querySelector("button, [href]")).toBeNull();
      expect(openKnowledge).not.toHaveBeenCalled();
    }
  });

  it("rejects invalid IDs, project overrides, alternate protocols and forged attributes", async () => {
    setup();
    threadProjects.set(threadRef.threadId, projectId);
    const links = [
      "cox:knowledge/not-an-id",
      `cox:knowledge/other/${entryId}`,
      `cox:knowledge/${entryId}?projectId=other`,
      `cox:knowledge/${entryId}#other`,
      `cox://knowledge/${entryId}`,
      `other:knowledge/${entryId}`,
    ];
    await using screen = await renderText(
      [
        ...links.map((href, i) => `[Invalid ${i}](${href})`),
        `<a data-knowledge-entry="${entryId}">Forged</a>`,
      ].join("\n\n"),
      { threadRef },
    );
    await expect.element(screen.getByText("Forged")).toBeVisible();
    expect(screen.container.querySelector("button, [href]")).toBeNull();
    expect(openKnowledge).not.toHaveBeenCalled();
  });
});

it("keeps a relative workflow run link in the app instead of opening a new window", async () => {
  setup();
  await using screen = await render(
    <ChatMarkdown cwd={undefined} text="[Open workflow run](/workflows?env=env-1&run=run-1)" />,
  );
  await expect.element(screen.getByText("Open workflow run")).toBeVisible();
  expect(screen.container.querySelectorAll("a[target=_blank]")).toHaveLength(0);
  await userEvent.click(screen.getByRole("link", { name: "Open workflow run" }));
  await vi.waitFor(() => {
    expect(screen.router?.state.location.pathname).toBe("/workflows");
    expect(screen.router?.state.location.search).toMatchObject({ env: "env-1", run: "run-1" });
  });
});

it("reuses the parse of a remounted message that has stable extensions", async () => {
  setup();
  const extensions = { userMessage: true };
  const message = <ChatMarkdown cwd="/tmp/project" text="Cached text" extensions={extensions} />;
  {
    await using first = await render(
      <ChatMarkdown cwd="/tmp/project" text="Cached text" extensions={extensions} isStreaming />,
    );
    await first.rerender(message);
  }
  await using screen = await render(message);
  await expect.element(screen.getByText("Cached text")).toBeVisible();
  const parses = () => parsedSources.filter((source) => source === "Cached text").length;
  expect(parses()).toBe(1);
  await screen.rerender(
    <ChatMarkdown cwd="/tmp/project" text="Cached text" extensions={{ userMessage: true }} />,
  );
  expect(parses()).toBe(2);
});

describe("Markdown fence previews", () => {
  it.each(["markdown", "md"])(
    "switches a %s fence between source and rendered Markdown",
    async (language) => {
      setup();
      const source = "# Release notes\n\nThis is **ready**.";
      const text = [`\`\`\`${language}`, source, "```"].join("\n");
      const message = (isStreaming: boolean) => (
        <ChatMarkdown
          cwd="/tmp/project"
          text={text}
          isStreaming={isStreaming}
          previewMarkdownFences
        />
      );

      await using screen = await render(message(true));
      const showPreview = screen.getByRole("button", { name: "Show rendered markdown" });
      const heading = screen.getByRole("heading", { name: "Release notes" });
      await expect.element(showPreview).not.toBeInTheDocument();

      await screen.rerender(message(false));
      await expect.element(heading).not.toBeInTheDocument();
      await showPreview.click();
      await expect.element(heading).toBeVisible();
      expect(screen.container.querySelector("strong")?.textContent).toBe("ready");

      using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
      await screen.getByRole("button", { name: "Copy code" }).click();
      expect(write).toHaveBeenCalledWith(source);

      await screen.getByRole("button", { name: "Show markdown source" }).click();
      await expect.element(heading).not.toBeInTheDocument();
      await expect.element(showPreview).toBeVisible();
    },
  );

  it("only offers previews for Markdown fences in enabled messages", async () => {
    setup();
    const text = "```md\n# Example\n```\n\n```text\n# Plain text\n```";
    await using screen = await renderText(text);
    expect(buttonsLabelled(screen.container, "Show rendered markdown")).toHaveLength(0);
    await screen.rerender(<ChatMarkdown cwd="/tmp/project" text={text} previewMarkdownFences />);
    expect(buttonsLabelled(screen.container, "Show rendered markdown")).toHaveLength(1);
  });
});

describe("ChatMarkdown raw HTML code block", () => {
  it("keeps the lines of a raw HTML code block split by <br>", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown cwd="/tmp/project" text={"<pre><code>npm install<br>npm test</code></pre>"} />,
    );

    await vi.waitFor(() =>
      expect(screen.container.querySelector(".chat-markdown-shiki")?.textContent).toBe(
        "npm install\nnpm test",
      ),
    );
    using write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    await screen.getByRole("button", { name: "Copy code" }).click();
    expect(write).toHaveBeenCalledWith("npm install\nnpm test");
  });
});

describe("ChatMarkdown favicon privacy", () => {
  it("suppresses private link images while preserving public links across updates", async () => {
    setup();
    const markdown = (url: string) => <ChatMarkdown cwd="/tmp/project" text={`[Link](${url})`} />;
    await using screen = await render(markdown("https://example.com"));
    const { container, rerender } = screen;
    const expectedExampleFaviconUrl =
      "https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&nfrp=2&url=http%3A%2F%2Fexample.com&size=32";
    expect([...resolvedFaviconUrls]).toEqual([expectedExampleFaviconUrl]);
    expect(container.querySelectorAll("img")).toHaveLength(1);
    for (const url of ["http://192.168.1.10:8080", "http://localhost:3000", "http://home.arpa"]) {
      await rerender(markdown(url));
      expect(container.querySelectorAll("img")).toHaveLength(0);
    }
    expect([...resolvedFaviconUrls]).toEqual([expectedExampleFaviconUrl]);
    await rerender(markdown("https://example.com"));
    expect(container.querySelectorAll("img")).toHaveLength(1);
    await rerender(markdown("https://github.com/pingdotgg/t3code/pull/1"));
    expect(container.querySelectorAll("img")).toHaveLength(0);
    expect(container.querySelector("a svg")).not.toBeNull();
  });
});

describe("ChatMarkdown external link labels", () => {
  it("keeps a leading emoji whole", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown cwd="/tmp/project" text="[😀 Read the documentation](https://example.com)" />,
    );
    await vi.waitFor(() => {
      const link = screen.container.querySelector("a");
      expect(link?.textContent).toContain("😀 Read");
      const walker = document.createTreeWalker(link!, NodeFilter.SHOW_TEXT);
      const textNodes: string[] = [];
      while (walker.nextNode()) textNodes.push(walker.currentNode.nodeValue ?? "");
      expect(textNodes.filter((node) => /\p{Surrogate}/u.test(node))).toEqual([]);
    });
  });
});

describe("ChatMarkdown link tooltips", () => {
  it("shows each link's address on one shared tooltip as the pointer moves between links", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        text="[First](https://example.com/a) and [Second](https://example.org/b)"
      />,
    );
    await userEvent.hover(screen.getByRole("link", { name: /First/ }));
    await expect.element(page.getByText("https://example.com/a")).toBeVisible();
    await userEvent.hover(screen.getByRole("link", { name: /Second/ }));
    await expect.element(page.getByText("https://example.org/b")).toBeVisible();
    expect(document.querySelectorAll('[data-slot="tooltip-popup"]')).toHaveLength(1);
  });
});

describe("ChatMarkdown details", () => {
  it("opens collapsed details by click, and by keyboard without losing focus", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        text={
          "<details><summary>First</summary>\n\nHidden one\n\n</details>\n\n<details><summary>Second</summary>\n\nHidden two\n\n</details>"
        }
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "First" }));
    await expect.element(screen.getByText("Hidden one")).toBeVisible();
    await userEvent.tab();
    const second = screen.getByRole("button", { name: "Second" });
    await expect.element(second).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Hidden two")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  });

  it("opens collapsed details on the first click after shifting under a resting pointer", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        text={
          "<details open><summary>First</summary>\n\nHidden one\n\n</details>\n\n<details><summary>Second</summary>\n\nHidden two\n\n</details>"
        }
      />,
    );
    const hiddenOne = screen.getByText("Hidden one");
    await expect.element(hiddenOne).toBeVisible();
    await userEvent.hover(hiddenOne);
    const { left, top, width, height } = hiddenOne.element().getBoundingClientRect();
    const x = left + width / 2;
    const y = top + height / 2;

    await userEvent.tab();
    await expect.element(screen.getByRole("button", { name: "First" })).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(hiddenOne).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "First" })).toHaveFocus();

    const second = screen.getByRole("button", { name: "Second" });
    await vi.waitFor(() => {
      expect(second.element().contains(document.elementFromPoint(x, y))).toBe(true);
    });

    await commands.pointerDown();
    await commands.pointerUp();

    await expect.element(screen.getByText("Hidden two")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  });
});

describe("ChatMarkdown streaming", () => {
  it("runs only a complete single-line shell block after a click", async () => {
    setup();
    const onRunShellCommand = vi.fn();
    const message = (text: string, isStreaming = false) => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        isStreaming={isStreaming}
        onRunShellCommand={onRunShellCommand}
      />
    );
    await using screen = await render(message("```bash\necho hello\n```", true));
    const { container, rerender } = screen;
    const runButtons = () => buttonsLabelled(container, "Run in terminal");
    expect(runButtons()).toHaveLength(0);

    await rerender(message("```bash\necho hello\n```"));
    await act(async () => runButtons()[0]!.click());
    expect(onRunShellCommand).toHaveBeenCalledExactlyOnceWith("echo hello");

    for (const text of [
      "~~~bash\necho tilde\n~~~",
      "> ```bash\n> echo quote\n> ```",
      "````bash\necho four\n````",
      "- Command\n\n  ```bash\n  echo list\n  ```",
      "```bash\r\necho crlf\r\n```\r",
    ]) {
      await rerender(message(text));
      expect(runButtons()).toHaveLength(1);
    }

    for (const text of [
      "```bash\necho one\necho two\n```",
      "```typescript\necho hello\n```",
      "```bash\n\n```",
      "```bash\necho hello\n\n```",
      "```bash\necho hello\\\n```",
      "```bash\necho safe \u202e#\n```",
      "```bash\necho incomplete",
      "~~~bash\necho incomplete",
      "````bash\necho incomplete\n```",
      '<pre><code class="language-bash">echo html</code></pre>',
    ]) {
      await rerender(message(text));
      expect(runButtons()).toHaveLength(0);
    }
  });

  it("toggles a task whose checkbox starts on the next line", async () => {
    setup();
    const text = "-\n  [ ] Same\n\n```txt\nx\n```\n\n- [ ] Same";
    let edited: string | undefined;
    await using screen = await render(
      <ChatMarkdown
        cwd="/workspace/repo"
        text={text}
        onTaskListChange={({ markerOffset, checked }) => {
          edited = setMarkdownTaskChecked(text, markerOffset, checked);
        }}
      />,
    );
    const checkboxes =
      screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes).toHaveLength(2);
    await act(async () => checkboxes[0]!.click());
    expect(edited).toBe(text.replace("[ ] Same", "[x] Same"));
  });

  it("edits the current task text and marker after reusing a renderer", async () => {
    setup();
    let editedText: string | undefined;
    let rerender: (next: ReactElement) => Promise<void> = async () => {};
    const message = (text: string): ReactElement => (
      <ChatMarkdown
        cwd="/tmp/project"
        text={text}
        onTaskListChange={({ markerOffset, checked }) => {
          editedText = setMarkdownTaskChecked(text, markerOffset, checked);
          void rerender(message(editedText));
        }}
      />
    );
    await using rendered = await render(message("- [ ] First\n- [ ] Second"));
    rerender = rendered.rerender;
    const { container } = rendered;
    const checkboxes = () => container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    const original = checkboxes()[1]!;
    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]).toBe(original);

    await act(async () => original.click());
    expect(editedText).toBe("- [ ] A longer first task\n- [x] Second");
    await vi.waitFor(() => expect(checkboxes()[1]!.checked).toBe(true));
    await rerender(message("- [ ] A longer first task\n- [ ] Second"));
    expect(checkboxes()[1]).toBe(original);
    expect(checkboxes()[1]!.checked).toBe(false);
  });

  it("copies an image's literal character references as text", async () => {
    setup();
    await using screen = await renderText(
      'See ![Q&amp;amp;A](missing.png "Use &amp;copy; here") now.',
    );
    const paragraph = screen.container.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const text = chatMarkdownClipboardPayload(selection)?.text;
    expect(text).toBe('See ![Q&#38;amp;A](missing.png "Use \\&copy; here") now.');
    // Pasted back, the image reads as it did.
    await using pasted = await renderText(text!);
    expect(pasted.container.querySelector("p")!.textContent).toBe(paragraph.textContent);
  });

  const PIXEL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

  function copiedMarkdown(container: HTMLElement): string | undefined {
    const paragraph = container.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    return chatMarkdownClipboardPayload(selection)?.text;
  }

  const imageSourceCases: ReadonlyArray<{
    readonly label: string;
    readonly markdown: string;
    readonly copy: string;
    readonly pastedCopy?: string;
    readonly target?: string;
    readonly theme?: "dark";
  }> = [
    {
      label: "a literal character reference in a file name",
      markdown: "See ![Shot](Q&amp;amp;A.png) now.",
      copy: "![Shot](Q&amp;amp;A.png)",
      target: "/tmp/project/Q&amp;A.png",
    },
    {
      label: "an ordinary query ampersand in a URL",
      markdown: "See ![Shot](https://example.com/a.png?a=1&b=2) now.",
      copy: "![Shot](https://example.com/a.png?a=1&b=2)",
    },
    {
      label: "a drive path with a space and parentheses",
      markdown: String.raw`See ![Shot](<C:\My (Shots)\a.png>) now.`,
      copy: String.raw`![Shot](<C:\My%20(Shots)\a.png>)`,
      target: "C:/My (Shots)/a.png",
    },
    {
      label: "a non-drive backslash in a theme image",
      markdown: String.raw`See <picture><source media="(prefers-color-scheme: ${getRenderedAppearance()})" srcset="dir\.t3\shot.png"><img src="fallback.png" alt="Shot"></picture> now.`,
      copy: String.raw`![Shot](dir\\.t3\\shot.png)`,
      pastedCopy: "![Shot](dir%5C.t3%5Cshot.png)",
      target: String.raw`/tmp/project/dir\.t3\shot.png`,
    },
  ];

  it.each(imageSourceCases)(
    "copies $label so the pasted image keeps its source",
    async ({ markdown, copy, pastedCopy = copy, target }) => {
      setup();
      const hostImageUrl = vi.fn((_path: string) => PIXEL);
      const renderImageMessage = (text: string) =>
        render(
          <HostImageUrlContext value={hostImageUrl}>
            <ChatMarkdown cwd="/tmp/project" text={text} />
          </HostImageUrlContext>,
        );
      const copyAttribute = (container: HTMLElement) =>
        container.querySelector("[data-markdown-copy]")?.getAttribute("data-markdown-copy");

      await using screen = await renderImageMessage(markdown);
      expect(copyAttribute(screen.container)).toBe(copy);
      expect(copiedMarkdown(screen.container)).toBe(`See ${copy} now.`);

      // Pasted back, the image still points at the same file.
      await using pasted = await renderImageMessage(`See ${copy} now.`);
      expect(copyAttribute(pasted.container)).toBe(pastedCopy);
      expect(copiedMarkdown(pasted.container)).toBe(`See ${pastedCopy} now.`);
      expect(new Set(hostImageUrl.mock.calls.map(([path]) => path))).toEqual(
        target === undefined ? new Set() : new Set([target]),
      );
    },
  );

  it.each([
    "See ![a\\*b\\*c](missing.png) now.",
    "See ![the \\`config\\` file](missing.png) now.",
    "See ![x \\~\\~old\\~\\~ y](missing.png) now.",
    "See ![\\_draft\\_ shot](missing.png) now.",
    String.raw`See ![C:\Users\alice\shot_1.png](missing.png) now.`,
    "See ![\\<https://example.com\\> and \\<dev@example.com\\>](missing.png) now.",
    'See <img src="missing.png" alt="&amp;#10; one&#10;&#10;# two"> now.',
    'See <img src="missing.png" alt="Shot" title="one&#13;&#10;&#13;&#10;two"> now.',
    'See ![Shot](<> "my caption") now.',
    "See ![costs \\$a\\$ or \\$b\\$](missing.png) now.",
  ])("copies an image's literal Markdown as text: %s", async (source) => {
    setup();
    settingsOverrides.mathRenderingEnabled = true;
    await using screen = await renderText(source);
    const paragraph = screen.container.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const text = chatMarkdownClipboardPayload(selection)?.text;
    // Pasted back, the image reads as it did.
    await using pasted = await renderText(text!);
    expect(pasted.container.querySelector("p")!.textContent).toBe(paragraph.textContent);
  });

  it.each([
    ["read-only", undefined],
    ["editable", () => {}],
  ])(
    "unchecks the remaining %s task when the checked row above it is removed",
    async (_, onTaskListChange) => {
      setup();
      const message = (text: string) => (
        <ChatMarkdown cwd="/tmp/project" text={text} onTaskListChange={onTaskListChange} />
      );
      await using screen = await render(message("- [x] Completed item\n- [ ] Pending item"));
      await screen.rerender(message("- [ ] Pending item"));
      const checkboxes =
        screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
      expect(checkboxes).toHaveLength(1);
      expect(checkboxes[0]!.checked).toBe(false);
    },
  );
});

describe("ChatMarkdown workspace file opens", () => {
  const threadRef = {
    environmentId: EnvironmentId.make("workspace"),
    threadId: ThreadId.make("thread"),
  };

  it("keeps a pipe in an inline file path inside a Markdown table", async () => {
    setup();
    const input = ["| File | Status |", "| --- | --- |", "| \x60./a\\|b.ts\x60 | Ready |"].join(
      "\n",
    );
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});
    await using screen = await renderText(input, { threadRef });
    const cells = screen.container.querySelectorAll("tbody td");
    expect(cells).toHaveLength(2);
    const link = cells[0]?.querySelector("a");
    expect(link?.textContent).toContain("a|b.ts");
    expect(cells[1]).toHaveTextContent("Ready");
    await act(async () => link?.click());
    await vi.waitFor(() =>
      expect(openFile).toHaveBeenCalledExactlyOnceWith(threadRef, "a|b.ts", undefined),
    );
  });

  it("shows directory hints for same-name links ending in a literal space", async () => {
    setup();
    await using screen = await renderText(
      "[first](</tmp/one/a.ts >) and [second](</tmp/two/a.ts >)",
      { threadRef },
    );
    await expect.element(screen.getByText(/a\.ts\s+· tmp\/one/)).toBeVisible();
    await expect.element(screen.getByText(/a\.ts\s+· tmp\/two/)).toBeVisible();
  });

  it("opens a side chat's own file under the side chat's folder in the parent's panel", async () => {
    setup();
    const parentThread = { ...threadRef, threadId: ThreadId.make("parent-thread") };
    const sideThread = { ...threadRef, threadId: ThreadId.make("side-thread") };
    threadWorktrees.set(parentThread.threadId, "/scratch/side");
    threadWorktrees.set(sideThread.threadId, "/scratch/side");
    using _hosted = { [Symbol.dispose]: hostRightPanel(sideThread, parentThread) };
    await using screen = await renderText(
      "[example](/scratch/side/example.txt:10)\n\n![shot](shot.png)",
      {
        cwd: "/scratch/side",
        threadRef: sideThread,
      },
    );
    // Move the parent after mounting so memoized media rows must resolve the host root on click.
    threadWorktrees.set(parentThread.threadId, "/repo-parent");
    using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile");
    await act(async () => screen.container.querySelector("a")!.click());

    await vi.waitFor(() => expect(openFile).toHaveBeenCalledOnce());
    expect(openFile.mock.lastCall?.slice(1)).toEqual(["/scratch/side/example.txt", 10]);

    contextMenuChoice.value = "open-file";
    await act(async () =>
      screen.container
        .querySelector('[data-markdown-copy="![shot](shot.png)"]')!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );

    await vi.waitFor(() => expect(openFile).toHaveBeenCalledTimes(2));
    expect(openFile.mock.lastCall?.slice(1)).toEqual(["/scratch/side/shot.png"]);
  });

  it("opens a path from Markdown rendered in another checkout under that checkout", async () => {
    setup();
    const scratchThread = { ...threadRef, threadId: ThreadId.make("scratch-thread") };
    threadWorktrees.set(scratchThread.threadId, "/scratch/thread");
    filesystemMetadata.mockResolvedValue(AsyncResult.success({ entries: [{ kind: "file" }] }));
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});
    await using screen = await renderText("[State](packages/state/filesystem.ts)", {
      cwd: "/repo-a",
      threadRef: scratchThread,
    });
    // A text label is the link itself, with no file chip after it.
    expect([...screen.container.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
      "State",
    ]);
    await act(async () => screen.container.querySelector("a")!.click());
    await vi.waitFor(() =>
      expect(openFile).toHaveBeenCalledExactlyOnceWith(
        scratchThread,
        "/repo-a/packages/state/filesystem.ts",
        undefined,
      ),
    );
  });

  it("keeps a newer absolute file open when an earlier repo-relative lookup finishes", async () => {
    setup();
    const result = AsyncResult.success({
      entries: [{ path: "notes/a.md", kind: "file" }],
      truncated: false,
    });
    let resolvePending!: (value: typeof result) => void;
    const pending = new Promise<typeof result>((resolve) => {
      resolvePending = resolve;
    });
    workspaceSearch.mockReturnValueOnce(pending);
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});
    await using screen = await renderText(
      "[Notes](physics/notes/a.md) and [Other](/elsewhere/b.md:9)",
      {
        cwd: "/school/physics",
        threadRef,
      },
    );
    const { container } = screen;
    const [notes, other] = container.querySelectorAll("a");
    await act(async () => notes!.click());
    expect(workspaceSearch).toHaveBeenCalledOnce();
    expect(openFile).not.toHaveBeenCalled();

    await act(async () => other!.click());
    await act(async () => resolvePending(result));

    expect(openFile).toHaveBeenCalledExactlyOnceWith(threadRef, "/elsewhere/b.md", 9);
    expect(workspaceSearch).toHaveBeenCalledOnce();
  });

  // regression: a reply cites a file its delegate wrote with a leading `./`
  it("opens a ./ path from the agent's folders without searching for it", async () => {
    setup();
    filesystemMetadata.mockImplementation(async ({ input }: { input: { paths: string[] } }) =>
      AsyncResult.success({
        entries: input.paths.map((path) => (path.startsWith("/child/") ? { kind: "file" } : null)),
      }),
    );
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});
    await using screen = await renderText("`./src/newFile.ts:12` and `././src/newFile.ts`", {
      cwd: "/repo",
      threadRef,
      agentDirectories: () => ({ worked: [() => ["/child"]] }),
    });
    const opened = [];
    for (const link of screen.container.querySelectorAll("a")) {
      await act(async () => link.click());
      await vi.waitFor(() => expect(openFile).toHaveBeenCalledTimes(opened.length + 1));
      opened.push(openFile.mock.lastCall?.slice(1));
    }

    expect(opened).toEqual([
      ["/child/src/newFile.ts", 12],
      ["/child/src/newFile.ts", undefined],
    ]);
    expect(workspaceSearch).not.toHaveBeenCalled();
  });
  // regression: #63956 a Windows host finds a file under any case, in a folder `git -C` named too
  it("opens the workspace's file under another case before one where git -C ran", async () => {
    setup();
    filesystemMetadata.mockImplementation(async ({ input }: { input: { paths: string[] } }) =>
      AsyncResult.success({
        entries: input.paths.map((path) =>
          path.startsWith("C:\\other") ? { kind: "file" } : null,
        ),
      }),
    );
    workspaceSearch.mockResolvedValue(
      AsyncResult.success({ entries: [{ path: "packages/app/SRC/utils.ts", kind: "file" }] }),
    );
    using openFile = vi.spyOn(useRightPanelStore.getState(), "openFile");
    await using screen = await renderText("`src/utils.ts`", {
      cwd: "C:\\chat",
      threadRef,
      agentDirectories: () => ({ worked: [], git: () => ["C:\\other"] }),
    });
    await act(async () => screen.container.querySelector("a")!.click());

    await vi.waitFor(() => expect(openFile).toHaveBeenCalledOnce());
    expect(openFile.mock.lastCall?.slice(1)).toEqual(["packages/app/SRC/utils.ts", undefined]);
  });
});

describe("ChatMarkdown skill chips", () => {
  it("shows the skill's details and opens its instructions", async () => {
    setup();
    const threadRef = {
      environmentId: EnvironmentId.make("workspace"),
      threadId: ThreadId.make("thread"),
    };
    await using screen = await renderText("Run $review now", {
      threadRef,
      skills: [
        {
          name: "review",
          displayName: "Review",
          description: "Reviews the current branch.",
          path: "/skills/review/SKILL.md",
        },
      ],
    });
    using openFile = vi
      .spyOn(useRightPanelStore.getState(), "openFile")
      .mockImplementation(() => {});

    await userEvent.click(screen.getByRole("button", { name: "Skill Review. Show details" }));
    await expect.element(page.getByText("Reviews the current branch.")).toBeVisible();
    await userEvent.click(page.getByRole("button", { name: "View instructions" }));

    expect(openFile).toHaveBeenCalledExactlyOnceWith(threadRef, "/skills/review/SKILL.md");
  });
});

describe("ChatMarkdown markdown fences", () => {
  it("updates the visible code tokens when applying an imported VS Code theme", async () => {
    setup();
    const appearance = getRenderedAppearance();
    const theme = installCustomTheme(
      parseVsCodeThemeFile({
        name: "Fence preview test",
        type: appearance,
        colors: {
          "editor.background": appearance === "light" ? "#ffffff" : "#101010",
          "editor.foreground": appearance === "light" ? "#222222" : "#eeeeee",
        },
        tokenColors: [{ scope: "keyword.control", settings: { foreground: "#fa12de" } }],
      }),
    );
    using _theme = {
      [Symbol.dispose]() {
        removeCustomTheme(theme.id);
        refreshTheme();
      },
    };
    await using screen = await renderText("```typescript\nif (true) run();\n```");
    const keywordColor = () => {
      const keyword = [
        ...screen.container.querySelectorAll(".chat-markdown-shiki .line span"),
      ].find((span) => span.textContent?.trim() === "if");
      return keyword ? getComputedStyle(keyword).color : null;
    };
    await expect.poll(keywordColor).not.toBeNull();
    await act(() => applyThemePalette(theme.id, appearance));
    await expect.poll(keywordColor).toBe("rgb(250, 18, 222)");
  });

  it("reads Arabic and Hebrew lines right to left while text fences stay left to right", async () => {
    setup();
    await using screen = await renderText(
      "```md\nمرحبا بالعالم.\nHello world.\n```\n\n```text\n| a | b |\n```",
    );
    const style = (language: string) => {
      const pre = screen.container.querySelector<HTMLElement>(
        `.chat-markdown-codeblock[data-language="${language}"] pre`,
      );
      if (!pre) throw new Error(`Missing ${language} fence`);
      const computed = getComputedStyle(pre);
      return { bidi: computed.unicodeBidi, ligatures: computed.fontVariantLigatures };
    };
    await expect
      .poll(() => style("md"))
      .toEqual({
        bidi: "plaintext",
        ligatures: "none",
      });
    expect(style("text").bidi).not.toBe("plaintext");
  });
});

describe("ChatMarkdown headings", () => {
  it("keeps user-content in authored fragments distinct from the sanitizer prefix", async () => {
    setup();
    await using screen = await renderText(
      "[Open deployment](#deployment)\n\n" +
        "[Open user content deployment](#user-content-deployment)\n\n" +
        "## Deployment\n\n## User Content Deployment",
    );
    const [deployment, userContentDeployment] = screen.container.querySelectorAll("h2");
    using scrollDeployment = vi.spyOn(deployment!, "scrollIntoView");
    using scrollUserContentDeployment = vi.spyOn(userContentDeployment!, "scrollIntoView");

    await userEvent.click(screen.getByRole("link", { name: "Open deployment" }));
    await userEvent.click(screen.getByRole("link", { name: "Open user content deployment" }));

    expect(scrollDeployment).toHaveBeenCalledExactlyOnceWith({ block: "start" });
    expect(scrollUserContentDeployment).toHaveBeenCalledExactlyOnceWith({ block: "start" });
  });

  it("never gives two headings the same id, even when a suffix matches another heading", async () => {
    setup();
    await using screen = await renderText(
      '## Setup\n\n## Setup\n\n## Setup-1\n\n<h2 id="install-1">Pinned</h2>\n\n## Install\n\n## Install',
      { parseRawHtml: true },
    );
    const { container } = screen;
    expect([...container.querySelectorAll("h2")].map((heading) => heading.id)).toEqual([
      "user-content-setup",
      "user-content-setup-1",
      "user-content-setup-1-1",
      "user-content-install-1",
      "user-content-install",
      "user-content-install-2",
    ]);
  });
});

describe("ChatMarkdown model mentions", () => {
  it("renders a model mention in a table cell as a chip, as in a paragraph", async () => {
    setup();
    await using screen = await renderText(
      "Use model:codex/gpt-6.1 here.\n\n| Delegate | Score |\n| --- | --- |\n| model:codex/gpt-6.1 | 9.5/10 |",
      { environmentId: EnvironmentId.make("models") },
    );

    const paragraph = screen.container.querySelector("p")!;
    const cell = screen.container.querySelector("td")!;
    expect(buttonsLabelled(paragraph, "Model GPT-6.1. Show details")).toHaveLength(1);
    expect(buttonsLabelled(cell, "Model GPT-6.1. Show details")).toHaveLength(1);
    expect(cell.textContent).not.toContain("model:codex/gpt-6.1");
  });

  it("renders a model in curly quotes or before ’s as a chip and keeps the punctuation", async () => {
    setup();
    await using screen = await renderText(
      "Ask “model:codex/gpt-6.1” for model:codex/gpt-6.1’s view.",
      {
        environmentId: EnvironmentId.make("models"),
      },
    );

    const paragraph = screen.container.querySelector("p")!;
    await vi.waitFor(() =>
      expect(buttonsLabelled(paragraph, "Model GPT-6.1. Show details")).toHaveLength(2),
    );
    expect(paragraph.textContent).toMatch(/^Ask “.*” for .*’s view\.$/);
    expect(paragraph.textContent).not.toContain("model:");
  });

  it("reclassifies chips only when the skills change, not on every renderer update", async () => {
    setup();
    const text = "Plain words.\n\n- Use $design here.\n  - Nested item.";
    const noSkills: ReadonlyArray<{ name: string; displayName: string }> = [];
    const message = (skills = noSkills) => (
      <ChatMarkdown cwd="/tmp/project" text={text} skills={skills} onRunShellCommand={() => {}} />
    );
    await using screen = await render(message());
    const item = () => screen.container.querySelector("li")!;
    expect(item().textContent).toContain("$design");

    modelMentionScans.count = 0;
    await screen.rerender(message());
    expect(modelMentionScans.count).toBe(0);

    const skills = [{ name: "design", displayName: "Design" }];
    await screen.rerender(message(skills));
    expect(item().textContent).not.toContain("$design");
    expect(item().textContent).toContain("Design");
    await screen.rerender(message());
    expect(item().textContent).toContain("$design");
  });
});

describe("ChatMarkdown inline code selection", () => {
  it("selects the whole inline code span on double-click, but only a word in fenced code", async () => {
    setup();
    await using screen = await renderText(
      "Run `migration-gate --dry-run` first.\n\n```txt\nfenced-block word\n```",
    );
    await userEvent.dblClick(screen.getByText("migration-gate --dry-run"));
    expect(window.getSelection()?.toString()).toBe("migration-gate --dry-run");

    window.getSelection()?.removeAllRanges();
    const fenced = screen.container.querySelector("pre code")!;
    await userEvent.dblClick(fenced, { position: { x: 4, y: 4 } });
    expect(window.getSelection()?.toString()).toBe("fenced");
  });

  it("selects the whole line on triple-click beside a favicon link or a file chip", async () => {
    setup();
    await using screen = await renderText(
      "Before [docs](https://example.com/docs) after words\n\nBefore [App.tsx](/tmp/project/src/App.tsx) after words",
    );
    const tripleClickWord = async (paragraph: HTMLElement, word: string) => {
      const text = [...paragraph.childNodes].find((node) => node.textContent?.includes(word))!;
      const range = document.createRange();
      range.setStart(text, text.textContent!.indexOf(word));
      range.setEnd(text, text.textContent!.indexOf(word) + word.length);
      const wordBox = range.getBoundingClientRect();
      const paragraphBox = paragraph.getBoundingClientRect();
      window.getSelection()?.removeAllRanges();
      await userEvent.tripleClick(paragraph, {
        position: {
          x: wordBox.left - paragraphBox.left + wordBox.width / 2,
          y: wordBox.top - paragraphBox.top + wordBox.height / 2,
        },
      });
      return window.getSelection()?.toString().trim();
    };

    const paragraphs = screen.container.querySelectorAll("p");
    expect(paragraphs).toHaveLength(2);
    const selections = [];
    const lines = [];
    for (const paragraph of paragraphs) {
      lines.push(paragraph.textContent?.trim(), paragraph.textContent?.trim());
      selections.push(
        await tripleClickWord(paragraph, "Before"),
        await tripleClickWord(paragraph, "after"),
      );
    }
    expect(selections).toEqual(lines);
  });

  it("selects the whole line on triple-click beside a desktop-draggable inline-code file chip", async () => {
    setup();
    filesystemMetadata.mockResolvedValue(AsyncResult.success({ entries: [{ kind: "file" }] }));
    await using screen = await renderText(
      "The template (`config/app.yaml.example`) and two docs still say 5 fps.",
      {
        threadRef: {
          environmentId: EnvironmentId.make("workspace"),
          threadId: ThreadId.make("thread"),
        },
      },
    );
    const chip = screen.container.querySelector<HTMLAnchorElement>("a.chat-markdown-file-link")!;
    expect(chip.draggable).toBe(true);
    chip.draggable = true;
    const paragraph = screen.container.querySelector("p")!;
    const text = [...paragraph.childNodes].find((node) =>
      node.textContent?.includes("and two docs"),
    )!;
    const range = document.createRange();
    range.setStart(text, text.textContent!.indexOf("and"));
    range.setEnd(text, text.textContent!.indexOf("and") + 3);
    const wordBox = range.getBoundingClientRect();
    const paragraphBox = paragraph.getBoundingClientRect();
    await userEvent.tripleClick(paragraph, {
      position: {
        x: wordBox.left - paragraphBox.left + wordBox.width / 2,
        y: wordBox.top - paragraphBox.top + wordBox.height / 2,
      },
    });
    expect(window.getSelection()?.toString().trim()).toBe(paragraph.textContent?.trim());
  });
});

describe("ChatMarkdown Windows file links", () => {
  const environmentId = EnvironmentId.make("env-windows");
  const renderWindows = (text: string, parseRawHtml: boolean) =>
    renderText(text, {
      cwd: "C:/Users/shawn/project",
      environmentId,
      lineBreaks: !parseRawHtml,
      parseRawHtml,
    });
  const fileHrefs = (container: HTMLElement) =>
    [...container.querySelectorAll(".chat-markdown-file-link")].map((chip) =>
      chip.getAttribute("href"),
    );

  it("still rejects unsafe schemes", async () => {
    setup();
    for (const parseRawHtml of [true, false]) {
      await using screen = await renderWindows(
        "[unsafe](javascript:alert(1)) and [unknown](d:alert(1))",
        parseRawHtml,
      );
      const { container } = screen;
      expect(container.innerHTML).not.toContain("javascript:");
      expect(container.innerHTML).not.toContain("d:alert");
      expect(fileHrefs(container)).toEqual([]);
    }
  });
});

it("disables synthetic checkbox offsets in the shared file-preview renderer", async () => {
  setup();
  const onTaskListChange = vi.fn();
  const text =
    "This PR updates local tool config\n\n- [ ] Earlier\n-       Prose\n\n        - [ ] Nested\n";
  await using screen = await renderText(text, { onTaskListChange });
  const boxes = screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect(boxes).toHaveLength(2);
  expect(boxes[0]!.disabled).toBe(false);
  expect(boxes[1]!.disabled).toBe(true);
  await act(async () => boxes[1]!.click());
  expect(onTaskListChange).not.toHaveBeenCalled();
  expect(screen.container.textContent).toContain("Prose");
  expect(screen.container.textContent).toContain("Nested");
});

it.each([false, true])(
  "keeps raw HTML checkboxes inert alongside real tasks parseRawHtml=%s",
  async (parseRawHtml) => {
    setup();
    const text =
      '- [ ] Real <input type="checkbox">\n\n<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox">Fake</li></ul>';
    const onTaskListChange = vi.fn();
    await using screen = await renderText(text, { onTaskListChange, parseRawHtml });
    const boxes = screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(boxes).toHaveLength(parseRawHtml ? 3 : 1);
    expect(boxes[0]!.disabled).toBe(false);
    for (const box of [...boxes].slice(1)) {
      expect(box.disabled).toBe(true);
      await act(async () => box.click());
    }
    expect(onTaskListChange).not.toHaveBeenCalled();
    await act(async () => boxes[0]!.click());
    expect(onTaskListChange).toHaveBeenCalledExactlyOnceWith({ markerOffset: 2, checked: true });
  },
);

it.each([
  ["عنوان التفاصيل", "محتوى الفقرة"],
  ["כותרת פרטים", "תוכן הפסקה"],
])("uses right-to-left direction in the disclosure %s", async (summary, content) => {
  setup();
  await using screen = await render(
    <ChatMarkdown
      cwd={undefined}
      text={"<details>\n<summary>" + summary + "</summary>\n\n" + content + "\n\n</details>"}
    />,
  );
  const trigger = screen.getByRole("button", { name: summary });
  const button = trigger.element();
  expect(getComputedStyle(button).direction).toBe("rtl");
  expect(getComputedStyle(button).textAlign).toBe("start");
  await trigger.click();
  const body = screen.getByText(content, { exact: true });
  await expect.element(body).toBeVisible();
  expect(getComputedStyle(body.element()).direction).toBe("rtl");
});

describe("ChatMarkdown alert copy", () => {
  it("copies a fully or partly selected callout as alert Markdown", async () => {
    await using screen = await renderText("> [!WARNING]\n> Back up first.");
    const [label, body] = screen.container.querySelectorAll('[role="note"] > p');
    const select = (startNode: Node, endNode: Node, endOffset: number) => {
      const range = document.createRange();
      range.setStart(startNode, 0);
      range.setEnd(endNode, endOffset);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return chatMarkdownClipboardPayload(selection)?.text;
    };
    const labelText = label!.lastChild!;
    const bodyText = body!.firstChild!;

    expect(select(labelText, bodyText, bodyText.textContent!.length)).toBe(
      "> [!WARNING]\n> Back up first.",
    );
    expect(select(labelText, bodyText, "Back up".length)).toBe("> [!WARNING]\n> Back up");
  });
});

it("preserves typed list values and the first copied item number", async () => {
  await using screen = await render(
    <ChatMarkdown
      cwd={undefined}
      text={"3. First\n5. Second\n6. Third\n\nAfter"}
      extensions={{ userMessage: true, leadingWhitespace: true }}
    />,
  );
  const list = screen.container.querySelector("ol")!;
  const items = list.querySelectorAll("li");
  expect(items[1]!.getAttribute("value")).toBe("5");
  const range = document.createRange();
  range.setStart(items[1]!.firstChild!, 0);
  const end = screen.container.querySelector("p:last-child")!;
  range.setEnd(end, end.childNodes.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  try {
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("5. Second\n6. Third\n\nAfter");
  } finally {
    selection.removeAllRanges();
  }
});

it.each([
  {
    label: "the full table",
    from: "Name",
    to: "20",
    text: "| Name | Role | Score |\n| :--- | :---: | ---: |\n| Alice | Engineer | 10 |\n| Bob | Designer | 20 |",
    cells: 9,
  },
  {
    label: "cells in one row",
    from: "Alice",
    to: "Engineer",
    text: "| Alice | Engineer |\n| :--- | :---: |",
    cells: 2,
  },
  {
    label: "a row whose selection stops at the start of the next row",
    from: "Name",
    to: "Alice",
    skipTo: true,
    text: "| Name | Role | Score |\n| :--- | :---: | ---: |",
    cells: 3,
  },
  {
    label: "one cell whose selection stops at the start of the next cell, as plain text",
    from: "Alice",
    to: "Engineer",
    skipTo: true,
    text: "Alice",
    cells: 0,
  },
  {
    label: "an empty cell the selection ends in",
    source: "| Item | Note |\n| --- | --- |\n| Alpha |  |",
    from: "Item",
    to: "",
    text: "| Item | Note |\n| --- | --- |\n| Alpha |  |",
    cells: 4,
  },
])(
  "copies $label from a rendered table",
  async ({
    source = "| Name | Role | Score |\n| :--- | :---: | ---: |\n| Alice | Engineer | 10 |\n| Bob | Designer | 20 |",
    from,
    to,
    skipTo,
    text,
    cells,
  }) => {
    setup();
    await using screen = await renderText(source);
    const cellNode = (shown: string) => {
      const cell = [...screen.container.querySelectorAll("th, td")].find(
        (cell) => cell.textContent === shown,
      )!;
      return cell.firstChild ?? cell;
    };
    const end = cellNode(to);
    const range = document.createRange();
    range.setStart(cellNode(from), 0);
    range.setEnd(end, skipTo ? 0 : end.textContent!.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    const payload = chatMarkdownClipboardPayload(selection);
    expect(payload?.text).toBe(text);
    const pasted = new DOMParser().parseFromString(payload!.html, "text/html");
    expect(serializeRenderedMarkdownFragment(pasted.body)).toBe(text);
    expect(pasted.querySelectorAll("table th, table td")).toHaveLength(cells);
  },
);
it("stays open while the pointer selects the path, then closes when it leaves", async () => {
  setup();
  await using screen = await renderText("[notes](/tmp/project/docs/notes.md)");
  await userEvent.hover(screen.container.querySelector(".chat-markdown-file-link")!);
  const path = page.getByText("/tmp/project/docs/notes.md");
  await expect.element(path).toBeVisible();

  // Forced so the pointer lands on the popup even when it ignores pointer events.
  await userEvent.tripleClick(path, { force: true });
  expect(window.getSelection()?.toString().trim()).toBe("/tmp/project/docs/notes.md");
  await expect.element(path).toBeVisible();

  await commands.resetPointer();
  await expect.element(path).not.toBeInTheDocument();
});

describe("ChatMarkdown link tooltips", () => {
  it("shows each link's address on one shared tooltip as the pointer moves between links", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        text="[First](https://example.com/a) and [Second](https://example.org/b)"
      />,
    );
    await userEvent.hover(screen.getByRole("link", { name: /First/ }));
    await expect.element(page.getByText("https://example.com/a")).toBeVisible();
    await userEvent.hover(screen.getByRole("link", { name: /Second/ }));
    await expect.element(page.getByText("https://example.org/b")).toBeVisible();
    expect(document.querySelectorAll('[data-slot="tooltip-popup"]')).toHaveLength(1);
  });
});

describe("ChatMarkdown details", () => {
  it("opens collapsed details by click, and by keyboard without losing focus", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown
        cwd="/tmp/project"
        text={
          "<details><summary>First</summary>\n\nHidden one\n\n</details>\n\n<details><summary>Second</summary>\n\nHidden two\n\n</details>"
        }
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "First" }));
    await expect.element(screen.getByText("Hidden one")).toBeVisible();
    await userEvent.tab();
    const second = screen.getByRole("button", { name: "Second" });
    await expect.element(second).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(screen.getByText("Hidden two")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Second" })).toHaveFocus();
  });
});

describe("ChatMarkdown copy of line breaks", () => {
  it.each([
    { text: "first line\nsecond line", user: true },
    { text: "first line  \nsecond line", user: false },
    { text: "first line\\\nsecond line", user: false },
  ])("copies each line break once: $text", async ({ text, user }) => {
    setup();
    await using screen = await renderText(
      text,
      user
        ? {
            className: "user-message-markdown",
            lineBreaks: true,
            parseRawHtml: false,
            extensions: { userMessage: true, leadingWhitespace: true },
          }
        : undefined,
    );
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("first line\nsecond line");
  });
});

describe("ChatMarkdown footnote copy", () => {
  it("round-trips footnote references and rich definitions", async () => {
    setup();
    const source = [
      "# Title[^a]",
      "",
      "1. [More](https://example.com/)[^a]",
      "",
      "| Item |",
      "| --- |",
      "| Cell[^my-note] |",
      "",
      "[^a]: First paragraph.",
      "",
      "    Second paragraph.",
      "",
      "    - List item.",
      "",
      "    > Quote.",
      "",
      "    ```text",
      "    sample()",
      "    ```",
      "",
      "[^my-note]: Other note.",
    ].join("\n");
    await using screen = await renderText(source);
    const footnotes = screen.container.querySelector("section[data-footnotes]")!;
    await vi.waitFor(() =>
      expect(footnotes.querySelector("pre:not([aria-hidden])")?.textContent).toContain("sample()"),
    );
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const copied = chatMarkdownClipboardPayload(selection)?.text;
    expect(copied).toBe(source.replaceAll("[^a]", "[^1]").replaceAll("[^my-note]", "[^2]"));
    await using pasted = await renderText(copied!);
    await vi.waitFor(() =>
      expect(
        pasted.container.querySelector("section pre:not([aria-hidden])")?.textContent,
      ).toContain("sample()"),
    );
    expect(pasted.container.querySelector("section[data-footnotes]")?.textContent).toBe(
      footnotes.textContent,
    );
  });

  it.each([
    ["<ul><li>Parent<ul><li>Child</li></ul></li></ul>", "- Parent\n  - Child"],
    ["<ul><li>Intro<p>Details</p></li></ul>", "- Intro\n\n  Details"],
    ["<ul><li>Note<blockquote>Quoted</blockquote></li></ul>", "- Note\n  > Quoted"],
    ["<ul><li>Intro<h3>Title</h3></li></ul>", "- Intro\n  ### Title"],
  ])("copies compact raw HTML %s with each block on its own line", async (source, copy) => {
    setup();
    // Raw HTML as a Markdown file preview renders it: compact tags with no line breaks.
    await using screen = await renderText(source);
    expect(screen.container.querySelector("li li, li p, li blockquote, li h3")).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy);
  });

  it("copies a compact raw HTML definition list with each term and definition on its own line", async () => {
    setup();
    await using screen = await renderText(
      "<dl><dt>Term</dt><dd>Meaning</dd><dt>Other</dt><dd>Second</dd></dl>",
    );
    expect(screen.container.querySelector("dl dt + dd")).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe(
      "Term\n\nMeaning\n\nOther\n\nSecond",
    );
  });

  it.each([
    ["<blockquote>Lead<ul><li>Item</li></ul></blockquote>", "> Lead\n>\n> - Item"],
    ["<blockquote>Lead<p>Details</p></blockquote>", "> Lead\n>\n> Details"],
    ["<blockquote>Lead<h3>Title</h3></blockquote>", "> Lead\n>\n> ### Title"],
  ])("copies compact raw HTML quote %s with each block on its own line", async (source, copy) => {
    setup();
    await using screen = await renderText(source);
    expect(
      screen.container.querySelector("blockquote ul, blockquote p, blockquote h3"),
    ).not.toBeNull();
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy);
  });

  it.each([
    [
      "<ul><li>Sizes<table><tr><th>Name</th></tr><tr><td>a</td></tr></table></li></ul>",
      "- Sizes\n  | Name |\n  | --- |\n  | a |",
    ],
    [
      "<blockquote>Sizes<table><tr><th>Name</th></tr><tr><td>a</td></tr></table></blockquote>",
      "> Sizes\n>\n> | Name |\n> | --- |\n> | a |",
    ],
    [
      '<ul><li>Run<pre><code class="language-ts">const x = 1;</code></pre></li></ul>',
      "- Run\n  ```ts\n  const x = 1;\n  ```",
    ],
  ])(
    "copies a wrapped table or code block after text in compact raw HTML %s on its own line",
    async (source, copy) => {
      setup();
      // Chat tables and highlighted code render inside wrappers, not as a bare table or pre.
      await using screen = await renderText(source);
      expect(
        screen.container.querySelector(".chat-markdown-table-container table, [data-language]"),
      ).not.toBeNull();
      const range = document.createRange();
      range.selectNodeContents(screen.container);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      // Highlighted code fills in after the first paint.
      await vi.waitFor(() => expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy));
    },
  );

  it.each([
    ["<ul><li>Intro<div>Block</div></li></ul>", "- Intro\n  Block"],
    ["<blockquote>Intro<div>Block</div></blockquote>", "> Intro\n>\n> Block"],
    ["<div>Intro<section>Block</section></div>", "Intro\n\nBlock"],
  ])("copies a compact raw HTML block after text in %s on its own line", async (source, copy) => {
    setup();
    await using screen = await renderText(source);
    expect(screen.container.textContent).toContain("IntroBlock");
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe(copy);
  });

  it.each([
    [
      "> first quoted line\n>\n> second quoted line",
      "first",
      "second quoted line",
      "> first quoted line\n>\n> second quoted line",
    ],
    [
      "> - quoted item a\n> - quoted item b",
      "item a",
      "quoted item b",
      "> - item a\n> - quoted item b",
    ],
    [
      "> outer\n>\n> > inner one\n> >\n> > inner two",
      "inner one",
      "inner two",
      "> > inner one\n> >\n> > inner two",
    ],
    ["> first quoted line\n>\n> second quoted line", "quoted", "quoted", "quoted"],
    ["> [!NOTE]\n> - item a\n> - item b", "item a", "item b", "> [!NOTE]\n> - item a\n> - item b"],
    [
      "> [!NOTE]\n> first para\n>\n> second para",
      "first",
      "second para",
      "> [!NOTE]\n> first para\n>\n> second para",
    ],
    [
      "> [!TIP]\n> > inner one\n> >\n> > inner two",
      "inner one",
      "two",
      "> [!TIP]\n> > inner one\n> >\n> > inner two",
    ],
    ["> - outer\n>   - child a\n>   - child b", "child a", "child b", "> - child a\n> - child b"],
    [
      "> | k | v |\n> | - | - |\n> | r1a | r1b |\n> | r2a | r2b |",
      "r1a",
      "r2b",
      "> | r1a | r1b |\n> | --- | --- |\n> | r2a | r2b |",
    ],
    [
      "> [!NOTE]\n> | k | v |\n> | - | - |\n> | r1a | r1b |\n> | r2a | r2b |",
      "r1a",
      "r2b",
      "> [!NOTE]\n> | r1a | r1b |\n> | --- | --- |\n> | r2a | r2b |",
    ],
    [
      "> - item\n>\n>   | k | v |\n>   | - | - |\n>   | r1a | r1b |\n>   | r2a | r2b |",
      "r1a",
      "r2b",
      "> | r1a | r1b |\n> | --- | --- |\n> | r2a | r2b |",
    ],
    ["> | k | v |\n> | - | - |\n> | **bold** tail | x |", "bold", "tail", "**bold** tail"],
    [
      "> 1. outer\n>    1. child a\n>    2. child b\n>    3. child c",
      "child b",
      "child c",
      "> 2. child b\n> 3. child c",
    ],
    [
      "> - outer\n>   - child a\n>   - child b",
      "outer",
      "child b",
      "> outer\n> - child a\n> - child b",
    ],
  ])("keeps the quote when copying %j from %j to %j", async (source, from, to, copy) => {
    setup();
    await using screen = await renderText(source);
    const walker = document.createTreeWalker(screen.container, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) texts.push(walker.currentNode as Text);
    const start = texts.find((text) => text.data.includes(from))!;
    const end = texts.find((text) => text.data.includes(to))!;
    const range = document.createRange();
    range.setStart(start, start.data.indexOf(from));
    range.setEnd(end, end.data.indexOf(to) + to.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    const payload = chatMarkdownClipboardPayload(selection);
    expect(payload?.text).toBe(copy);
    const html = new DOMParser().parseFromString(payload?.html ?? "", "text/html");
    expect(html.querySelectorAll("li:not(ul > li, ol > li)")).toHaveLength(0);
  });

  it("copies matching footnote labels from separate rendered file chunks", async () => {
    setup();
    const text = `Claim[^1].\n\n${"Words. ".repeat(1300)}\n\nAgain[^note].\n\n[^1]: First.\n[^note]: Second.`;
    const pieces = markdownPieces(text, false);
    expect(pieces.length).toBeGreaterThan(1);
    await using screen = await render(
      <div className="flex h-[600px] flex-col">
        <ChunkedMarkdown
          text={text}
          pieces={pieces}
          cwd="/tmp/project"
          relativePath="notes.md"
          threadRef={{ environmentId: EnvironmentId.make("test"), threadId: ThreadId.make("test") }}
          workspaceMutationId={null}
        />
      </div>,
    );
    const root = screen.container;
    const ref = 'a[data-footnote-ref][href="#user-content-fn-2"]';
    await vi.waitFor(() => expect(root.querySelector(ref)?.textContent).toBe("2"));
    const anchor = root.querySelector(ref)!;
    const note = root.querySelector(
      'section[data-footnotes] li[id="user-content-user-content-fn-2"]',
    )!;
    const range = document.createRange();
    const selection = window.getSelection()!;
    range.selectNodeContents(anchor.closest("p")!);
    selection.removeAllRanges();
    selection.addRange(range);
    expect(chatMarkdownClipboardPayload(selection)?.text).toBe("Again[^2].");
    range.selectNodeContents(anchor.firstChild!);
    selection.removeAllRanges();
    selection.addRange(range);
    const clipboardData = new DataTransfer();
    anchor.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, clipboardData }));
    expect(clipboardData.getData("text/plain")).toBe("[^2]");

    range.selectNode(note);
    selection.removeAllRanges();
    selection.addRange(range);
    const payload = chatMarkdownClipboardPayload(selection)!;
    expect(payload.text).toBe("[^2]: Second.");
    const pasted = new DOMParser().parseFromString(payload.html, "text/html").body;
    expect(pasted.textContent?.trim()).toBe("Second.");
  });

  it("keeps a checkbox cell the selection ends at", async () => {
    setup();
    await using screen = await renderText(
      '| Task | Done |\n| --- | --- |\n| Alpha | <input type="checkbox"> |\n| Beta | <input type="checkbox" checked> |',
    );
    const cells = screen.container.querySelectorAll("th, td");
    const end = cells[3]!;
    const range = document.createRange();
    range.setStart(cells[0]!, 0);
    range.setEnd(end, end.childNodes.length);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);

    expect(chatMarkdownClipboardPayload(selection)?.text).toBe(
      "| Task | Done |\n| --- | --- |\n| Alpha | [ ] |",
    );
  });

  it("copies a checkbox cell selected by itself as its marker", async () => {
    setup();
    await using screen = await renderText(
      '| Task | Done |\n| --- | --- |\n| Alpha | <input type="checkbox"> |\n| Beta | <input type="checkbox" checked> |',
    );
    const cells = screen.container.querySelectorAll("td");
    const copied = (cell: Element) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return chatMarkdownClipboardPayload(selection)?.text;
    };

    expect([copied(cells[1]!), copied(cells[3]!)]).toEqual(["[ ]", "[x]"]);
  });
});
describe("ChatMarkdown code block language", () => {
  it("labels a gitignore fence as gitignore while it highlights as ini", async () => {
    setup();
    await using screen = await render(
      <ChatMarkdown cwd="/tmp/project" text={"```gitignore\n# deps\nnode_modules/\n```"} />,
    );

    await expect.element(screen.getByText("gitignore", { exact: true })).toBeVisible();
    expect(screen.container.querySelector("[aria-label='Language: ini']")).toBeNull();
    expect(screen.container.querySelector("[data-language]")?.getAttribute("data-language")).toBe(
      "gitignore",
    );
    // Plain-text fallback paints every token one colour; ini colours the comment apart.
    await expect
      .poll(
        () =>
          new Set(
            Array.from(
              screen.container.querySelectorAll<HTMLElement>(".chat-markdown-shiki span[style]"),
              (span) => span.style.color,
            ).filter(Boolean),
          ).size,
      )
      .toBeGreaterThan(1);
  });

  const windowsPath = String.raw`C:\Users\alice\Downloads\report.pdf`;
  const posixPath = "/home/alice/notes/plan.md";
  const windowsUrlPath = windowsPath.replaceAll("\\", "/");

  it.each([
    { host: "host-linux", chips: [posixPath] },
    { host: "host-windows", chips: [windowsUrlPath, posixPath] },
    { host: "host-older", chips: [windowsUrlPath, posixPath] },
  ])("links prose paths on $host: $chips", async ({ host, chips }) => {
    setup();
    await using screen = await renderText(`See ${windowsPath} and ${posixPath}.`, {
      cwd: host === "host-windows" ? "C:/Users/alice/project" : "/home/alice/project",
      environmentId: EnvironmentId.make(host),
    });
    const { container } = screen;
    await vi.waitFor(() =>
      expect(
        [...container.querySelectorAll(".chat-markdown-file-link")].map((chip) =>
          chip.getAttribute("href"),
        ),
      ).toEqual(chips),
    );

    if (!chips.includes(windowsUrlPath)) {
      expect(container.textContent).toContain(`See ${windowsPath} and`);
    }
  });

  it.each([
    { host: "host-linux", labels: ["app.ts"] },
    { host: "host-windows", labels: ["app.ts · ci/src", "app.ts · project/src"] },
    { host: "host-older", labels: ["app.ts · ci/src", "app.ts · project/src"] },
  ])("names chips on $host: $labels", async ({ host, labels }) => {
    setup();
    await using screen = await renderText("See `C:\\ci\\src\\app.ts` and `src/app.ts`.", {
      cwd: host === "host-windows" ? "C:/Users/alice/project" : "/home/alice/project",
      environmentId: EnvironmentId.make(host),
    });
    await vi.waitFor(() =>
      expect(
        [...screen.container.querySelectorAll(".chat-markdown-file-link")].map(
          (chip) => chip.textContent,
        ),
      ).toEqual(labels),
    );
  });
});

describe("ChatMarkdown file chip destinations", () => {
  it("copies a destination with an unmatched parenthesis that parses back to the file", async () => {
    setup();
    const url = "file:///home/me/a(b/page.tsx";
    await using screen = await renderText(`See <${url}> here`, {
      className: "user-message-markdown",
      lineBreaks: true,
      parseRawHtml: false,
      extensions: { userMessage: true, leadingWhitespace: true },
    });
    const copy = screen.container
      .querySelector("[data-markdown-copy]")
      ?.getAttribute("data-markdown-copy");
    type Node = { tagName?: string; properties?: { href?: unknown }; children?: Node[] };
    const hrefs = (node: Node): unknown[] =>
      node.tagName === "a" ? [node.properties?.href] : (node.children ?? []).flatMap(hrefs);
    expect(hrefs(markdownTree(copy ?? "", { singleTilde: false }) as Node)).toEqual([
      "/home/me/a(b/page.tsx",
    ]);
  });
});

describe("ChatMarkdown copy of a details block", () => {
  it("keeps raised and lowered numbers in its summary", async () => {
    setup();
    await using screen = await renderText(
      "<details><summary>Rate 10<sup>6</sup> of H<sub>2</sub>O</summary>\n\nHidden body\n\n</details>",
    );
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    expect(chatMarkdownClipboardPayload(window.getSelection()!)?.text).toContain(
      "<summary>Rate 10⁶ of H₂O</summary>",
    );
  });

  it("keeps the line break in its summary", async () => {
    setup();
    await using screen = await renderText(
      "<details><summary>Build logs<br>12 files changed</summary>\n\nHidden body\n\n</details>",
    );
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    expect(chatMarkdownClipboardPayload(window.getSelection()!)?.text).toContain(
      "<summary>Build logs<br>12 files changed</summary>",
    );
  });

  it("keeps its summary when a table holding it is copied as CSV, HTML or for chat", async () => {
    setup();
    await using screen = await renderText(
      "<table><tr><th>Step</th><th>Output</th></tr><tr><td>Build</td><td><details><summary>Logs</summary>\n\nHidden body\n\n</details></td></tr></table>",
    );
    const table = screen.container.querySelector("table")!;

    expect(serializeTableElementToCsv(table)).toBe("Step,Output\nBuild,Logs");
    expect(serializeTableElementForChat(table).text).toContain("Build  Logs");
    expect(serializeTableElementToHtml(table)).toContain(">Logs</td>");
  });

  it("keeps the numbers of an ordered list when a table holding it is copied", async () => {
    setup();
    await using screen = await renderText(
      '<table><tr><th>Steps</th></tr><tr><td><ol start="3"><li>Install</li><li><input type="checkbox">Verify</li><li><p>Run</p><ol><li>Check</li></ol></li></ol></td></tr></table>',
    );
    const table = screen.container.querySelector("table")!;

    expect(serializeTableElementToCsv(table)).toBe("Steps\n3. Install [ ]Verify 5. Run Check");
    expect(serializeTableElementForChat(table).text).toContain("3. Install [ ]Verify 5. Run Check");
    expect(serializeTableElementToHtml(table)).toContain(
      ">3. Install<br>[ ]Verify<br>5. Run<br>Check</td>",
    );
  });

  it.each([false, true])("keeps its summary in the rich text copy (open: %s)", async (open) => {
    setup();
    await using screen = await renderText(
      "Before\n\n<details><summary>Build logs</summary>\n\nHidden body\n\n</details>\n\nAfter",
    );
    if (open) {
      await userEvent.click(screen.getByRole("button", { name: "Build logs" }));
      await expect.element(screen.getByText("Hidden body")).toBeVisible();
    }
    const range = document.createRange();
    range.selectNodeContents(screen.container);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);

    const html = chatMarkdownClipboardPayload(window.getSelection()!)?.html ?? "";
    const pasted = document.createElement("div");
    pasted.innerHTML = html;
    expect(pasted.textContent?.replace(/\s+/g, " ").trim()).toBe(
      open ? "Before Build logs Hidden body After" : "Before Build logs After",
    );
  });
});

describe("ChatMarkdown copy of a triple-clicked paragraph", () => {
  it.each([
    "## Next steps",
    "> [!NOTE]\n> Check the logs.",
    "<details><summary>More</summary>\n\nHidden body\n\n</details>",
  ])("leaves out the block after it: %s", async (block) => {
    setup();
    await using screen = await renderText(`Intro words here\n\n${block}`);
    const paragraph = screen.container.querySelector("p")!;
    window.getSelection()?.removeAllRanges();
    await userEvent.tripleClick(paragraph, { position: { x: 5, y: 5 } });

    expect(chatMarkdownClipboardPayload(window.getSelection()!)?.text).toBe("Intro words here");
  });
});

it("follows a link to a heading in a separate reply in the same pop-out", async () => {
  setup();
  const frame = document.body.appendChild(document.createElement("iframe"));
  onTestFinished(() => frame.remove());
  const doc = frame.contentDocument!;
  const mainScroll = vi.fn();
  const popoutScroll = vi.fn();
  await using _screen = await render(
    <>
      <ChatMarkdown cwd={undefined} text="## Details" />
      {createPortal(
        <>
          <ChatMarkdown cwd={undefined} text="[Go to details](#details)" />
          <ChatMarkdown cwd={undefined} text="## Details" />
        </>,
        doc.body,
      )}
    </>,
  );
  document.querySelector("h2")!.scrollIntoView = mainScroll;
  doc.querySelector("h2")!.scrollIntoView = popoutScroll;
  doc.querySelector("a")!.click();
  expect(popoutScroll).toHaveBeenCalledOnce();
  expect(mainScroll).not.toHaveBeenCalled();
});
