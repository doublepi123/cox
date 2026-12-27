import { describe, expect, it, vi } from "vite-plus/test";
import type { DesktopComputerAction } from "@t3tools/contracts";
import {
  executeComputerWorkflow,
  isProtectedComputerNode,
  readComputerTarget,
  readStableComputerNativeId,
  sameComputerTarget,
} from "./workflow.ts";

const identity = { app: "Fixture", pid: 12, processStart: 901, title: "Form" };
type Workflow = Extract<DesktopComputerAction, { kind: "workflow" }>;
const workflow = (steps: Workflow["steps"], delivery?: Workflow["delivery"]): Workflow => ({
  kind: "workflow",
  windowId: "w",
  identity,
  steps,
  ...(delivery ? { delivery } : {}),
});

type FixtureNode = {
  ref: string;
  title: string;
  role: string;
  enabled: boolean;
  value?: unknown;
  actions?: string[];
  nativeId?: string;
  evidence?: Record<string, string>;
  secure?: boolean;
  visible?: boolean;
  offscreen?: boolean;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
};

function fixture() {
  const nodes: FixtureNode[] = [
    { ref: "text", title: "Model", role: "AXTextField", enabled: true, value: "" },
    { ref: "check", title: "Enabled", role: "AXCheckBox", enabled: true, value: "0" },
    { ref: "select", title: "Scheme", role: "AXPopUpButton", enabled: true, value: "Light" },
    { ref: "menu", title: "More", role: "AXMenuButton", enabled: true, actions: ["AXShowMenu"] },
    { ref: "submit", title: "Save", role: "AXButton", enabled: true },
  ];
  const state = { processStart: identity.processStart, active: false, now: 0, freeze: false };
  const parents = new Map<string, FixtureNode>();
  const attributes = new Map<string, string[][]>();
  const rpc = vi.fn(async (method: string, input: unknown) => {
    const params = input as {
      query?: { title: string };
      ref?: string;
      value?: string;
      action?: string;
    };
    if (method === "windows")
      return [
        {
          id: "w",
          ...identity,
          identity: { processStart: state.processStart },
          x: 0,
          y: 0,
          width: 800,
          height: 600,
        },
      ];
    if (method === "ax.snapshot") return { complete: true, truncated: false, text: "Fixture" };
    if (method === "ax.query")
      return nodes.filter((node) => node.title.includes(params.query?.title ?? ""));
    if (method === "ax.node") return nodes.find((node) => node.ref === params.ref);
    if (method === "ax.parent") return parents.get(params.ref!);
    if (method === "ax.attributes") return attributes.get(params.ref!);
    if (method === "ax.setValue" && !state.freeze)
      nodes.find((node) => node.ref === params.ref)!.value = params.value;
    if (method === "ax.perform" && params.action === "press")
      nodes.find((node) => node.ref === params.ref)!.value = "1";
    if (method === "ax.perform" && params.action === "showMenu")
      nodes.push({ ref: "menu-open", title: "More options", role: "AXMenu", enabled: true });
    return null;
  });
  const options: Parameters<typeof executeComputerWorkflow>[1] = {
    guard: () => {
      if (state.active) throw { code: "user-intervened", message: "User took over" };
    },
    prepareTarget: vi.fn(async () => {}),
    requireForeground: vi.fn(async () => {}),
    rpc,
    wait: async (ms) => {
      state.now += ms;
      if (state.now >= 200 && !nodes.some((node) => node.ref === "notice"))
        nodes.push({ ref: "notice", title: "Ready", role: "AXStaticText", enabled: true });
    },
    now: () => state.now,
    failure: (error) =>
      error as ReturnType<Parameters<typeof executeComputerWorkflow>[1]["failure"]>,
    progress: vi.fn(),
  };
  return { nodes, state, options, rpc, parents, attributes };
}

