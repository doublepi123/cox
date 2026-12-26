import type {
  ModelServiceBinding,
  ModelServicePluginChannel,
  ModelServicePluginChannelQuota,
} from "@t3tools/contracts";
import { ModelServiceConfig, ModelServiceId } from "@t3tools/contracts";
import type { ModelServiceTarget } from "@t3tools/shared/modelServices";
import * as Schema from "effect/Schema";
import { expect, it } from "@effect/vitest";
import { makeChannelScheduler } from "./channelScheduler.ts";
import type { ChannelSchedulerOrderInput } from "./channelScheduler.ts";

type ServiceInit = {
  enabled?: boolean;
  schedulingPolicy?: "ordered" | "sticky" | "round-robin";
  stickyTtlMs?: number;
  quotaThreshold?: number;
  channelOverrides?: Record<string, { enabled?: boolean; priority?: number }>;
};

const decodeService = Schema.decodeSync(ModelServiceConfig);

const makeService = (init: ServiceInit = {}) =>
  decodeService({
    name: "test",
    baseUrl: "https://example.test/v1",
    protocol: "openai-chat",
    models: [{ id: "gpt-5" }],
    ...(init.enabled !== undefined ? { enabled: init.enabled } : {}),
    ...(init.schedulingPolicy !== undefined ? { schedulingPolicy: init.schedulingPolicy } : {}),
    ...(init.stickyTtlMs !== undefined ? { stickyTtlMs: init.stickyTtlMs } : {}),
    ...(init.quotaThreshold !== undefined ? { quotaThreshold: init.quotaThreshold } : {}),
    ...(init.channelOverrides !== undefined ? { channelOverrides: init.channelOverrides } : {}),
  });

const channel = (
  id: string,
  init: {
    quota?: ModelServicePluginChannelQuota;
    defaultPriority?: number;
    defaultEnabled?: boolean;
    cooldownUntil?: number;
  } = {},
): ModelServicePluginChannel => ({
  id,
  name: id,
  models: [],
  ...(init.quota !== undefined ? { quota: init.quota } : {}),
  ...(init.defaultPriority !== undefined ? { defaultPriority: init.defaultPriority } : {}),
  ...(init.defaultEnabled !== undefined ? { defaultEnabled: init.defaultEnabled } : {}),
  ...(init.cooldownUntil !== undefined ? { cooldownUntil: init.cooldownUntil } : {}),
});

const target = (
  serviceId: string,
  service: ReturnType<typeof makeService>,
  chan?: ModelServicePluginChannel,
): ModelServiceTarget => ({
  ref: { serviceId: ModelServiceId.make(serviceId), modelId: "gpt-5" },
  id: "gpt-5",
  legacyIds: [],
  model: service.models[0]!,
  service,
  ...(chan !== undefined ? { channel: chan } : {}),
});

const sourceBinding = (
  sources: ReadonlyArray<{ serviceId: string; priority?: number }>,
  init: {
    schedulingPolicy?: "ordered" | "sticky" | "round-robin";
    stickyTtlMs?: number;
    allowPaidFallback?: boolean;
  } = {},
): ModelServiceBinding => {
  const mapped = sources.map((source) => ({
    serviceId: ModelServiceId.make(source.serviceId),
    modelIds: [] as readonly string[],
    ...(source.priority !== undefined ? { priority: source.priority } : {}),
  }));
  return {
    routingMode: "model",
    modelIds: [],
    sources: [mapped[0]!, ...mapped.slice(1)],
    ...(init.schedulingPolicy !== undefined ? { schedulingPolicy: init.schedulingPolicy } : {}),
    ...(init.stickyTtlMs !== undefined ? { stickyTtlMs: init.stickyTtlMs } : {}),
    ...(init.allowPaidFallback !== undefined ? { allowPaidFallback: init.allowPaidFallback } : {}),
  };
};

