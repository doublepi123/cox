import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  applyTerminalAttachStreamEvent,
  INITIAL_TERMINAL_OUTPUT_CURSOR,
  nextTerminalAttachSeedState,
} from "@t3tools/client-runtime/state/terminal";
import { setLanguagePreference } from "../../i18n";
import { synchronizeTerminalSession } from "../../components/ThreadTerminalDrawer";
import { extractTerminalLinks } from "../../terminal-links";

import { GhosttyTerminalCore, type GhosttyCell, type GhosttyRow } from "./core";
import { TerminalTouchModifiers } from "./touchModifiers";
import {
  advanceTerminalSelectionClickSequence,
  applyTerminalCopyEvent,
  clearPrimedTerminalCopyInput,
  isTerminalCompositionKey,
  isTerminalCopyShortcut,
  primeTerminalCopyInput,
  resolveTerminalMouseData,
  terminalLinkAtPositionWithRange,
  terminalContentOriginY,
  terminalSelectionAutoscrollRows,
  terminalWheelDeltaRows,
  GhosttyTerminalSurface,
  type GhosttyTerminalSurfaceOptions,
  type TerminalKeyPress,
} from "./surface";

vi.mock("./vendor/ghostty-vt.wasm?url", async () => ({
  default: (await import("./vendor/ghostty-vt.wasm?inline")).default,
}));
vi.mock("./vendor/ghostty-write-pty.wasm?url&no-inline", async () => ({
  default: (await import("./vendor/ghostty-write-pty.wasm?inline")).default,
}));
vi.mock("../../terminal-links", async (importOriginal) => {
  const links = await importOriginal<typeof import("../../terminal-links")>();
  return { ...links, extractTerminalLinks: vi.fn(links.extractTerminalLinks) };
});

