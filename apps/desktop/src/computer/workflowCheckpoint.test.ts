import { expect, it, vi } from "vite-plus/test";
import { makeWorkflowCheckpoints } from "./workflowCheckpoint.ts";
import { executeComputerWorkflow } from "./workflow.ts";

const action = {
  kind: "workflow",
  windowId: "window",
  identity: { app: "App", title: "Private Window", pid: 1, processStart: 123 },
  steps: [{ kind: "set_text", title: "Private field", from: "secret a", value: "secret b" }],
} as const;

it("forgets expired receipts and refuses replay through another process-local ledger", () => {
  let now = 0;
  const ledger = makeWorkflowCheckpoints(() => now);
  const running = ledger.begin("thread", action, undefined);
  expect(ledger.status("thread")).not.toHaveProperty("resume_token");
  running.checkpoint.beforeDispatch(0);
  const stopped = running.finish({ status: "blocked" });
  const resume = stopped?.resume_token;
  expect(resume).toBeDefined();
  expect(JSON.stringify(stopped)).not.toMatch(/secret|Private|window/);
  expect(() => makeWorkflowCheckpoints().begin("thread", action, resume)).toThrow();
  now = 15 * 60_000;
  expect(ledger.status("thread")).toBeNull();
  expect(() => ledger.begin("thread", action, resume)).toThrow();
});

it("permits a corrected workflow after a failed observation that never dispatched a write", () => {
  const ledger = makeWorkflowCheckpoints();
  const first = ledger.begin("thread", action, undefined);
  expect(first.finish({ status: "blocked" })?.resume_token).toBeDefined();
  expect(() => ledger.begin("thread", action, undefined)).not.toThrow();
});

it.each([
  "Private field *",
  "*Private field",
  "Private field ●",
  "Private field — Edited",
  "Private field - Saving...",
  "Private field（正在保存…）",
  "Private field [已保存]",
  "Private field - 未保存",
])("resumes through title decoration %s without repeating writes", async (decorated) => {
  const ledger = makeWorkflowCheckpoints();
  const base = {
    kind: "workflow",
    windowId: "window",
    identity: { app: "App", title: "Private field", pid: 1, processStart: 123 },
    steps: [{ kind: "set_text", title: "Field", from: "before", value: "after" }],
  } as const;
  let title = "Private field";
  let value = "before";
  const writes = vi.fn();
  const options: Parameters<typeof executeComputerWorkflow>[1] = {
    guard: () => {},
    prepareTarget: async () => {},
    failure: (error) => error as ReturnType<typeof options.failure>,
    progress: () => {},
    wait: async () => {},
    rpc: async (method, params) => {
      if (method === "windows")
        return [{ id: base.windowId, ...base.identity, title, identity: base.identity }];
      const node = { ref: "field", title: "Field", role: "AXTextField", enabled: true, value };
      if (method === "ax.query") return [node];
      if (method === "ax.node") return node;
      if (method === "ax.setValue") {
        if (typeof params !== "object" || params === null || !("value" in params))
          throw new Error("Unexpected setValue payload");
        if (typeof params.value !== "string") throw new Error("Unexpected setValue value");
        writes();
        value = params.value;
        title = decorated;
        throw { code: "cancelled", message: "Lost action acknowledgement" };
      }
      throw new Error("Unexpected engine method");
    },
  };
  const initial = ledger.begin("thread", base, undefined);
  const interrupted = await executeComputerWorkflow(base, {
    ...options,
    checkpoint: initial.checkpoint,
  });
  expect(interrupted).toMatchObject({ status: "blocked", mayHaveChanged: true });
  const token = initial.finish(interrupted)?.resume_token;
  expect(token).toBeDefined();
  const resumedAction = { ...base, identity: { ...base.identity, title: decorated } };
  expect(() => ledger.begin("thread", resumedAction, undefined)).toThrow();
  expect(() =>
    ledger.begin(
      "thread",
      { ...resumedAction, identity: { ...base.identity, title: "Other" } },
      token,
    ),
  ).toThrow();
  const resumed = ledger.begin("thread", resumedAction, token);
  const result = await executeComputerWorkflow(resumedAction, {
    ...options,
    checkpoint: resumed.checkpoint,
  });
  expect(result).toMatchObject({ status: "completed", completed: 1 });
  expect(resumed.finish(result)?.steps[0]?.state).toBe("recovered");
  expect(writes).toHaveBeenCalledOnce();
});

it.each([true, false])("never dispatches a checkbox toggle twice (applied=%s)", async (applied) => {
  const ledger = makeWorkflowCheckpoints();
  const checkbox = {
    ...action,
    delivery: "foreground",
    steps: [{ kind: "set_checkbox", title: "Enabled", checked: true }],
  } as const;
  let value = "0";
  const toggles = vi.fn();
  const requireForeground = vi.fn(async () => {});
  const options: Parameters<typeof executeComputerWorkflow>[1] = {
    guard: () => {},
    prepareTarget: async () => {},
    requireForeground,
    failure: (error) => error as ReturnType<typeof options.failure>,
    progress: () => {},
    wait: async () => {},
    rpc: async (method) => {
      if (method === "windows")
        return [{ id: action.windowId, ...action.identity, identity: action.identity }];
      const node = { ref: "box", title: "Enabled", role: "AXCheckBox", enabled: true, value };
      if (method === "ax.query") return [node];
      if (method === "ax.node") return node;
      if (method === "ax.perform") {
        toggles();
        if (applied) value = value === "1" ? "0" : "1";
        throw { code: "cancelled", message: "Lost action acknowledgement" };
      }
      throw new Error("Unexpected engine method");
    },
  };
  const initial = ledger.begin("thread", checkbox, undefined);
  const interrupted = await executeComputerWorkflow(checkbox, {
    ...options,
    checkpoint: initial.checkpoint,
  });
  const token = initial.finish(interrupted)?.resume_token;
  expect(token).toBeDefined();
  const resumed = ledger.begin("thread", checkbox, token);
  const result = await executeComputerWorkflow(checkbox, {
    ...options,
    checkpoint: resumed.checkpoint,
  });
  expect(result.status).toBe(applied ? "completed" : "blocked");
  expect(resumed.finish(result)?.steps[0]?.state).toBe(
    applied ? "recovered" : "needs_verification",
  );
  expect(toggles).toHaveBeenCalledOnce();
  expect(requireForeground).toHaveBeenCalledOnce();
});

it("reports a redacted uncertain receipt and abandons its resume token", () => {
  const ledger = makeWorkflowCheckpoints();
  const running = ledger.begin("thread", action, undefined);
  running.checkpoint.beforeDispatch(0);
  const stopped = running.finish({ status: "blocked" });
  const receipt = ledger.receipt("thread");
  expect(receipt).toEqual({
    status: "blocked",
    completed: 0,
    total: 1,
    uncertain: true,
    resumeId: stopped?.resume_token,
  });
  expect(JSON.stringify(receipt)).not.toMatch(/secret|Private|window/);
  expect(ledger.abandon("thread")).toBe(true);
  expect(ledger.receipt("thread")).toBeNull();
  expect(() => ledger.begin("thread", action, stopped?.resume_token)).toThrow();
  expect(() => ledger.begin("thread", action, undefined)).not.toThrow();
});