const input = (
  candidates: readonly ModelServiceTarget[],
  binding: ModelServiceBinding,
  now = 0,
  sessionId?: string,
  modelId = "gpt-5",
): ChannelSchedulerOrderInput => ({
  candidates,
  binding,
  instanceId: "instance",
  sessionId,
  modelId,
  now,
});

const ids = (targets: readonly ModelServiceTarget[]) =>
  targets.map((item) => `${item.ref.serviceId}:${item.channel?.id ?? ""}`);

const stableHash = (value: string): number => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
};

const spreadHash = (seed: string, value: string): number => {
  let hash = stableHash(seed);
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x2545f491);
  hash ^= hash >>> 13;
  return hash >>> 0;
};

const scopeOf = (sessionId?: string, modelId = "gpt-5") =>
  JSON.stringify(["instance", sessionId ?? "", modelId]);

const rotated = <T>(items: readonly T[], offset: number): T[] =>
  items.map((_, index) => items[(offset + index) % items.length]!);

it("filters disabled services and channels, cooled channels, and spent quota", () => {
  const scheduler = makeChannelScheduler();
  const config = makeService({
    quotaThreshold: 90,
    channelOverrides: { off: { enabled: false }, saved: { enabled: true } },
  });
  const disabled = { ...makeService(), enabled: false };
  const candidates = [
    target("a", config, channel("off")),
    target("a", config, channel("hidden", { defaultEnabled: false })),
    target("a", config, channel("saved", { defaultEnabled: false })),
    target("a", config, channel("cooled", { cooldownUntil: 1_000 })),
    target("a", config, channel("spent", { quota: { usedPercent: 95 } })),
    target("a", config, channel("ready")),
    target("b", disabled, channel("gone")),
    target("b", disabled),
  ];
  expect(
    ids(
      scheduler.order(
        input(candidates, sourceBinding([{ serviceId: "a" }, { serviceId: "b" }]), 500),
      ),
    ),
  ).toEqual(["a:saved", "a:ready"]);
});

it("orders lower source priority first and keeps legacy order without priorities", () => {
  const scheduler = makeChannelScheduler();
  const a = target("a", makeService());
  const b = target("b", makeService());
  expect(
    ids(
      scheduler.order(
        input([a, b], sourceBinding([{ serviceId: "a" }, { serviceId: "b", priority: 1 }])),
      ),
    ),
  ).toEqual(["b:", "a:"]);
  const legacy = sourceBinding([{ serviceId: "a" }, { serviceId: "b" }]);
  expect(ids(scheduler.order(input([a, b], legacy)))).toEqual(["a:", "b:"]);
  expect(ids(scheduler.order(input([b, a], legacy)))).toEqual(["a:", "b:"]);
  const mixed = sourceBinding([{ serviceId: "x", priority: 150 }, { serviceId: "y" }]);
  expect(
    ids(scheduler.order(input([target("x", makeService()), target("y", makeService())], mixed))),
  ).toEqual(["y:", "x:"]);
});

it("orders channels by override, plugin default, then appearance", () => {
  const scheduler = makeChannelScheduler();
  const config = makeService({ channelOverrides: { b: { priority: 1 } } });
  const candidates = [
    target("a", config, channel("c", { defaultPriority: 50 })),
    target("a", config, channel("b", { defaultPriority: 200 })),
    target("a", config, channel("d")),
  ];
  expect(ids(scheduler.order(input(candidates, sourceBinding([{ serviceId: "a" }]))))).toEqual([
    "a:b",
    "a:c",
    "a:d",
  ]);
});

