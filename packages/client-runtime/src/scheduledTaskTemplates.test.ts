import { describe, expect, it } from "vite-plus/test";

import { SCHEDULED_TASK_TEMPLATES } from "./scheduledTaskTemplates.ts";

describe("SCHEDULED_TASK_TEMPLATES", () => {
  it("offers fixed-time and interval examples with unique ids", () => {
    expect(new Set(SCHEDULED_TASK_TEMPLATES.map((template) => template.id)).size).toBe(
      SCHEDULED_TASK_TEMPLATES.length,
    );
    expect(SCHEDULED_TASK_TEMPLATES.map((template) => template.schedule.type)).toEqual([
      "fixed_time",
      "fixed_time",
      "interval",
    ]);
  });
});
