import { MIN_SCHEDULED_TASK_INTERVAL_MS, type ScheduledTaskSchedule } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

const MINUTE_MS = 60_000;

export function parseTimeOfDay(value: string): { hour: number; minute: number } | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function effectiveIntervalMs(everyMs: number): number {
  return Math.max(everyMs, MIN_SCHEDULED_TASK_INTERVAL_MS);
}

export function nextScheduledRunAt(
  schedule: ScheduledTaskSchedule,
  from: DateTime.DateTime,
  intervalDueAt?: DateTime.DateTime,
): DateTime.DateTime | null {
  if (schedule.type === "webhook") return null;
  if (schedule.type === "interval") {
    // Intervals advance elapsed time, including across daylight-saving changes.
    const interval = effectiveIntervalMs(schedule.everyMs);
    if (intervalDueAt === undefined) return DateTime.addDuration(from, interval);
    // Count from the slot that was due, so a late poll or a slow dispatch does not push
    // every later occurrence back; slots that already passed are skipped.
    const elapsed = DateTime.toEpochMillis(from) - DateTime.toEpochMillis(intervalDueAt);
    if (elapsed < 0) return intervalDueAt;
    return DateTime.addDuration(from, interval - (elapsed % interval));
  }
  if (schedule.type === "once") {
    const runAt = DateTime.make(schedule.runAt);
    return Option.isSome(runAt) &&
      DateTime.toEpochMillis(runAt.value) > DateTime.toEpochMillis(from)
      ? runAt.value
      : null;
  }

  const time = parseTimeOfDay(schedule.timeOfDay);
  if (time === null) return null;
  const weekdays =
    schedule.weekdays && schedule.weekdays.length > 0 ? new Set(schedule.weekdays) : null;
  const fromWeekday = DateTime.toParts(from).weekDay;
  for (let offset = -1; offset <= 7; offset += 1) {
    if (weekdays !== null && !weekdays.has((fromWeekday + offset + 7) % 7)) continue;
    const candidate = DateTime.mutate(from, (date) => {
      date.setUTCDate(date.getUTCDate() + offset);
      date.setUTCHours(time.hour, time.minute, 0, 0);
    });
    if (DateTime.toEpochMillis(candidate) <= DateTime.toEpochMillis(from)) continue;
    return candidate;
  }
  return null;
}

function weekdayKey(weekdays: ReadonlyArray<number> | undefined): string {
  const unique = [...new Set(weekdays ?? [])].toSorted((x, y) => x - y);
  if (unique.length === 0 || unique.length === 7) return "daily";
  return unique.join(",");
}

export function isSameSchedule(a: ScheduledTaskSchedule, b: ScheduledTaskSchedule): boolean {
  if (a.type === "interval") {
    if (
      b.type !== "interval" ||
      effectiveIntervalMs(a.everyMs) !== effectiveIntervalMs(b.everyMs)
    ) {
      return false;
    }
    if (a.firstRunAt === undefined && b.firstRunAt === undefined) return true;
    if (a.firstRunAt === undefined || b.firstRunAt === undefined) return false;
    const aFirst = DateTime.make(a.firstRunAt);
    const bFirst = DateTime.make(b.firstRunAt);
    return (
      Option.isSome(aFirst) &&
      Option.isSome(bFirst) &&
      DateTime.toEpochMillis(aFirst.value) === DateTime.toEpochMillis(bFirst.value)
    );
  }
  if (a.type === "webhook") return b.type === "webhook";
  if (a.type === "once") {
    if (b.type !== "once") return false;
    const aRunAt = DateTime.make(a.runAt);
    const bRunAt = DateTime.make(b.runAt);
    return (
      Option.isSome(aRunAt) &&
      Option.isSome(bRunAt) &&
      DateTime.toEpochMillis(aRunAt.value) === DateTime.toEpochMillis(bRunAt.value)
    );
  }
  if (b.type !== "fixed_time") return false;
  // Compare parsed times so padded-hour edits do not reschedule pending runs.
  const aTime = parseTimeOfDay(a.timeOfDay);
  const bTime = parseTimeOfDay(b.timeOfDay);
  return (
    aTime !== null &&
    bTime !== null &&
    aTime.hour === bTime.hour &&
    aTime.minute === bTime.minute &&
    weekdayKey(a.weekdays) === weekdayKey(b.weekdays)
  );
}

const MISSED_FIXED_TIME_GRACE_MS = 10 * MINUTE_MS;

export function isMissedFixedTimeRun(
  schedule: ScheduledTaskSchedule,
  dueAt: DateTime.DateTime,
  now: DateTime.DateTime,
): boolean {
  if (schedule.type !== "fixed_time") return false;
  return DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) > MISSED_FIXED_TIME_GRACE_MS;
}

/**
 * The fixed-time slot that `now` is no more than the grace period past, if any. A server
 * back after missing one slot can still be on time for a later one.
 */
export function currentFixedTimeSlot(
  schedule: ScheduledTaskSchedule,
  now: DateTime.DateTime,
): DateTime.DateTime | null {
  if (schedule.type !== "fixed_time") return null;
  // The search starts after `from`, so start just before the earliest slot still on time.
  const slot = nextScheduledRunAt(
    schedule,
    DateTime.subtract(now, { milliseconds: MISSED_FIXED_TIME_GRACE_MS + 1 }),
  );
  return slot !== null && DateTime.toEpochMillis(slot) <= DateTime.toEpochMillis(now) ? slot : null;
}
