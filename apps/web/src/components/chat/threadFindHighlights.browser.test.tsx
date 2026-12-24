import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";

import {
  collectFindRuns,
  collectThreadFindRanges,
  findRunRange,
  useThreadFindHighlights,
} from "./threadFindHighlights";
import { readThreadFindPosition } from "./threadFindPosition";

function row(html: string) {
  const container = document.createElement("div");
  container.innerHTML = `<div data-timeline-row-id="row"><div data-thread-find-text>${html}</div></div>`;
  return container;
}

describe("collectThreadFindRanges", () => {
  it("finds matches split across inline token spans, in order", () => {
    const container = row(
      "<pre><code><span>con</span><span>st</span> a = <span>c</span>onst; const</code></pre>",
    );
    const ranges = collectThreadFindRanges(container, "const");
    expect(ranges.map((match) => [match.occurrence, match.range.toString()])).toEqual([
      [0, "const"],
      [1, "const"],
      [2, "const"],
    ]);
  });

  it("walks nested token siblings across comments but stops at ignored content", () => {
    const container = row(
      "<pre><code><span>con<!--gap--><i>st</i></span> <span>n</span> = 1; " +
        "<span>con</span><span data-thread-find-ignore>skip</span>st n</code></pre>",
    );
    const matches = collectThreadFindRanges(container, "const n");
    expect(matches.map((match) => match.range.toString())).toEqual(["const n"]);
  });

  it("highlights the matched text after a CRLF line break in a text node", () => {
    const container = row('<span class="whitespace-pre-wrap"></span>');
    // React sets text directly, so the CRLF reaches the DOM as two code units.
    container.querySelector("span")!.textContent = "first\r\nneedle";
    expect(
      collectThreadFindRanges(container, "needle").map((match) => match.range.toString()),
    ).toEqual(["needle"]);
    expect(
      collectThreadFindRanges(container, "first needle").map((match) => match.range.toString()),
    ).toEqual(["first\r\nneedle"]);
  });

  it("skips text only screen readers get, such as the footnotes label", () => {
    const container = row(
      '<p>Release notes</p><section class="footnotes"><h2 class="sr-only">Footnotes</h2><ol><li><p>More notes</p></li></ol></section>',
    );
    expect(
      collectThreadFindRanges(container, "notes").map((match) => [
        match.occurrence,
        match.range.toString(),
        match.range.startContainer.parentElement?.tagName,
      ]),
    ).toEqual([
      [0, "notes", "P"],
      [1, "notes", "P"],
    ]);
  });

  it("finds and selects text inside a typeset formula", () => {
    const container = row(
      '<span data-markdown-math="inline" data-thread-find-math="x^2 + y^2">svg</span>',
    );
    const ranges = collectThreadFindRanges(container, "x^2");
    expect(ranges).toHaveLength(1);
    expect(ranges[0]!.range.startContainer.nodeType).toBe(1);
  });

  it("finds a search snippet's phrase across the message's repeated spaces", () => {
    const container = row('<span class="whitespace-pre-wrap">Please deploy  Café today</span>');
    expect(
      collectThreadFindRanges(container, "deploy Café").map((match) => match.range.toString()),
    ).toEqual(["deploy  Café"]);
  });
});

it("reads collapsed spaces as shown for file find and highlights the original text", async () => {
  await using page = await render(
    <>
      <p>
        {"The release  checklist "}
        <b> is</b>
        {"\n  ready."}
      </p>
      <p style={{ whiteSpace: "pre-wrap" }}>{"a  b"}</p>
    </>,
  );
  const runs = collectFindRuns(page.container, true);
  expect(runs.map((run) => run.text)).toEqual(["The release checklist is ready.", "a  b"]);
  expect(findRunRange(runs[0]!, 4, 26)?.toString()).toBe("release  checklist  is\n  ready");
});

function Highlights(props: Parameters<typeof useThreadFindHighlights>[0]) {
  useThreadFindHighlights(props);
  return null;
}

it("paints every match when one row has more matches than a call can take as arguments", async () => {
  const count = 200_000;
  const container = row("");
  container.querySelector("[data-thread-find-text]")!.textContent = "e x".repeat(count);
  const onActiveRange = vi.fn<(range: Range | null) => void>();
  await using _screen = await render(
    <Highlights
      container={container}
      query="e"
      activeRowId="row"
      activeOccurrence={count - 1}
      navigationId={0}
      onActiveRange={onActiveRange}
    />,
  );
  expect(CSS.highlights.get("t3-thread-find")?.size).toBe(count - 1);
  expect(CSS.highlights.get("t3-thread-find-active")?.size).toBe(1);
  expect(onActiveRange.mock.lastCall?.[0]?.startOffset).toBe((count - 1) * 3);
});

