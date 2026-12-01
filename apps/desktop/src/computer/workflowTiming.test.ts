import { expect, it } from "vite-plus/test";
import { makeWorkflowTiming } from "./workflowTiming.ts";

it("records failed tool time, blocked user time and a verified completion separately", async () => {
  let clock = 0;
  const timing = makeWorkflowTiming(() => clock);
  await timing.tool(async () => {
    clock += 20;
  });
  await expect(
    timing.tool(() => {
      clock += 7;
      throw new Error("blocked");
    }),
  ).rejects.toThrow("blocked");
  await timing.user(() => {
    clock += 50;
  });
  clock += 3;
  expect(timing.finish()).toEqual({
    elapsedMs: 80,
    toolCalls: 2,
    toolMs: 27,
    userWaitMs: 50,
    observedModelRoundtrips: 0,
  });
  expect(timing.finish(2).verifiedInsertedImages).toBe(2);
});
