import { describe, expect, it, vi } from "vite-plus/test";
import { fillComputerForm } from "./form.ts";

const fields = [
  { title: "Gateway URL", value: "https://example.invalid/v1" },
  { title: "Model ID", role: "AXTextField", value: "demo-model" },
];
const action = { kind: "fillForm", windowId: "42", fields, screenshot: true } as const;
const window = { id: "42", pid: 10, app: "Settings", title: "Gateway", focused: false };
const capture = { data: "cG5n", mimeType: "image/png", width: 120, height: 80 };

function fixture(formFields: ReadonlyArray<{ title: string; value: string }> = fields) {
  const nodes = formFields.map((field, index) => ({
    ref: `e${index + 1}`,
    title: null,
    description: field.title,
    value: index % 2 === 0 ? null : "old",
    enabled: true,
    role: "textfield",
    nativeRole: "AXTextField",
  }));
  const state = { windows: [window], active: false };
  const rpc = vi.fn(async (method: string, raw: unknown) => {
    const params = raw as { query?: { title: string }; ref?: string; value?: string };
    if (method === "windows") return state.windows;
    if (method === "ax.query")
      return nodes.filter((n) => (n.title ?? n.description) === params.query?.title);
    if (method === "ax.node") return nodes.find((n) => n.ref === params.ref);
    if (method === "ax.setValue") {
      const node = nodes.find((n) => n.ref === params.ref)!;
      node.value = params.value ?? null;
      return null;
    }
    if (method === "capture") return capture;
    throw new Error("Unexpected call");
  });
  const options: Parameters<typeof fillComputerForm>[1] = {
    wait: vi.fn(async () => {}),
    guard: () => {
      if (state.active) throw { code: "user-intervened", message: "User active" };
    },
    rpc,
    failure: (error) => error as ReturnType<Parameters<typeof fillComputerForm>[1]["failure"]>,
    progress: vi.fn(),
  };
  return { nodes, state, rpc, options };
}