it("opens a folded match on navigation but leaves user-collapsed folds closed", async () => {
  const container = row('<div hidden="until-found">needle needle</div>');
  const fold = container.querySelector("[hidden]")!;
  let reveals = 0;
  fold.addEventListener("beforematch", () => {
    reveals += 1;
    fold.removeAttribute("hidden");
  });
  const onActiveRange = vi.fn<(range: Range | null) => void>();
  const highlights = (navigationId: number, activeOccurrence: number) => (
    <Highlights
      container={container}
      query="needle"
      activeRowId="row"
      activeOccurrence={activeOccurrence}
      navigationId={navigationId}
      onActiveRange={onActiveRange}
    />
  );
  const shown = () => vi.waitFor(() => expect(onActiveRange.mock.lastCall?.[0]).toBeTruthy());
  const collapseStaysClosed = async () => {
    const calls = onActiveRange.mock.calls.length;
    fold.setAttribute("hidden", "until-found");
    await vi.waitFor(() => expect(onActiveRange.mock.calls.length).toBeGreaterThan(calls));
    expect(fold.hasAttribute("hidden")).toBe(true);
  };
  await using screen = await render(highlights(0, 0));
  await shown();
  await collapseStaysClosed();

  await screen.rerender(highlights(1, 1));
  await shown();
  await screen.rerender(highlights(2, 0));
  await shown();
  await collapseStaysClosed();

  await screen.rerender(highlights(3, 0));
  await shown();
  expect(reveals).toBe(3);
});

function mountTimeline(html: string) {
  const container = document.createElement("div");
  container.style.cssText = "height: 200px; width: 300px; overflow: auto";
  container.innerHTML = html;
  document.body.append(container);
  return { container, [Symbol.dispose]: () => container.remove() };
}

it("starts at occurrence 0 when the top visible row forwards to another entry", () => {
  using timeline = mountTimeline(
    `<div data-timeline-row-id="work-1" style="height: 120px">
       <div data-thread-find-text style="height: 30px">needle needle</div>
     </div>
     <div data-timeline-row-id="msg-2" style="height: 120px">
       <div data-thread-find-text>needle</div>
     </div>`,
  );
  timeline.container.scrollTop = 50;
  expect(
    readThreadFindPosition(
      timeline.container,
      "needle",
      (rowId) => (rowId === "work-1" ? "msg-2" : rowId),
      0,
    ),
  ).toEqual({ entryId: "msg-2", occurrence: 0 });
});

it("anchors hidden matches to their enclosing rendered box in readThreadFindPosition", () => {
  const wrapper = document.createElement("div");
  wrapper.innerHTML = `<div style="height: 60px"></div>`;
  document.body.append(wrapper);
  try {
    const timeline = document.createElement("div");
    timeline.style.cssText = "height: 200px; width: 300px; overflow: auto";
    wrapper.append(timeline);

    timeline.innerHTML = `<div data-timeline-row-id="folded">
      <div style="height: 40px">Automation header</div>
      <div class="overflow-hidden"><div hidden data-thread-find-text>needle needle</div></div>
    </div>`;
    expect(readThreadFindPosition(timeline, "needle", (id) => id, 0)).toEqual({
      entryId: "folded",
      occurrence: 0,
    });

    timeline.innerHTML = `<div data-timeline-row-id="mermaid">
      <div data-thread-find-text>
        <p style="margin: 0; height: 40px">needle</p>
        <div>
          <div data-markdown-mermaid style="height: 120px">diagram</div>
          <pre hidden aria-hidden>needle</pre>
        </div>
        <p style="margin: 0; height: 400px">needle</p>
      </div>
    </div>`;
    expect(readThreadFindPosition(timeline, "needle", (id) => id, 0)).toEqual({
      entryId: "mermaid",
      occurrence: 0,
    });
    timeline.scrollTop = 60;
    expect(readThreadFindPosition(timeline, "needle", (id) => id, 0)).toEqual({
      entryId: "mermaid",
      occurrence: 1,
    });
    timeline.scrollTop = 170;
    expect(readThreadFindPosition(timeline, "needle", (id) => id, 0)).toEqual({
      entryId: "mermaid",
      occurrence: 2,
    });
  } finally {
    wrapper.remove();
  }
});