describe("GhosttyTerminalSurface visibility", () => {
  it("shows IME preedit at the cursor and sends only the committed text", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create();
    surface.focus();
    surface.write("ab");
    harness.flushFrame();
    const input = surface.input as unknown as { value: string; style: Record<string, string> };

    surface.input.dispatchEvent(new Event("compositionstart"));
    input.value = "にほ";
    surface.input.dispatchEvent(new Event("input"));
    harness.flushFrame();
    expect(input.style.opacity).toBe("1");
    expect(input.style.left).toBe(`${4 + 2 * 8}px`);
    expect(input.style.width).toBe("17px");
    expect(harness.onData).not.toHaveBeenCalled();

    input.value = "日本";
    surface.input.dispatchEvent(Object.assign(new Event("compositionend"), { data: "日本" }));
    expect(input.style.opacity).toBe("0");
    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual(["日本"]);
  });

  it("copies on Ctrl+Shift+C when a non-Latin layout reports another letter on KeyC", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    Object.assign(surface.input, { select() {} });
    const execCommand = vi.fn(() => true);
    Object.assign(document, { execCommand });
    surface.write("SELECTED_OUTPUT");
    surface.selectAll();
    const format = vi.spyOn(GhosttyTerminalCore.prototype, "selectionText");
    key(surface, "С", "KeyC", { ctrlKey: true, shiftKey: true });
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(format).toHaveBeenCalledTimes(1);

    format.mockClear();
    const setData = vi.fn();
    surface.input.dispatchEvent(
      Object.assign(new Event("copy", { cancelable: true }), {
        clipboardData: { setData },
      }),
    );
    expect(setData).toHaveBeenCalledWith("text/plain", "SELECTED_OUTPUT");
    expect(format).toHaveBeenCalledTimes(1);
    expect(harness.onData).not.toHaveBeenCalled();
  });

  const surfaces = new Set<GhosttyTerminalSurface>();

  function key(
    surface: GhosttyTerminalSurface,
    key: string,
    code: string,
    modifiers: Partial<
      Pick<
        KeyboardEvent,
        | "altKey"
        | "ctrlKey"
        | "metaKey"
        | "shiftKey"
        | "isComposing"
        | "repeat"
        | "keyCode"
        | "getModifierState"
      >
    > = {},
    type = "keydown",
    target: EventTarget = surface.input,
  ) {
    const event = Object.assign(new Event(type, { cancelable: true }), {
      key,
      code,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      isComposing: false,
      repeat: false,
      keyCode: 0,
      getModifierState: () => false,
      ...modifiers,
    });
    target.dispatchEvent(event);
    return event;
  }

  function createHarness() {
    vi.useFakeTimers();
    const frames = new Map<number, FrameRequestCallback>();
    const resizeTargets = new Map<(entries: { target: Element }[]) => void, Set<Element>>();
    const paint = vi.fn((_operation: string, _args: ReadonlyArray<unknown>) => {});
    let frameId = 0;
    // A layout read after a DOM write in the same task forces a synchronous browser layout.
    const layout = { dirty: false, forced: 0 };
    const readLayout = <T>(value: T) => {
      if (layout.dirty) layout.forced += 1;
      layout.dirty = false;
      return value;
    };
    const requestFrame = vi.fn((callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });

    class TerminalTestElement extends EventTarget {
      style = new Proxy<Record<string, string>>(
        {},
        {
          set(target, property: string, value: string) {
            layout.dirty = true;
            target[property] = value;
            return true;
          },
        },
      );
      parentElement: TerminalTestElement | null = null;
      width = 300;
      height = 150;
      value = "";
      selectionStart = 0;
      selectionEnd = 0;
      className = "";
      id = "";
      children: TerminalTestElement[] = [];
      private readonly captures = new Set<number>();

      private readonly attributes = new Map<string, string>();
      private text = "";
      private isHidden = false;

      get clientWidth() {
        return readLayout(168);
      }
      get clientHeight() {
        return readLayout(104);
      }
      get textContent() {
        return this.text;
      }
      set textContent(text: string) {
        layout.dirty = true;
        this.text = text;
      }
      get hidden() {
        return this.isHidden;
      }
      set hidden(hidden: boolean) {
        layout.dirty = true;
        this.isHidden = hidden;
      }
      setAttribute(name: string, value: string) {
        layout.dirty = true;
        this.attributes.set(name, value);
      }
      getAttribute(name: string) {
        return this.attributes.get(name) ?? null;
      }
      setSelectionRange(start: number, end: number) {
        this.selectionStart = start;
        this.selectionEnd = end;
      }
      append(...children: TerminalTestElement[]) {
        for (const child of children) child.parentElement = this;
      }
      replaceChildren(...children: TerminalTestElement[]) {
        this.children = children;
        this.append(...children);
      }
      remove() {
        this.parentElement = null;
      }
      getContext() {
        return context;
      }
      focus() {
        fakeDocument.activeElement = this;
        this.dispatchEvent(new Event("focus"));
      }
      setPointerCapture(pointerId: number) {
        this.captures.add(pointerId);
      }
      hasPointerCapture(pointerId: number) {
        return this.captures.has(pointerId);
      }
      releasePointerCapture(pointerId: number) {
        this.captures.delete(pointerId);
      }
      getBoundingClientRect() {
        return readLayout({ left: 0, top: 0, right: 168, bottom: 104, width: 168, height: 104 });
      }
    }

    const elements: TerminalTestElement[] = [];
    const canvas = new TerminalTestElement();
    const mount = new TerminalTestElement();
    const context = {
      canvas,
      beginPath() {},
      clip() {},
      rect() {},
      resetTransform() {},
      restore() {},
      save() {},
      setTransform() {},
      fillRect: (...args: number[]) => paint("fillRect", args),
      strokeRect: (...args: number[]) => paint("strokeRect", args),
      fillText: (...args: [string, number, number, number?]) => paint("fillText", args),
      measureText: (text: string) => ({
        width: text.length * 8,
        actualBoundingBoxAscent: 9,
        actualBoundingBoxDescent: 3,
      }),
    };
    const fakeDocument = {
      activeElement: null as TerminalTestElement | null,
      documentElement: { lang: "" },
      createElement: (tag: string) => {
        if (tag === "canvas") return canvas;
        const element = new TerminalTestElement();
        elements.push(element);
        return element;
      },
      fonts: Object.assign(new EventTarget(), { load: async () => [], add() {} }),
    };
    vi.stubGlobal("document", fakeDocument);
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        devicePixelRatio: 1,
        innerHeight: 104,
        requestAnimationFrame: requestFrame,
        cancelAnimationFrame: (id: number) => frames.delete(id),
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
      }),
    );
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: (entries: { target: Element }[]) => void) {
          resizeTargets.set(callback, new Set());
        }
        observe(target: Element) {
          resizeTargets.get(this.callback)?.add(target);
        }
        unobserve(target: Element) {
          resizeTargets.get(this.callback)?.delete(target);
        }
        disconnect() {
          resizeTargets.delete(this.callback);
        }
      },
    );
    const snapshot = vi.spyOn(GhosttyTerminalCore.prototype, "snapshot");
    const onData = vi.fn<(data: string) => void>();
    return {
      canvas,
      mount,
      frames,
      paint,
      requestFrame,
      snapshot,
      onData,
      layout,
      elements,
      get renderedSnapshot() {
        const result = snapshot.mock.results.at(-1);
        if (result?.type !== "return") throw new Error("No terminal snapshot was rendered");
        return result.value;
      },
      flushFrame() {
        const queued = [...frames.values()];
        frames.clear();
        // The browser lays out between frames, so a frame starts clean.
        layout.dirty = false;
        for (const callback of queued) callback(0);
      },
      resize() {
        for (const [callback, targets] of resizeTargets) {
          callback([...targets].map((target) => ({ target })));
        }
      },
      pointer(
        type: string,
        clientX: number,
        buttons: number,
        modifiers: boolean | Partial<Pick<MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">> = {},
        button = 0,
        clientY = 5,
      ) {
        canvas.dispatchEvent(
          Object.assign(
            Object.defineProperty(new Event(type, { cancelable: true }), "timeStamp", {
              value: 0,
            }),
            {
              clientX,
              clientY,
              pointerId: 1,
              button,
              buttons,
              ...(typeof modifiers === "boolean" ? { shiftKey: modifiers } : modifiers),
            },
          ),
        );
      },
      touch(type: string, clientY: number, pointerId = 2) {
        canvas.dispatchEvent(
          Object.assign(new Event(type, { cancelable: true }), {
            clientX: 40,
            clientY,
            pointerId,
            pointerType: "touch",
            isPrimary: pointerId === 2,
            button: 0,
            buttons: type === "pointerup" ? 0 : 1,
            shiftKey: false,
          }),
        );
      },
      async create(options: Partial<GhosttyTerminalSurfaceOptions> = {}) {
        const surface = await GhosttyTerminalSurface.create(mount as unknown as HTMLElement, {
          theme: {
            foreground: { r: 255, g: 255, b: 255 },
            background: { r: 0, g: 0, b: 0 },
            cursor: { r: 255, g: 255, b: 255 },
          },
          onData,
          onResize() {},
          onSelectionChange() {},
          beforeKey: () => false,
          onLinkActivate() {},
          ...options,
          get visible() {
            return options.visible ?? true;
          },
        });
        surfaces.add(surface);
        return surface;
      },
    };
  }

  it("sends nothing for Ctrl+Shift+C or Ctrl+Insert without a selection but keeps Ctrl+C", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    key(surface, "C", "KeyC", { ctrlKey: true, shiftKey: true });
    key(surface, "Insert", "Insert", { ctrlKey: true });
    expect(harness.onData).not.toHaveBeenCalled();
    key(surface, "c", "KeyC", { ctrlKey: true });
    key(surface, "Insert", "Insert", { ctrlKey: true, altKey: true });
    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual(["\x03", "\x1b[2;7~"]);
  });

  it("sends Ctrl+Alt+C to the terminal program even with a selection", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    Object.assign(surface.input, { select() {} });
    surface.write("selected");
    surface.selectAll();
    key(surface, "c", "KeyC", { ctrlKey: true, altKey: true });
    expect(harness.onData.mock.calls).toEqual([["\x1b\x03"]]);
    expect(surface.getSelection()).toBe("selected");
  });

  it("sends nothing for Cmd+C on macOS without a selection", async () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    key(surface, "c", "KeyC", { metaKey: true });
    expect(harness.onData).not.toHaveBeenCalled();
  });

  afterEach(() => {
    for (const surface of surfaces) surface.dispose();
    surfaces.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("exposes rendered text for browse mode without leaking concealed cells", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("界ok\r\n\x1b[8msecret\x1b[28m!");
    harness.flushFrame();
    const output = harness.mount.children.find((child) => child.className === "sr-only");
    expect(output?.textContent).toBe("界ok\n      !");
    const wrapped = "x".repeat(harness.renderedSnapshot.cols + 1);
    surface.resetAndWrite(wrapped);
    harness.flushFrame();
    expect(output?.textContent).toBe(wrapped);
  });

  it("holds the cursor's line and caret in the focused input, but never while text arrives in it", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    const input = surface.input as unknown as {
      value: string;
      selectionStart: number;
      selectionEnd: number;
    };
    const description = harness.mount.children.find((child) => child.id.length > 0);
    const announcement = harness.mount.children.filter((child) => child.className === "sr-only")[1];
    surface.focus();
    surface.write("$ echo hi");
    harness.flushFrame();
    expect([input.value, description?.textContent]).toEqual(["", "$ echo hi"]);

    key(surface, "ArrowLeft", "ArrowLeft");
    surface.write("\b");
    harness.flushFrame();
    expect([input.value, input.selectionStart, input.selectionEnd]).toEqual(["$ echo hi", 8, 8]);
    expect(description?.textContent).toBe("");
    expect(announcement?.textContent).toBe("");

    key(surface, "ArrowUp", "ArrowUp");
    surface.write("\r\x1b[K$ echo 界 ");
    harness.flushFrame();
    expect([input.value, input.selectionStart]).toEqual(["$ echo 界 ", 9]);
    expect(announcement?.textContent).toBe("$ echo 界 ");
    surface.write("x");
    harness.flushFrame();
    expect(announcement?.textContent).toBe("$ echo 界 ");
    key(surface, "x", "KeyX");
    expect(announcement?.textContent).toBe("");

    const wrapped = "x".repeat(harness.renderedSnapshot.cols + 2);
    surface.resetAndWrite(wrapped);
    harness.flushFrame();
    expect([input.value, input.selectionStart]).toEqual([wrapped, wrapped.length]);

    surface.input.dispatchEvent(new Event("beforeinput"));
    expect(input.value).toBe("");
    input.value = "@";
    surface.input.dispatchEvent(new Event("input"));
    expect(harness.onData.mock.calls.at(-1)).toEqual(["@"]);
    surface.write("@");
    harness.flushFrame();
    expect(input.value).toBe(`${wrapped}@`);

    key(surface, "Unidentified", "", { keyCode: 229 });
    expect(input.value).toBe("");
    surface.write("y");
    harness.flushFrame();
    expect([input.value, description?.textContent]).toEqual(["", `${wrapped}@y`]);

    key(surface, "ArrowLeft", "ArrowLeft");
    harness.flushFrame();
    expect(input.value).toBe(`${wrapped}@y`);
    surface.input.dispatchEvent(new Event("blur"));
    harness.flushFrame();
    expect([input.value, description?.textContent]).toEqual(["", ""]);
  });

  it("announces a recalled line redrawn over several frames, but not a full-screen program", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    const announcement = harness.mount.children.filter((child) => child.className === "sr-only")[1];
    surface.focus();
    surface.write("> ");
    harness.flushFrame();

    key(surface, "ArrowUp", "ArrowUp");
    surface.write("\x1b[1G");
    harness.flushFrame();
    surface.write("\x1b[0J");
    harness.flushFrame();
    expect(announcement?.textContent).toBe("");
    surface.write("> echo hi\x1b[10G");
    harness.flushFrame();
    expect(announcement?.textContent).toBe("> echo hi");

    key(surface, "ArrowUp", "ArrowUp");
    surface.write("\x1b[?1049hvim");
    harness.flushFrame();
    expect(announcement?.textContent).toBe("");
  });

  it("preserves shell Ctrl+A and ordinary application navigation", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    key(surface, "a", "KeyA", { ctrlKey: true });
    key(surface, "PageUp", "PageUp");
    key(surface, "PageDown", "PageDown");
    key(surface, "Home", "Home");
    key(surface, "End", "End");
    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual([
      "\x01",
      "\x1b[5~",
      "\x1b[6~",
      "\x1b[H",
      "\x1b[F",
    ]);
    expect(surface.hasSelection()).toBe(false);
  });

  it("leaves modified history keys with alternate-screen applications", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    surface.write("\x1b[?1049happ");
    key(surface, "PageUp", "PageUp", { shiftKey: true });
    key(surface, "End", "End", { ctrlKey: true, shiftKey: true });
    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual(["\x1b[5;2~", "\x1b[1;6F"]);
    surface.selectAll();
    expect(surface.getSelection()).toBe("app");
    surface.write("\x1b[?1049l");
    expect(surface.getSelection()).toBe("");
  });

  it("suppresses local shortcut releases in Kitty sessions, including read-only observers", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    surface.input.readOnly = true;
    surface.write("history\x1b[>31u");
    for (const [name, code, modifiers] of [
      ["PageUp", "PageUp", { shiftKey: true }],
      ["Home", "Home", { ctrlKey: true, shiftKey: true }],
      ["a", "KeyA", { ctrlKey: true, shiftKey: true }],
    ] as const) {
      key(surface, name, code, modifiers);
      key(surface, name, code, modifiers, "keyup");
    }
    expect(surface.getSelection()).toBe("history");
    expect(harness.onData).not.toHaveBeenCalled();

    key(surface, "PageUp", "PageUp");
    key(surface, "PageUp", "PageUp", {}, "keyup");
    expect(harness.onData).toHaveBeenCalledTimes(2);
    expect(harness.onData.mock.calls[1]?.[0]).toContain(":3");
  });

  it("reports Kitty releases only for presses encoded by this surface", async () => {
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    surface.write("\x1b[>11u");

    key(surface, "a", "KeyA");
    key(surface, "a", "KeyA", {}, "keyup");
    key(surface, "Control", "ControlLeft", { ctrlKey: true });
    // App capture stops Ctrl+D before it reaches the terminal input.
    key(surface, "d", "KeyD", { ctrlKey: true }, "keydown", window);
    key(surface, "d", "KeyD", { ctrlKey: true }, "keyup");
    key(surface, "Control", "ControlLeft", {}, "keyup");

    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual([
      "\x1b[97u",
      "\x1b[97;1:3u",
      "\x1b[57442;5u",
      "\x1b[57442;1:3u",
    ]);
  });

  it("encodes touch key taps like hardware presses, including application cursor mode", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.pressKey({ key: "Escape", code: "Escape" });
    surface.pressKey({ key: "Tab", code: "Tab" });
    surface.pressKey({ key: "c", code: "KeyC", ctrlKey: true });
    surface.pressKey({ key: "ArrowUp", code: "ArrowUp" });
    surface.pressKey({ key: "ArrowLeft", code: "ArrowLeft" });
    surface.write("\x1b[?1h");
    surface.pressKey({ key: "ArrowUp", code: "ArrowUp" });
    surface.write("\x1b[?1l\x1b[>11u");
    surface.pressKey({ key: "c", code: "KeyC", ctrlKey: true });

    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual([
      "\x1b",
      "\t",
      "\x03",
      "\x1b[A",
      "\x1b[D",
      "\x1bOA",
      "\x1b[99;5u",
      "\x1b[99;5:3u",
    ]);
  });

  it("consumes sticky Ctrl from soft input and keeps locked Ctrl across keydowns", async () => {
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    const modifiers = new TerminalTouchModifiers();
    surface.setTouchModifiers(modifiers);
    modifiers.tap("ctrl", 100);
    surface.input.value = "d";
    surface.input.dispatchEvent(Object.assign(new Event("input"), { inputType: "insertText" }));
    expect(modifiers.getSnapshot().ctrl).toBe("off");
    modifiers.tap("ctrl", 500);
    modifiers.tap("ctrl", 600);
    key(surface, "c", "KeyC");
    key(surface, "l", "KeyL");
    expect(modifiers.getSnapshot().ctrl).toBe("locked");
    modifiers.tap("ctrl", 700);
    modifiers.tap("alt", 800);
    surface.input.value = "f";
    surface.input.dispatchEvent(new Event("input"));

    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual([
      "\x04",
      "\x03",
      "\x0c",
      "\x1bf",
    ]);
    expect(modifiers.getSnapshot()).toEqual({ ctrl: "off", alt: "off" });
  });

  it("matches Ghostty printable ASCII for direct touch encoding and every text event path", async () => {
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    const oracle = await GhosttyTerminalCore.create(
      12,
      3,
      8,
      16,
      {
        foreground: { r: 255, g: 255, b: 255 },
        background: { r: 0, g: 0, b: 0 },
        cursor: { r: 255, g: 255, b: 255 },
      },
      () => {},
    );
    for (let code = 32; code <= 126; code += 1) {
      const character = String.fromCharCode(code);
      for (const mode of ["ctrl", "alt", "ctrl+alt"] as const) {
        const modifiers = new TerminalTouchModifiers();
        surface.setTouchModifiers(modifiers);
        const control = mode.includes("ctrl");
        const alternate = mode.includes("alt");
        const keyEvent: Parameters<GhosttyTerminalCore["encodeKey"]>[0] = {
          key: character,
          code: "",
          ctrlKey: control,
          altKey: alternate,
          metaKey: false,
          shiftKey: false,
          isComposing: false,
          repeat: false,
          getModifierState: () => false,
        };
        const expected = oracle.encodeKey(keyEvent);
        if (control) modifiers.tap("ctrl", 100);
        if (alternate) modifiers.tap("alt", 100);
        expect(modifiers.encode(character)).toBe(expected);
        expect(modifiers.getSnapshot()).toEqual({ ctrl: "off", alt: "off" });
        for (const route of ["keydown", "input", "compositionend"] as const) {
          if (control) modifiers.tap("ctrl", 100);
          if (alternate) modifiers.tap("alt", 100);
          harness.onData.mockClear();
          if (route === "keydown") {
            expect(key(surface, character, "").defaultPrevented).toBe(true);
          } else {
            if (route === "compositionend")
              surface.input.dispatchEvent(new Event("compositionstart"));
            surface.input.value = character;
            surface.input.dispatchEvent(
              Object.assign(new Event(route), { data: character, inputType: "insertText" }),
            );
          }
          expect(harness.onData.mock.calls).toEqual([[expected]]);
          expect(modifiers.getSnapshot()).toEqual({ ctrl: "off", alt: "off" });
        }
      }
    }
    oracle.dispose();

    const modifiers = new TerminalTouchModifiers();
    surface.setTouchModifiers(modifiers);
    for (const [character, expected] of [
      ["2", "\x00"],
      ["/", "\x1f"],
      [" ", "\x00"],
      ["@", "\x00"],
      ["?", "\x7f"],
      ["!", "\x1b[33;5u"],
    ] as const) {
      modifiers.tap("ctrl", 100);
      expect(modifiers.encode(character)).toBe(expected);
      modifiers.tap("ctrl", 100);
      surface.input.value = character;
      surface.input.dispatchEvent(Object.assign(new Event("input"), { inputType: "insertText" }));
      expect(harness.onData.mock.calls.at(-1)).toEqual([expected]);
      expect(modifiers.getSnapshot().ctrl).toBe("off");
    }

    modifiers.tap("ctrl", 500);
    modifiers.tap("ctrl", 600);
    surface.input.value = "?";
    surface.input.dispatchEvent(new Event("input"));
    expect(harness.onData.mock.calls.at(-1)).toEqual(["\x7f"]);
    expect(modifiers.getSnapshot().ctrl).toBe("locked");
  });

  it("uses the terminal keyboard mode for touch Ctrl on every text event path", async () => {
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    const modifiers = new TerminalTouchModifiers();
    surface.setTouchModifiers(modifiers);
    surface.write("\x1b[>11u");

    for (const route of ["keydown", "input", "compositionend"] as const) {
      modifiers.tap("ctrl", 100);
      if (route === "keydown") {
        key(surface, "2", "");
      } else {
        surface.input.value = "2";
        surface.input.dispatchEvent(Object.assign(new Event(route), { data: "2" }));
      }
      expect(harness.onData.mock.calls.at(-1)).toEqual(["\x1b[50;5u"]);
      expect(modifiers.getSnapshot().ctrl).toBe("off");
    }
  });

  it("waits for IME commit and suppresses its duplicate input with a sticky modifier", async () => {
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    const modifiers = new TerminalTouchModifiers();
    surface.setTouchModifiers(modifiers);
    modifiers.tap("ctrl", 100);
    surface.input.dispatchEvent(new Event("compositionstart"));
    key(surface, "Process", "", { keyCode: 229, isComposing: true });
    surface.input.value = "d";
    surface.input.dispatchEvent(Object.assign(new Event("input"), { isComposing: true }));
    surface.input.dispatchEvent(Object.assign(new Event("compositionend"), { data: "d" }));
    surface.input.dispatchEvent(
      Object.assign(new Event("input"), { data: "d", inputType: "insertFromComposition" }),
    );

    expect(harness.onData.mock.calls).toEqual([["\x04"]]);
    expect(modifiers.getSnapshot().ctrl).toBe("off");
  });

  it("scrolls history with one finger and leaves a second finger free to pinch", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write(Array.from({ length: 50 }, (_, index) => `row ${index}\r\n`).join(""));
    harness.flushFrame();
    expect(surface.isAtBottom()).toBe(true);
    harness.touch("pointerdown", 20);
    harness.touch("pointermove", 80);
    harness.touch("pointerup", 80);
    harness.flushFrame();
    expect(surface.isAtBottom()).toBe(false);
    const scrolled = harness.renderedSnapshot.rowData;
    harness.touch("pointerdown", 20);
    harness.touch("pointerdown", 25, 3);
    harness.touch("pointermove", 80);
    harness.touch("pointerup", 80);
    harness.flushFrame();
    expect(harness.renderedSnapshot.rowData).toEqual(scrolled);
    expect(harness.onData).not.toHaveBeenCalled();
  });

  it("sends exactly what the matching hardware key events send for every touch key", async () => {
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    const presses: TerminalKeyPress[] = [
      { key: "Escape", code: "Escape" },
      { key: "Tab", code: "Tab" },
      { key: "c", code: "KeyC", ctrlKey: true },
      { key: "ArrowUp", code: "ArrowUp" },
      { key: "ArrowDown", code: "ArrowDown" },
      { key: "ArrowLeft", code: "ArrowLeft" },
      { key: "ArrowRight", code: "ArrowRight" },
    ];
    const sent = () => {
      const data = harness.onData.mock.calls.map(([chunk]) => chunk);
      harness.onData.mockClear();
      return data;
    };
    for (const mode of ["", "\x1b[?1h", "\x1b[?1l\x1b[>11u", "\x1b[?1h\x1b[>31u"]) {
      surface.write(mode);
      for (const press of presses) {
        key(surface, press.key, press.code, press);
        key(surface, press.key, press.code, press, "keyup");
        const hardware = sent();
        surface.pressKey(press);
        expect(hardware.length).toBeGreaterThan(0);
        expect(sent()).toEqual(hardware);
      }
    }
  });

  it("keeps a held Kitty press through focus changes and an app-consumed repeat", async () => {
    const harness = createHarness();
    let consumeRepeat = false;
    const surface = await harness.create({ beforeKey: () => !consumeRepeat });
    surface.write("\x1b[>11u");

    key(surface, "a", "KeyA");
    key(surface, "a", "KeyA", { repeat: true });
    surface.input.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
    surface.input.dispatchEvent(new Event("focus"));
    consumeRepeat = true;
    key(surface, "a", "KeyA", { repeat: true });
    key(surface, "a", "KeyA", {}, "keyup");

    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual([
      "\x1b[97u",
      "\x1b[97;1:2u",
      "\x1b[97;1:3u",
    ]);
  });

  it("keeps mouse clicks in the shared grid when the local pane is wider", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.setSharedGrid({ cols: 10, rows: 4 });
    surface.write("\x1b[?1000h\x1b[?1006h");
    harness.flushFrame();
    harness.pointer("pointerdown", 125, 1);
    harness.pointer("pointerup", 125, 0);
    expect(harness.onData.mock.calls).toEqual([["\x1b[<0;10;1M"], ["\x1b[<0;10;1m"]]);
  });

  it("reports focus transitions only while DEC 1004 is enabled", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create();
    const blur = () => surface.input.dispatchEvent(new Event("blur"));
    const reports = () => harness.onData.mock.calls.map(([data]) => data);

    surface.write("\x1b[?1004h");
    surface.focus();
    surface.focus();
    blur();
    blur();
    expect(reports()).toEqual(["\x1b[I", "\x1b[O"]);

    harness.onData.mockClear();
    surface.write("\x1b[?1004l");
    surface.focus();
    blur();
    expect(reports()).toEqual([]);
  });

  it("updates terminal labels during and after surface creation", async () => {
    const harness = createHarness();
    setLanguagePreference("en");
    const pending = harness.create();
    try {
      const input = harness.mount.children.find((child) => child.className === "t3-ghostty-input");
      const scrollbar = harness.mount.children.find(
        (child) => child.getAttribute("role") === "scrollbar",
      );
      expect(input?.getAttribute("aria-label")).toBe("Terminal input");
      expect(scrollbar?.getAttribute("aria-label")).toBe("Terminal scrollback");
      setLanguagePreference("zh");
      expect(input?.getAttribute("aria-label")).toBe("终端输入");
      expect(scrollbar?.getAttribute("aria-label")).toBe("终端滚动历史");
      const surface = await pending;
      expect(surface.input.getAttribute("aria-label")).toBe("终端输入");
      setLanguagePreference("en");
      expect(input?.getAttribute("aria-label")).toBe("Terminal input");
      expect(scrollbar?.getAttribute("aria-label")).toBe("Terminal scrollback");
      surface.dispose();
      setLanguagePreference("zh");
      expect(input?.getAttribute("aria-label")).toBe("Terminal input");
    } finally {
      await pending;
      setLanguagePreference("system");
    }
  });

  it("reports the blur of an input focused while the surface was still loading", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const pending = harness.create();
    harness.mount.children.find((child) => child.className === "t3-ghostty-input")?.focus();
    const surface = await pending;

    surface.write("\x1b[?1004h");
    surface.input.dispatchEvent(new Event("blur"));
    expect(harness.onData.mock.calls.map(([data]) => data)).toEqual(["\x1b[O"]);
  });

  it("honors host interception, IME candidates, and AltGr before local shortcuts", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    let allow = false;
    const surface = await harness.create({ beforeKey: () => allow });
    surface.write("hello\x1b[>31u");
    key(surface, "a", "KeyA", { ctrlKey: true, shiftKey: true });
    key(surface, "a", "KeyA", {}, "keyup");
    expect(surface.hasSelection()).toBe(false);
    allow = true;
    surface.input.value = "候補";
    key(surface, "a", "KeyA", { ctrlKey: true, shiftKey: true, isComposing: true });
    key(surface, "a", "KeyA", {}, "keyup");
    key(surface, "a", "KeyA", { ctrlKey: true, shiftKey: true, keyCode: 229 });
    key(surface, "a", "KeyA", {}, "keyup");
    key(surface, "a", "KeyA", {
      ctrlKey: true,
      shiftKey: true,
      altKey: true,
      getModifierState: (modifier) => modifier === "AltGraph",
    });
    key(surface, "a", "KeyA", {}, "keyup");
    expect(surface.input.value).toBe("候補");
    expect(surface.hasSelection()).toBe(false);
    expect(harness.onData).not.toHaveBeenCalled();
  });

  function paste(surface: GhosttyTerminalSurface, text: string) {
    surface.input.dispatchEvent(
      Object.assign(new Event("paste", { cancelable: true }), {
        clipboardData: { getData: () => text },
      }),
    );
  }

  it.each(["native", "clipboard", "unsupported permission"])(
    "pastes once when %s arrives first",
    async (first) => {
      const harness = createHarness();
      const read = Promise.resolve("echo hi");
      const readText = vi.fn(() => read);
      vi.stubGlobal("navigator", {
        platform: "MacIntel",
        clipboard: { readText },
        permissions: {
          query: () =>
            first === "unsupported permission"
              ? Promise.reject(new TypeError("Unsupported permission"))
              : Promise.resolve({ state: "granted" }),
        },
      });
      const surface = await harness.create({ beforeKey: () => true });

      key(surface, "v", "KeyV", { metaKey: true });
      if (first === "native") paste(surface, "echo hi");
      await vi.advanceTimersByTimeAsync(0);
      await read;
      if (first !== "native") paste(surface, "echo hi");

      expect(harness.onData.mock.calls).toEqual([["echo hi"]]);
      expect(readText).toHaveBeenCalledTimes(first === "clipboard" ? 1 : 0);
    },
  );

  it.each(["V keyup", "blur", "Meta keyup without V keyup"])(
    "accepts a later identical menu paste after %s",
    async (end) => {
      const harness = createHarness();
      const read = Promise.resolve("echo hi");
      vi.stubGlobal("navigator", {
        platform: "MacIntel",
        clipboard: { readText: () => read },
        permissions: { query: () => Promise.resolve({ state: "granted" }) },
      });
      const surface = await harness.create({ beforeKey: () => true });

      key(surface, "v", "KeyV", { metaKey: true });
      await vi.advanceTimersByTimeAsync(0);
      await read;
      expect(harness.onData.mock.calls).toEqual([["echo hi"]]);
      if (end === "blur") surface.input.dispatchEvent(new Event("blur"));
      else if (end === "V keyup") key(surface, "v", "KeyV", { metaKey: true }, "keyup");
      // macOS can omit V keyup while Command is held.
      else key(surface, "Meta", "MetaLeft", {}, "keyup");
      paste(surface, "echo hi");

      expect(harness.onData.mock.calls).toEqual([["echo hi"], ["echo hi"]]);
    },
  );

  it.each([
    { name: "Ctrl+C", key: "c", code: "KeyC", kitty: false, sent: "\x03" },
    { name: "Ctrl+D", key: "d", code: "KeyD", kitty: false, sent: "\x04" },
    { name: "Kitty Ctrl+D", key: "D", code: "KeyD", kitty: true, sent: "\x1b[100;5u" },
  ])("does not send a pending paste into the next prompt after $name", async (press) => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    if (press.kitty) surface.write("\x1b[>1u");
    const pending = surface.pasteFromClipboard(() => Promise.resolve("stale"));
    key(surface, press.key, press.code, { ctrlKey: true });
    await pending;
    await surface.pasteFromClipboard(() => Promise.resolve("fresh"));
    expect(harness.onData.mock.calls).toEqual([[press.sent], ["fresh"]]);
  });

  it("does not paste on Alt+Shift+Insert or Ctrl+Alt+Shift+V", async () => {
    const readText = vi.fn(() => Promise.resolve("clipboard text"));
    vi.stubGlobal("navigator", {
      platform: "Linux x86_64",
      clipboard: { readText },
      permissions: { query: async () => ({ state: "granted" }) },
    });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    key(surface, "Insert", "Insert", { altKey: true, shiftKey: true });
    key(surface, "V", "KeyV", { altKey: true, ctrlKey: true, shiftKey: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(readText).not.toHaveBeenCalled();
    key(surface, "Insert", "Insert", { shiftKey: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.onData).toHaveBeenCalledWith("clipboard text");
  });

  it("does not paste on Cmd+Alt+V or Cmd+Ctrl+V on macOS", async () => {
    const readText = vi.fn(() => Promise.resolve("clipboard text"));
    vi.stubGlobal("navigator", {
      platform: "MacIntel",
      clipboard: { readText },
      permissions: { query: async () => ({ state: "granted" }) },
    });
    const harness = createHarness();
    const surface = await harness.create({ beforeKey: () => true });
    key(surface, "\u221a", "KeyV", { metaKey: true, altKey: true });
    key(surface, "v", "KeyV", { metaKey: true, ctrlKey: true });
    key(surface, "V", "KeyV", { metaKey: true, ctrlKey: true, shiftKey: true });
    key(surface, "\u221a", "KeyV", { metaKey: true, ctrlKey: true, altKey: true });
    key(surface, "\u25ca", "KeyV", { metaKey: true, ctrlKey: true, altKey: true, shiftKey: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(readText).not.toHaveBeenCalled();
    expect(harness.onData).not.toHaveBeenCalledWith("clipboard text");
    key(surface, "v", "KeyV", { metaKey: true });
    await vi.advanceTimersByTimeAsync(0);
    key(surface, "V", "KeyV", { metaKey: true, shiftKey: true });
    await vi.advanceTimersByTimeAsync(0);
    key(surface, "\u25ca", "KeyV", { metaKey: true, altKey: true, shiftKey: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(readText).toHaveBeenCalledTimes(3);
    expect(harness.onData.mock.calls.filter(([data]) => data === "clipboard text")).toHaveLength(3);
  });

  it.each(["hidden", "blurred"])(
    "drops an unfinished paste shortcut when the terminal is %s",
    async (leave) => {
      const harness = createHarness();
      let resolve!: (text: string) => void;
      const clipboard = new Promise<string>((done) => {
        resolve = done;
      });
      vi.stubGlobal("navigator", {
        platform: "MacIntel",
        clipboard: { readText: () => clipboard },
      });
      const surface = await harness.create({ beforeKey: () => true });
      key(surface, "v", "KeyV", { metaKey: true });

      if (leave === "hidden") {
        surface.setVisible(false);
        surface.setVisible(true);
      } else {
        surface.input.dispatchEvent(new Event("blur"));
      }
      resolve("old clipboard");
      await clipboard;
      expect(harness.onData).not.toHaveBeenCalled();

      paste(surface, "new clipboard");
      expect(harness.onData.mock.calls).toEqual([["new clipboard"]]);
    },
  );

  it("keeps the selection drag local after releasing Shift in DEC 1003 mode", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("\x1b[?1003h\x1b[?1006hhello world");
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 1, true);
    harness.pointer("pointermove", 37, 1, false);
    harness.pointer("pointerup", 37, 0, false);
    expect(harness.onData).not.toHaveBeenCalled();
    expect(surface.getSelection()).toBe("hello");
  });

  it("keeps a selection through redraws until the selected text changes", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    const seed = nextTerminalAttachSeedState();
    let state = applyTerminalAttachStreamEvent(seed, {
      type: "snapshot",
      snapshot: {
        threadId: "thread",
        terminalId: "term-1",
        cwd: "/repo",
        worktreePath: null,
        status: "running",
        pid: 123,
        history: "* Working |",
        exitCode: null,
        exitSignal: null,
        label: "Terminal",
        updatedAt: "2026-10-20T00:00:00.000Z",
      },
    });
    let cursor = synchronizeTerminalSession(surface, seed, state, INITIAL_TERMINAL_OUTPUT_CURSOR);
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointermove", 85, 1);
    harness.pointer("pointerup", 85, 0);
    expect(surface.getSelection()).toBe("* Working |");

    // A TUI repaints its spinner line in place, the way Claude Code redraws.
    const redraw = (data: string) => {
      const previous = state;
      state = applyTerminalAttachStreamEvent(state, {
        type: "output",
        threadId: "thread",
        terminalId: "term-1",
        data,
      });
      cursor = synchronizeTerminalSession(surface, previous, state, cursor);
    };
    redraw("\r\x1b[2K* Working |");
    expect(surface.getSelection()).toBe("* Working |");

    redraw("\r\x1b[2K* Working /");
    expect(surface.getSelection()).toBe("");
    expect(surface.getSelectionPosition()).toBeNull();
  });

  it("keeps a multiline selection when Control-click opens the context menu on macOS", async () => {
    vi.stubGlobal("navigator", { platform: "MacIntel" });
    const harness = createHarness();
    let selectionAtContextMenu: string | null = null;
    const surface = await harness.create({
      onContextMenu: () => {
        selectionAtContextMenu = surface.getSelection();
      },
    });
    surface.write("alpha\r\nbravo\r\ncharlie");
    harness.flushFrame();
    harness.pointer("pointerdown", 1, 1, {}, 0, 1);
    harness.pointer("pointermove", 55, 1, {}, 0, 30);
    harness.pointer("pointerup", 55, 0, {}, 0, 30);
    const selected = surface.getSelection();
    expect(selected.split("\n").length).toBeGreaterThan(1);

    // macOS Chromium reports Control-click as a primary press, then fires contextmenu on press.
    harness.pointer("pointerdown", 9, 1, { ctrlKey: true }, 0, 1);
    harness.canvas.dispatchEvent(
      Object.assign(new Event("contextmenu", { cancelable: true }), {
        clientX: 9,
        clientY: 1,
        button: 0,
        buttons: 1,
        ctrlKey: true,
      }),
    );

    expect(selectionAtContextMenu).toBe(selected);
  });

  it("cancels Firefox's PRIMARY paste after a middle click the terminal handled", async () => {
    vi.stubGlobal("navigator", { platform: "Linux x86_64" });
    const harness = createHarness();
    const surface = await harness.create();
    const auxClick = () => {
      const event = Object.assign(new Event("auxclick", { cancelable: true }), { button: 1 });
      harness.canvas.dispatchEvent(event);
      return event.defaultPrevented;
    };
    surface.write("alpha");
    harness.flushFrame();

    harness.pointer("pointerdown", 5, 4, {}, 1);
    expect(auxClick()).toBe(false);

    surface.selectAll();
    harness.pointer("pointerdown", 5, 4, {}, 1);
    expect(auxClick()).toBe(true);
    expect(auxClick()).toBe(false);

    surface.write("\x1b[?1000h");
    harness.pointer("pointerdown", 5, 4, {}, 1);
    harness.pointer("pointerup", 5, 0, {}, 1);
    expect(auxClick()).toBe(true);
  });

  it("reports where a selection sits after output scrolls it", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    const rows = Array.from({ length: 10 }, (_, index) => `row ${index}`);
    surface.write(`\x1b[?1049h\x1b[H${rows.join("\r\n")}`);
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 1, {}, 0, 50);
    harness.pointer("pointermove", 45, 1, {}, 0, 50);
    harness.pointer("pointerup", 45, 0, {}, 0, 50);
    const text = surface.getSelection();
    const before = surface.getSelectionPosition();
    expect(text).toMatch(/^row \d$/);

    surface.write("\r\nrow 10\r\nrow 11");
    expect(surface.getSelection()).toBe(text);
    expect(surface.getSelectionPosition()?.start.y).toBe(before!.start.y - 2);
  });

  it("reuses terminal search across selections but refreshes it after output and reflow", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    const scan = vi.spyOn(GhosttyTerminalCore.prototype, "selectAll");
    surface.write("build error\r\nerror");
    const matches = surface.findMatches("error");
    expect(matches).toHaveLength(2);
    surface.revealMatch(matches[0]!, "error");
    expect(surface.findMatches("error")).toEqual(matches);
    expect(surface.findMatches("build error")).toEqual([{ row: 0, index: 0 }]);
    expect(surface.getSelection()).toBe("error");
    expect(surface.findMatches("not present")).toHaveLength(0);
    expect(scan).toHaveBeenCalledTimes(1);
    surface.clearFindCache();
    expect(surface.findMatches("build")).toHaveLength(1);
    expect(scan).toHaveBeenCalledTimes(2);
    surface.write("\r\nerror");
    expect(surface.findMatches("error")).toHaveLength(3);
    surface.resetAndWrite("12345678error");
    expect(surface.findMatches("error")).toHaveLength(1);
    surface.setSharedGrid({ cols: 10, rows: 4 });
    expect(surface.findMatches("error")).toHaveLength(0);
  });

  it("does not treat a click at the start of a previous drag as a double-click", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("hello world");
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointermove", 37, 1);
    harness.pointer("pointerup", 37, 0);
    expect(surface.getSelection()).toBe("hello");
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointerup", 5, 0);
    expect(surface.hasSelection()).toBe(false);
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointermove", 6, 1);
    harness.pointer("pointerup", 5, 0);
    expect(surface.getSelection()).toBe("hello");
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointerup", 5, 0);
    expect(surface.getSelection().trimEnd()).toBe("hello world");

    // A drag ending on the selected word's last cell leaves the selection as it was.
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointerup", 5, 0);
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointermove", 37, 1);
    harness.pointer("pointerup", 37, 0);
    expect(surface.getSelection()).toBe("hello");
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointerup", 5, 0);
    expect(surface.hasSelection()).toBe(false);
  });

  it("does not treat a click after autoscrolling from the pressed cell as a double-click", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write(Array.from({ length: 30 }, (_, index) => `row ${index}`).join("\r\n"));
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointermove", 5, 1, {}, 0, -10);
    await vi.advanceTimersByTimeAsync(80);
    harness.pointer("pointerup", 5, 0, {}, 0, -10);
    expect(surface.hasSelection()).toBe(true);
    harness.pointer("pointerdown", 5, 1);
    harness.pointer("pointerup", 5, 0);
    expect(surface.hasSelection()).toBe(false);
  });

  it("keeps a drag anchored to its text when output scrolls it mid-drag", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    const rows = Array.from({ length: 10 }, (_, index) => `row ${index}`);
    surface.write(`\x1b[?1049h\x1b[H${rows.join("\r\n")}`);
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 1, {}, 0, 50);
    harness.pointer("pointermove", 45, 1, {}, 0, 50);
    expect(surface.getSelection()).toBe("row 6");

    // The pointer stays over the row that output scrolls "row 8" into.
    surface.write("\r\nrow 10\r\nrow 11");
    harness.pointer("pointermove", 53, 1, {}, 0, 50);
    expect(surface.getSelection()).toBe("row 6\nrow 7\nrow 8");
  });

  it("does not activate a link replaced before pointer release", async () => {
    const harness = createHarness();
    const onLinkActivate = vi.fn();
    const surface = await harness.create({ onLinkActivate });
    surface.write("https://first.example");
    harness.flushFrame();

    harness.pointer("pointerdown", 5, 1);
    surface.write("\x1b[2J\x1b[Hhttps://second.example");
    harness.flushFrame();
    harness.pointer("pointerup", 5, 0);

    expect(onLinkActivate).not.toHaveBeenCalled();
  });

  it("reuses an OSC 8 hover range until output changes the viewport", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    const link = (label: string) => `\x1b]8;;https://t3.codes\x1b\\${label}\x1b]8;;\x1b\\`;
    surface.write(link("terminal link"));
    harness.flushFrame();
    const lookup = vi.spyOn(GhosttyTerminalCore.prototype, "hyperlinkAt");
    harness.pointer("pointermove", 5, 0);
    lookup.mockClear();
    harness.pointer("pointermove", 21, 0);
    expect(lookup).toHaveBeenCalledTimes(1);

    surface.write("\r\x1b[2K" + link("short"));
    lookup.mockClear();
    harness.pointer("pointermove", 21, 0);
    expect(lookup.mock.calls.length).toBeGreaterThan(1);
    harness.flushFrame();
    harness.pointer("pointermove", 85, 0);
    expect(harness.canvas.style.cursor).toBe("");

    harness.pointer("pointermove", 5, 0);
    lookup.mockClear();
    harness.pointer("pointermove", 21, 0);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  // The harness grid is 20 columns of 8px by 6 rows of 16px inside 4px of padding.
  const hoverCell = (harness: ReturnType<typeof createHarness>, column: number, row = 0) =>
    harness.pointer("pointermove", 9 + column * 8, 0, {}, 0, 9 + row * 16);

  it("parses a hovered line's links once across pointer moves and unrelated repaints", async () => {
    const hovers: (string | null)[] = [];
    const harness = createHarness();
    const surface = await harness.create({ onLinkHover: (text) => hovers.push(text) });
    surface.write("see src/main.ts ok\r\nprogress 0");
    harness.flushFrame();
    vi.mocked(extractTerminalLinks).mockClear();
    for (let column = 4; column <= 14; column += 1) hoverCell(harness, column);
    expect(harness.canvas.style.cursor).toBe("pointer");
    for (let tick = 1; tick <= 5; tick += 1) {
      surface.write(`\r\x1b[2Kprogress ${tick}`);
      harness.flushFrame();
    }
    expect(
      vi.mocked(extractTerminalLinks).mock.calls.length,
      "link scans while hovering unchanged text",
    ).toBe(1);

    // A stationary pointer follows a change to the next wrapped row.
    surface.resetAndWrite("x https://example.com/a");
    harness.flushFrame();
    hoverCell(harness, 5);
    vi.advanceTimersByTime(250);
    expect(hovers.at(-1)).toBe("https://example.com/a");
    surface.write("\x1b[2;3Hb");
    harness.flushFrame();
    vi.advanceTimersByTime(250);
    expect(hovers.at(-1)).toBe("https://example.com/b");
  });

  it("scrolls a visible scrollbar even when the terminal program tracks the mouse", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("build output\r\n".repeat(30) + "\x1b[?1000h\x1b[?1006h");
    harness.flushFrame();
    expect(surface.scrollbar.hidden).toBe(false);
    const scroll = vi.spyOn(GhosttyTerminalCore.prototype, "scroll");
    const wheel = (x: number) =>
      Object.assign(new Event("wheel", { cancelable: true }), {
        deltaY: -48,
        deltaMode: 0,
        clientX: x,
        clientY: 38,
        buttons: 0,
      });

    surface.scrollbar.dispatchEvent(wheel(165));
    expect(scroll).toHaveBeenCalledWith(-3);
    expect(harness.onData).not.toHaveBeenCalled();

    harness.canvas.dispatchEvent(wheel(21));
    expect(harness.onData).toHaveBeenCalledWith(expect.stringContaining("\x1b[<64;"));
  });

  it("keeps fractional wheel carry-over within one scroll target", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("build output\r\n".repeat(30) + "\x1b[?1000h\x1b[?1006h");
    harness.flushFrame();
    const scroll = vi.spyOn(GhosttyTerminalCore.prototype, "scroll");
    const wheel = (target: EventTarget, deltaY: number, clientX: number) =>
      target.dispatchEvent(
        Object.assign(new Event("wheel", { cancelable: true }), {
          deltaY,
          deltaMode: 0,
          clientX,
          clientY: 38,
          buttons: 0,
        }),
      );

    wheel(surface.scrollbar, -10, 165);
    wheel(surface.scrollbar, -10, 165);
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenLastCalledWith(-1);
    scroll.mockClear();

    wheel(surface.scrollbar, -10, 165);
    wheel(harness.canvas, -10, 21);
    expect(harness.onData).not.toHaveBeenCalled();
    wheel(harness.canvas, -10, 21);
    expect(harness.onData).toHaveBeenCalledWith(expect.stringContaining("\x1b[<64;"));
    wheel(harness.canvas, -10, 21);
    scroll.mockClear();
    harness.onData.mockClear();

    surface.resetAndWrite("build output\r\n".repeat(30) + "\x1b[?1000h\x1b[?1006h");
    harness.flushFrame();
    wheel(surface.scrollbar, -10, 165);
    expect(scroll).not.toHaveBeenCalled();
    wheel(surface.scrollbar, -10, 165);
    expect(scroll).toHaveBeenCalledWith(-1);
    expect(harness.onData).not.toHaveBeenCalled();
  });

  it("scrolls when the wheel turns over the scrollbar", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("\x1b[?1049h");
    const wheel = Object.assign(new Event("wheel", { cancelable: true }), {
      deltaY: 100,
      deltaMode: 0,
      clientX: 165,
      clientY: 50,
      buttons: 0,
    });
    surface.scrollbar.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(harness.onData).toHaveBeenCalledWith(expect.stringContaining("\x1b[B"));
  });

  it("sends one mouse wheel report per scrolled row in a single write", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("\x1b[?1000h\x1b[?1006h");
    harness.flushFrame();
    harness.canvas.dispatchEvent(
      Object.assign(new Event("wheel", { cancelable: true }), {
        deltaY: -3,
        deltaMode: 1,
        clientX: 5,
        clientY: 5,
        buttons: 0,
      }),
    );
    expect(harness.onData.mock.calls).toEqual([["\x1b[<64;1;1M".repeat(3)]]);
  });

  it.each([
    ["at 100% zoom", 120, {}],
    [
      "in a browser tab at 110% zoom",
      109,
      {
        devicePixelRatio: 1.1,
        outerWidth: 900,
        innerWidth: 818,
        outerHeight: 700,
        innerHeight: 506,
      },
    ],
  ])("sends one mouse wheel report per notch of a mechanical wheel %s", async (_, delta, view) => {
    const harness = createHarness();
    const surface = await harness.create();
    const original = {
      devicePixelRatio: window.devicePixelRatio,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      outerHeight: window.outerHeight,
      outerWidth: window.outerWidth,
    };
    try {
      Object.assign(window, view);
      surface.write("\x1b[?1000h\x1b[?1006h");
      harness.flushFrame();
      for (let notch = 0; notch < 3; notch += 1) {
        harness.canvas.dispatchEvent(
          Object.assign(new Event("wheel", { cancelable: true }), {
            deltaY: delta,
            deltaMode: 0,
            wheelDeltaY: -delta,
            clientX: 5,
            clientY: 5,
            buttons: 0,
          }),
        );
      }
      expect(harness.onData.mock.calls).toEqual([
        ["\x1b[<65;1;1M"],
        ["\x1b[<65;1;1M"],
        ["\x1b[<65;1;1M"],
      ]);
    } finally {
      Object.assign(window, original);
    }
  });

  it("reports browser Back and Forward as side buttons rather than scrolls", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("\x1b[?1000h\x1b[?1006h");
    harness.flushFrame();
    harness.pointer("pointerdown", 5, 8, {}, 3);
    harness.pointer("pointerup", 5, 0, {}, 3);
    harness.pointer("pointerdown", 5, 16, {}, 4);
    harness.pointer("pointerup", 5, 0, {}, 4);
    expect(harness.onData.mock.calls).toEqual([
      ["\x1b[<128;1;1M"],
      ["\x1b[<128;1;1m"],
      ["\x1b[<129;1;1M"],
      ["\x1b[<129;1;1m"],
    ]);
  });

  it.each([
    ["/build my dir/a.xyz:3", ["/build my dir/a.xyz:3"]],
    ["dir/a.xyz:3", ["/build my dir/a.xyz:3", "dir/a.xyz:3"]],
  ] as const)("clicks the longest existing diagnostic path %s", async (target, candidates) => {
    const harness = createHarness();
    let resolveOpened!: (path: string) => void;
    const opened = new Promise<string>((resolve) => {
      resolveOpened = resolve;
    });
    const validateLink = vi.fn(async (path: string) => target.endsWith(path));
    const surface = await harness.create({
      canActivateLink: () => false,
      validateLink,
      onLinkActivate: (path) => resolveOpened(path),
    });
    surface.write("  /build my dir/a.xyz:3: error");
    harness.flushFrame();
    harness.pointer("pointerdown", 108, 1);
    harness.pointer("pointerup", 108, 0);
    expect(await opened).toBe(target);
    expect(validateLink.mock.calls.map(([path]) => path)).toEqual(candidates);
  });

  it.each([
    { scenario: "missing", exists: false },
    { scenario: "file", exists: true },
    { scenario: "replaced", exists: true },
    { scenario: "superseded", exists: false },
    { scenario: "hidden", exists: false },
    { scenario: "dragged", exists: true },
    { scenario: "keyboard-selected", exists: false },
    { scenario: "selection-cleared", exists: true },
    { scenario: "output-cleaned", exists: true },
  ])(
    "validates a quick click without waiting for hover: $scenario",
    async ({ scenario, exists }) => {
      vi.stubGlobal("navigator", { platform: "Linux x86_64" });
      const harness = createHarness();
      let resolveValidation!: (exists: boolean) => void;
      const validation = new Promise<boolean>((resolve) => {
        resolveValidation = resolve;
      });
      const validateLink = vi.fn(() => validation);
      const onLinkActivate = vi.fn();
      const surface = await harness.create({
        beforeKey: () => true,
        canActivateLink: () => false,
        validateLink,
        onLinkActivate,
      });
      surface.write("src/main.ts");
      harness.flushFrame();
      surface.selectAll();
      expect(surface.getSelection()).toBe("src/main.ts");
      harness.pointer("pointerdown", 5, 1);
      expect(validateLink).toHaveBeenCalledWith("src/main.ts");
      if (scenario === "dragged") harness.pointer("pointermove", 45, 1);
      harness.pointer("pointerup", 5, 0);
      expect(onLinkActivate).not.toHaveBeenCalled();
      if (scenario === "replaced") {
        surface.write("\r\x1b[2Ksrc/other.ts");
        harness.flushFrame();
      }
      if (scenario === "superseded") harness.pointer("pointerdown", 5, 1);
      if (scenario === "hidden") {
        surface.setVisible(false);
        surface.setVisible(true);
      }
      if (scenario === "keyboard-selected")
        key(surface, "a", "KeyA", { ctrlKey: true, shiftKey: true });
      if (scenario === "selection-cleared") surface.clearSelection();
      if (scenario === "output-cleaned") surface.clearSelection({ source: "output" });
      resolveValidation(exists);
      await validation;
      expect(onLinkActivate).toHaveBeenCalledTimes(
        scenario === "file" || scenario === "output-cleaned" ? 1 : 0,
      );
      if (scenario === "missing" || scenario === "selection-cleared")
        expect(surface.getSelection()).toBe("");
      if (
        scenario === "file" ||
        scenario === "hidden" ||
        scenario === "superseded" ||
        scenario === "keyboard-selected"
      ) {
        expect(surface.getSelection()).not.toBe("");
      }
    },
  );

  it.each(["file", "missing", "superseded", "hidden", "disposed", "rejected"])(
    "validates a touch terminal link without prior hover: %s",
    async (scenario) => {
      const harness = createHarness();
      let resolveValidation!: (exists: boolean) => void;
      let rejectValidation!: () => void;
      const validation = new Promise<boolean>((resolve, reject) => {
        resolveValidation = resolve;
        rejectValidation = () => reject(new Error("Metadata unavailable"));
      });
      const onLinkActivate = vi.fn();
      const validateLink = vi.fn(() => validation);
      const surface = await harness.create({
        canActivateLink: () => false,
        validateLink,
        onLinkActivate,
      });
      surface.write("src/main.ts");
      harness.flushFrame();
      harness.touch("pointerdown", 5);
      harness.touch("pointerup", 5);
      expect(validateLink).toHaveBeenCalledWith("src/main.ts");
      expect(onLinkActivate).not.toHaveBeenCalled();
      if (scenario === "superseded") harness.touch("pointerdown", 5);
      if (scenario === "hidden") {
        surface.setVisible(false);
        surface.setVisible(true);
      }
      if (scenario === "disposed") surface.dispose();
      if (scenario === "rejected") rejectValidation();
      else resolveValidation(scenario !== "missing");
      await validation.catch(() => {});
      expect(onLinkActivate).toHaveBeenCalledTimes(scenario === "file" ? 1 : 0);
    },
  );

  it("only requests validation for a stable visible link under the pointer", async () => {
    const harness = createHarness();
    const onLinkHover = vi.fn();
    const surface = await harness.create({ onLinkHover, canActivateLink: () => false });
    surface.write("\x1b[?1049h\x1b[Hsrc/first.ts");
    harness.flushFrame();
    vi.advanceTimersByTime(250);
    expect(onLinkHover).not.toHaveBeenCalled();

    harness.pointer("pointermove", 5, 0);
    expect(onLinkHover).toHaveBeenLastCalledWith("src/first.ts");
    onLinkHover.mockClear();
    for (let index = 0; index < 100; index++) {
      surface.write(`\r\x1b[2Ksrc/file-${index}.ts`);
      harness.flushFrame();
      vi.advanceTimersByTime(10);
    }
    vi.advanceTimersByTime(239);
    expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([]);
    vi.advanceTimersByTime(1);
    harness.flushFrame();
    vi.advanceTimersByTime(1_000);
    expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([["src/file-99.ts"]]);
    onLinkHover.mockClear();

    harness.pointer("pointerleave", 5, 0);
    surface.write("\r\x1b[2Ksrc/recent.ts");
    harness.flushFrame();
    vi.advanceTimersByTime(150);
    harness.pointer("pointermove", 5, 0);
    vi.advanceTimersByTime(99);
    expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(onLinkHover).toHaveBeenLastCalledWith("src/recent.ts");
    onLinkHover.mockClear();

    harness.pointer("pointerleave", 5, 0);
    surface.write("\r\x1b[2Ksrc/still.ts");
    harness.flushFrame();
    vi.advanceTimersByTime(250);
    surface.write("\x1b[2;1Hother output");
    harness.flushFrame();
    harness.pointer("pointermove", 5, 0);
    expect(onLinkHover).toHaveBeenLastCalledWith("src/still.ts");
    onLinkHover.mockClear();

    surface.write("\x1b[H\x1b[2Ksrc/move.ts");
    harness.flushFrame();
    harness.pointer("pointermove", 45, 0);
    vi.advanceTimersByTime(150);
    surface.write("\r\x1b[2K src/move.ts");
    harness.flushFrame();
    vi.advanceTimersByTime(249);
    expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(onLinkHover).toHaveBeenLastCalledWith("src/move.ts");
    onLinkHover.mockClear();

    for (const [index, cancel] of [
      () => {
        surface.write("\r\x1b[2Kplain text");
        harness.flushFrame();
      },
      () => harness.pointer("pointerleave", 5, 0),
      () => surface.setVisible(false),
      () => surface.dispose(),
    ].entries()) {
      surface.setVisible(true);
      surface.write(`\x1b[H\x1b[2Ksrc/next-${index}.ts`);
      harness.flushFrame();
      harness.pointer("pointermove", 5, 0);
      cancel();
      vi.advanceTimersByTime(250);
      expect(onLinkHover.mock.calls.filter(([text]) => text !== null)).toEqual([]);
    }
  });

  it.each([false, true])(
    "uses visibility %s if it changes while WASM initializes",
    async (visible) => {
      const harness = createHarness();
      let markCreated!: () => void;
      const created = new Promise<void>((resolve) => {
        markCreated = resolve;
      });
      let finishLoading!: () => void;
      const release = new Promise<void>((resolve) => {
        finishLoading = resolve;
      });
      const create = GhosttyTerminalCore.create;
      vi.spyOn(GhosttyTerminalCore, "create").mockImplementation(async (...args) => {
        const core = await create(...args);
        markCreated();
        await release;
        return core;
      });
      let currentVisible = !visible;
      const pending = harness.create({
        get visible() {
          return currentVisible;
        },
      });
      await created;
      currentVisible = visible;
      harness.paint.mockClear();
      finishLoading();
      const surface = await pending;

      expect(harness.snapshot).toHaveBeenCalledTimes(visible ? 1 : 0);
      if (!visible) expect(harness.paint).not.toHaveBeenCalled();
      surface.write("ready\x1b[5n");
      expect(harness.onData).toHaveBeenCalledWith("\x1b[0n");
      if (!visible) {
        expect(harness.frames.size).toBe(0);
        surface.setVisible(true);
      } else {
        harness.flushFrame();
      }
      expect(harness.renderedSnapshot.rowData[0]?.text).toContain("ready");
    },
  );

  it("paints streamed output under a hovered pointer without forcing layout", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("build output\r\n".repeat(30));
    harness.flushFrame();
    hoverCell(harness, 3, 2);
    harness.flushFrame();
    harness.layout.forced = 0;
    for (let frame = 1; frame <= 10; frame += 1) {
      surface.write(`test ${frame} passed\r\n`);
      harness.flushFrame();
    }
    expect(harness.layout.forced, "forced layouts across 10 streamed frames").toBe(0);
  });

  it("keeps browse text and scrollbar state in step with streamed output", async () => {
    const harness = createHarness();
    const surface = await harness.create();
    surface.write("build output\r\n".repeat(30));
    harness.flushFrame();
    hoverCell(harness, 3, 2);
    for (let frame = 1; frame <= 3; frame += 1) {
      surface.write(`test ${frame} passed\r\n`);
      harness.flushFrame();
    }
    const output = harness.mount.children.find((child) => child.className === "sr-only");
    expect(output?.textContent).toBe(
      "build output\nbuild output\ntest 1 passed\ntest 2 passed\ntest 3 passed",
    );
    const scrollbar = harness.elements.find(
      (element) => element.getAttribute("role") === "scrollbar",
    );
    const thumb = harness.elements.find((element) => element.parentElement === scrollbar);
    expect(scrollbar?.hidden).toBe(false);
    expect({
      max: scrollbar?.getAttribute("aria-valuemax"),
      now: scrollbar?.getAttribute("aria-valuenow"),
    }).toEqual({ max: "28", now: "28" });
    expect(thumb?.style).toMatchObject({ height: "18px", transform: "translateY(78px)" });
  });
});

