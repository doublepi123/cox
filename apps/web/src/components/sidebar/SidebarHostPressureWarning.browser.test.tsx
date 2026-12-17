import { CALM_HOST_PRESSURE, EnvironmentId, type HostPressure, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { SidebarMenu, SidebarProvider } from "../ui/sidebar";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { SidebarHostPressureWarning } from "./SidebarHostPressureWarning";

type Machine = { readonly environment: { readonly label: string }; hostPressure: HostPressure };
const state = vi.hoisted(() => ({
  configs: new Map<string, Machine>(),
  disconnected: new Set<string>(),
  presentationsAtom: Symbol("presentationsAtom"),
  hostPressureAtom: Symbol("hostPressureAtom"),
}));
vi.mock("../../state/presentation", () => ({
  environmentPresentations: { presentationsAtom: state.presentationsAtom },
  environmentHostPressureAtom: state.hostPressureAtom,
}));
vi.mock("@effect/atom-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@effect/atom-react")>();
  return {
    ...actual,
    useAtomValue: (atom: unknown, ...rest: ReadonlyArray<unknown>) => {
      if (atom === state.presentationsAtom) {
        return new Map(
          [...state.configs.keys()].map((id) => [
            id,
            { connection: { phase: state.disconnected.has(id) ? "offline" : "connected" } },
          ]),
        );
      }
      if (atom === state.hostPressureAtom) {
        return new Map([...state.configs].map(([id, config]) => [id, config.hostPressure]));
      }
      return (actual.useAtomValue as (...args: ReadonlyArray<unknown>) => unknown)(atom, ...rest);
    },
  };
});
vi.mock("../../state/entities", () => ({
  useServerConfigs: () => state.configs,
  useQuietThreadShell: () => null,
}));
vi.mock("../chat/useForceStopThread", () => ({
  useForceStopThread: () => ({
    canForceStop: false,
    stoppingThreadId: null,
    forceStopThread: async () => {},
  }),
}));

function setup(machines: Record<string, Partial<HostPressure>>, disconnected: string[] = []) {
  state.disconnected = new Set(disconnected);
  state.configs = new Map(
    Object.entries(machines).map(([label, pressure]) => [
      EnvironmentId.make(label),
      {
        environment: { label },
        hostPressure: {
          ...CALM_HOST_PRESSURE,
          heaviestAgents: [
            {
              threadId: ThreadId.make(`${label}-thread`),
              agent: "codex",
              memoryBytes: 6_000_000_000,
              cpuCores: 2,
            },
          ],
          ...pressure,
        },
      },
    ]),
  );
}

function Warning() {
  return (
    <SidebarProvider>
      <SidebarMenu>
        <SidebarHostPressureWarning />
      </SidebarMenu>
    </SidebarProvider>
  );
}

