import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { TimelineMinimap } from "./TimelineMinimap";

describe("TimelineMinimap pointer visibility", () => {
  const markup = (hasPersistentGutter: boolean) =>
    renderToStaticMarkup(
      <TimelineMinimap
        hasPersistentGutter={hasPersistentGutter}
        hitStrip={{ left: 32, width: 48 }}
        ref={null}
        items={[
          { id: "first", rowIndex: 0, userText: "First", assistantText: null },
          { id: "second", rowIndex: 1, userText: "Second", assistantText: null },
        ]}
        stripMap={new Map()}
        onSelect={() => {}}
      />,
    );

  const hitClass = (html: string) =>
    html.match(/class="([^"]*)"\s+data-testid="timeline-minimap"/)![1]!;
  const overlayClass = (html: string) =>
    html.match(/class="([^"]*top-\[calc\(-1\*var\(--chat-header-height,0px\)\)\][^"]*)"/)?.[1] ??
    "";

  it("leaves the navigation rail visible for all pointers when a gutter is reserved", () => {
    const html = markup(true);
    const hit = hitClass(html);
    expect(hit.split(" ")).not.toContain("hidden");
    expect(hit).not.toContain("pointer:fine");
    const overlay = overlayClass(html);
    expect(overlay).not.toContain("hidden");
    expect(overlay).not.toContain("opacity-0");
    expect(html).toContain('data-persistent-gutter="true"');
  });

  it("restricts the overlapping hover rail to fine pointers without a gutter", () => {
    const html = markup(false);
    const hit = hitClass(html);
    expect(hit.split(" ")).toContain("hidden");
    expect(hit).toContain("[@media(pointer:fine)]:block");
    const overlay = overlayClass(html);
    expect(overlay).toContain("hidden");
    expect(overlay).toContain("[@media(pointer:fine)]:block");
    expect(overlay).toContain("opacity-0");
    expect(html).toContain('data-persistent-gutter="false"');
  });

  it("places the rail on the hit strip without a playback wave", () => {
    const html = markup(true);
    expect(html).toContain("left:32px;width:48px");
    expect(html).not.toContain("minimap-wave");
  });
});
