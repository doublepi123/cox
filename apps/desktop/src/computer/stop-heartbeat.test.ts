import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { COMPUTER_STOP_HEARTBEAT_MS, startComputerStopHeartbeat } from "./stop-heartbeat.ts";

afterEach(() => vi.useRealTimers());

describe("computer stop-path heartbeat", () => {
  it("polls the native listener immediately and every 500ms, stops on disposal", async () => {
    vi.useFakeTimers();
    const request = vi.fn(async () => null);
    const failure = vi.fn();
    const monitor = startComputerStopHeartbeat({ request }, failure);
    expect(request).toHaveBeenCalledWith("stopPath.heartbeat", {}, 1500);
    await vi.advanceTimersByTimeAsync(2 * COMPUTER_STOP_HEARTBEAT_MS);
    expect(request).toHaveBeenCalledTimes(3);
    expect(failure).not.toHaveBeenCalled();
    expect(monitor.canResume()).toBe(true);
    monitor.dispose();
    await vi.advanceTimersByTimeAsync(3 * COMPUTER_STOP_HEARTBEAT_MS);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("does not overlap slow heartbeats or schedule after a disposed request", async () => {
    vi.useFakeTimers();
    let resolve!: () => void;
    const request = vi.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    );
    const monitor = startComputerStopHeartbeat({ request }, vi.fn());
    await vi.advanceTimersByTimeAsync(3000);
    expect(request).toHaveBeenCalledTimes(1);
    monitor.dispose();
    resolve();
    expect(monitor.canResume()).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("reports each interrupted heartbeat stream only once and retries without resuming control", async () => {
    vi.useFakeTimers();
    const error = Error("disconnected");
    const request = vi
      .fn()
      .mockRejectedValueOnce(error)
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(error);
    const failure = vi.fn();
    const monitor = startComputerStopHeartbeat({ request }, failure);
    await vi.advanceTimersByTimeAsync(COMPUTER_STOP_HEARTBEAT_MS);
    expect(monitor.canResume()).toBe(false);
    await vi.advanceTimersByTimeAsync(COMPUTER_STOP_HEARTBEAT_MS);
    expect(monitor.canResume()).toBe(true);
    await vi.advanceTimersByTimeAsync(COMPUTER_STOP_HEARTBEAT_MS);
    expect(monitor.canResume()).toBe(false);
    expect(request).toHaveBeenCalledTimes(4);
    expect(failure).toHaveBeenCalledTimes(2);
    expect(failure).toHaveBeenLastCalledWith(error);
    monitor.dispose();
  });

  it("ignores a retired engine's late timeout while its replacement is healthy", async () => {
    vi.useFakeTimers();
    const old = Promise.withResolvers<void>();
    const failure = vi.fn();
    const retired = startComputerStopHeartbeat({ request: () => old.promise }, failure);
    retired.dispose();
    const current = startComputerStopHeartbeat({ request: async () => null }, failure);
    old.reject(Error("late timeout"));
    await vi.advanceTimersByTimeAsync(500);
    expect(failure).not.toHaveBeenCalled();
    expect(retired.canResume()).toBe(false);
    expect(current.canResume()).toBe(true);
    current.dispose();
  });
});