describe("computer fill form", () => {
  it("fills and reads back two fields, then captures without click, keystrokes or submit", async () => {
    const { nodes, rpc, options } = fixture();
    expect(await fillComputerForm(action, options)).toMatchObject({
      status: "completed",
      completed: 2,
      remaining: 0,
      capture,
    });
    expect(nodes.map((node) => node.value)).toEqual(fields.map((field) => field.value));
    expect(
      rpc.mock.calls
        .map(([method]) => method)
        .filter((method) => !["windows", "ax.query"].includes(method)),
    ).toEqual(["ax.setValue", "ax.node", "ax.setValue", "ax.node", "capture"]);
    expect(options.progress).toHaveBeenLastCalledWith(2, 2);
  });

  it("preflights the whole form and never writes when a later field is ambiguous", async () => {
    const { nodes, rpc, options } = fixture();
    nodes.push({ ...nodes[1]!, ref: "e3" });
    expect(await fillComputerForm(action, options)).toMatchObject({
      status: "blocked",
      completed: 0,
      remaining: 2,
      failure: { code: "ax-not-found" },
    });
    expect(
      rpc.mock.calls.some(([method]) => method === "ax.setValue" || method === "capture"),
    ).toBe(false);
  });

  it("stops after one verified field when the user resumes activity", async () => {
    const { state, rpc, options } = fixture();
    options.progress = (done) => {
      if (done === 1) state.active = true;
    };
    expect(await fillComputerForm(action, options)).toMatchObject({
      status: "blocked",
      completed: 1,
      remaining: 1,
      failure: { code: "user-intervened" },
    });
    expect(rpc.mock.calls.filter(([method]) => method === "ax.setValue")).toHaveLength(1);
    expect(rpc.mock.calls.some(([method]) => method === "capture")).toBe(false);
  });

  it("stops if the window was reused and reports the new target state", async () => {
    const { state, rpc, options } = fixture();
    options.progress = (done) => {
      if (done === 1) state.windows = [{ ...window, pid: 20 }];
    };
    expect(await fillComputerForm(action, options)).toMatchObject({
      status: "blocked",
      completed: 1,
      remaining: 1,
      window: { pid: 20 },
      failure: { code: "not-found" },
    });
    expect(rpc.mock.calls.filter(([method]) => method === "ax.setValue")).toHaveLength(1);
  });

  it("excludes protected fields during preflight even when the normalized role is textfield", async () => {
    const { nodes, rpc, options } = fixture();
    nodes[0]!.nativeRole = "AXSecureTextField";
    expect(await fillComputerForm(action, options)).toMatchObject({
      status: "blocked",
      completed: 0,
      remaining: 2,
      failure: { code: "protected" },
    });
    expect(rpc.mock.calls.some(([method]) => method === "ax.setValue")).toBe(false);
  });

  it("fills all ten field values, verifies each, and enforces the limit", async () => {
    const ten = Array.from({ length: 10 }, (_, index) => ({
      title: `Field ${index + 1}`,
      value: `value-${index + 1}`,
    }));
    const actionFor = (list: typeof ten) =>
      ({ kind: "fillForm", windowId: "42", fields: list, screenshot: true }) as const;
    const tenFixture = fixture(ten);
    expect(await fillComputerForm(actionFor(ten), tenFixture.options)).toMatchObject({
      status: "completed",
      completed: 10,
      remaining: 0,
      capture,
    });
    expect(tenFixture.nodes.map((node) => node.value)).toEqual(ten.map((field) => field.value));
    expect(tenFixture.rpc.mock.calls.filter(([method]) => method === "ax.setValue")).toHaveLength(
      10,
    );
    expect(tenFixture.options.progress).toHaveBeenLastCalledWith(10, 10);

    const elevenFixture = fixture(ten);
    const eleven = [...ten, { title: "Field 11", value: "value-11" }];
    expect(await fillComputerForm(actionFor(eleven), elevenFixture.options)).toMatchObject({
      status: "blocked",
      completed: 0,
      remaining: 11,
      failure: { code: "invalid" },
    });
    expect(elevenFixture.rpc).not.toHaveBeenCalled();
  });

  it.each(["success", "takeover", "window", "focus", "field", "conflict", "blank"])(
    "only rereads an initially blank field once without replaying writes (%s)",
    async (mode) => {
      const { rpc, options, state } = fixture();
      let reads = 0;
      options.rpc = async (method, params) => {
        const node = await rpc(method, params);
        if (method !== "ax.node") return node;
        reads++;
        if (reads === 1 || mode === "blank")
          return { ...node, value: mode === "conflict" ? "changed" : null };
        return mode === "field" ? { ...node, ref: "replaced" } : node;
      };
      options.wait = vi.fn(async () => {
        if (mode === "takeover") state.active = true;
        if (mode === "window") state.windows = [{ ...window, pid: 42 }];
        if (mode === "focus") state.windows = [{ ...window, focused: true }];
      });
      const result = await fillComputerForm(action, options);
      expect(options.wait).toHaveBeenCalledTimes(mode === "conflict" ? 0 : 1);
      const writes = rpc.mock.calls.filter(([method]) => method === "ax.setValue");
      expect(writes.map(([, params]) => (params as { ref: string }).ref)).toEqual(
        mode === "success" ? ["e1", "e2"] : ["e1"],
      );
      if (mode === "success") {
        expect(result).toMatchObject({ status: "completed", completed: 2 });
      } else {
        expect(result).toMatchObject({ status: "blocked", completed: 0, mayHaveChanged: true });
        expect(rpc.mock.calls.some(([method]) => method === "capture")).toBe(false);
      }
    },
  );

  it("marks an unconfirmed write and does not apply the next one or capture", async () => {
    const { rpc, options } = fixture();
    const original = options.rpc;
    options.rpc = (method, params) =>
      method === "ax.setValue" ? Promise.resolve(null) : original(method, params);
    expect(await fillComputerForm(action, options)).toMatchObject({
      status: "blocked",
      completed: 0,
      remaining: 2,
      mayHaveChanged: true,
      failure: { code: "ax-action-failed" },
    });
    expect(rpc.mock.calls.some(([method]) => method === "capture")).toBe(false);
  });
});
