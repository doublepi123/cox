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
    authorize: async () => {},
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