it("never bypasses quota into paid overage except as a global last resort", () => {
  const scheduler = makeChannelScheduler();
  const now = 1_200_000;
  const strict = sourceBinding([{ serviceId: "a" }]);
  const candidates = [
    target("a", makeService(), channel("edge", { quota: { usedPercent: 99 } })),
    target("a", makeService(), channel("full", { quota: { usedPercent: 100 } })),
    target("a", makeService(), channel("flag", { quota: { exhausted: true } })),
    target(
      "a",
      makeService(),
      channel("renewed", { quota: { exhausted: true, resetsAt: "1970-01-01T00:00:01.000Z" } }),
    ),
    target(
      "a",
      makeService(),
      channel("stale", { quota: { exhausted: true, updatedAt: "1970-01-01T00:09:00.000Z" } }),
    ),
    target(
      "a",
      makeService(),
      channel("fresh", { quota: { exhausted: true, updatedAt: "1970-01-01T00:15:00.000Z" } }),
    ),
  ];
  expect(ids(scheduler.order(input(candidates, strict, now)))).toEqual([
    "a:edge",
    "a:renewed",
    "a:stale",
  ]);
  const consent = sourceBinding([{ serviceId: "a" }], { allowPaidFallback: true });
  const overage = (serviceId: string, priority?: number) =>
    target(
      serviceId,
      priority === undefined
        ? makeService()
        : makeService({ channelOverrides: { paid: { priority } } }),
      channel("paid", { quota: { exhausted: true, overageAllowed: true } }),
    );
  expect(scheduler.order(input([overage("a")], strict, now))).toEqual([]);
  expect(ids(scheduler.order(input([overage("a")], consent, now)))).toEqual(["a:paid"]);
  const mixedConfig = makeService({
    channelOverrides: { paid: { priority: 1 }, ok: { priority: 2 } },
  });
  const mixed = [
    target("a", mixedConfig, channel("paid", { quota: { exhausted: true, overageAllowed: true } })),
    target("a", mixedConfig, channel("ok")),
  ];
  expect(ids(scheduler.order(input(mixed, consent, now)))).toEqual(["a:ok"]);
  const cross = [overage("a"), target("b", makeService(), channel("ok"))];
  expect(
    ids(
      scheduler.order(
        input(
          cross,
          sourceBinding(
            [
              { serviceId: "a", priority: 1 },
              { serviceId: "b", priority: 2 },
            ],
            { allowPaidFallback: true },
          ),
          now,
        ),
      ),
    ),
  ).toEqual(["b:ok"]);
});

it("shares quota exhaustion and overage demotion across a pool", () => {
  const scheduler = makeChannelScheduler();
  const blocked = [
    target("a", makeService(), channel("p1", { quota: { exhausted: true, poolId: "team" } })),
    target("a", makeService(), channel("p2", { quota: { poolId: "team" } })),
    target("a", makeService(), channel("p3")),
  ];
  expect(ids(scheduler.order(input(blocked, sourceBinding([{ serviceId: "a" }]))))).toEqual([
    "a:p3",
  ]);
  const pooled = [
    target(
      "a",
      makeService(),
      channel("p1", { quota: { exhausted: true, overageAllowed: true, poolId: "team" } }),
    ),
    target("a", makeService(), channel("p2", { quota: { poolId: "team" } })),
    target("a", makeService(), channel("p3")),
  ];
  expect(
    ids(
      scheduler.order(
        input(pooled, sourceBinding([{ serviceId: "a" }], { allowPaidFallback: true })),
      ),
    ),
  ).toEqual(["a:p3"]);
  expect(
    ids(
      scheduler.order(
        input(pooled.slice(0, 2), sourceBinding([{ serviceId: "a" }], { allowPaidFallback: true })),
      ),
    ),
  ).toEqual(["a:p1"]);
});

