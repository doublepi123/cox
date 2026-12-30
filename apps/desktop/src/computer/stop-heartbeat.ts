/** The native engine announces asynchronous stop transitions on host heartbeats.
 * Keep the requests independent from agent work, bounded, and never overlap. */
export const COMPUTER_STOP_HEARTBEAT_MS = 500;
const HEARTBEAT_TIMEOUT_MS = 1500;

type HeartbeatClient = {
  request(method: string, params: unknown, timeoutMs: number): Promise<unknown>;
};

export function startComputerStopHeartbeat(
  client: HeartbeatClient,
  onFailure: (error: unknown) => void,
) {
  let disposed = false;
  let failed = false;
  let observed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function pulse() {
    if (disposed) return;
    try {
      await client.request("stopPath.heartbeat", {}, HEARTBEAT_TIMEOUT_MS);
      observed = true;
      failed = false;
    } catch (error) {
      if (!disposed && !failed) {
        failed = true;
        onFailure(error);
      }
    } finally {
      if (!disposed) {
        timer = setTimeout(() => void pulse(), COMPUTER_STOP_HEARTBEAT_MS);
        timer.unref?.();
      }
    }
  }

  void pulse();
  return {
    canResume: () => observed && !failed && !disposed,
    dispose() {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
    },
  };
}
