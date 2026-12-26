import { ModelServiceConfig, ModelServiceId } from "@t3tools/contracts";
import { modelServiceTargets } from "@t3tools/shared/modelServices";
import * as Schema from "effect/Schema";
import { expect, it } from "@effect/vitest";
import { makeRouteHealth } from "./routeHealth.ts";
import { channelCooldown } from "./channelStatus.ts";

const serviceId = ModelServiceId.make("test");
const service = Schema.decodeSync(ModelServiceConfig)({
  name: "test",
  baseUrl: "https://example.test/v1",
  protocol: "openai-chat",
  models: [{ id: "first" }, { id: "second" }],
});
const [first, second] = modelServiceTargets({ [serviceId]: service }, { serviceId, modelIds: [] });
if (!first || !second) throw new Error("Missing route fixture");

it("isolates accounts within one service and clears the probed channel's cooldown", () => {
  const acquire = makeRouteHealth();
  const channel = { id: "a", name: "A", models: service.models };
  const a = { ...first, channel };
  const b = { ...first, channel: { ...channel, id: "b", name: "B" } };
  acquire(a, 0)?.fail("transport", 0);
  expect(acquire({ ...second, channel }, 100)).toBeUndefined();
  expect(acquire(b, 100)).toBeDefined();
  expect(channelCooldown(serviceId, service.revision, "a")).toBe(15_000);
  expect(channelCooldown(serviceId, service.revision, "b")).toBeUndefined();
  acquire(a, 15_001)?.success();
  expect(channelCooldown(serviceId, service.revision, "a")).toBeUndefined();
});

it("isolates model throttling and admits only one recovery probe until completion", () => {
  const acquire = makeRouteHealth();
  acquire(first, 0)?.fail("limited", 1, 500);
  expect(acquire(first, 500)).toBeUndefined();
  expect(acquire(second, 500)).toBeDefined();
  const probe = acquire(first, 501);
  expect(probe).toBeDefined();
  expect(acquire(first, 502)).toBeUndefined();
  probe?.release();
  acquire(first, 503)?.success();
  expect(acquire(first, 504)).toBeDefined();
  expect(acquire(first, 504)).toBeDefined();
});

it("does not retry exhausted quota through another account sharing the same pool", () => {
  const acquire = makeRouteHealth();
  const channel = { id: "main", name: "Main", models: service.models, quota: { poolId: "team" } };
  acquire({ ...first, channel }, 0)?.fail("quota", 0);
  expect(acquire({ ...second, channel: { ...channel, id: "other" } }, 500)).toBeUndefined();
  expect(
    acquire({ ...second, channel: { ...channel, id: "own", quota: { poolId: "personal" } } }, 500),
  ).toBeDefined();
  expect(acquire({ ...first, channel }, 300_000)).toBeDefined();
});

it("backs off transport failures across models without letting a stale success reset them", () => {
  const acquire = makeRouteHealth();
  const stale = acquire(second, 0);
  acquire(first, 0)?.fail("transport", 0);
  stale?.success();
  expect(acquire(second, 14_999)).toBeUndefined();
  acquire(second, 15_000)?.fail("transport", 15_000);
  expect(acquire(first, 44_999)).toBeUndefined();
  expect(acquire(first, 45_000)).toBeDefined();
});
