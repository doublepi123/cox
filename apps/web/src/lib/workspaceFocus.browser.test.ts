import { describe, expect, it, vi } from "vite-plus/test";
import { fakeTimers } from "../../test/render";
import { createWorkspaceFocusController } from "./workspaceFocus";

function setup() {
  const root = document.createElement("div");
  document.body.append(root);
  const controller = createWorkspaceFocusController(document);
  const area = (name: string, order: number, parent: HTMLElement = root) => {
    const element = document.createElement("section");
    element.dataset.workspaceArea = name;
    element.dataset.workspaceOrder = String(order);
    element.tabIndex = -1;
    const button = document.createElement("button");
    button.textContent = name;
    element.append(button);
    parent.append(element);
    return { element, button };
  };
  const append = (html: string) => {
    root.insertAdjacentHTML("beforeend", html);
    return root.lastElementChild as HTMLElement;
  };
  return {
    area,
    append,
    controller,
    [Symbol.dispose]() {
      controller.dispose();
      root.remove();
    },
  };
}

describe("workspace area focus", () => {
  it("recovers focus from a removed list row to its neighbour without scrolling the list", async () => {
    using fixture = setup();
    fixture.area("composer", 2);
    const panel = fixture.area("panel", 3);
    const content = document.createElement("div");
    content.setAttribute("data-right-panel-surface-content", "");
    const list = document.createElement("div");
    list.style.cssText = "height: 100px; overflow-y: auto";
    const rows = Array.from({ length: 20 }, (_, index) => {
      const row = document.createElement("button");
      row.textContent = `Row ${index}`;
      row.style.cssText = "display: block; height: 30px";
      list.append(row);
      return row;
    });
    content.append(list);
    panel.element.append(content);
    list.scrollTop = list.scrollHeight;
    const removed = rows[18]!;
    removed.focus({ preventScroll: true });
    removed.remove();
    const scrolled = list.scrollTop;
    await vi.waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(list.scrollTop).toBe(scrolled);
    expect([rows[17], rows[19]]).toContain(document.activeElement);
  });

  it("cycles in workspace order in both directions, independent of DOM order", () => {
    using fixture = setup();
    const panel = fixture.area("panel", 3);
    const sidebar = fixture.area("sidebar", 0);
    const conversation = fixture.area("conversation", 1);
    const composer = fixture.area("composer", 2);
    sidebar.button.focus();
    fixture.controller.move(1);
    // The conversation is a region; it takes focus itself rather than its first button.
    expect(document.activeElement).toBe(conversation.element);
    fixture.controller.move(1);
    expect(document.activeElement).toBe(composer.button);
    fixture.controller.move(1);
    expect(document.activeElement).toBe(panel.button);
    fixture.controller.move(1);
    expect(document.activeElement).toBe(sidebar.button);
    fixture.controller.move(-1);
    expect(document.activeElement).toBe(panel.button);
  });

  it("skips hidden, inert, and maximized-away areas", () => {
    using fixture = setup();
    const sidebar = fixture.area("sidebar", 0);
    const conversation = fixture.area("conversation", 1);
    const composer = fixture.area("composer", 2);
    const panel = fixture.area("panel", 3);
    const terminal = fixture.area("terminal", 4);
    conversation.element.dataset.chatColumnMaximizedAway = "true";
    composer.element.hidden = true;
    panel.element.dataset.workspaceUnavailable = "true";
    terminal.element.inert = true;
    sidebar.button.focus();
    expect(fixture.controller.move(1)).toBe(true);
    expect(document.activeElement).toBe(sidebar.button);
  });

  it("restores the last focused control and falls back when it is removed", () => {
    using fixture = setup();
    fixture.area("sidebar", 0);
    const composer = fixture.area("composer", 2);
    const remembered = document.createElement("button");
    remembered.textContent = "remembered";
    composer.element.append(remembered);
    remembered.focus();
    fixture.controller.move(-1);
    fixture.controller.move(1);
    expect(document.activeElement).toBe(remembered);
    fixture.controller.move(-1);
    remembered.remove();
    fixture.controller.move(1);
    expect(document.activeElement).toBe(composer.button);
  });

  it("keeps focus inside a dialog or an open popup", () => {
    using fixture = setup();
    fixture.area("sidebar", 0);
    fixture.area("panel", 3);
    const dialog = fixture.append('<div role="dialog" tabindex="-1">Confirm</div>');
    dialog.focus();
    expect(fixture.controller.move(1)).toBe(false);
    expect(document.activeElement).toBe(dialog);
    dialog.remove();

    const popup = fixture.append(
      '<div role="listbox" data-slot="select-popup"><button role="option">Choice</button></div>',
    );
    const choice = popup.querySelector("button")!;
    choice.focus();
    expect(fixture.controller.move(1)).toBe(false);
    expect(document.activeElement).toBe(choice);
  });

  it("keeps moving while a non-modal notification is visible", () => {
    using fixture = setup();
    const composer = fixture.area("composer", 2);
    const panel = fixture.area("panel", 4);
    fixture.append(
      '<div data-slot="toast-viewport"><div role="dialog" aria-modal="false" tabindex="0">Update available</div></div>',
    );
    composer.button.focus();
    expect(fixture.controller.move(1)).toBe(true);
    expect(document.activeElement).toBe(panel.button);
  });

  it("moves only between the areas of an open Settings modal", () => {
    using fixture = setup();
    fixture.area("sidebar", 0);
    fixture.area("composer", 2);
    const modal = fixture.append('<div role="dialog" data-app-modal=""></div>');
    const nav = fixture.area("settings-nav", 0, modal);
    const content = fixture.area("settings", 1, modal);
    nav.button.focus();
    expect(fixture.controller.move(1)).toBe(true);
    expect(document.activeElement).toBe(content.button);
    expect(fixture.controller.move(1)).toBe(true);
    expect(document.activeElement).toBe(nav.button);
  });

  it("keeps moving while a shortcut recorder is on the page but not focused", () => {
    using fixture = setup();
    const nav = fixture.area("settings-nav", 0);
    const content = fixture.area("settings", 1);
    fixture.append('<button data-keybinding-capture="">Record shortcut</button>');
    nav.button.focus();
    expect(fixture.controller.move(1)).toBe(true);
    expect(document.activeElement).toBe(content.button);
  });

  it("brings a restored control back into view inside its own list", () => {
    using fixture = setup();
    const sidebar = fixture.area("sidebar", 0);
    const list = document.createElement("div");
    list.style.cssText = "height: 50px; overflow-y: auto";
    const spacer = document.createElement("div");
    spacer.style.height = "400px";
    const row = document.createElement("button");
    row.textContent = "Last thread";
    list.append(spacer, row);
    sidebar.element.append(list);
    const composer = fixture.area("composer", 2);
    row.focus();
    fixture.controller.move(1);
    expect(document.activeElement).toBe(composer.button);
    list.scrollTop = 0;
    fixture.controller.move(-1);
    expect(document.activeElement).toBe(row);
    expect(list.scrollTop).toBeGreaterThan(0);
  });

  it("reveals a restored control through nested scrolling lists", () => {
    using fixture = setup();
    const settings = fixture.area("settings", 1);
    const page = document.createElement("div");
    page.style.cssText = "height: 80px; overflow-y: auto";
    const inner = document.createElement("div");
    inner.style.cssText = "height: 60px; overflow-y: auto";
    const field = document.createElement("button");
    field.textContent = "Provider field";
    inner.append(Object.assign(document.createElement("div"), { style: "height: 200px" }), field);
    page.append(inner, Object.assign(document.createElement("div"), { style: "height: 400px" }));
    settings.element.append(page);
    const nav = fixture.area("settings-nav", 0);
    field.focus();
    fixture.controller.move(-1);
    expect(document.activeElement).toBe(nav.button);
    inner.scrollTop = 0;
    page.scrollTop = 300;
    fixture.controller.move(1);
    expect(document.activeElement).toBe(field);
    const box = page.getBoundingClientRect();
    const rect = field.getBoundingClientRect();
    expect(rect.bottom > box.top && rect.top < box.bottom).toBe(true);
  });

  it("does not scroll the conversation to an old control", () => {
    using fixture = setup();
    const conversation = fixture.area("conversation", 1);
    const timeline = document.createElement("div");
    timeline.style.cssText = "height: 50px; overflow-y: auto";
    const copy = document.createElement("button");
    copy.textContent = "Copy";
    timeline.append(copy, Object.assign(document.createElement("div"), { style: "height: 400px" }));
    conversation.element.append(timeline);
    const composer = fixture.area("composer", 2);
    copy.focus();
    fixture.controller.move(1);
    expect(document.activeElement).toBe(composer.button);
    // Live follow moved the timeline to the newest output.
    timeline.scrollTop = 300;
    fixture.controller.move(-1);
    expect(document.activeElement).toBe(conversation.element);
    expect(timeline.scrollTop).toBe(300);
  });

  it("returns focus to the area when its focused control disappears", async () => {
    using fixture = setup();
    const panel = fixture.area("panel", 3);
    const tab = document.createElement("button");
    tab.textContent = "Files tab";
    panel.element.append(tab);
    tab.focus();
    tab.remove();
    await vi.waitFor(() => expect(document.activeElement).toBe(panel.button));
  });

  it.each([
    ["side chat prompt", "removed"],
    ["side chat Send button", "disabled"],
    ["main Send button", "disabled"],
  ])("keeps recovery from a %s that is %s in its own chat", async (source, change) => {
    using fixture = setup();
    // The main chat comes first in DOM order; a side chat reuses its area names and labels.
    const chat = (parent: HTMLElement) => {
      const conversation = fixture.area("conversation", 1, parent);
      const composer = fixture.area("composer", 2, parent);
      const send = document.createElement("button");
      send.setAttribute("aria-label", "Send message");
      composer.element.append(send);
      return { conversation, composer, send };
    };
    const main = chat(fixture.append("<div></div>"));
    const pane = fixture.append("<div data-side-chat-pane></div>");
    const side = chat(pane);
    const own = source.startsWith("main") ? main : side;
    const control = source.endsWith("prompt")
      ? own.conversation.element.appendChild(document.createElement("button"))
      : own.send;
    control.focus();
    if (change === "disabled") control.disabled = true;
    else control.remove();
    await vi.waitFor(() => expect(document.activeElement).toBe(own.composer.button));
  });

  it("falls back to the main content when the whole area disappears", async () => {
    using fixture = setup();
    const composer = fixture.area("composer", 2);
    const details = fixture.area("details", 3);
    details.button.focus();
    details.element.hidden = true;
    await vi.waitFor(() => expect(document.activeElement).toBe(composer.button));
  });

  it("visits a side chat's areas in the panel's place in the cycle", () => {
    using fixture = setup();
    const sidebar = fixture.area("sidebar", 0);
    const conversation = fixture.area("conversation", 1);
    const composer = fixture.area("composer", 2);
    const panel = fixture.area("panel", 4);
    const pane = panel.element.appendChild(document.createElement("div"));
    const sideConversation = fixture.area("conversation", 1, pane);
    const sideComposer = fixture.area("composer", 2, pane);
    const terminal = fixture.area("terminal", 5);
    const cycle = [
      sidebar.button,
      conversation.element,
      composer.button,
      sideConversation.element,
      sideComposer.button,
      panel.button,
      terminal.button,
    ];
    sidebar.button.focus();
    for (const expected of [...cycle.slice(1), sidebar.button]) {
      fixture.controller.move(1);
      expect(document.activeElement).toBe(expected);
    }
    for (const expected of cycle.toReversed()) {
      fixture.controller.move(-1);
      expect(document.activeElement).toBe(expected);
    }
  });

  it("leaves lost focus to a requested panel that is still loading", async () => {
    using _timers = fakeTimers();
    using fixture = setup();
    const composer = fixture.area("composer", 2);
    const panel = fixture.area("panel", 3);
    const surface = document.createElement("div");
    surface.dataset.rightPanelSurfaceContent = "";
    panel.element.append(surface);
    const visited = vi.fn();
    composer.button.addEventListener("focus", visited);

    panel.button.focus();
    fixture.controller.request({ area: "panel" });
    panel.button.remove();
    vi.advanceTimersByTime(100);
    expect(visited).not.toHaveBeenCalled();

    const loaded = document.createElement("button");
    surface.append(loaded);
    await vi.advanceTimersByTimeAsync(100);
    expect(document.activeElement).toBe(loaded);
  });

  it("recovers focus lost during a request when a key press cancels the request", async () => {
    using _timers = fakeTimers();
    using fixture = setup();
    const composer = fixture.area("composer", 2);
    const details = fixture.area("details", 3);

    details.button.focus();
    fixture.controller.request({ area: "panel" });
    details.button.remove();
    await vi.advanceTimersByTimeAsync(100);
    expect(document.activeElement).toBe(document.body);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    await vi.advanceTimersByTimeAsync(2100);

    expect(document.activeElement).not.toBe(document.body);
    expect([composer.element, details.element]).toContain(
      document.activeElement?.closest("[data-workspace-area]"),
    );
  });

  it("recovers focus lost during a request once the request times out", async () => {
    using _timers = fakeTimers();
    using fixture = setup();
    const composer = fixture.area("composer", 2);
    const details = fixture.area("details", 3);

    details.button.focus();
    fixture.controller.request({ area: "panel" });
    details.button.remove();
    await vi.advanceTimersByTimeAsync(2100);

    expect(document.activeElement).not.toBe(document.body);
    expect([composer.element, details.element]).toContain(
      document.activeElement?.closest("[data-workspace-area]"),
    );
  });

  it("waits for the selected tab's content while a kept document panel stays mounted", () => {
    using fixture = setup();
    const panel = fixture.area("panel", 3);
    const content = document.createElement("div");
    content.setAttribute("data-right-panel-surface-content", "");
    const kept = document.createElement("div");
    kept.setAttribute("data-right-panel-kept-surface", "");
    kept.inert = true;
    kept.append(document.createElement("button"));
    const loading = document.createElement("div");
    loading.setAttribute("data-right-panel-kept-surface", "");
    content.append(kept, loading);
    panel.element.append(content);
    expect(fixture.controller.focus("panel")).toBe(false);
    expect(document.activeElement).toBe(document.body);
    const loaded = document.createElement("button");
    loading.append(loaded);
    expect(fixture.controller.focus("panel")).toBe(true);
    expect(kept.contains(document.activeElement)).toBe(false);
  });

  it("waits for a requested area to mount", async () => {
    using fixture = setup();
    fixture.area("composer", 2);
    fixture.controller.request({ area: "pull-requests" });
    const list = fixture.area("pull-requests", 1);
    await vi.waitFor(() => expect(document.activeElement).toBe(list.button));
  });

  it("keeps focus on a control that React remounted elsewhere", async () => {
    using fixture = setup();
    fixture.area("composer", 2);
    const header = fixture.append("<header></header>");
    const toggle = document.createElement("button");
    toggle.setAttribute("aria-label", "Toggle right panel");
    header.append(toggle);
    toggle.focus();
    const moved = toggle.cloneNode() as HTMLButtonElement;
    toggle.remove();
    header.append(moved);
    await vi.waitFor(() => expect(document.activeElement).toBe(moved));
  });

  it("recovers focus inside an open dialog when its action disables", async () => {
    using fixture = setup();
    const composer = fixture.area("composer", 2);
    const dialog = fixture.append('<div role="dialog" tabindex="-1"><button>Save</button></div>');
    const button = dialog.querySelector("button")!;
    button.focus();
    button.disabled = true;
    await vi.waitFor(() => expect(document.activeElement).toBe(dialog));

    dialog.removeAttribute("tabindex");
    button.disabled = false;
    button.focus();
    button.disabled = true;
    await vi.waitFor(() => expect(document.activeElement).toBe(composer.button));
  });

  it("keeps moving while a hover popup without focus is open", () => {
    using fixture = setup();
    const composer = fixture.area("composer", 2);
    const terminal = fixture.area("terminal", 4);
    fixture.append('<div data-slot="popover-popup">New split terminal</div>');
    composer.button.focus();
    expect(fixture.controller.move(1)).toBe(true);
    expect(document.activeElement).toBe(terminal.button);
  });
});
