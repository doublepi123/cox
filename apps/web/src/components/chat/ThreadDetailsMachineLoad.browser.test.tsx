import {
  CALM_HOST_PRESSURE,
  EnvironmentId,
  type HostPressure,
  type HostResourcesSnapshot,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ThreadDetailsMachineLoad } from "./ThreadDetailsMachineLoad";

const environmentId = EnvironmentId.make("studio");
const state = vi.hoisted(() => ({
  phase: "connected",
  sample: null as unknown,
  pressure: undefined as HostPressure | undefined,
  presentationsAtom: Symbol("presentationsAtom"),
  hostPressureAtom: Symbol("hostPressureAtom"),
  resourcesAtom: Symbol("resourcesAtom"),
}));
vi.mock("../../state/presentation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/presentation")>();
  return {
    ...actual,
    environmentHostPressureAtom: state.hostPressureAtom,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationsAtom: state.presentationsAtom,
    },
  };
});
vi.mock("../../state/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      liveHostResources: () => state.resourcesAtom,
    },
  };
});
vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/entities")>()),
  useServerConfigs: () => new Map([[environmentId, { hostPressure: state.pressure }]]),
}));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: unknown, select?: (value: unknown) => unknown) => {
      if (atom === state.resourcesAtom) {
        return state.sample === null
          ? { _tag: "Initial", waiting: true }
          : { _tag: "Success", value: state.sample, waiting: false };
      }
      if (atom === state.presentationsAtom) {
        const presentations = new Map([[environmentId, { connection: { phase: state.phase } }]]);
        return select ? select(presentations) : presentations;
      }
      if (atom === state.hostPressureAtom) {
        const pressures = new Map(state.pressure ? [[environmentId, state.pressure]] : []);
        return select ? select(pressures) : pressures;
      }
      return (actual.useAtomValue as (...args: ReadonlyArray<unknown>) => unknown)(atom, select);
    },
  };
});

const GiB = 1024 ** 3;
const sample = (cpuUtilization: number) =>
  ({
    sampledAt: 1,
    cpuUtilization,
    cpuCount: 8,
    totalMemoryBytes: 16 * GiB,
    availableMemoryBytes: 8 * GiB,
  }) as HostResourcesSnapshot;

describe("ThreadDetailsMachineLoad", () => {
  it("colors gauges using the thread machine's reported pressure", async () => {
    state.phase = "connected";
    state.sample = { ...sample(0.42), diskFreeBytes: GiB, diskTotalBytes: 10 * GiB };
    state.pressure = {
      ...CALM_HOST_PRESSURE,
      cpu: "elevated",
      io: "severe",
      memory: "elevated",
      disk: "severe",
    };
    await using screen = await render(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.querySelector('[aria-label^="CPU:"] .bg-warning')).not.toBeNull();
    expect(screen.container.querySelector('[aria-label^="Memory:"] .bg-warning')).not.toBeNull();
    expect(screen.container.querySelector('[aria-label^="Disk:"] .bg-error')).not.toBeNull();
    expect(
      screen.container.querySelector(
        '[aria-label="Disk I/O: High wait time. Some tasks are waiting for disk reads or writes."]',
      ),
    ).not.toBeNull();
  });
  it("leaves out the disk I/O row while nothing waits on the disk", async () => {
    state.phase = "connected";
    state.sample = sample(0.42);
    state.pressure = { ...CALM_HOST_PRESSURE, cpu: "severe" };
    await using screen = await render(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.querySelector('[aria-label^="CPU:"] .bg-error')).not.toBeNull();
    expect(screen.container.querySelector('[aria-label^="Disk I/O:"]')).toBeNull();
  });
  it("hides the sample held across a reconnect until a fresh one arrives", async () => {
    state.phase = "connected";
    state.pressure = undefined;
    state.sample = sample(0.42);
    await using screen = await render(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.textContent).toContain("42%");

    state.phase = "backoff";
    await screen.rerender(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.textContent).toBe("");

    // Reconnected, but the refresh has not answered yet: the query still holds the old sample.
    state.phase = "connected";
    await screen.rerender(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.textContent).toBe("");

    state.sample = sample(0.17);
    await screen.rerender(<ThreadDetailsMachineLoad environmentId={environmentId} />);
    expect(screen.container.textContent).toContain("17%");
  });
});
