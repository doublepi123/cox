import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId, type DiscoveredLocalServer } from "@t3tools/contracts";
import type { Atom } from "effect/reactivity";
import { Profiler } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const mocks = vi.hoisted(() => ({
  presentationAtom: null as Atom.Writable<unknown> | null,
}));

vi.mock(import("../../state/presentation"), async (importOriginal) => {
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  const actual = await importOriginal();
  const presentationAtom = ReactivityAtom.make<unknown>(null);
  mocks.presentationAtom = presentationAtom;
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationAtom: (() => presentationAtom) as never,
    },
  };
});
vi.mock(import("../../state/preview"), async (importOriginal) => {
  const { Atom: ReactivityAtom } = await import("effect/reactivity");
  const actual = await importOriginal();
  return {
    ...actual,
    previewEnvironment: {
      ...actual.previewEnvironment,
      stopLocalServer: {
        ...actual.previewEnvironment.stopLocalServer,
        permissionAtom: (() => ReactivityAtom.make(true)) as never,
      },
    },
  };
});

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));

vi.mock(import("../../portDiscoveryState"), async (importOriginal) => ({
  ...(await importOriginal()),
  useThreadDiscoveredPorts: () =>
    Array.from(
      { length: 10 },
      (_, index) =>
        ({
          pid: index,
          port: 3000 + index,
          url: `http://localhost:${3000 + index}`,
          terminal: null,
          processName: "node",
        }) as DiscoveredLocalServer,
    ),
}));

import { act, fakeTimers, render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { ThreadServersPanel } from "./ThreadServersPanel";

const panel = (threadId: string) => (
  <ThreadServersPanel
    environmentId={EnvironmentId.make("env")}
    threadId={ThreadId.make(threadId)}
  />
);

it("pages servers four at a time, collapses back, and resets on thread switch", async () => {
  await using screen = await render(panel("a"));
  const count = (selector: string) => screen.container.querySelectorAll(selector).length;
  const expectRows = (rows: number) => vi.waitFor(() => expect(count("li")).toBe(rows));

  await expectRows(4);
  await page.getByRole("button", { name: "Show 4 more" }).click();
  await expectRows(8);
  expect(count("[data-thread-details-server-overflow]")).toBe(4);
  await page.getByRole("button", { name: "Show 2 more" }).click();
  await expectRows(10);
  await page.getByRole("button", { name: "Show less" }).click();
  await expectRows(4);

  await page.getByRole("button", { name: "Show 4 more" }).click();
  await expectRows(8);
  await screen.rerender(panel("b"));
  await expectRows(4);
  await screen.rerender(panel("a"));
  await expectRows(4);
});

it("shares the hover delay between adjacent server rows", async () => {
  await using screen = await render(panel("hover"));
  const first = screen.getByRole("button", { name: /^localhost:3000/ });
  const second = screen.getByRole("button", { name: /^localhost:3001/ });
  await expect.element(second).toBeVisible();
  using _timers = fakeTimers();
  await userEvent.hover(first);
  await act(() => vi.advanceTimersByTime(200));
  expect(first.element()).toHaveAttribute("data-popup-open");
  await userEvent.hover(second);
  await act(() => vi.advanceTimersByTime(1));
  expect(second.element()).toHaveAttribute("data-popup-open");
});

it("skips re-renders on unrelated environment config updates when servers are listed", async () => {
  appAtomRegistry.set(mocks.presentationAtom!, {
    connection: { phase: "connected" },
    serverConfig: {
      environment: { capabilities: { localServerStop: false } },
      revision: 0,
    },
  });
  let updateCommits = 0;
  await using _screen = await render(
    <Profiler
      id="ThreadServersPanel-with-servers"
      onRender={(_id, phase) => {
        if (phase === "update") updateCommits += 1;
      }}
    >
      <RegistryContext.Provider value={appAtomRegistry}>{panel("b")}</RegistryContext.Provider>
    </Profiler>,
  );

  await expect.element(page.getByText("localhost:3000", { exact: true })).toBeVisible();
  updateCommits = 0;

  for (let revision = 1; revision <= 3; revision++) {
    await act(() => {
      appAtomRegistry.set(mocks.presentationAtom!, {
        connection: { phase: "connected" },
        serverConfig: {
          environment: { capabilities: { localServerStop: false } },
          revision,
        },
      });
    });
  }
  expect(updateCommits).toBe(0);

  await act(() => {
    appAtomRegistry.set(mocks.presentationAtom!, {
      connection: { phase: "connected" },
      serverConfig: {
        environment: { capabilities: { localServerStop: true } },
        revision: 4,
      },
    });
  });
  await expect
    .element(page.getByRole("button", { name: "Stop localhost:3000" }))
    .toBeInTheDocument();
});
