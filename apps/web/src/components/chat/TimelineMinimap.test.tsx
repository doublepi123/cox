import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { TimelineMinimap } from "./TimelineMinimap";

describe("TimelineMinimap pointer visibility", () => {
  const markup = (gutter: number) =>
    renderToStaticMarkup(
      <TimelineMinimap
        gutter={gutter}
        ref={null}
        items={[
          { id: "first", rowIndex: 0, userText: "First", assistantText: null },
          { id: "second", rowIndex: 1, userText: "Second", assistantText: null },
        ]}
        stripMap={new Map()}
        onWheel={() => {}}
        onSelect={() => {}}
      />,
    );

  it("leaves the navigation rail visible for all pointers when a gutter is reserved", () => {
    const html = markup(256);
    const className = html.match(/^<div class="([^"]+)"/)![1]!;
    expect(className.split(" ")).not.toContain("hidden");
    expect(className).not.toContain("pointer:fine");
    expect(className).toContain("opacity-100");
    expect(html).toContain('data-persistent-gutter="true"');
  });

  it("restricts the overlapping hover rail to fine pointers without a gutter", () => {
    const html = markup(32);
    const className = html.match(/^<div class="([^"]+)"/)![1]!;
    expect(className.split(" ")).toContain("hidden");
    expect(className).toContain("[@media(pointer:fine)]:block");
    expect(className).toContain("opacity-0");
    expect(html).toContain('data-persistent-gutter="false"');
  });

  it("spans the measured gutter and lines the rail up with the header inset", () => {
    const wide = markup(256);
    expect(wide).toContain("width:256px");
    expect(wide).toContain("grid-cols-[minmax(0,max-content)_minmax(1rem,1fr)]");
    expect(wide).toContain("pl-(--workspace-gutter-start)");
    expect(wide).toContain("max-w-10");

    const narrow = markup(32);
    expect(narrow).toContain("width:32px");
    expect(narrow).not.toContain("pl-(--workspace-gutter-start)");
    expect(narrow).toContain("max-w-2");
  });
});
