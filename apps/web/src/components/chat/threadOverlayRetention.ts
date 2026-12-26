/**
 * Chat overlays (dialogs, media previews) are opened for one thread and must not
 * outlive its route. Overlay modules register here when they load, so the route
 * listener can drop them without importing the overlays themselves.
 */
const retainers: Array<(threadKey: string | null) => void> = [];
let shownThreadKey: string | null = null;

export function registerThreadOverlay(retain: (threadKey: string | null) => void): void {
  retainers.push(retain);
}

/** The thread key the chat route shows, when actions there need to note user activity. */
export function shownChatThreadKey(): string | null {
  return shownThreadKey;
}

/** Drops every overlay opened for a thread other than `threadKey`. */
export function retainThreadOverlaysForThread(threadKey: string | null): void {
  shownThreadKey = threadKey;
  for (const retain of retainers) retain(threadKey);
}

/** Drops the chat overlays shown on screen, e.g. once focus moves to the composer behind them. */
export function dismissShownChatOverlays(): void {
  for (const retain of retainers) retain(null);
}