it("rotates equal-tier channels per model with sessions continuing the rotation", () => {
  const scheduler = makeChannelScheduler();
  const config = makeService({
    schedulingPolicy: "round-robin",
    channelOverrides: { A: { priority: 10 }, B: { priority: 10 }, C: { priority: 20 } },
  });
  const candidates = ["A", "B", "C"].map((id) => target("a", config, channel(id)));
  const binding = sourceBinding([{ serviceId: "a" }]);
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual(["a:A", "a:B", "a:C"]);
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual(["a:B", "a:A", "a:C"]);
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual(["a:A", "a:B", "a:C"]);
  expect(ids(scheduler.order(input(candidates, binding, 0, "session-2")))).toEqual([
    "a:B",
    "a:A",
    "a:C",
  ]);
  expect(ids(scheduler.order(input(candidates, binding, 0, undefined, "gpt-4")))).toEqual([
    "a:A",
    "a:B",
    "a:C",
  ]);
});

it("rotates services fairly without double weighting a wide channel pool", () => {
  const scheduler = makeChannelScheduler();
  const config = makeService();
  const candidates = [
    target("a", config, channel("a1")),
    target("b", config, channel("b1")),
    target("b", config, channel("b2")),
    target("b", config, channel("b3")),
  ];
  const binding = sourceBinding([{ serviceId: "a" }, { serviceId: "b" }], {
    schedulingPolicy: "round-robin",
  });
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual([
    "a:a1",
    "b:b1",
    "b:b2",
    "b:b3",
  ]);
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual([
    "b:b1",
    "b:b2",
    "b:b3",
    "a:a1",
  ]);
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual([
    "a:a1",
    "b:b1",
    "b:b2",
    "b:b3",
  ]);
});

it("keeps every channel of a 2x2 tier rotation in play instead of starving half", () => {
  const scheduler = makeChannelScheduler();
  const config = makeService({ schedulingPolicy: "round-robin" });
  const candidates = [
    target("a", config, channel("a1")),
    target("a", config, channel("a2")),
    target("b", config, channel("b1")),
    target("b", config, channel("b2")),
  ];
  const binding = sourceBinding([{ serviceId: "a" }, { serviceId: "b" }], {
    schedulingPolicy: "round-robin",
  });
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual([
    "a:a1",
    "a:a2",
    "b:b1",
    "b:b2",
  ]);
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual([
    "b:b1",
    "b:b2",
    "a:a2",
    "a:a1",
  ]);
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual([
    "a:a2",
    "a:a1",
    "b:b2",
    "b:b1",
  ]);
  expect(ids(scheduler.order(input(candidates, binding)))).toEqual([
    "b:b2",
    "b:b1",
    "a:a1",
    "a:a2",
  ]);
});

it("spreads sticky unpinned scopes across sessions and models", () => {
  const scheduler = makeChannelScheduler();
  const config = makeService();
  const services = ["s1", "s2", "s3", "s4"].map((id) => target(id, config, channel(`${id}-ch`)));
  const flat = services.map((item) => `${item.ref.serviceId}:${item.channel!.id}`);
  const binding = sourceBinding(
    services.map((item) => ({ serviceId: item.ref.serviceId })),
    { schedulingPolicy: "sticky" },
  );
  const sessionNames = ["s-a", "s-b", "s-c", "s-d", "s-e", "s-f", "s-g", "s-h"];
  const sessionHeads = sessionNames.map(
    (name) => ids(scheduler.order(input(services, binding, 0, name)))[0],
  );
  expect(new Set(sessionHeads).size).toBe(4);
  for (const name of sessionNames)
    expect(ids(scheduler.order(input(services, binding, 0, name)))).toEqual(
      rotated(flat, stableHash(scopeOf(name)) % 4),
    );
  const modelNames = ["m-1", "m-2", "m-3", "m-4"];
  const modelHeads = modelNames.map(
    (name) => ids(scheduler.order(input(services, binding, 0, "fixed", name)))[0],
  );
  expect(new Set(modelHeads).size).toBe(4);
  expect(ids(scheduler.order(input(services, binding, 0, "s-a")))).toEqual(
    ids(scheduler.order(input(services, binding, 0, "s-a"))),
  );
});

