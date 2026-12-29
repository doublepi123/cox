import { describe, expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { createSidebarListMotion } from "./Sidebar.motion";

describe("sidebar list motion", () => {
  it("slides rows above a removal at the bottom instead of jumping with the scroll clamp", async () => {
    await using screen = await render(null);
    const viewport = document.createElement("div");
    viewport.dataset.slot = "scroll-area-viewport";
    viewport.style.cssText = "height: 200px; overflow-y: auto; overflow-anchor: none";
    const list = document.createElement("ul");
    list.style.cssText = "position: relative; margin: 0; padding: 0; list-style: none";
    const rows = Array.from({ length: 10 }, () => {
      const row = document.createElement("li");
      row.style.height = "64px";
      list.append(row);
      return row;
    });
    viewport.append(list);
    screen.container.append(viewport);
    const motion = createSidebarListMotion(list);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };
    motion.update(false);
    viewport.scrollTop = viewport.scrollHeight;
    viewport.dispatchEvent(new Event("scroll"));
    const above = rows[7]!;
    const before = above.getBoundingClientRect().top;

    rows[8]!.remove();
    motion.update(true);
    for (const animation of above.getAnimations()) animation.pause();

    expect(above.getBoundingClientRect().top).toBe(before);
  });

  it("preserves bottom scroll position through a drag release and trims its padding", async () => {
    await using screen = await render(null);
    const viewport = document.createElement("div");
    viewport.dataset.slot = "scroll-area-viewport";
    viewport.style.cssText = "height: 200px; width: 300px; overflow: auto";
    const list = document.createElement("ul");
    list.style.cssText = "margin: 0; padding: 0";
    for (let index = 0; index < 10; index++) {
      const row = document.createElement("li");
      row.style.cssText = "height: 40px; list-style: none";
      list.append(row);
    }
    viewport.append(list);
    screen.container.append(viewport);
    const motion = createSidebarListMotion(list);
    using _motion = { [Symbol.dispose]: () => motion.dispose() };
    viewport.scrollTop = 200;
    expect(viewport.scrollTop).toBe(200);
    motion.release(0);
    list.lastElementChild?.remove();
    list.lastElementChild?.remove();
    motion.update(false);

    expect(viewport.scrollTop).toBe(200);
    expect(Number.parseFloat(list.style.paddingBottom)).toBeGreaterThanOrEqual(80);

    viewport.scrollTop = 0;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(list.style.paddingBottom).toBe("0px");
  });

  it("animates only rows whose move passes the viewport", async () => {
    await using screen = await render(null);
    const viewport = document.createElement("div");
    viewport.dataset.slot = "scroll-area-viewport";
    viewport.style.cssText = "height: 300px; overflow: auto; overflow-anchor: none";
    const list = document.createElement("ul");
    list.style.position = "relative";
    const rows = Array.from({ length: 200 }, () => {
      const row = document.createElement("li");
      row.style.height = "40px";
      return row;
    });
    list.append(...rows);
    viewport.append(list);
    screen.container.append(viewport);
    viewport.scrollTop = 4000;
    const motion = createSidebarListMotion(list);
    motion.update(false);

    const last = rows.at(-1)!;
    list.prepend(last);
    motion.update(true);

    expect(rows[102]!.getAnimations()).toHaveLength(1);
    expect(last.getAnimations()).toHaveLength(1);
    expect(list.getAnimations({ subtree: true }).length).toBeLessThan(20);
    motion.dispose();
  });
});
