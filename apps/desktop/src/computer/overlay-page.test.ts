import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vite-plus/test";
import {
  computerFailureStep,
  createComputerOverlayPage,
  type ComputerOverlayState,
} from "./overlay-page.ts";

const actionNames = [
  "pause",
  "takeover",
  "continue",
  "stop",
  "resume",
  "settings",
  "dismiss",
] as const;
type ActionName = (typeof actionNames)[number];
type Listener = (event?: { key?: string; preventDefault?: () => void }) => void;

function parseAttributes(source: string) {
  const attributes = new Map<string, string>();
  for (const match of source.matchAll(/([^\s=/>]+)(?:\s*=\s*"([^"]*)")?/g))
    attributes.set(match[1]!.toLowerCase(), match[2] ?? "");
  return attributes;
}

class FakeElement {
  readonly tag: string;
  id = "";
  hidden = false;
  textContent = "";
  alt = "";
  src = "";
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  private readonly listeners = new Map<string, Listener[]>();
  constructor(tag: string) {
    this.tag = tag.toLowerCase();
  }
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  click() {
    for (const listener of this.listeners.get("click") ?? []) listener();
  }
  setAttribute(name: string, value: string) {
    const key = name.toLowerCase();
    this.attributes.set(key, value);
    if (key === "id") this.id = value;
    else if (key === "hidden") this.hidden = true;
    else if (key === "src") this.src = value;
    else if (key === "alt") this.alt = value;
    else if (key.startsWith("data-"))
      this.dataset[key.slice(5).replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())] = value;
  }
  removeAttribute(name: string) {
    const key = name.toLowerCase();
    this.attributes.delete(key);
    if (key === "hidden") this.hidden = false;
    else if (key === "src") this.src = "";
    else if (key === "alt") this.alt = "";
    else if (key.startsWith("data-"))
      delete this.dataset[key.slice(5).replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())];
  }
  getAttribute(name: string) {
    return this.attributes.get(name.toLowerCase()) ?? null;
  }
  appendChild(child: FakeElement) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  insertBefore(child: FakeElement, reference: FakeElement | null) {
    child.parentNode = this;
    const index = reference ? this.children.indexOf(reference) : -1;
    if (index >= 0) this.children.splice(index, 0, child);
    else this.children.push(child);
    return child;
  }
  removeChild(child: FakeElement) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = null;
    return child;
  }
  replaceChildren(...nodes: FakeElement[]) {
    for (const child of this.children) child.parentNode = null;
    this.children.splice(0, this.children.length, ...nodes);
    for (const node of nodes) node.parentNode = this;
  }
  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }
  getElementsByTagName(tag: string) {
    const name = tag.toUpperCase();
    const result: FakeElement[] = [];
    const visit = (node: FakeElement) => {
      for (const child of node.children) {
        if (child.tag.toUpperCase() === name) result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
}

class FakeDocument {
  readonly elements = new Map<string, FakeElement>();
  readonly all: FakeElement[] = [];
  private readonly listeners = new Map<string, Listener[]>();
  getElementById(id: string) {
    return this.elements.get(id) ?? null;
  }
  createElement(tag: string) {
    const element = new FakeElement(tag);
    this.all.push(element);
    return element;
  }
  addEventListener(type: string, listener: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  dispatch(type: string, event?: { key?: string; preventDefault?: () => void }) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function loadDocument(html: string) {
  const document = new FakeDocument();
  const markup = html
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, "");
  for (const match of markup.matchAll(/<([a-zA-Z][\w:-]*)([^>]*)>/g)) {
    const element = new FakeElement(match[1]!);
    for (const [name, value] of parseAttributes(match[2] ?? "")) element.setAttribute(name, value);
    document.all.push(element);
    if (element.id && !document.elements.has(element.id))
      document.elements.set(element.id, element);
  }
  return document;
}

function loadOverlay(html: string) {
  const document = loadDocument(html);
  const panel = document.getElementById("panel");
  if (!panel) throw new Error("Overlay panel is missing.");
  const actions: string[] = [];
  const collapses: boolean[] = [];
  const navigations: string[] = [];
  let update: ((state: unknown) => void) | undefined;
  const bridge = {
    action: (action: string) => (actions.push(action), Promise.resolve()),
    collapse: (collapsed: boolean) => (collapses.push(collapsed), Promise.resolve()),
    navigate: (path: string) => (navigations.push(path), Promise.resolve()),
    onUpdate: (listener: (state: unknown) => void) => {
      update = listener;
      return () => undefined;
    },
  };
  const script = /<script[^>]*>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error("Overlay page script is missing.");
  runInNewContext(script, { window: { coxComputerOverlay: bridge, document }, document, Promise });
  const element = (id: string) => {
    const node = document.getElementById(id);
    if (!node) throw new Error(`Missing overlay element #${id}.`);
    return node;
  };
  const button = (action: ActionName) =>
    document.all.find((node) => node.dataset.action === action) ?? null;
  return {
    document,
    panel,
    actions,
    collapses,
    navigations,
    update: update!,
    element,
    button,
    visibleActions: () =>
      new Set(
        actionNames.filter((action) => {
          const node = button(action);
          return Boolean(node && !node.hidden && !panel.hidden);
        }),
      ),
  };
}

const base: ComputerOverlayState = {
  threadId: "thread",
  environmentId: "env",
  threadTitle: "Title",
  agent: "Agent",
  step: "click",
  state: "operating",
};
const activeCompact = new Set(["pause", "takeover", "stop"]);
const footer = ["dismiss"];
const labels = {
  en: {
    pause: "Pause",
    takeover: "Take over",
    continue: "Continue",
    stop: "Stop",
    resume: "Resume",
    settings: "Settings",
    dismiss: "Dismiss",
  },
  zh: {
    pause: "暂停",
    takeover: "接管操作",
    continue: "继续",
    stop: "停止",
    resume: "恢复",
    settings: "打开设置",
    dismiss: "关闭",
  },
} satisfies Record<string, Record<ActionName, string>>;

function expectLabels(
  overlay: { button: (action: ActionName) => FakeElement | null },
  expected: Record<ActionName, string>,
) {
  for (const action of actionNames) {
    const node = overlay.button(action);
    expect(node?.tag).toBe("button");
    expect(node?.getAttribute("aria-label")).toBe(expected[action]);
    expect(node?.getAttribute("title")).toBe(expected[action]);
  }
}

describe("computer overlay page", () => {
  it("escapes dynamic values and renders compact state with accessible actions", () => {
    const html = createComputerOverlayPage("en", {
      ...base,
      threadTitle: "</script><script>alert(1)</script>",
      agent: "Agent & Co",
      environmentId: 'env"x',
      threadId: "t<1",
      state: "waiting-model",
      mode: "paused",
      owner: "you<",
      app: "Mail & Co",
      title: "<Script>",
      windowId: "w<1",
      image: "data:image/png;base64,preview",
      point: { x: 2, y: -1, kind: "<img src=x>" },
      bounds: { x: 0.1, y: 0.2, width: 0.8, height: 0.5 },
      activities: [{ step: "click", state: "completed", at: 1 }],
      receipt: { status: "partial<", completed: 2, total: 5, uncertain: true, resumeId: "r<1" },
    });
    for (const raw of ["</script><script>alert(1)", "<Script>", "<img src=x>", "r<1", '/env"x'])
      expect(html).not.toContain(raw);
    for (const escaped of [
      "&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;",
      "Agent &amp; Co",
      "&lt;Script&gt;",
      "&lt;img src=x&gt;",
    ])
      expect(html).toContain(escaped);
    expect((html.match(/data-action="dismiss"/g) ?? []).length).toBe(1);

    const overlay = loadOverlay(html);
    expect([overlay.element("state").dataset.state, overlay.element("state").textContent]).toEqual([
      "waiting-model",
      "Waiting for model",
    ]);
    expect(overlay.element("content").hidden).toBe(true);
    expect(overlay.element("collapse").getAttribute("aria-expanded")).toBe("false");
    expect(overlay.visibleActions()).toEqual(new Set(["continue", "takeover", "stop"]));
    expectLabels(overlay, labels.en);
  });

  it("starts compact and toggles details with click, keyboard and persisted expansion", () => {
    const compact = loadOverlay(createComputerOverlayPage("en", base));
    const content = compact.element("content");
    const collapse = compact.element("collapse");
    expect([
      content.hidden,
      collapse.getAttribute("aria-expanded"),
      collapse.getAttribute("title"),
    ]).toEqual([true, "false", "Expand"]);
    collapse.click();
    expect([
      content.hidden,
      collapse.getAttribute("aria-expanded"),
      collapse.getAttribute("aria-label"),
    ]).toEqual([false, "true", "Collapse"]);
    collapse.click();
    expect(content.hidden).toBe(true);
    expect(compact.collapses).toEqual([false, true]);
    const expanded = loadOverlay(createComputerOverlayPage("en", base, false));
    expect([
      expanded.element("content").hidden,
      expanded.element("collapse").getAttribute("aria-expanded"),
      expanded.collapses,
    ]).toEqual([false, "true", []]);
    const explicitCompact = loadOverlay(createComputerOverlayPage("en", base, true));
    expect([
      explicitCompact.element("content").hidden,
      explicitCompact.element("collapse").getAttribute("aria-expanded"),
      explicitCompact.collapses,
    ]).toEqual([true, "false", []]);
    const keyboard = loadOverlay(createComputerOverlayPage("en", base));
    keyboard.element("collapse").click();
    let prevented = false;
    keyboard.document.dispatch("keydown", {
      key: "Escape",
      preventDefault: () => {
        prevented = true;
      },
    });
    expect(prevented).toBe(true);
    expect(keyboard.element("content").hidden).toBe(true);
    expect(keyboard.collapses).toEqual([false, true]);
    keyboard.document.dispatch("keydown", { key: "Escape" });
    expect(keyboard.collapses).toEqual([false, true]);
  });

  it("dispatches compact actions, navigation and dismiss in one click", () => {
    const overlay = loadOverlay(createComputerOverlayPage("en", base));
    for (const action of ["pause", "takeover", "stop"] as const) overlay.button(action)!.click();
    expect(overlay.actions).toEqual(["pause", "takeover", "stop"]);
    expect([overlay.visibleActions(), overlay.element("content").hidden]).toEqual([
      activeCompact,
      true,
    ]);
    expect([overlay.element("thread").tag, overlay.element("thread").dataset.path]).toEqual([
      "button",
      "/env/thread",
    ]);
    overlay.element("thread").click();
    expect(overlay.navigations).toEqual(["/env/thread"]);
    overlay.element("collapse").click();
    for (const action of overlay.visibleActions()) overlay.button(action)!.click();
    expect(new Set(overlay.actions)).toEqual(new Set([...activeCompact, ...footer]));
    expect(overlay.panel.hidden).toBe(true);
    expect(overlay.document.all.filter((node) => node.dataset.action === "dismiss")).toHaveLength(
      1,
    );
  });

  it("exposes only applicable actions across modes, waiting states and terminal states", () => {
    const check = (
      value: Partial<ComputerOverlayState>,
      compact: string[],
      expanded?: string[],
    ) => {
      const overlay = loadOverlay(createComputerOverlayPage("en", { ...base, ...value }));
      expect(overlay.visibleActions()).toEqual(new Set(compact));
      overlay.element("collapse").click();
      expect(overlay.visibleActions()).toEqual(new Set(expanded ?? [...compact, ...footer]));
      return overlay;
    };
    check({}, ["pause", "takeover", "stop"]);
    check({ mode: "paused" }, ["continue", "takeover", "stop"]);
    check({ mode: "user" }, ["continue", "stop"]);
    const waitingCases: Partial<ComputerOverlayState>[] = [
      { state: "operating", step: "waiting-answer", mode: "active" },
      { state: "operating", step: "waiting-user", mode: "active" },
      { state: "waiting-user", mode: "active" },
    ];
    for (const value of waitingCases) {
      const waiting = check(value, ["takeover", "stop"], ["takeover", "stop", ...footer]);
      expect(waiting.button("continue")?.hidden).toBe(true);
      expect(waiting.button("pause")?.hidden).toBe(true);
      const taken = check({ ...value, mode: "user" }, ["continue", "stop"]);
      taken.button("continue")?.click();
      expect(taken.actions).toEqual(["continue"]);
    }
    const pausedWaiting = check({ state: "waiting-user", mode: "paused" }, [
      "continue",
      "takeover",
      "stop",
    ]);
    expect(pausedWaiting.button("pause")?.hidden).toBe(true);
    expect(pausedWaiting.button("continue")?.hidden).toBe(false);
    check({ state: "stopped" }, ["resume", "dismiss"], ["resume", ...footer]);
    check({ mode: "stopped" }, ["resume", "dismiss"], ["resume", ...footer]);
    const failed = check(
      { state: "failed" },
      ["settings", "dismiss"],
      ["settings", "stop", ...footer],
    );
    expect(failed.button("pause")?.hidden).toBe(true);
    const completed = check({ state: "completed" }, ["dismiss"], footer);
    expect(completed.visibleActions().has("dismiss")).toBe(true);
    expect(completed.button("stop")?.hidden).toBe(true);
  });

  it("preserves expansion through updates, navigates the latest thread and recovers after dismissal", () => {
    const overlay = loadOverlay(createComputerOverlayPage("en", base));
    const content = overlay.element("content");
    const collapse = overlay.element("collapse");
    const thread = overlay.element("thread");
    collapse.click();
    overlay.update({
      ...base,
      state: "waiting-model",
      environmentId: "env-2",
      threadId: "t-2",
      threadTitle: "Second",
    });
    expect(content.hidden).toBe(false);
    expect(collapse.getAttribute("aria-expanded")).toBe("true");
    expect([thread.textContent, thread.dataset.path]).toEqual(["Second", "/env-2/t-2"]);
    thread.click();
    expect(overlay.navigations).toEqual(["/env-2/t-2"]);
    collapse.click();
    overlay.update({
      ...base,
      state: "waiting-model",
      environmentId: "env-3",
      threadId: "t-3",
      threadTitle: "Third",
    });
    expect(content.hidden).toBe(true);
    expect([thread.textContent, thread.dataset.path]).toEqual(["Third", "/env-3/t-3"]);
    thread.click();
    expect(overlay.navigations).toEqual(["/env-2/t-2", "/env-3/t-3"]);
    expect(overlay.collapses).toEqual([false, true]);

    overlay.update({ ...base, state: "completed" });
    expect(overlay.visibleActions()).toEqual(new Set(["dismiss"]));
    overlay.button("dismiss")!.click();
    expect(overlay.panel.hidden).toBe(true);
    overlay.update({ ...base, state: "operating", mode: "active" });
    expect([overlay.panel.hidden, content.hidden]).toEqual([false, true]);
    expect(overlay.visibleActions()).toEqual(activeCompact);

    collapse.click();
    overlay.update({ ...base, state: "failed", mode: "active" });
    expect(content.hidden).toBe(false);
    expect(overlay.visibleActions()).toEqual(new Set(["settings", "stop", ...footer]));
    overlay.button("dismiss")!.click();
    expect(overlay.panel.hidden).toBe(true);
    overlay.update({ ...base, state: "operating", mode: "active" });
    expect([overlay.panel.hidden, content.hidden, collapse.getAttribute("aria-expanded")]).toEqual([
      false,
      false,
      "true",
    ]);
    expect(overlay.visibleActions()).toEqual(new Set([...activeCompact, ...footer]));
  });

  it("removes the preview pointer on every terminal update, even with a cached frame", () => {
    const active = {
      ...base,
      image: "data:image/png;base64,preview",
      point: { x: 0.3, y: 0.4, kind: "click" },
      bounds: { x: 0, y: 0, width: 0.2, height: 0.3 },
    };
    const overlay = loadOverlay(createComputerOverlayPage("en", base));
    for (const state of ["completed", "failed", "stopped"] as const) {
      overlay.update(active);
      expect(overlay.element("pointer").hidden).toBe(false);
      overlay.update({ ...active, state });
      expect(overlay.element("pointer").hidden).toBe(true);
      expect(overlay.element("bounds").hidden).toBe(true);
      expect(createComputerOverlayPage("en", { ...active, state })).toContain(
        'id="pointer" hidden',
      );
    }
  });
  it("updates target, ownership, details, preview highlight and pointer in place", () => {
    const overlay = loadOverlay(createComputerOverlayPage("en", base));
    const content = overlay.element("content");
    overlay.update({
      ...base,
      state: "waiting-model",
      mode: "user",
      owner: "session-1",
      app: "Mail",
      title: "Inbox",
      windowId: "w1",
      icon: "data:image/png;base64,icon",
      image: "data:image/png;base64,preview",
      foreground: true,
      point: { x: 2, y: -1, kind: "click" },
      bounds: { x: 0.9, y: 0.25, width: 0.5, height: 0.5 },
      activities: [
        { step: "click", state: "completed", at: 1 },
        { step: "screenshot", state: "executing-tool", at: 2 },
      ],
      receipt: { status: "done", completed: 2, total: 3, uncertain: true, resumeId: "r1" },
    });
    expect(content.hidden).toBe(true);
    const texts: Record<string, string> = {
      state: "Waiting for model",
      owner: "Owner: session-1",
      mode: "You are in control",
      "target-app": "Mail",
      "target-title": "Inbox",
    };
    for (const [id, value] of Object.entries(texts))
      expect(overlay.element(id).textContent).toBe(value);
    expect([overlay.element("state").dataset.state, overlay.element("mode").dataset.mode]).toEqual([
      "waiting-model",
      "user",
    ]);
    expect(overlay.element("target-icon").src).toBe("data:image/png;base64,icon");
    for (const id of [
      "owner",
      "mode",
      "foreground",
      "target",
      "target-icon",
      "preview",
      "bounds",
      "pointer",
      "activities-section",
      "receipt",
    ])
      expect(overlay.element(id).hidden).toBe(false);
    for (const action of ["pause", "takeover"] as const)
      expect(overlay.button(action)?.hidden).toBe(true);
    for (const action of ["continue", "stop"] as const)
      expect(overlay.button(action)?.hidden).toBe(false);
    const image = overlay.element("preview").getElementsByTagName("img")[0]!;
    expect([image.alt, image.src]).toEqual([
      "Target window screenshot",
      "data:image/png;base64,preview",
    ]);
    expect(overlay.element("bounds").style).toEqual({
      left: "90.00%",
      top: "25.00%",
      width: "10.00%",
      height: "50.00%",
    });
    expect(overlay.element("pointer").style).toEqual({ left: "100.00%", top: "0.00%" });
    expect(overlay.element("pointer-kind").textContent).toBe("click");
    expect(overlay.element("activities").children.map((child) => child.textContent)).toEqual([
      "Clicking · Completed",
      "Capturing window · Executing tool",
    ]);
    expect(overlay.element("receipt").textContent).toBe(
      "Receipt · done · 2/3 · Some results uncertain · Resume ID: r1",
    );

    overlay.element("collapse").click();
    overlay.update({ ...base, state: "operating", step: "click" });
    expect(content.hidden).toBe(false);
    expect([overlay.element("state").textContent, overlay.element("state").dataset.state]).toEqual([
      "Executing tool",
      "executing-tool",
    ]);
    for (const id of [
      "owner",
      "mode",
      "foreground",
      "target",
      "target-icon",
      "preview",
      "bounds",
      "pointer",
      "activities-section",
      "receipt",
    ])
      expect(overlay.element(id).hidden).toBe(true);
    expect(overlay.element("preview").getElementsByTagName("img")).toHaveLength(0);
    expect(overlay.element("activities").children).toHaveLength(0);
    expect([overlay.button("pause")?.hidden, overlay.button("takeover")?.hidden]).toEqual([
      false,
      false,
    ]);
  });

  it("rejects remote or unsafe images and hides invalid preview geometry", () => {
    const overlay = loadOverlay(createComputerOverlayPage("en", base));
    overlay.update({
      ...base,
      state: "waiting-model",
      image: "https://example.com/screen.png",
      icon: "data:image/svg+xml;base64,icon",
      app: "App",
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      foreground: false,
    });
    expect([
      overlay.element("preview").hidden,
      overlay.element("preview").getElementsByTagName("img").length,
      overlay.element("bounds").hidden,
      overlay.element("target-icon").hidden,
      overlay.element("target").hidden,
    ]).toEqual([true, 0, true, true, false]);
    overlay.update({
      ...base,
      state: "waiting-model",
      image: "data:image/png;base64,preview",
      bounds: { x: Number.NaN, y: 0.2, width: 0.5, height: 0.5 },
      point: { x: 0.5, y: 0.5, kind: "" },
    });
    expect([
      overlay.element("preview").hidden,
      overlay.element("preview").getElementsByTagName("img").length,
      overlay.element("bounds").hidden,
      overlay.element("pointer-kind").hidden,
    ]).toEqual([false, 1, true, true]);
    expect(overlay.element("pointer").style).toEqual({ left: "50.00%", top: "50.00%" });
  });

  it("handles blank values, thread fallback and long names without breaking compact mode", () => {
    const blankState: ComputerOverlayState = {
      ...base,
      threadTitle: "",
      agent: "",
      step: "",
      app: "",
      title: "",
      windowId: "",
      icon: "",
      owner: "",
      image: "",
      activities: [],
      foreground: false,
    };
    const blank = loadOverlay(createComputerOverlayPage("en", blankState));
    expect(blank.element("content").hidden).toBe(true);
    blank.update(blankState);
    expect(blank.element("thread").textContent).toBe("thread");
    expect(blank.element("thread").dataset.path).toBe("/env/thread");
    expect([
      blank.element("agent").textContent,
      blank.element("step").textContent,
      blank.element("state").textContent,
    ]).toEqual(["", "Executing tool", "Executing tool"]);
    for (const id of [
      "owner",
      "mode",
      "foreground",
      "target",
      "target-icon",
      "preview",
      "bounds",
      "pointer",
      "activities-section",
      "receipt",
    ])
      expect(blank.element(id).hidden).toBe(true);
    expect(blank.element("preview").getElementsByTagName("img")).toHaveLength(0);
    for (const id of ["thread", "agent", "step", "state", "owner", "mode", "target-app"])
      expect(blank.element(id).textContent).not.toMatch(/undefined|null/);
    blank.update({ ...blankState, threadId: "", environmentId: "" });
    expect(blank.element("thread").hidden).toBe(true);

    const long = "Very long name <&> ".repeat(40).trim();
    const longState: ComputerOverlayState = {
      ...base,
      threadTitle: long,
      agent: long,
      step: long,
      owner: long,
      app: long,
      title: long,
      windowId: long,
      activities: [{ step: long, state: "completed", at: 1 }],
      receipt: { status: long, completed: 1, total: 2, uncertain: true, resumeId: long },
    };
    const overlay = loadOverlay(createComputerOverlayPage("en", longState));
    overlay.update(longState);
    for (const id of ["thread", "agent", "step", "target-app", "target-title"])
      expect(overlay.element(id).textContent).toBe(long);
    expect([
      overlay.element("thread").dataset.path,
      overlay.element("owner").textContent,
      overlay.element("agent").hidden,
      overlay.visibleActions(),
    ]).toEqual(["/env/thread", `Owner: ${long}`, true, activeCompact]);
    expect(overlay.element("activities").children[0]!.textContent).toBe(`${long} · Completed`);
    expect(overlay.element("receipt").textContent).toContain(long);
  });

  it("localizes states, modes and accessible action labels without a dead Continue", () => {
    const busy = loadOverlay(createComputerOverlayPage("zh-CN", { ...base, step: "waiting-user" }));
    expect(busy.element("step").textContent).toBe("请暂停键鼠操作");
    busy.update({ ...base, state: "failed", step: "click" });
    expect(busy.element("step").textContent).toBe("失败 · 点击");
    const waiting = loadOverlay(
      createComputerOverlayPage("zh-CN", {
        ...base,
        state: "waiting-user",
        step: "waiting-answer",
      }),
    );
    expect([waiting.element("state").dataset.state, waiting.element("state").textContent]).toEqual([
      "waiting-user",
      "等待你回答",
    ]);
    expect(waiting.visibleActions()).toEqual(new Set(["takeover", "stop"]));
    expect(waiting.button("continue")?.hidden).toBe(true);
    expectLabels(waiting, labels.zh);
    expect(waiting.element("collapse").getAttribute("aria-label")).toBe("展开");
    waiting.element("collapse").click();
    expect(waiting.element("collapse").getAttribute("aria-label")).toBe("收起");
    expect(waiting.visibleActions()).toEqual(new Set(["takeover", "stop", ...footer]));

    const paused = loadOverlay(
      createComputerOverlayPage("zh-CN", { ...base, step: "waiting-user", mode: "paused" }),
    );
    paused.update({ ...base, step: "waiting-user", mode: "paused" });
    expect([
      paused.element("state").textContent,
      paused.element("mode").textContent,
      paused.element("mode").dataset.mode,
    ]).toEqual(["等待你暂停操作", "已暂停", "paused"]);
    expect(paused.visibleActions()).toEqual(new Set(["continue", "takeover", "stop"]));

    const active = loadOverlay(createComputerOverlayPage("zh-CN", { ...base, mode: "active" }));
    active.update({ ...base, mode: "active" });
    expect([active.element("mode").textContent, active.element("mode").dataset.mode]).toEqual([
      "运行中",
      "active",
    ]);
    expect(active.visibleActions()).toEqual(activeCompact);

    const englishWaiting = loadOverlay(
      createComputerOverlayPage("en", {
        ...base,
        state: "operating",
        step: "waiting-answer",
        mode: "active",
      }),
    );
    expect(englishWaiting.element("state").textContent).toBe("Waiting for your answer");
    expect(englishWaiting.visibleActions()).toEqual(new Set(["takeover", "stop"]));
    expect(englishWaiting.button("continue")?.hidden).toBe(true);

    const user = loadOverlay(createComputerOverlayPage("en", { ...base, mode: "user" }));
    user.update({ ...base, mode: "user" });
    expect([
      user.element("mode").textContent,
      user.button("continue")?.getAttribute("aria-label"),
    ]).toEqual(["You are in control", "Continue"]);
    expect(user.visibleActions()).toEqual(new Set(["continue", "stop"]));
    const localizedUser = loadOverlay(
      createComputerOverlayPage("zh-CN", { ...base, mode: "user" }),
    );
    localizedUser.update({ ...base, mode: "user" });
    expect([
      localizedUser.element("mode").textContent,
      localizedUser.button("continue")?.getAttribute("aria-label"),
    ]).toEqual(["你正在操作", "继续"]);

    const stopped = loadOverlay(
      createComputerOverlayPage("zh-CN", { ...base, state: "stopped", mode: "stopped" }),
    );
    stopped.update({ ...base, state: "stopped", mode: "stopped" });
    expect([stopped.element("state").textContent, stopped.element("mode").textContent]).toEqual([
      "已停止",
      "已停止",
    ]);
    expect(stopped.visibleActions()).toEqual(new Set(["resume", "dismiss"]));
    expect([
      stopped.button("resume")?.getAttribute("aria-label"),
      stopped.button("dismiss")?.getAttribute("aria-label"),
    ]).toEqual(["恢复", "关闭"]);
  });
});

it("distinguishes a blocked action from uncertain delivery in compact feedback", () => {
  const overlay = loadOverlay(createComputerOverlayPage("zh-CN", base));
  for (const [code, op, hint] of [
    ["background-unavailable", "file_dialog", "请手动选择或授权前台"],
    ["background-unavailable", "scroll", "无法安全滚动"],
    ["ax-action-failed", "file_dialog", "请先核对结果"],
    ["permission", "press", "请检查系统权限"],
    ["stale-ref", "element", "请重新查看目标"],
  ] as const) {
    overlay.update({ ...base, state: "failed", step: computerFailureStep(code, op) });
    expect(overlay.element("step").textContent).toBe("失败 · " + hint);
  }
});

it("offers manual folder navigation only for a blocked exact shortcut", () => {
  const step = (...keys: string[]) => computerFailureStep("background-unavailable", "press", keys);
  const overlay = loadOverlay(
    createComputerOverlayPage("zh-CN", {
      ...base,
      state: "failed",
      step: step("G", "Command", "Shift"),
    }),
  );
  expect(overlay.element("step").textContent).toBe("失败 · 请手动选目录或授权前台");
  expect(step("cmd", "g")).toBe("manual-control");
  expect(step("cmd", "shift", "g", "option")).toBe("manual-control");
  expect(computerFailureStep("permission", "press", ["cmd", "shift", "g"])).toBe(
    "check-permissions",
  );
});