describe("bounded computer workflow", () => {
  it.each(["settled", "takeover", "window", "field"])(
    "rechecks a blank value once without rewriting or raising the window (%s)",
    async (mode) => {
      const { options, state, rpc, nodes } = fixture();
      state.freeze = true;
      nodes[0]!.nativeId = "original";
      const wait = vi.fn(async () => {
        nodes[0]!.value = "next";
        if (mode === "takeover") state.active = true;
        if (mode === "window") state.processStart++;
        if (mode === "field") nodes[0]!.nativeId = "replacement";
      });
      const action = workflow([{ kind: "set_text", title: "Model", from: "", value: "next" }]);
      const result = await executeComputerWorkflow(action, { ...options, wait });
      expect(wait).toHaveBeenCalledTimes(1);
      expect(options.requireForeground).not.toHaveBeenCalled();
      expect(rpc.mock.calls.filter(([method]) => method === "ax.setValue")).toHaveLength(1);
      if (mode === "settled") expect(result.completed).toBe(1);
      else
        expect(result).toMatchObject({
          status: "blocked",
          completed: 0,
          mayHaveChanged: true,
          failure: { code: mode === "takeover" ? "user-intervened" : "stale-ref" },
        });
    },
  );

  it("verifies text, checkbox, popup, opened menu and async conditions without submit or keys", async () => {
    const { options, rpc, nodes } = fixture();
    const result = await executeComputerWorkflow(
      workflow(
        [
          { kind: "set_text", title: "Model", from: "", value: "local model" },
          { kind: "set_checkbox", title: "Enabled", checked: true },
          { kind: "select_option", title: "Scheme", from: "Light", value: "Dark" },
          { kind: "open_menu", title: "More", expected: { title: "More options", role: "AXMenu" } },
          { kind: "wait", timeout_ms: 1200, expected: { title: "Ready", role: "AXStaticText" } },
          {
            kind: "assert",
            expected: { title: "Model", role: "AXTextField", value: "local model" },
          },
        ],
        "foreground",
      ),
      options,
    );
    expect(result).toEqual({ status: "completed", completed: 6, remaining: 0 });
    expect(nodes.slice(0, 3).map(({ value }) => value)).toEqual(["local model", "1", "Dark"]);
    expect(options.prepareTarget).toHaveBeenCalledOnce();
    expect(options.requireForeground).toHaveBeenCalledTimes(3);
    expect(options.progress).toHaveBeenLastCalledWith(6, 6);
    expect(
      rpc.mock.calls.filter(([method]) => !["windows", "ax.query", "ax.node"].includes(method)),
    ).toEqual([
      ["ax.setValue", { ref: "text", value: "local model" }],
      ["ax.perform", { ref: "check", action: "press" }],
      ["ax.setValue", { ref: "select", value: "Dark" }],
      ["ax.perform", { ref: "menu", action: "showMenu" }],
    ]);
  });

  it("stops before writes on identity reuse or target preparation cancellation", async () => {
    const { options, rpc, state } = fixture();
    const action = workflow([{ kind: "set_text", title: "Model", from: "", value: "next" }]);
    options.prepareTarget = async () => {
      state.processStart += 1;
    };
    expect(await executeComputerWorkflow(action, options)).toMatchObject({
      status: "blocked",
      completed: 0,
      failure: { code: "stale-ref" },
    });
    state.processStart = identity.processStart;
    options.prepareTarget = async () => {
      throw { code: "cancelled", message: "Cancelled" };
    };
    expect(await executeComputerWorkflow(action, options)).toMatchObject({
      status: "blocked",
      completed: 0,
      failure: { code: "cancelled" },
    });
    expect(rpc.mock.calls.every(([method]) => method === "windows")).toBe(true);
  });

  it("verifies first result and stops on takeover, without retrying or clicking an arbitrary button", async () => {
    const { options, state, rpc } = fixture();
    options.progress = (completed) => {
      if (completed === 1) state.active = true;
    };
    expect(
      await executeComputerWorkflow(
        workflow([
          { kind: "set_text", title: "Model", from: "", value: "next" },
          { kind: "set_checkbox", title: "Enabled", checked: true },
        ]),
        options,
      ),
    ).toMatchObject({
      status: "blocked",
      completed: 1,
      remaining: 1,
      failure: { code: "user-intervened" },
    });
    state.active = false;
    expect(
      await executeComputerWorkflow(
        workflow([
          { kind: "open_menu", title: "Save", expected: { title: "Other", role: "AXMenu" } },
        ]),
        options,
      ),
    ).toMatchObject({ status: "blocked", completed: 0, failure: { code: "ax-not-found" } });
    expect(rpc.mock.calls.filter(([method]) => method === "ax.perform")).toHaveLength(0);
  });

  it("reports unverified mutations and refuses a changed starting field value", async () => {
    const { options, state, rpc, nodes } = fixture();
    state.freeze = true;
    const action = workflow([{ kind: "set_text", title: "Model", from: "", value: "next" }]);
    expect(await executeComputerWorkflow(action, options)).toMatchObject({
      status: "blocked",
      completed: 0,
      mayHaveChanged: true,
      failure: { code: "ax-action-failed" },
    });
    nodes[0]!.value = "user edit";
    expect(await executeComputerWorkflow(action, options)).toMatchObject({
      status: "blocked",
      completed: 0,
      failure: { code: "stale-ref" },
    });
    expect(rpc.mock.calls.filter(([method]) => method === "ax.setValue")).toHaveLength(1);
  });

  it("resolves an exact native ID and scoped role/path instead of a duplicate label", async () => {
    const { options, rpc, nodes, parents, attributes } = fixture();
    const duplicate = { ...nodes[0]!, ref: "other", evidence: { enabled: "known" } };
    nodes[0]!.evidence = { enabled: "known" };
    nodes.push(duplicate);
    parents.set("text", { ref: "box", role: "AXGroup", title: "Editor", enabled: true });
    parents.set("other", { ref: "box2", role: "AXGroup", title: "Preview", enabled: true });
    parents.set("box", { ref: "outer", role: "AXGroup", title: "Settings", enabled: true });
    attributes.set("text", [
      ["AXIdentifier", "form-model"],
      ["AXValue", "private-content"],
    ]);
    attributes.set("other", [["AXIdentifier", "form-model-preview"]]);
    const selector = {
      nativeId: "form-model",
      role: "AXTextField",
      title: "Model",
      ancestors: [
        { role: "AXGroup", title: "Editor" },
        { role: "AXGroup", title: "Settings" },
      ],
    };
    expect(
      await executeComputerWorkflow(
        workflow([
          { kind: "set_text", selector, from: "", value: "scoped" },
          { kind: "assert", expected: { selector, value: "scoped" } },
        ]),
        options,
      ),
    ).toMatchObject({ status: "completed", completed: 2 });
    expect(nodes[0]!.value).toBe("scoped");
    expect(duplicate.value).toBe("");
    expect(rpc.mock.calls.filter(([method]) => method === "ax.setValue")).toEqual([
      ["ax.setValue", { ref: "text", value: "scoped" }],
    ]);
    expect(
      await executeComputerWorkflow(
        workflow([
          {
            kind: "set_text",
            selector: { title: "Model", role: "AXTextField" },
            from: "",
            value: "ambiguous",
          },
        ]),
        options,
      ),
    ).toMatchObject({ status: "blocked", failure: { code: "ax-not-found" } });
  });

  it("refuses stale ancestor or identifier evidence without issuing a write", async () => {
    const { options, rpc, nodes, parents } = fixture();
    nodes[0]!.nativeId = "fixture-id";
    parents.set("text", { ref: "group", title: "Allowed", role: "AXGroup", enabled: true });
    options.rpc = async (method, payload) => {
      if (method === "ax.node") parents.get("text")!.title = "Different group";
      return rpc(method, payload);
    };
    expect(
      await executeComputerWorkflow(
        workflow([
          {
            kind: "set_text",
            from: "",
            value: "no",
            selector: {
              role: "AXTextField",
              nativeId: "fixture-id",
              ancestors: [{ role: "AXGroup", title: "Allowed" }],
            },
          },
        ]),
        options,
      ),
    ).toMatchObject({ status: "blocked", failure: { code: "stale-ref" } });
    expect(rpc.mock.calls.every(([method]) => method !== "ax.setValue")).toBe(true);
    const read = vi.fn(async () => [["AutomationId", "private-input"]]);
    expect(
      await readStableComputerNativeId(
        { ref: "danger", role: "AXTextField", secure: true, evidence: {} },
        read,
      ),
    ).toBeUndefined();
    expect(
      await readStableComputerNativeId({ ref: "transient", role: "AXTextField" }, read),
    ).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it("waits for consecutive enabled on-screen geometry, without raising or writing", async () => {
    const { options, rpc, nodes, state } = fixture();
    const control = nodes[0]!;
    Object.assign(control, {
      enabled: false,
      x: -200,
      y: 20,
      width: 100,
      height: 30,
      nativeId: "stable",
    });
    options.wait = async (ms) => {
      state.now += ms;
      Object.assign(control, { enabled: true, x: state.now >= 400 ? 30 : -200 });
    };
    expect(
      await executeComputerWorkflow(
        workflow([
          {
            kind: "wait_actionable",
            selector: { nativeId: "stable", role: "AXTextField" },
            timeout_ms: 1000,
          },
        ]),
        options,
      ),
    ).toMatchObject({ status: "completed", completed: 1 });
    expect(state.now).toBe(600);
    expect(
      rpc.mock.calls.every(([method]) => ["windows", "ax.query", "ax.snapshot"].includes(method)),
    ).toBe(true);
    control.evidence = { bounds: "unknown" };
    expect(
      await executeComputerWorkflow(
        workflow([
          {
            kind: "wait_actionable",
            selector: { nativeId: "stable", role: "AXTextField" },
            timeout_ms: 450,
          },
        ]),
        options,
      ),
    ).toMatchObject({ status: "blocked", failure: { code: "timeout" } });
    control.evidence = { bounds: "known" };
    options.rpc = async (method, payload) => {
      if (method === "ax.query") control.ref = `transient-${state.now}`;
      return rpc(method, payload);
    };
    expect(
      await executeComputerWorkflow(
        workflow([
          {
            kind: "wait_actionable",
            selector: { role: "AXTextField", title: "Model" },
            timeout_ms: 500,
          },
        ]),
        options,
      ),
    ).toMatchObject({ status: "completed", completed: 1 });
  });

  it("never auto-promotes background checkbox, popup or menu writes and propagates foreground acquisition failure", async () => {
    const { options, rpc } = fixture();
    const steps: Workflow["steps"] = [
      { kind: "set_checkbox", title: "Enabled", checked: true },
      { kind: "select_option", title: "Scheme", from: "Light", value: "Dark" },
      { kind: "open_menu", title: "More", expected: { title: "Menu", role: "AXMenu" } },
    ];
    for (const step of steps)
      expect(await executeComputerWorkflow(workflow([step]), options)).toMatchObject({
        status: "blocked",
        failure: { code: "background-unavailable" },
      });
    expect(options.requireForeground).not.toHaveBeenCalled();
    options.requireForeground = async () => {
      throw { code: "background-unavailable", message: "Foreground control unavailable" };
    };
    expect(
      await executeComputerWorkflow(workflow([steps[0]!], "foreground"), options),
    ).toMatchObject({
      status: "blocked",
      failure: { code: "background-unavailable" },
    });
    expect(
      rpc.mock.calls.every(([method]) => ["windows", "ax.query", "ax.node"].includes(method)),
    ).toBe(true);
  });

  it("accepts safe dirty and saving title decorations during a workflow", async () => {
    const { options, rpc, nodes } = fixture();
    const aliases = [
      "Form *",
      "*Form",
      "Form ●",
      "Form — Edited",
      "Form - Saving...",
      "Form（正在保存…）",
      "Form [已保存]",
      "Form * - Notepad",
      "Form - 未保存",
    ];
    let index = 0;
    options.rpc = async (method, payload) => {
      const result = await rpc(method, payload);
      if (method !== "windows" || !Array.isArray(result)) return result;
      const title = aliases[index % aliases.length]!;
      index += 1;
      return result.map((window) => ({ ...(window as Record<string, unknown>), title }));
    };
    expect(
      await executeComputerWorkflow(
        workflow([
          { kind: "set_text", title: "Model", from: "", value: "draft" },
          { kind: "set_text", title: "Model", from: "draft", value: "final" },
        ]),
        options,
      ),
    ).toMatchObject({ status: "completed", completed: 2 });
    expect(nodes[0]!.value).toBe("final");
  });

  it("rejects another document title even when it reports a saving state", async () => {
    const { options, rpc } = fixture();
    let title = "Form";
    options.rpc = async (method, payload) => {
      const result = await rpc(method, payload);
      if (method === "windows" && Array.isArray(result))
        return result.map((window) => ({ ...(window as Record<string, unknown>), title }));
      return result;
    };
    options.prepareTarget = async () => {
      title = "Other — Saving...";
    };
    expect(
      await executeComputerWorkflow(
        workflow([{ kind: "set_text", title: "Model", from: "", value: "no" }]),
        options,
      ),
    ).toMatchObject({ status: "blocked", completed: 0, failure: { code: "stale-ref" } });
    expect(rpc.mock.calls.every(([method]) => method === "windows")).toBe(true);
  });

  it("shares protected checks and safe title normalization for external callers", () => {
    expect(isProtectedComputerNode({ secure: true })).toBe(true);
    expect(isProtectedComputerNode({ password: true })).toBe(true);
    expect(isProtectedComputerNode({ role: "AXSecureTextField" })).toBe(true);
    expect(isProtectedComputerNode({ nativeRole: "AXPasswordField" })).toBe(true);
    expect(isProtectedComputerNode({ role: "AXTextField", title: "Password" })).toBe(false);
    const target = { app: "Fixture", pid: 12, processStart: 901, title: "Form" };
    expect(sameComputerTarget({ ...target, title: "Form — 正在保存…" }, target)).toBe(true);
    expect(sameComputerTarget({ ...target, title: "Form copy" }, target)).toBe(false);
    expect(sameComputerTarget({ ...target, title: "Form - Other" }, target)).toBe(false);
    expect(sameComputerTarget({ ...target, title: "Other * - Notepad" }, target)).toBe(false);
    expect(sameComputerTarget({ ...target, title: "Other — Saving..." }, target)).toBe(false);
    expect(sameComputerTarget({ ...target, app: "Other" }, target)).toBe(false);
    expect(sameComputerTarget({ ...target, pid: 13 }, target)).toBe(false);
    expect(sameComputerTarget({ ...target, processStart: 902 }, target)).toBe(false);
    expect(
      sameComputerTarget({ app: "Fixture", title: "Form", pid: 12, processStart: 901 }, target),
    ).toBe(true);
    const window = {
      id: "w",
      app: "Fixture",
      title: "Form",
      pid: 12,
      identity: { windowNumber: "w", pid: 12, processStart: 901 },
    };
    expect(readComputerTarget([window], "w")).toEqual({
      app: "Fixture",
      title: "Form",
      pid: 12,
      processStart: 901,
    });
    expect(
      readComputerTarget([{ ...window, identity: { ...window.identity, pid: 13 } }], "w"),
    ).toBeUndefined();
    expect(
      readComputerTarget(
        [{ ...window, identity: { ...window.identity, windowNumber: "other" } }],
        "w",
      ),
    ).toBeUndefined();
  });

  it("does not accept structured first hits from a partial or unreadable accessibility tree", async () => {
    const { options, rpc } = fixture();
    for (const coverage of [
      { complete: false, truncated: true, text: "Some controls" },
      { complete: true, truncated: false, text: "Some controls\n… skipped 2 unreadable nodes" },
      { truncated: false, text: "Legacy results have no completeness evidence" },
    ]) {
      options.rpc = async (method, payload) =>
        method === "ax.snapshot" ? coverage : rpc(method, payload);
      expect(
        await executeComputerWorkflow(
          workflow([
            {
              kind: "set_text",
              selector: { role: "AXTextField", title: "Model" },
              from: "",
              value: "no",
            },
          ]),
          options,
        ),
      ).toMatchObject({ status: "blocked", failure: { code: "ax-not-found" } });
    }
    expect(rpc.mock.calls.every(([method]) => method === "windows")).toBe(true);
    expect(
      await executeComputerWorkflow(
        workflow([{ kind: "set_text", title: "Model", from: "", value: "legacy" }]),
        options,
      ),
    ).toMatchObject({ status: "completed", completed: 1 });
  });
});
