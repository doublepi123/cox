export type WorkflowTriggerTranslate = (
  key: string,
  values?: Readonly<Record<string, string | number>>,
) => string;

const DAILY_TRIGGER = /^daily at (\d{1,2}:\d{2})(?: on (.+))?$/;
const EVERY_TRIGGER = /^every (.+)$/;
const PULL_REQUEST_TRIGGER = /^new pull requests in (.+)$/;
const WEBHOOK_TRIGGER = /^webhook (.+)$/;
const WEEKDAY_KEYS: Record<string, true> = {
  Sun: true,
  Mon: true,
  Tue: true,
  Wed: true,
  Thu: true,
  Fri: true,
  Sat: true,
};

/**
 * Localizes the trigger summaries the server writes in words, such as "daily at 09:30 on Mon".
 * Unknown shapes and values stay exactly as the server sent them.
 */
export function formatWorkflowTriggerLabel(trigger: string, gt: WorkflowTriggerTranslate): string {
  const daily = DAILY_TRIGGER.exec(trigger);
  if (daily !== null) {
    const time = daily[1]!;
    const rawDays = daily[2];
    if (rawDays === undefined) return gt("daily at {time}", { time });
    const days = rawDays
      .split(", ")
      .map((day) => (WEEKDAY_KEYS[day] === true ? gt(day) : day))
      .join(", ");
    return gt("daily at {time} on {days}", { time, days });
  }
  const every = EVERY_TRIGGER.exec(trigger);
  if (every !== null) return gt("every {interval}", { interval: every[1]! });
  const pullRequests = PULL_REQUEST_TRIGGER.exec(trigger);
  if (pullRequests !== null) {
    return gt("new pull requests in {project}", { project: pullRequests[1]! });
  }
  const webhook = WEBHOOK_TRIGGER.exec(trigger);
  if (webhook !== null) return gt("webhook {name}", { name: webhook[1]! });
  return trigger;
}