const cell = (text: string): GhosttyCell => ({
  text,
  wide: 0,
  foreground: { r: 255, g: 255, b: 255 },
  background: { r: 0, g: 0, b: 0 },
  bold: false,
  italic: false,
  invisible: false,
  strikethrough: false,
  overline: false,
  underline: false,
  selected: false,
});

describe("terminalLinkAtPositionWithRange", () => {
  it("keeps a wrap placeholder before a wide filename outside the link", async () => {
    const core = await GhosttyTerminalCore.create(
      8,
      3,
      8,
      16,
      {
        foreground: { r: 255, g: 255, b: 255 },
        background: { r: 0, g: 0, b: 0 },
        cursor: { r: 255, g: 255, b: 255 },
      },
      () => {},
    );
    try {
      core.write("       界/a.ts");
      const rows = core.snapshot().rowData;
      expect(terminalLinkAtPositionWithRange(rows, 0, 7)).toBeNull();
      expect(terminalLinkAtPositionWithRange(rows, 1, 0)?.text).toBe("界/a.ts");
      expect(terminalLinkAtPositionWithRange(rows, 1, 1)?.text).toBe("界/a.ts");
    } finally {
      core.dispose();
    }
  });

  it.each([
    { text: "https://example.com/日本", cols: 80, end: { x: 23, y: 0 } },
    { text: "src/日本/main.ts:3:1", cols: 80, end: { x: 19, y: 0 } },
    { text: "https://example.com/日本", cols: 23, end: { x: 1, y: 1 } },
  ])("keeps every cell of $text clickable at $cols columns", async ({ text, cols, end }) => {
    const core = await GhosttyTerminalCore.create(
      cols,
      3,
      8,
      16,
      {
        foreground: { r: 255, g: 255, b: 255 },
        background: { r: 0, g: 0, b: 0 },
        cursor: { r: 255, g: 255, b: 255 },
      },
      () => {},
    );
    try {
      core.write(text + " next");
      const rows = core.snapshot().rowData;
      for (let y = 0; y <= end.y; y += 1) {
        const lastColumn = y === end.y ? end.x : cols - 2;
        for (let x = 0; x <= lastColumn; x += 1) {
          expect(terminalLinkAtPositionWithRange(rows, y, x)).toEqual({
            text,
            range: { start: { x: 0, y: 0 }, end },
          });
        }
      }
      expect(terminalLinkAtPositionWithRange(rows, end.y, end.x + 1)).toBeNull();
    } finally {
      core.dispose();
    }
  });

  it("offers the location of a grep hit from the pointer on it", () => {
    const text = "./src/a.js:1:function inner() {";
    const row: GhosttyRow = {
      cells: Array.from(text, (character) => cell(character)),
      text,
      isWrapContinuation: false,
      wrapsToNext: false,
    };
    const whole = {
      text: "./src/a.js:1",
      range: { start: { x: 0, y: 0 }, end: { x: 11, y: 0 } },
    };
    expect(terminalLinkAtPositionWithRange([row], 0, 11)).toEqual(whole);
    expect(terminalLinkAtPositionWithRange([row], 0, 12)).toBeNull();
  });

  it("selects the nested path and its own shorter location at the pointer", () => {
    const text = '"Bad config, ./Src/A.ts:3—see ./Src/A.ts:3"';
    const row: GhosttyRow = {
      cells: Array.from(text, (character) => cell(character)),
      text,
      isWrapContinuation: false,
      wrapsToNext: false,
    };
    const first = text.indexOf("./Src");
    const second = text.lastIndexOf("./Src");
    const range = (start: number, end: number) => ({
      start: { x: start, y: 0 },
      end: { x: end, y: 0 },
    });
    const full = { text: text.slice(1, -1), range: range(1, text.length - 2) };
    expect(terminalLinkAtPositionWithRange([row], 0, 2)).toEqual(full);
    expect(terminalLinkAtPositionWithRange([row], 0, first)).toEqual({
      ...full,
      fallback: { text: "./Src/A.ts:3", range: range(first, first + 11) },
    });
    expect(terminalLinkAtPositionWithRange([row], 0, second)).toEqual({
      ...full,
      fallback: { text: "./Src/A.ts:3", range: range(second, second + 11) },
    });
  });

  it("activates a wrapped quoted Windows path from its spaces and position suffix", () => {
    const row = (text: string, isWrapContinuation: boolean): GhosttyRow => ({
      cells: Array.from(text, (character) => cell(character)),
      text,
      isWrapContinuation,
      wrapsToNext: false,
    });
    const first = String.raw`"C:\Users\Jane `;
    const second = String.raw`Doe\index.ts":12:7`;
    const rows = [row(first, false), row(second, true)];
    const expected = {
      text: String.raw`C:\Users\Jane Doe\index.ts`,
      range: { start: { x: 1, y: 0 }, end: { x: 11, y: 1 } },
    };
    expect(terminalLinkAtPositionWithRange(rows, 0, first.length - 1)).toEqual(expected);
    expect(terminalLinkAtPositionWithRange(rows, 1, 11)).toEqual({
      ...expected,
      fallback: {
        text: String.raw`Doe\index.ts`,
        range: { start: { x: 0, y: 1 }, end: { x: 11, y: 1 } },
      },
    });
    expect(terminalLinkAtPositionWithRange(rows, 1, second.length - 1)).toBeNull();
    expect(terminalLinkAtPositionWithRange(rows, 0, 0)).toBeNull();
  });

  it("maps terminal cells to UTF-16 offsets after a wide emoji", () => {
    const cells = [
      cell("🙂"),
      cell(""),
      ...Array.from("https://t3.codes", (character) => cell(character)),
    ];
    const row: GhosttyRow = {
      cells,
      text: cells
        .map((value) => value.text || " ")
        .join("")
        .trimEnd(),
      isWrapContinuation: false,
      wrapsToNext: false,
    };

    expect(terminalLinkAtPositionWithRange([row], 0, 2)?.text).toBe("https://t3.codes");
    expect(terminalLinkAtPositionWithRange([row], 0, cells.length - 1)?.text).toBe(
      "https://t3.codes",
    );
    expect(terminalLinkAtPositionWithRange([row], 0, 0)).toBeNull();
    expect(terminalLinkAtPositionWithRange([row], 0, 8)?.range).toEqual({
      start: { x: 2, y: 0 },
      end: { x: cells.length - 1, y: 0 },
    });
  });

  it("uses shared path matching and reconstructs soft-wrapped links", () => {
    const row = (text: string, isWrapContinuation: boolean, wrapsToNext = false): GhosttyRow => ({
      cells: Array.from(text.padEnd(16), (character) => cell(character)),
      text: text.trimEnd(),
      isWrapContinuation,
      wrapsToNext,
    });
    const rows = [
      row("https://example.", false),
      row("com/reference", true),
      row("~/project/file", false),
      row("C:\\repo\\file.ts", false),
      row("'Q&A no/f.md'", false),
    ];

    expect(terminalLinkAtPositionWithRange(rows, 0, 8)?.text).toBe("https://example.com/reference");
    expect(terminalLinkAtPositionWithRange(rows, 1, 4)?.text).toBe("https://example.com/reference");
    expect(terminalLinkAtPositionWithRange(rows, 2, 2)?.text).toBe("~/project/file");
    expect(terminalLinkAtPositionWithRange(rows, 3, 4)?.text).toBe("C:\\repo\\file.ts");
    expect(terminalLinkAtPositionWithRange(rows, 4, 8)).toEqual({
      text: "Q&A no/f.md",
      range: { start: { x: 1, y: 4 }, end: { x: 11, y: 4 } },
      fallback: { text: "no/f.md", range: { start: { x: 5, y: 4 }, end: { x: 11, y: 4 } } },
    });
    expect(terminalLinkAtPositionWithRange(rows, 4, 2)?.fallback).toBeUndefined();
    const cut = row("src/a.ts docs/b", false, true);
    expect(terminalLinkAtPositionWithRange([cut], 0, 2)?.text).toBe("src/a.ts");
    expect(terminalLinkAtPositionWithRange([cut], 0, 10)).toBeNull();
    expect(terminalLinkAtPositionWithRange(rows, 1, 4)).toEqual({
      text: "https://example.com/reference",
      range: {
        start: { x: 0, y: 0 },
        end: { x: 12, y: 1 },
      },
    });
  });

  it("refuses links truncated at the viewport edges instead of mis-resolving", () => {
    const row = (text: string, isWrapContinuation: boolean, wrapsToNext = false): GhosttyRow => ({
      cells: Array.from(text.padEnd(16), (character) => cell(character)),
      text: text.trimEnd(),
      isWrapContinuation,
      wrapsToNext,
    });
    const headCut = [row("ple.com/missing", true), row("head", true)];
    expect(terminalLinkAtPositionWithRange(headCut, 0, 4)).toBeNull();
    const tailCut = [row("https://t3.codes", false, true)];
    expect(terminalLinkAtPositionWithRange(tailCut, 0, 8)).toBeNull();
    const complete = [row("https://t3.codes", false), row("", false)];
    expect(terminalLinkAtPositionWithRange(complete, 0, 8)?.text).toBe("https://t3.codes");
    const wideFull: GhosttyRow = {
      cells: [
        { ...cell("🙂"), wide: 1 },
        { ...cell(""), wide: 2 },
        ...Array.from("https://t3.code", (character) => cell(character)),
      ],
      text: "🙂 https://t3.code",
      isWrapContinuation: false,
      wrapsToNext: true,
    };
    expect(terminalLinkAtPositionWithRange([wideFull], 0, 8)).toBeNull();
    const unwrittenTail: GhosttyRow = {
      cells: [
        ...Array.from("https://t3.codes", (character) => cell(character)),
        cell(""),
        cell(""),
      ],
      text: "https://t3.codes",
      isWrapContinuation: false,
      wrapsToNext: false,
    };
    expect(terminalLinkAtPositionWithRange([unwrittenTail], 0, 8)?.text).toBe("https://t3.codes");
  });
});