it("spreads 2x2 sticky tiers across sessions without diagonal alignment", () => {
  const scheduler = makeChannelScheduler();
  const config = makeService({ schedulingPolicy: "sticky" });
  const candidates = [
    target("a", config, channel("a1")),
    target("a", config, channel("a2")),
    target("b", config, channel("b1")),
    target("b", config, channel("b2")),
  ];
  const binding = sourceBinding([{ serviceId: "a" }, { serviceId: "b" }], {
    schedulingPolicy: "sticky",
  });
  const sessionNames = ["t-a", "t-b", "t-c", "t-d", "t-e", "t-f", "t-g", "t-h"];
  const heads = sessionNames.map(
    (name) => ids(scheduler.order(input(candidates, binding, 0, name)))[0],
  );
  expect(new Set(heads).size).toBe(4);
  for (const name of sessionNames) {
    const scope = scopeOf(name);
    const serviceOffset = stableHash(scope) % 2;
    const head = serviceOffset === 1 ? "b" : "a";
    const channelOffset = spreadHash(head, scope) % 2;
    expect(ids(scheduler.order(input(candidates, binding, 0, name)))).toEqual(
      head === "b"
        ? [
            `b:b${channelOffset + 1}`,
            `b:b${((channelOffset + 1) % 2) + 1}`,
            `a:a${(spreadHash("a", scope) % 2) + 1}`,
            `a:a${(((spreadHash("a", scope) % 2) + 1) % 2) + 1}`,
          ]
        : [
            `a:a${channelOffset + 1}`,
            `a:a${((channelOffset + 1) % 2) + 1}`,
            `b:b${(spreadHash("b", scope) % 2) + 1}`,
            `b:b${(((spreadHash("b", scope) % 2) + 1) % 2) + 1}`,
          ],
    );
  }
});

