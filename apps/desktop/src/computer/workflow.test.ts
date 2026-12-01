import { describe, expect, it, vi } from "vite-plus/test";
import type { DesktopComputerAction } from "@t3tools/contracts";
import { executeComputerWorkflow } from "./workflow.ts";

const identity = { app: "Fixture", pid: 12, processStart: 901, title: "Form" };
const workflow = (steps: Extract<DesktopComputerAction, { kind: "workflow" }>["steps"]) =>
  ({ kind: "workflow", windowId: "w", identity, steps }) as const;

type FixtureNode = {
  ref: string;
  title: string;
  role: string;
  enabled: boolean;
  value?: unknown;
  actions?: string[];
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
  const rpc = vi.fn(async (method: string, input: unknown) => {
    const params = input as {
      query?: { title: string };
      ref?: string;
      value?: string;
      action?: string;
    };
    if (method === "windows")
      return [{ id: "w", ...identity, identity: { processStart: state.processStart } }];
    if (method === "ax.query")
      return nodes.filter((node) => node.title.includes(params.query?.title ?? ""));
    if (method === "ax.node") return nodes.find((node) => node.ref === params.ref);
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
    authorize: vi.fn(async () => {}),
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
  return { nodes, state, options, rpc };
}

describe("bounded computer workflow", () => {
  it("verifies text, checkbox, popup, opened menu and async conditions without submit or keys", async () => {
    const { options, rpc, nodes } = fixture();
    const result = await executeComputerWorkflow(
      workflow([
        { kind: "set_text", title: "Model", from: "", value: "local model" },
        { kind: "set_checkbox", title: "Enabled", checked: true },
        { kind: "select_option", title: "Scheme", from: "Light", value: "Dark" },
        { kind: "open_menu", title: "More", expected: { title: "More options", role: "AXMenu" } },
        { kind: "wait", timeout_ms: 1200, expected: { title: "Ready", role: "AXStaticText" } },
        { kind: "assert", expected: { title: "Model", role: "AXTextField", value: "local model" } },
      ]),
      options,
    );
    expect(result).toEqual({ status: "completed", completed: 6, remaining: 0 });
    expect(nodes.slice(0, 3).map(({ value }) => value)).toEqual(["local model", "1", "Dark"]);
    expect(options.authorize).toHaveBeenCalledOnce();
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

  it("stops before writes on identity reuse or approval refusal", async () => {
    const { options, rpc, state } = fixture();
    const action = workflow([{ kind: "set_text", title: "Model", from: "", value: "next" }]);
    options.authorize = async () => {
      state.processStart += 1;
    };
    expect(await executeComputerWorkflow(action, options)).toMatchObject({
      status: "blocked",
      completed: 0,
      failure: { code: "stale-ref" },
    });
    state.processStart = identity.processStart;
    options.authorize = async () => {
      throw { code: "declined", message: "No" };
    };
    expect(await executeComputerWorkflow(action, options)).toMatchObject({
      status: "blocked",
      completed: 0,
      failure: { code: "declined" },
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
          { kind: "set_checkbox", title: "Enabled", checked: true },
          { kind: "set_text", title: "Model", from: "", value: "later" },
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
    expect(rpc.mock.calls.filter(([method]) => method === "ax.perform")).toHaveLength(1);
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
});