describe("isTerminalCopyShortcut", () => {
  const event = (overrides: Partial<Parameters<typeof isTerminalCopyShortcut>[0]> = {}) => ({
    altKey: false,
    code: "KeyC",
    ctrlKey: false,
    key: "c",
    metaKey: false,
    shiftKey: false,
    ...overrides,
  });

  it("keeps Ctrl+C available for SIGINT on macOS", () => {
    expect(isTerminalCopyShortcut(event({ ctrlKey: true }), "MacIntel")).toBe(false);
    expect(isTerminalCopyShortcut(event({ metaKey: true }), "MacIntel")).toBe(true);
  });

  it("uses the produced character instead of the physical key position", () => {
    expect(isTerminalCopyShortcut(event({ key: "C", metaKey: true }), "MacIntel")).toBe(true);
    expect(isTerminalCopyShortcut(event({ key: "j", metaKey: true }), "MacIntel")).toBe(false);
  });

  it("copies on Ctrl+Insert but leaves Ctrl+Alt+Insert to the terminal program", () => {
    const insert = { code: "Insert", key: "Insert", ctrlKey: true };
    expect(isTerminalCopyShortcut(event(insert), "Win32")).toBe(true);
    expect(isTerminalCopyShortcut(event({ ...insert, altKey: true }), "Win32")).toBe(false);
  });
});

