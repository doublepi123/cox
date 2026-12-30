import { expect, it } from "vite-plus/test";
import { OmoLifecycle, omoSessionState } from "./lifecycle.ts";

it.each(["done", "failed"])("waits for loop guard recovery to report %s", (state) => {
  const mapper = new OmoLifecycle();
  const lifecycle = {
    role: "root",
    runId: "initial",
    seq: 1,
    persisted: true,
    state: "waiting_background",
    holds: [],
    waitingOn: {
      children: 0,
      background: [{ source: "loop-guard-hard-stop", activeCount: 1 }],
      human: [],
    },
  };
  mapper.observe({ type: "agent_start", runId: "initial" });
  mapper.observe({ type: "session_lifecycle", lifecycle });

  expect(mapper.observe({ type: "agent_idle" })).toEqual([]);
  expect(omoSessionState({ isStreaming: false, lifecycle })).toMatchObject({ isStreaming: true });

  mapper.observe({ type: "agent_start", runId: "recovery" });
  const result = mapper.observe({
    type: "session_lifecycle",
    lifecycle: {
      role: "root",
      runId: "recovery",
      seq: 2,
      persisted: true,
      state,
      completionId: "root:1",
    },
  });
  const settled = { type: "agent_settled", aborted: false };
  if (state === "failed") {
    expect(result).toMatchObject([
      { type: "message_end", message: { stopReason: "error" } },
      settled,
    ]);
  } else {
    expect(result).toEqual([settled]);
  }
});
