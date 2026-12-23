import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { Profiler } from "react";
import { expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  targets: [] as Array<unknown>,
  detailAtom: null as unknown as Atom.Writable<AsyncResult.AsyncResult<unknown, never>>,
}));
vi.mock(import("~/state/pullRequests"), async (original) => {
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  const actual = await original();
  const detailAtom = ReactivityAtom.make<AsyncResult.AsyncResult<unknown, never>>(
    AsyncResult.initial(true),
  );
  state.detailAtom = detailAtom;
  return {
    ...actual,
    pullRequestEnvironment: {
      ...actual.pullRequestEnvironment,
      detail: ((target: unknown) => {
        state.targets.push(target);
        return detailAtom;
      }) as never,
    },
  };
});

import { act, fakeTimers, render } from "../../../test/render";
import { usePullRequestIntentPrefetch } from "./usePullRequestIntentPrefetch";

const environmentId = EnvironmentId.make("environment");
const row = {
  environmentId,
  projectId: ProjectId.make("project"),
  host: "GitHub.com",
  repository: "owner/repo",
  number: 7,
};

function Rows({ onRender }: { onRender?: () => void }) {
  onRender?.();
  const prefetch = usePullRequestIntentPrefetch(() => true);
  return (
    <>
      <button type="button" onClick={() => prefetch(row)}>
        rest
      </button>
      <button type="button" onClick={() => prefetch(null)}>
        leave
      </button>
    </>
  );
}

it("reads the panel's detail once intent rests on a row for 150 ms", async () => {
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  state.targets = [];
  registry.set(state.detailAtom, AsyncResult.initial(true));
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <Rows />
    </RegistryContext.Provider>,
    { router: false },
  );
  using _timers = fakeTimers({ now: 0 });
  const rest = screen.getByRole("button", { name: "rest" }).element() as HTMLElement;
  const leave = screen.getByRole("button", { name: "leave" }).element() as HTMLElement;

  await act(() => {
    rest.click();
    leave.click();
  });
  await act(() => vi.advanceTimersByTime(1_000));
  expect(state.targets).toEqual([]);

  await act(() => rest.click());
  await act(() => vi.advanceTimersByTime(149));
  expect(state.targets).toEqual([]);
  await act(() => vi.advanceTimersByTime(1));
  expect(JSON.stringify(state.targets.at(-1))).toBe(
    JSON.stringify({
      environmentId,
      input: {
        projectId: row.projectId,
        repository: "owner/repo",
        number: 7,
        host: "github.com",
        allowStale: false,
      },
    }),
  );

  await act(() => leave.click());
  expect(state.targets).toHaveLength(1);
});

it("mounts the prefetched detail atom without subscribing its page to updates", async () => {
  const registry = AtomRegistry.make();
  using _registry = { [Symbol.dispose]: () => registry.dispose() };
  state.targets = [];
  registry.set(state.detailAtom, AsyncResult.initial(true));
  let renders = 0;
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <Profiler id="prefetch-page" onRender={() => (renders += 1)}>
        <Rows />
      </Profiler>
    </RegistryContext.Provider>,
    { router: false },
  );
  using _timers = fakeTimers({ now: 0 });
  const rest = screen.getByRole("button", { name: "rest" }).element() as HTMLElement;
  await act(() => rest.click());
  await act(() => vi.advanceTimersByTime(150));
  expect(registry.getNodes().has(state.detailAtom)).toBe(true);
  renders = 0;
  await act(() => registry.set(state.detailAtom, AsyncResult.success({ detail: true })));
  expect(renders).toBe(0);
});