describe("SidebarHostPressureWarning", () => {
  it("names the machine when only one of several is strained", async () => {
    setup({ cups: { memory: "severe" }, nucbox: {} });
    await using screen = await render(<Warning />);
    expect(screen.container.querySelectorAll("[data-host-pressure]")).toHaveLength(1);
    const trigger = screen.getByRole("button", { name: "cups is low on memory" });
    expect(trigger.element().textContent).toBe("");
    await trigger.click();
    await expect
      .element(page.getByRole("heading", { name: "cups is low on memory" }))
      .toBeVisible();
    await expect.element(page.getByRole("group", { name: "Dismiss notice" })).toBeVisible();
  });

  it("reveals a long warning on hover and opens its details on click", async () => {
    const label = "Build MacBook Pro for the integration team";
    const warning = `${label} is overloaded`;
    setup({ [label]: { cpu: "severe" }, spare: {} });
    await using screen = await render(
      <SharedTooltipProvider>
        <div className="w-44">
          <Warning />
        </div>
      </SharedTooltipProvider>,
    );
    expect(screen.container.textContent).not.toContain(warning);

    const trigger = screen.getByRole("button", { name: warning });
    await userEvent.hover(trigger);
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="tooltip-popup"][data-open]')?.textContent).toBe(
        warning,
      ),
    );

    await userEvent.click(trigger);
    await expect.element(page.getByRole("dialog")).toBeVisible();
  });

  it("collapses strained machines into one notice listing each", async () => {
    setup({ cups: { memory: "severe" }, nucbox: { memory: "severe" }, vps: {} });
    await using screen = await render(<Warning />);
    const pills = screen.container.querySelectorAll<HTMLButtonElement>("[data-host-pressure]");
    expect(pills).toHaveLength(1);
    expect(pills[0]!.getAttribute("aria-label")).toBe("2 machines are low on memory");

    await act(() => pills[0]!.click());
    await vi.waitFor(() => {
      const popup = document.querySelector('[data-slot="popover-popup"]');
      expect(popup?.textContent).toContain("cups");
      expect(popup?.textContent).toContain("nucbox");
      expect(popup?.textContent).not.toContain("vps");
    });
  });

  it("falls back to a generic title when machines are strained differently", async () => {
    setup({ cups: { memory: "severe" }, nucbox: { disk: "severe", diskFreeBytes: 1_000_000 } });
    await using screen = await render(<Warning />);
    await expect
      .element(screen.getByRole("button", { name: "2 machines need attention" }))
      .toBeVisible();
  });

  it("names CPU and disk I/O waits apart when a machine is short on both", async () => {
    setup({ A: { cpu: "severe", io: "severe" }, B: { memory: "severe" } });
    await using screen = await render(<Warning />);
    await act(() =>
      screen.container.querySelector<HTMLButtonElement>("[data-host-pressure]")!.click(),
    );
    const popup = await vi.waitFor(() => {
      const element = document.querySelector('[data-slot="popover-popup"]');
      expect(element?.textContent).toContain("Some tasks are waiting for disk reads or writes.");
      return element!;
    });
    expect(popup.textContent).toContain("Some tasks are waiting for a free CPU.");
    const machineA = [...popup.querySelectorAll("section")].find(
      (section) => section.querySelector("p")?.textContent === "A",
    );
    expect(machineA?.querySelectorAll("p")[1]?.textContent).toBe(
      "Machine overloaded · Disk I/O waits",
    );
    expect(popup.textContent?.match(/Machine overloaded/g)).toHaveLength(2);
    expect(popup.textContent?.match(/Disk I\/O waits/g)).toHaveLength(2);
  });

  it("titles a machine short only on disk I/O by its disk waits", async () => {
    setup({ nucbox: { io: "severe" } });
    await using screen = await render(<Warning />);
    await expect
      .element(screen.getByRole("button", { name: "Disk I/O waits on nucbox" }))
      .toBeVisible();
  });

  it("shows local agent usage when macOS reports memory pressure", async () => {
    setup({ mac: { memory: "elevated", macOSMemory: { since: 1000, agentBytes: 6_000_000_000 } } });
    await using screen = await render(<Warning />);
    await screen.getByRole("button", { name: "mac is low on memory" }).click();
    await expect
      .element(
        page.getByText(/Local agents and their tools use about .*macOS can include this in Cox/),
      )
      .toBeVisible();
  });

  it("dismisses the active warning without hiding a new episode", async () => {
    using _dismissals = {
      [Symbol.dispose]: () => localStorage.removeItem("cox:host-pressure-dismissals"),
    };
    setup({ cups: { cpu: "severe", severeSince: { cpu: 1_000 } } });
    await using screen = await render(<Warning />);
    await screen.getByRole("button", { name: "cups is overloaded" }).click();
    const dismissal = page.getByRole("button", { name: "Until it clears" });
    await userEvent.click(dismissal);
    expect(screen.container.querySelector("[data-host-pressure]")).toBeNull();

    setup({ cups: { cpu: "severe", severeSince: { cpu: 90_000 } } });
    await screen.rerender(<Warning key="returned" />);
    await expect.element(screen.getByRole("button", { name: "cups is overloaded" })).toBeVisible();
  });

  it("leaves out a disconnected machine's last reading", async () => {
    setup({ cups: { memory: "severe" }, nucbox: { memory: "severe" } }, ["nucbox"]);
    await using screen = await render(<Warning />);
    await expect
      .element(screen.getByRole("button", { name: "cups is low on memory" }))
      .toBeVisible();
  });
});