it("pins sticky routes with revision and service scoping until ttl or forget", () => {
  const scheduler = makeChannelScheduler();
  const plain = makeService();
  const candidates = [
    target("a", plain, channel("a1")),
    target("b", plain, channel("b1")),
    target("b", plain, channel("b2")),
  ];
  const serviceSticky = sourceBinding([{ serviceId: "a" }, { serviceId: "b" }], {
    schedulingPolicy: "sticky",
  });
  scheduler.pin({ instanceId: "instance", modelId: "gpt-5", target: candidates[2]!, now: 1_000 });
  expect(ids(scheduler.order(input(candidates, serviceSticky, 2_000)))).toEqual([
    "b:b1",
    "b:b2",
    "a:a1",
  ]);
  const serviceSpread = (sessionId: string) =>
    stableHash(scopeOf(sessionId)) % 2 === 1 ? ["b:b1", "b:b2", "a:a1"] : ["a:a1", "b:b1", "b:b2"];
  for (const sessionId of ["session-2", "session-3"]) {
    const expected = serviceSpread(sessionId);
    expect(ids(scheduler.order(input(candidates, serviceSticky, 2_000, sessionId)))).toEqual(
      expected,
    );
    expect(ids(scheduler.order(input(candidates, serviceSticky, 2_000, sessionId)))).toEqual(
      expected,
    );
  }

  const channelConfig = makeService({ schedulingPolicy: "sticky" });
  const channelCandidates = [
    target("a", channelConfig, channel("a1")),
    target("b", channelConfig, channel("b1")),
    target("b", channelConfig, channel("b2")),
  ];
  const ordered = sourceBinding([{ serviceId: "a" }, { serviceId: "b" }]);
  scheduler.pin({
    instanceId: "instance",
    modelId: "gpt-5",
    target: channelCandidates[2]!,
    now: 1_000,
  });
  expect(ids(scheduler.order(input(channelCandidates, ordered, 1_500)))).toEqual([
    "a:a1",
    "b:b2",
    "b:b1",
  ]);
  scheduler.forget(channelCandidates[2]!);
  expect(ids(scheduler.order(input(channelCandidates, ordered, 1_500)))).toEqual([
    "a:a1",
    ...rotated(["b:b1", "b:b2"], spreadHash("b", scopeOf()) % 2),
  ]);
  scheduler.pin({
    instanceId: "instance",
    modelId: "gpt-5",
    target: channelCandidates[2]!,
    now: 1_000,
  });
  scheduler.forget(channelCandidates[1]!);
  expect(ids(scheduler.order(input(channelCandidates, ordered, 1_500)))).toEqual([
    "a:a1",
    "b:b2",
    "b:b1",
  ]);

  const tiered = sourceBinding(
    [
      { serviceId: "a", priority: 1 },
      { serviceId: "b", priority: 2 },
    ],
    { schedulingPolicy: "sticky" },
  );
  expect(ids(scheduler.order(input(channelCandidates, tiered, 1_500)))).toEqual([
    "a:a1",
    "b:b2",
    "b:b1",
  ]);

  const shared = makeService({ schedulingPolicy: "sticky" });
  const sharedCandidates = [
    target("a", shared, channel("x")),
    target("a", shared, channel("y")),
    target("b", shared, channel("x")),
    target("b", shared, channel("y")),
  ];
  const sharedOrder = sourceBinding([{ serviceId: "a" }, { serviceId: "b" }]);
  scheduler.pin({
    instanceId: "instance",
    sessionId: "pinned",
    modelId: "gpt-5",
    target: sharedCandidates[2]!,
    now: 1_000,
  });
  expect(ids(scheduler.order(input(sharedCandidates, sharedOrder, 1_500, "pinned")))).toEqual([
    ...rotated(["a:x", "a:y"], spreadHash("a", scopeOf("pinned")) % 2),
    "b:x",
    "b:y",
  ]);

  const before = makeService({ schedulingPolicy: "sticky" });
  const after = { ...makeService({ schedulingPolicy: "sticky" }), revision: 1 };
  const beforeCandidates = [
    target("a", before, channel("a1")),
    target("b", before, channel("b1")),
    target("b", before, channel("b2")),
  ];
  const afterCandidates = [
    target("a", after, channel("a1")),
    target("b", after, channel("b1")),
    target("b", after, channel("b2")),
  ];
  scheduler.pin({
    instanceId: "instance",
    sessionId: "rev",
    modelId: "gpt-5",
    target: beforeCandidates[2]!,
    now: 1_000,
  });
  expect(ids(scheduler.order(input(beforeCandidates, ordered, 1_500, "rev")))).toEqual([
    "a:a1",
    "b:b2",
    "b:b1",
  ]);
  expect(ids(scheduler.order(input(afterCandidates, ordered, 1_500, "rev")))).toEqual([
    "a:a1",
    ...rotated(["b:b1", "b:b2"], spreadHash("b", scopeOf("rev")) % 2),
  ]);

  const cooled = { ...channel("b2"), cooldownUntil: 5_000 };
  scheduler.pin({
    instanceId: "instance",
    sessionId: "cooled",
    modelId: "gpt-5",
    target: target("b", before, cooled),
    now: 1_000,
  });
  expect(ids(scheduler.order(input(beforeCandidates, ordered, 1_500, "cooled")))).toEqual([
    "a:a1",
    ...rotated(["b:b1", "b:b2"], spreadHash("b", scopeOf("cooled")) % 2),
  ]);

  const expiring = makeService({ schedulingPolicy: "sticky", stickyTtlMs: 500 });
  const expiringCandidates = [
    target("a", expiring, channel("a1")),
    target("b", expiring, channel("b1")),
    target("b", expiring, channel("b2")),
  ];
  scheduler.pin({
    instanceId: "instance",
    sessionId: "ttl",
    modelId: "gpt-5",
    target: expiringCandidates[2]!,
    now: 1_000,
  });
  expect(ids(scheduler.order(input(expiringCandidates, ordered, 1_500, "ttl")))).toEqual([
    "a:a1",
    "b:b2",
    "b:b1",
  ]);
  expect(ids(scheduler.order(input(expiringCandidates, ordered, 1_501, "ttl")))).toEqual([
    "a:a1",
    ...rotated(["b:b1", "b:b2"], spreadHash("b", scopeOf("ttl")) % 2),
  ]);
});

