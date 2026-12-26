import { parseDiffFromFile } from "@pierre/diffs";
import { expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { buildFileDiffEntries, getRenderablePatch } from "../../lib/diffRendering";
import { getDiffHeaderClickAction } from "./diffHeaderClick";
import { StyledDiffCodeView } from "./StyledDiffCodeView";

/** The text Chromium's accessibility tree gives a screen reader, in reading order. */
async function screenReaderText() {
  const session = cdp();
  const { frameTree } = await session.send("Page.getFrameTree");
  const frame = [frameTree, ...(frameTree.childFrames ?? [])].find(
    (tree) => tree.frame.url === location.href,
  );
  const { nodes } = await session.send("Accessibility.getFullAXTree", {
    frameId: frame!.frame.id,
  });
  return nodes
    .filter((node) => !node.ignored && node.role?.value === "StaticText")
    .map((node) => String(node.name?.value ?? ""))
    .join("");
}

it("tells a screen reader which lines were removed and which were added", async () => {
  const parsed = getRenderablePatch(
    [
      "diff --git a/limits.ts b/limits.ts",
      "--- a/limits.ts",
      "+++ b/limits.ts",
      "@@ -1,2 +1,2 @@",
      " export const name = 1;",
      "-const limit = 10;",
      "+const limit = 20;",
      "",
    ].join("\n"),
  );
  if (parsed?.kind !== "files") throw new Error("Expected file diffs");
  await using screen = await render(
    <StyledDiffCodeView
      className="h-[600px] w-[800px]"
      items={buildFileDiffEntries(parsed.files).map(({ fileDiff, fileKey, fileVersion }) => ({
        type: "diff",
        id: fileKey,
        fileDiff,
        version: fileVersion,
      }))}
      options={{ theme: "pierre-dark", diffStyle: "unified" }}
    />,
    // This viewer fixture does not navigate or read router state.
    { router: false },
  );
  await expect.element(screen.getByText("export const name = 1;", { exact: true })).toBeVisible();
  await vi.waitFor(async () => {
    const text = await screenReaderText();
    expect(text).toContain("export const name = 1;Removedconst limit = 10;Addedconst limit = 20;");
  });
});

it("opens the file when a header parsed from HTML belongs to a pop-out's window", () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  using _frame = { [Symbol.dispose]: () => frame.remove() };
  const popout = frame.contentDocument!;
  const host = popout.createElement("div");
  host.innerHTML = '<button data-diff-file-key="a.ts"></button>';
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = "<div data-diffs-header><span data-title>a.ts</span></div>";
  popout.body.append(host);
  const actions: ReturnType<typeof getDiffHeaderClickAction>[] = [];
  popout.addEventListener("click", (event) => actions.push(getDiffHeaderClickAction(event)));

  root.querySelector<HTMLElement>("[data-title]")!.click();
  root.querySelector<HTMLElement>("[data-diffs-header]")!.click();

  expect(actions).toEqual([
    { type: "open", filePath: "a.ts" },
    { type: "toggle", fileKey: "a.ts" },
  ]);
});

/** Chromium before 137 has no composed ranges, and Safari 16.4 no shadow selection at all. */
function withoutSelectionApis(shadowSelection: boolean) {
  const { getComposedRanges } = Selection.prototype;
  Reflect.deleteProperty(Selection.prototype, "getComposedRanges");
  const own = Object.getOwnPropertyDescriptor(ShadowRoot.prototype, "getSelection");
  if (!shadowSelection) Reflect.deleteProperty(ShadowRoot.prototype, "getSelection");
  return {
    [Symbol.dispose]: () => {
      Selection.prototype.getComposedRanges = getComposedRanges;
      if (own) Object.defineProperty(ShadowRoot.prototype, "getSelection", own);
    },
  };
}

it.each([
  ["with composed ranges", () => null],
  ["without composed ranges", () => withoutSelectionApis(true)],
  ["without shadow selections", () => withoutSelectionApis(false)],
])("copies split diff rows after their whole file has scrolled away, %s", async (_, engine) => {
  using _engine = engine();
  const contents = (prefix: string) =>
    Array.from({ length: 60 }, (_, index) =>
      index === 1 || index === 40 ? `${prefix} ${index}\n` : `same ${index}\n`,
    ).join("");
  const diff = (name: string, before: string, after: string) =>
    parseDiffFromFile({ name, contents: before }, { name, contents: after });
  const added = Array.from({ length: 400 }, (_, index) => `line ${index}\n`).join("");
  await using screen = await render(
    <StyledDiffCodeView
      style={{ height: 300, width: 800, overflow: "auto" }}
      items={[
        { type: "diff", id: "short", fileDiff: diff("a.txt", contents("old"), contents("new")) },
        { type: "diff", id: "long", fileDiff: diff("b.txt", "", added) },
      ]}
      options={{ theme: "pierre-dark", diffStyle: "split" }}
    />,
    // This viewer fixture does not navigate or read router state.
    { router: false },
  );
  const row = (column: string, text: string) =>
    [...screen.container.querySelectorAll("diffs-container")]
      .flatMap((host) => [
        ...host.shadowRoot!.querySelectorAll<HTMLElement>(`[data-${column}] [data-line]`),
      ])
      .find((candidate) => candidate.textContent.trimEnd() === text);
  await vi.waitFor(() => expect(row("additions", "new 40")).toBeDefined());
  // A drag, because Safari 16.4 leaves only the pointer to go by.
  await userEvent.dragAndDrop(row("additions", "new 1")!, row("additions", "same 5")!, {
    sourcePosition: { x: 1, y: 8 },
    targetPosition: { x: 200, y: 8 },
  });
  screen.container.querySelector(".diff-render-surface")!.scrollTop = 5000;
  await vi.waitFor(() => expect(row("additions", "new 1")).toBeUndefined());

  const clipboardData = new DataTransfer();
  document.activeElement!.dispatchEvent(
    new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }),
  );
  expect(clipboardData.getData("text/plain")).toBe("new 1\nsame 2\nsame 3\nsame 4\nsame 5");
});