describe("applyTerminalCopyEvent", () => {
  // regression: #7678 copying a terminal selection produced a blank clipboard
  it("leaves the writeText fallback alive when clipboardData is missing", () => {
    // Electron menu Copy often omits clipboardData.
    expect(applyTerminalCopyEvent("ls -la", null)).toEqual({
      preventDefault: false,
      claimWriteFallback: false,
    });
    expect(applyTerminalCopyEvent("", { setData: vi.fn() })).toEqual({
      preventDefault: false,
      claimWriteFallback: false,
    });
  });

  it("primes the current selection before a copy event with no clipboardData", () => {
    const input = {
      value: "stale",
      selectionStart: 0,
      selectionEnd: 0,
      select() {
        this.selectionStart = 0;
        this.selectionEnd = this.value.length;
      },
    };
    primeTerminalCopyInput(input, "git status");
    expect(applyTerminalCopyEvent("git status", null)).toEqual({
      preventDefault: false,
      claimWriteFallback: false,
    });
    expect(input.value).toBe("git status");
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(10);
  });
});

describe("primeTerminalCopyInput", () => {
  it("does not wipe an IME candidate that replaced the primed copy", () => {
    const input = { value: "", select() {} };
    primeTerminalCopyInput(input, "git status");
    input.value = "あ";
    clearPrimedTerminalCopyInput(input, "git status");
    expect(input.value).toBe("あ");
  });
});

