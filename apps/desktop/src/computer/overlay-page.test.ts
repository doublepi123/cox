import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vite-plus/test";
import { createComputerOverlayPage, type ComputerOverlayState } from "./overlay-page.ts";

type Listener = () => void;

class FakeElement {
  readonly tag: string;
  readonly id: string;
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

  constructor(tag: string, id = "") {
    this.tag = tag;
    this.id = id;
  }

  addEventListener(type: string, listener: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  click() {
    for (const listener of this.listeners.get("click") ?? []) listener();
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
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
    for (const child of nodes) child.parentNode = this;
  }

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  getElementsByTagName(tag: string): FakeElement[] {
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

  getElementById(id: string) {
    return this.elements.get(id) ?? null;
  }

  createElement(tag: string) {
    return new FakeElement(tag);
  }
}

function loadOverlay(html: string) {
  const document = new FakeDocument();
  for (const match of html.matchAll(/id="([^"]+)"/g)) {
    const id = match[1]!;
    if (!document.elements.has(id)) document.elements.set(id, new FakeElement("div", id));
  }
  const panel = document.getElementById("panel")!;
  const actions: string[] = [];
  const collapses: boolean[] = [];
  const navigations: string[] = [];
  let update: ((state: unknown) => void) | undefined;
  const bridge = {
    action: (action: string) => {
      actions.push(action);
      return Promise.resolve();
    },
    collapse: (collapsed: boolean) => {
      collapses.push(collapsed);
      return Promise.resolve();
    },
    navigate: (path: string) => {
      navigations.push(path);
      return Promise.resolve();
    },
    onUpdate: (listener: (state: unknown) => void) => {
      update = listener;
      return () => undefined;
    },
  };
  const script = /<script>([\s\S]*)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error("Overlay page script is missing.");
  runInNewContext(script, {
    window: { coxComputerOverlay: bridge },
    document,
    Promise,
  });
  return {
    document,
    panel,
    actions,
    collapses,
    navigations,
    update: update!,
    element: (id: string) => document.getElementById(id)!,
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

describe("computer overlay page", () => {
  it("escapes dynamic panel fields and renders target, ownership, preview and details", () => {
    const html = createComputerOverlayPage("en", {
      ...base,
      threadTitle: "<b>Title</b>",
      agent: "Agent & Co",
      environmentId: 'env"x',
      threadId: "t<1",
      state: "waiting-model",
      step: "workflow:2/5",
      mode: "paused",
      owner: "you<",
      app: "Mail & Co",
      title: "<Script>",
      windowId: "w<1",
      image: "data:image/png;base64,preview",
      point: { x: 2, y: -1, kind: "<img src=x>" },
      bounds: { x: 0.1, y: 0.2, width: 0.8, height: 0.5 },
      activities: [
        { step: "click", state: "completed", at: 1 },
        { step: "screenshot", state: "executing-tool", at: 2 },
      ],
      grants: [{ pid: 1, processStart: 2, app: "<App>", access: "session" }],
      receipt: {
        status: "partial<",
        completed: 2,
        total: 5,
        uncertain: true,
        resumeId: "r<1",
      },
    });
    expect(html).toContain("&lt;b&gt;Title&lt;/b&gt;");
    expect(html).toContain("Agent &amp; Co");
    expect(html).toContain('data-path="/env&quot;x/t&lt;1"');
    expect(html).toContain("Owner: you&lt;");
    expect(html).toContain("Mail &amp; Co");
    expect(html).toContain("&lt;Script&gt;");
    expect(html).not.toContain("<b>Title</b>");
    expect(html).not.toContain("<Script>");
    expect(html).toContain(
      '<img alt="Target window screenshot" src="data:image/png;base64,preview">',
    );
    expect(html).toContain('style="left:10.00%;top:20.00%;width:80.00%;height:50.00%"');
    expect(html).toContain('style="left:100.00%;top:0.00%"');
    expect(html).toContain("&lt;img src=x&gt;");
    expect(html).not.toContain("<img src=x>");
    expect(html).toContain("Clicking · Completed");
    expect(html).toContain("Capturing window · Executing tool");
    expect(html).toContain("&lt;App&gt; · This conversation");
    expect(html).toContain(
      "Receipt · partial&lt; · 2/5 · Some results uncertain · Resume ID: r&lt;1",
    );
    expect(html).toContain('<button id="act-pause" data-action="pause" hidden>Pause</button>');
    expect(html).toContain('<button id="act-continue" data-action="continue">Continue</button>');
    expect(html).toContain('<button id="act-takeover" data-action="takeover">Take over</button>');
    expect(html).toContain('<button id="act-resume" data-action="resume" hidden>Resume</button>');
    expect(html).toContain('<button id="act-stop" data-action="stop">Stop</button>');
    expect(html).toContain('<button id="act-revoke" data-action="revoke">Revoke access</button>');
  });

  it("renders localized waiting states and distinct labels", () => {
    const waiting = createComputerOverlayPage("zh-CN", {
      ...base,
      state: "waiting-user",
      step: "waiting-answer",
    });
    expect(waiting).toContain('data-state="waiting-user">等待你回答或批准');
    expect(waiting).toContain(">暂停</button>");
    expect(waiting).toContain(">接管操作</button>");
    expect(waiting).toContain(">继续</button>");
    expect(waiting).toContain(">停止</button>");
    expect(waiting).toContain(">撤销授权</button>");
    const paused = createComputerOverlayPage("zh-CN", {
      ...base,
      step: "waiting-user",
      mode: "paused",
    });
    expect(paused).toContain('data-state="waiting-user">等待你暂停操作');
    expect(paused).toContain(">继续</button>");
  });

  it("dispatches pause, takeover, continue, stop, revoke, resume, settings, dismiss and navigate", () => {
    const overlay = loadOverlay(createComputerOverlayPage("en", base));
    for (const action of ["pause", "takeover", "continue", "stop", "revoke", "resume", "settings"])
      overlay.element(`act-${action}`).click();
    expect(overlay.actions).toEqual([
      "pause",
      "takeover",
      "continue",
      "stop",
      "revoke",
      "resume",
      "settings",
    ]);
    overlay.element("act-dismiss").click();
    expect(overlay.actions.at(-1)).toBe("dismiss");
    expect(overlay.panel.hidden).toBe(true);
    overlay.element("thread").dataset.path = "/env/thread";
    overlay.element("thread").click();
    expect(overlay.navigations).toEqual(["/env/thread"]);
  });

  it("keeps collapse stable across updates and recovers after terminal dismissal", () => {
    const overlay = loadOverlay(createComputerOverlayPage("en", base));
    const content = overlay.element("content");
    const collapse = overlay.element("collapse");
    const panel = overlay.panel;
    collapse.click();
    expect(content.hidden).toBe(true);
    expect(collapse.textContent).toBe("+");
    expect(collapse.getAttribute("aria-label")).toBe("Expand");
    expect(collapse.getAttribute("aria-expanded")).toBe("false");
    expect(overlay.collapses).toEqual([true]);

    overlay.update({ ...base, state: "waiting-model", mode: "active" });
    expect(content.hidden).toBe(true);
    expect(collapse.textContent).toBe("+");
    expect(overlay.collapses).toEqual([true]);
    expect(overlay.element("act-pause").hidden).toBe(false);
    expect(overlay.element("act-dismiss").hidden).toBe(true);

    overlay.update({ ...base, state: "failed", mode: "active" });
    expect(panel.hidden).toBe(false);
    expect(overlay.element("act-settings").hidden).toBe(false);
    expect(overlay.element("act-dismiss").hidden).toBe(false);
    expect(overlay.element("act-pause").hidden).toBe(true);
    overlay.element("act-dismiss").click();
    expect(panel.hidden).toBe(true);
    expect(overlay.actions.at(-1)).toBe("dismiss");

    overlay.update({ ...base, state: "operating", step: "click", mode: "active" });
    expect(panel.hidden).toBe(false);
    expect(overlay.element("act-pause").hidden).toBe(false);
    expect(overlay.element("act-dismiss").hidden).toBe(true);
    expect(overlay.element("act-settings").hidden).toBe(true);
    expect(content.hidden).toBe(true);
    expect(overlay.collapses).toEqual([true]);

    overlay.element("dismiss").click();
    expect(panel.hidden).toBe(true);
    expect(overlay.actions.at(-1)).toBe("dismiss");
  });

  it("updates target, ownership, details, preview highlight and virtual pointer in place", () => {
    const overlay = loadOverlay(createComputerOverlayPage("en", base));
    const rich: ComputerOverlayState = {
      ...base,
      state: "waiting-model",
      step: "click",
      mode: "user",
      owner: "session-1",
      app: "Mail",
      title: "Inbox",
      windowId: "w1",
      icon: "data:image/png;base64,icon",
      image: "data:image/png;base64,preview",
      point: { x: 2, y: -1, kind: "click" },
      bounds: { x: 0.9, y: 0.25, width: 0.5, height: 0.5 },
      foreground: true,
      activities: [
        { step: "click", state: "completed", at: 1 },
        { step: "screenshot", state: "executing-tool", at: 2 },
      ],
      grants: [{ pid: 1, processStart: 2, app: "Mail", access: "session" }],
      receipt: { status: "done", completed: 2, total: 3, uncertain: true, resumeId: "r1" },
    };
    overlay.update(rich);
    expect(overlay.element("state").textContent).toBe("Waiting for model");
    expect(overlay.element("state").dataset.state).toBe("waiting-model");
    expect(overlay.element("step").textContent).toBe("Clicking");
    expect(overlay.element("owner").textContent).toBe("Owner: session-1");
    expect(overlay.element("owner").hidden).toBe(false);
    expect(overlay.element("mode").textContent).toBe("You are in control");
    expect(overlay.element("mode").hidden).toBe(false);
    expect(overlay.element("foreground").hidden).toBe(false);
    expect(overlay.element("target").hidden).toBe(false);
    expect(overlay.element("target-app").textContent).toBe("Mail");
    expect(overlay.element("target-title").textContent).toBe("Inbox");
    expect(overlay.element("target-icon").src).toBe("data:image/png;base64,icon");
    expect(overlay.element("target-icon").hidden).toBe(false);
    expect(overlay.element("act-continue").hidden).toBe(false);
    expect(overlay.element("act-takeover").hidden).toBe(true);
    expect(overlay.element("act-pause").hidden).toBe(true);
    expect(overlay.element("act-stop").hidden).toBe(false);
    expect(overlay.element("act-revoke").hidden).toBe(false);
    expect(overlay.element("preview").hidden).toBe(false);
    const img = overlay.element("preview").getElementsByTagName("img")[0]!;
    expect(img.alt).toBe("Target window screenshot");
    expect(img.src).toBe("data:image/png;base64,preview");
    expect(overlay.element("bounds").hidden).toBe(false);
    expect(overlay.element("bounds").style).toEqual({
      left: "90.00%",
      top: "25.00%",
      width: "10.00%",
      height: "50.00%",
    });
    expect(overlay.element("pointer").hidden).toBe(false);
    expect(overlay.element("pointer").style).toEqual({ left: "100.00%", top: "0.00%" });
    expect(overlay.element("pointer-kind").textContent).toBe("click");
    expect(overlay.element("pointer-kind").hidden).toBe(false);
    expect(overlay.element("activities-section").hidden).toBe(false);
    expect(overlay.element("activities").children.map((child) => child.textContent)).toEqual([
      "Clicking · Completed",
      "Capturing window · Executing tool",
    ]);
    expect(overlay.element("grants-section").hidden).toBe(false);
    expect(overlay.element("grants").children.map((child) => child.textContent)).toEqual([
      "Mail · This conversation",
    ]);
    expect(overlay.element("receipt").hidden).toBe(false);
    expect(overlay.element("receipt").textContent).toBe(
      "Receipt · done · 2/3 · Some results uncertain · Resume ID: r1",
    );

    overlay.update({ ...base, state: "operating", step: "click" });
    expect(overlay.element("state").textContent).toBe("Executing tool");
    expect(overlay.element("state").dataset.state).toBe("executing-tool");
    expect(overlay.element("owner").hidden).toBe(true);
    expect(overlay.element("mode").hidden).toBe(true);
    expect(overlay.element("foreground").hidden).toBe(true);
    expect(overlay.element("target").hidden).toBe(true);
    expect(overlay.element("target-icon").hidden).toBe(true);
    expect(overlay.element("preview").hidden).toBe(true);
    expect(overlay.element("preview").getElementsByTagName("img")).toHaveLength(0);
    expect(overlay.element("bounds").hidden).toBe(true);
    expect(overlay.element("pointer").hidden).toBe(true);
    expect(overlay.element("activities-section").hidden).toBe(true);
    expect(overlay.element("activities").children).toHaveLength(0);
    expect(overlay.element("grants-section").hidden).toBe(true);
    expect(overlay.element("receipt").hidden).toBe(true);
    expect(overlay.element("act-pause").hidden).toBe(false);
    expect(overlay.element("act-takeover").hidden).toBe(false);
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
    expect(overlay.element("preview").hidden).toBe(true);
    expect(overlay.element("preview").getElementsByTagName("img")).toHaveLength(0);
    expect(overlay.element("bounds").hidden).toBe(true);
    expect(overlay.element("target-icon").hidden).toBe(true);
    expect(overlay.element("target").hidden).toBe(false);

    overlay.update({
      ...base,
      state: "waiting-model",
      image: "data:image/png;base64,preview",
      bounds: { x: Number.NaN, y: 0.2, width: 0.5, height: 0.5 },
      point: { x: 0.5, y: 0.5, kind: "" },
    });
    expect(overlay.element("preview").hidden).toBe(false);
    expect(overlay.element("bounds").hidden).toBe(true);
    expect(overlay.element("pointer").hidden).toBe(false);
    expect(overlay.element("pointer").style).toEqual({ left: "50.00%", top: "50.00%" });
    expect(overlay.element("pointer-kind").hidden).toBe(true);
  });
});
