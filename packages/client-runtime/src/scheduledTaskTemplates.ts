import type { ScheduledTask } from "@t3tools/contracts";

export type ScheduledTaskTemplateId = "dependency-check" | "triage-issues" | "flaky-tests";

export interface ScheduledTaskTemplate {
  readonly id: ScheduledTaskTemplateId;
  readonly badge: string;
  readonly title: string;
  /** Shown translated; sent to the agent untranslated as the prompt. */
  readonly description: string;
  readonly schedule: Extract<ScheduledTask["schedule"], { type: "fixed_time" | "interval" }>;
}

/** Starting points offered while an environment has no tasks; each opens the editor prefilled. */
export const SCHEDULED_TASK_TEMPLATES: ReadonlyArray<ScheduledTaskTemplate> = [
  {
    id: "dependency-check",
    badge: "Daily at 02:00",
    title: "Nightly dependency check",
    description: "Check for outdated dependencies and open a pull request when tests pass.",
    schedule: { type: "fixed_time", timeOfDay: "02:00", weekdays: [0, 1, 2, 3, 4, 5, 6] },
  },
  {
    id: "triage-issues",
    badge: "Weekdays at 09:30",
    title: "Triage new issues",
    description: "Label and summarize issues opened since yesterday.",
    schedule: { type: "fixed_time", timeOfDay: "09:30", weekdays: [1, 2, 3, 4, 5] },
  },
  {
    id: "flaky-tests",
    badge: "Every 6 hours",
    title: "Watch flaky tests",
    description: "Rerun flaky tests and report failures that happen twice.",
    schedule: { type: "interval", everyMs: 6 * 60 * 60_000 },
  },
];
