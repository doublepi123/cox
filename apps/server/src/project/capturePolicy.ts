import { MemoryCaptureState, MemoryCaptureSettings } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";

const Cursor = Schema.Struct({ at: Schema.String, id: Schema.String });
const StoredCaptureSettings = Schema.Struct({
  enabled: MemoryCaptureSettings.fields.enabled,
  history: MemoryCaptureSettings.fields.history,
  dailyLimit: MemoryCaptureSettings.fields.dailyLimit,
});
const StoredCaptureView = Schema.Struct({
  settings: StoredCaptureSettings,
  lastRunAt: MemoryCaptureState.fields.lastRunAt,
  error: MemoryCaptureState.fields.error,
  saved: MemoryCaptureState.fields.saved,
  usedToday: MemoryCaptureState.fields.usedToday,
  lastTitles: MemoryCaptureState.fields.lastTitles,
  lastRunId: Schema.optionalKey(Schema.String),
});
export const StoredCapture = Schema.Struct({
  view: StoredCaptureView,
  since: Schema.String,
  next: Cursor,
  older: Cursor,
  historyAt: Schema.NullOr(Schema.String),
});
export type StoredCapture = typeof StoredCapture.Type;
export type CaptureCursor = typeof Cursor.Type;
export type CaptureDirection = "new" | "history";

export function captureView(stored: StoredCapture, at: string): MemoryCaptureState {
  const { view } = stored;
  return view.lastRunAt?.slice(0, 10) === at.slice(0, 10) ? view : { ...view, usedToday: 0 };
}

export function configureCapture(
  old: StoredCapture | undefined,
  settings: MemoryCaptureSettings,
  at: string,
): StoredCapture {
  const start = { at, id: "" };
  const reset = !old?.view.settings.enabled && settings.enabled;
  const previous = old && captureView(old, at);
  return {
    view: {
      settings,
      usedToday: previous?.usedToday ?? 0,
      lastRunAt: previous?.lastRunAt ?? null,
      error: null,
      saved: previous?.saved ?? 0,
      lastTitles: previous?.lastTitles ?? [],
      ...(previous?.lastRunId !== undefined ? { lastRunId: previous.lastRunId } : {}),
    },
    since: reset || !old ? at : old.since,
    next: reset || !old ? start : old.next,
    older: old?.older ?? start,
    historyAt: old?.historyAt ?? null,
  };
}

export function captureDirections(stored: StoredCapture, at: string): CaptureDirection[] {
  const { settings, usedToday, error, lastRunAt } = captureView(stored, at);
  if (usedToday >= settings.dailyLimit) return [];
  const now = DateTime.toEpochMillis(DateTime.makeUnsafe(at));
  if (error && lastRunAt && now - DateTime.toEpochMillis(DateTime.makeUnsafe(lastRunAt)) < 3600000)
    return [];
  const directions: CaptureDirection[] = [];
  if (
    settings.history &&
    (!stored.historyAt ||
      now - DateTime.toEpochMillis(DateTime.makeUnsafe(stored.historyAt)) >= 7 * 86400000)
  )
    directions.push("history");
  if (settings.enabled) directions.push("new");
  return directions;
}

export function reserveCapture(
  stored: StoredCapture,
  at: string,
  direction: CaptureDirection,
  runId?: string,
): StoredCapture {
  if (!captureDirections(stored, at).includes(direction))
    throw new Error("Memory capture unavailable");
  const view = captureView(stored, at);
  return {
    ...stored,
    view: {
      ...view,
      lastRunAt: at,
      error: "Memory capture interrupted.",
      ...(runId !== undefined ? { lastRunId: runId } : {}),
    },
  };
}

export function commitCapture(
  stored: StoredCapture,
  at: string,
  direction: CaptureDirection,
  cursor: CaptureCursor,
): StoredCapture {
  const view = captureView(stored, at);
  return {
    ...stored,
    ...(direction === "new" ? { next: cursor } : { older: cursor, historyAt: at }),
    view: {
      ...view,
      lastRunAt: at,
      usedToday: view.usedToday + 1,
      error: null,
    },
  };
}