describe("isTerminalCompositionKey", () => {
  const event = (
    overrides: Partial<Pick<KeyboardEvent, "isComposing" | "key" | "keyCode">> = {},
  ) => ({
    isComposing: false,
    key: "a",
    keyCode: 65,
    ...overrides,
  });

  it("treats in-progress IME keydowns as composition so the copy primer cannot wipe them", () => {
    expect(isTerminalCompositionKey(event({ isComposing: true }), false)).toBe(true);
    expect(isTerminalCompositionKey(event(), true)).toBe(true);
    expect(isTerminalCompositionKey(event({ key: "Process" }), false)).toBe(true);
    expect(isTerminalCompositionKey(event({ keyCode: 229 }), false)).toBe(true);
  });
});

describe("application mouse reporting", () => {
  it("drops repeated motion reports until another mouse action resets the cell", () => {
    const first = resolveTerminalMouseData("motion", "\u001b[<35;8;4M", "");
    expect(first).toEqual({ send: true, nextMotionData: "\u001b[<35;8;4M" });

    const duplicate = resolveTerminalMouseData("motion", "\u001b[<35;8;4M", first.nextMotionData);
    expect(duplicate).toEqual({ send: false, nextMotionData: "\u001b[<35;8;4M" });

    const press = resolveTerminalMouseData("press", "\u001b[<0;8;4M", duplicate.nextMotionData);
    expect(press).toEqual({ send: true, nextMotionData: "" });

    expect(resolveTerminalMouseData("motion", "\u001b[<35;8;4M", press.nextMotionData)).toEqual({
      send: true,
      nextMotionData: "\u001b[<35;8;4M",
    });
  });
});

