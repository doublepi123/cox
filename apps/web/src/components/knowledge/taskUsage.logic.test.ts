import { ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import {
  buildTaskUsageBreakdown,
  taskUsageBudgetState,
  taskUsageCoverage,
} from "./taskUsage.logic";

it("counts inaccessible executions only once and never reports a false zero", () => {
  const turn = { threadId: ThreadId.make("one"), messageId: "m" };
  const bill = buildTaskUsageBreakdown(
    new Map(),
    [turn, turn, { ...turn, threadId: ThreadId.make("two") }],
    null,
  );
  expect(bill.total).toMatchObject({ tokens: null, partial: true, costUsd: null });
  expect(taskUsageCoverage(bill)).toMatchObject({ total: 2, unavailable: 2, reported: 0 });
  expect(taskUsageBudgetState(100, bill.total.tokens).percent).toBeNull();
});

it("only raises a soft reminder when a measured threshold is reached", () => {
  expect(taskUsageBudgetState(150000, 145000).level).toBe("near");
  expect(taskUsageBudgetState(150000, 150000).level).toBe("over");
  expect(taskUsageBudgetState(null, 150000).level).toBe("none");
});
