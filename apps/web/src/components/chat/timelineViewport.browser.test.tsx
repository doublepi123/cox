import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { attachTimelineViewport, navigationReleasesFollow } from "./timelineViewport";

describe("attachTimelineViewport", () => {
  it("reports a scrollbar press but not a click on the scroller's empty padding", async () => {
    await using screen = await render(
      <div
        data-testid="timeline"
        style={{ height: 300, width: 400, overflowY: "auto", padding: "0 42px" }}
      >
        <div style={{ height: 1200 }} />
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const viewport = attachTimelineViewport(timeline);
    const navigations: unknown[] = [];
    viewport.subscribe((navigation) => navigations.push(navigation));

    await userEvent.click(screen.getByTestId("timeline"), { position: { x: 10, y: 150 } });
    await userEvent.click(screen.getByTestId("timeline"), {
      position: { x: timeline.offsetWidth - 2, y: 150 },
    });

    expect(navigations).toEqual([
      { source: "pointer", onScrollbar: false },
      { source: "pointer", onScrollbar: true },
    ]);
    viewport.dispose();
  });

  it("keeps following until middle-button autoscroll moves the timeline up", async () => {
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
        <div style={{ height: 1200 }} />
      </div>,
      { router: false },
    );
    const target = screen.getByTestId("timeline");
    const timeline = target.element() as HTMLElement;
    timeline.scrollTop = timeline.scrollHeight;
    const viewport = attachTimelineViewport(timeline);
    using _viewport = { [Symbol.dispose]: viewport.dispose };
    const releases: boolean[] = [];
    viewport.subscribe((navigation) =>
      releases.push(
        navigationReleasesFollow(navigation, {
          contentScrollsUp: () => timeline.scrollTop > 0,
          awayFromEnd: () => false,
        }),
      ),
    );
    timeline.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse", button: 1 }),
    );
    timeline.dispatchEvent(
      new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse", button: 1 }),
    );
    expect(releases).toEqual([false]);
    const scrolled = new Promise((resolve) =>
      timeline.addEventListener("scroll", resolve, { once: true }),
    );
    timeline.scrollTop -= timeline.clientHeight;
    await scrolled;
    expect(releases).toEqual([false, true]);
  });

  it("reports Shift+Space, Ctrl+Home, and Ctrl+End as key navigation without firing on space-activated controls", async () => {
    await using screen = await render(
      <div data-testid="timeline" style={{ height: 300, width: 400, overflowY: "auto" }}>
        <div style={{ height: 900 }} />
        <a href="https://example.com" data-testid="link">
          Example
        </a>
        <button type="button" data-testid="button">
          Action
        </button>
      </div>,
      { router: false },
    );
    const timeline = screen.getByTestId("timeline").element() as HTMLElement;
    const link = screen.getByTestId("link").element() as HTMLAnchorElement;
    const button = screen.getByTestId("button").element() as HTMLButtonElement;
    let activations = 0;
    const recordActivation = () => {
      activations += 1;
    };
    button.addEventListener("click", recordActivation);
    const viewport = attachTimelineViewport(timeline);
    const navigations: unknown[] = [];
    viewport.subscribe((navigation) => {
      if (navigation.source !== "scroll") navigations.push(navigation);
    });

    timeline.scrollTop = timeline.scrollHeight;
    link.focus();
    await userEvent.keyboard("{Shift>} {/Shift}");
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
    await userEvent.keyboard("{Control>}{Shift>} {/Shift}{/Control}");
    await userEvent.keyboard("{Control>}{ArrowUp}{/Control}");
    await userEvent.keyboard("{Control>}{Home}{/Control}");
    await userEvent.keyboard("{Control>}{End}{/Control}");

    button.focus();
    await userEvent.keyboard(" ");
    await userEvent.keyboard("{Shift>} {/Shift}");

    expect(activations).toBe(2);
    button.removeEventListener("click", recordActivation);
    expect(navigations).toEqual([
      { source: "key", key: " ", direction: "up" },
      { source: "key", key: " ", direction: "down" },
      { source: "key", key: "Home", direction: "up" },
      { source: "key", key: "End", direction: "down" },
    ]);
    viewport.dispose();
  });
});