it("invalidates service-level sticky pins on revision bumps", () => {
  const scheduler = makeChannelScheduler();
  const base = () => makeService();
  const before = [
    target("a", base(), channel("a1")),
    target("b", base(), channel("b1")),
    target("c", base(), channel("c1")),
  ];
  const after = [
    target("a", { ...base(), revision: 2 }, channel("a1")),
    target("b", { ...base(), revision: 2 }, channel("b1")),
    target("c", { ...base(), revision: 2 }, channel("c1")),
  ];
  const binding = sourceBinding([{ serviceId: "a" }, { serviceId: "b" }, { serviceId: "c" }], {
    schedulingPolicy: "sticky",
  });
  scheduler.pin({
    instanceId: "instance",
    sessionId: "rev-svc",
    modelId: "gpt-5",
    target: before[1]!,
    now: 1_000,
  });
  expect(ids(scheduler.order(input(before, binding, 2_000, "rev-svc")))).toEqual([
    "b:b1",
    "a:a1",
    "c:c1",
  ]);
  expect(ids(scheduler.order(input(after, binding, 2_000, "rev-svc")))).toEqual(
    rotated(["a:a1", "b:b1", "c:c1"], stableHash(scopeOf("rev-svc")) % 3),
  );
});

it("rotates independently per instance binding while sessions continue the rotation", () => {
  const scheduler = makeChannelScheduler();
  const config = makeService({ schedulingPolicy: "round-robin" });
  const candidates = [target("a", config, channel("x")), target("a", config, channel("y"))];
  const binding = sourceBinding([{ serviceId: "a" }]);
  const instance = (id: string, sessionId?: string) => ({
    ...input(candidates, binding, 0, sessionId),
    instanceId: id,
  });
  expect(ids(scheduler.order(instance("one")))).toEqual(["a:x", "a:y"]);
  expect(ids(scheduler.order(instance("one", "session-1")))).toEqual(["a:y", "a:x"]);
  expect(ids(scheduler.order(instance("two")))).toEqual(["a:x", "a:y"]);
});

it("bounds cursor and sticky state", () => {
  const scheduler = makeChannelScheduler();
  const rotating = makeService({ schedulingPolicy: "round-robin" });
  const rotation = [target("a", rotating, channel("x")), target("a", rotating, channel("y"))];
  const plain = sourceBinding([{ serviceId: "a" }]);
  expect(ids(scheduler.order(input(rotation, plain)))).toEqual(["a:x", "a:y"]);
  for (let index = 0; index < 4_100; index += 1)
    scheduler.order(input(rotation, plain, 0, undefined, `fill-${index}`));
  expect(ids(scheduler.order(input(rotation, plain)))).toEqual(["a:x", "a:y"]);

  const sticky = makeService({ schedulingPolicy: "sticky" });
  const pins = [target("a", sticky, channel("x")), target("a", sticky, channel("y"))];
  scheduler.pin({ instanceId: "instance", modelId: "gpt-5", target: pins[1]!, now: 0 });
  expect(ids(scheduler.order(input(pins, plain)))).toEqual(["a:y", "a:x"]);
  for (let index = 0; index < 4_100; index += 1)
    scheduler.pin({
      instanceId: "instance",
      sessionId: `fill-${index}`,
      modelId: "gpt-5",
      target: pins[1]!,
      now: 0,
    });
  expect(ids(scheduler.order(input(pins, plain)))).toEqual(
    rotated(["a:x", "a:y"], spreadHash("a", scopeOf()) % 2),
  );
});
