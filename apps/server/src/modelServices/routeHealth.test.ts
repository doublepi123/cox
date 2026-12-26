import { ModelServiceConfig, ModelServiceId } from "@t3tools/contracts";
import { modelServiceTargets } from "@t3tools/shared/modelServices";
import * as Schema from "effect/Schema";
import { expect, it } from "@effect/vitest";
import { makeRouteHealth } from "./routeHealth.ts";

const serviceId = ModelServiceId.make("test");
const service = Schema.decodeSync(ModelServiceConfig)({
  name: "test",
  baseUrl: "https://example.test/v1",
  protocol: "openai-chat",
  models: [{ id: "first" }, { id: "second" }],
});
const [first, second] = modelServiceTargets({ [serviceId]: service }, { serviceId, modelIds: [] });
if (!first || !second) throw new Error("Missing route fixture");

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
