import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../test/render";
import { useNowAfter, useNowAfterDeadlines } from "./useDeadline";

function Probe(props: { deadlineMs: number }) {
  const nowMs = useNowAfter(props.deadlineMs);
  return <output>{nowMs >= props.deadlineMs ? "passed" : "pending"}</output>;
}

describe("useNowAfter", () => {
  it("reads a fresh clock when a later deadline passes", async () => {
    // The first render reads the clock.
    using _timers = fakeTimers({ now: 0 });
    await using screen = await render(<Probe deadlineMs={1_000} />, {
      // A bare hook probe; nothing here navigates.
      router: false,
    });
    await screen.rerender(<Probe deadlineMs={2_000} />);
    await expect.element(screen.getByText("pending")).toBeInTheDocument();

    await act(() => vi.advanceTimersByTime(2_000));
    await expect.element(screen.getByText("passed")).toBeInTheDocument();
  });
});

function DeadlinesProbe(props: { deadlines: ReadonlyArray<number> }) {
  const nowMs = useNowAfterDeadlines(props.deadlines);
  return <output>{`now:${nowMs}`}</output>;
}

describe("useNowAfterDeadlines", () => {
  it("re-reads the clock only as each pending deadline passes", async () => {
    using _timers = fakeTimers({ now: 0 });
    await using screen = await render(<DeadlinesProbe deadlines={[3_000, 1_000, -5]} />, {
      router: false,
    });
    await expect.element(screen.getByText("now:0")).toBeInTheDocument();

    await act(() => vi.advanceTimersByTime(500));
    await expect.element(screen.getByText("now:0")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTime(500));
    await expect.element(screen.getByText("now:1000")).toBeInTheDocument();
    await act(() => vi.advanceTimersByTime(2_000));
    await expect.element(screen.getByText("now:3000")).toBeInTheDocument();
  });
});