describe("terminalContentOriginY", () => {
  it("keeps the prompt stationary while a drag crosses row boundaries", () => {
    for (let height = 88; height < 104; height += 1) {
      const rows = Math.max(1, Math.floor((height - 8) / 16));
      const origin = terminalContentOriginY(height, 4, rows, 16, true);
      expect(origin + rows * 16).toBe(height - 4);
    }
  });
});

describe("terminalWheelDeltaRows", () => {
  it("accumulates fractional pixel deltas across events", () => {
    let remainder = 0;
    let scrolled = 0;
    for (let index = 0; index < 4; index += 1) {
      const result = terminalWheelDeltaRows({ deltaY: 5, deltaMode: 0 }, 16, 24, remainder);
      remainder = result.remainder;
      scrolled += result.rows;
    }
    expect(scrolled).toBe(1);
    expect(remainder).toBeCloseTo(4 / 16);
  });
});

// regression: #19492 drag selection scrolled one row per tick however far past the edge
describe("terminalSelectionAutoscrollRows", () => {
  it("scrolls more rows per tick the farther the pointer is past an edge", () => {
    const top = 100;
    const bottom = 500;
    expect(terminalSelectionAutoscrollRows(300, top, bottom)).toBe(0);
    expect(terminalSelectionAutoscrollRows(99, top, bottom)).toBe(-1);
    expect(terminalSelectionAutoscrollRows(75, top, bottom)).toBe(-8);
    expect(terminalSelectionAutoscrollRows(501, top, bottom)).toBe(1);
    expect(terminalSelectionAutoscrollRows(525, top, bottom)).toBe(8);
    expect(terminalSelectionAutoscrollRows(550, top, bottom)).toBe(15);
    expect(terminalSelectionAutoscrollRows(2_000, top, bottom)).toBe(15);
  });
});

describe("advanceTerminalSelectionClickSequence", () => {
  it("recognizes stationary double and triple pointer presses without PointerEvent.detail", () => {
    const first = advanceTerminalSelectionClickSequence(null, {
      clientX: 20,
      clientY: 30,
      timeStamp: 1_000,
    });
    const second = advanceTerminalSelectionClickSequence(first, {
      clientX: 22,
      clientY: 29,
      timeStamp: 1_200,
    });
    const third = advanceTerminalSelectionClickSequence(second, {
      clientX: 21,
      clientY: 31,
      timeStamp: 1_400,
    });

    expect([first.count, second.count, third.count]).toEqual([1, 2, 3]);
  });
});
