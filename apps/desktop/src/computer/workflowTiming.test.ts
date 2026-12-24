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
    queueMs: 0,
    executionMs: 30,
    idleWaitMs: 0,
    toolCalls: 2,
    toolMs: 27,
    userWaitMs: 50,
    observedModelRoundtrips: 0,
  });
  expect(timing.finish(2).verifiedInsertedImages).toBe(2);
});

it("excludes queue and idle waits from execution time", async () => {
  let clock = 0;
  const timing = makeWorkflowTiming(() => clock);
  clock += 40;
  timing.startExecution();
  await timing.tool(() => {
    clock += 10;
  });
  await timing.idle(() => {
    clock += 200;
  });
  clock += 5;
  expect(timing.finish()).toEqual({
    elapsedMs: 255,
    queueMs: 40,
    executionMs: 15,
    idleWaitMs: 200,
    toolCalls: 1,
    toolMs: 10,
    userWaitMs: 200,
    observedModelRoundtrips: 0,
  });
});
