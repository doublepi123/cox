import { describe, expect, it } from "vite-plus/test";
import {
  OMP_MINIMUM_VERSION,
  OMP_PLAN_MODE_MINIMUM_VERSION,
  OMP_TODO_UPDATED_MINIMUM_VERSION,
  isOmpBtwInjectVersion,
  isSupportedOmpVersion,
  supportsOmpPlanMode,
  supportsOmpTodoUpdated,
} from "./compatibility.ts";

describe("OMP version policy", () => {
  it("accepts the minimum version and later verified 18.x releases", () => {
    expect(OMP_MINIMUM_VERSION).toBe("18.20.2");
    expect(isSupportedOmpVersion("18.20.2")).toBe(true);
    expect(isSupportedOmpVersion("18.22.0")).toBe(true);
    expect(isSupportedOmpVersion("18.20.1")).toBe(false);
    expect(isSupportedOmpVersion("17.0.0")).toBe(false);
  });

  it("gates native plan mode to 19.8.6 and later", () => {
    expect(OMP_PLAN_MODE_MINIMUM_VERSION).toBe("19.8.6");
    expect(supportsOmpPlanMode("21.0.0")).toBe(true);
    expect(supportsOmpPlanMode("19.8.6")).toBe(true);
    expect(supportsOmpPlanMode("19.8.5")).toBe(false);
    expect(supportsOmpPlanMode("18.22.0")).toBe(false);
    expect(supportsOmpPlanMode("17.0.0")).toBe(false);
  });

  it("gates side-question inject to 19.8.6 and later", () => {
    expect(isOmpBtwInjectVersion("21.0.0")).toBe(true);
    expect(isOmpBtwInjectVersion("19.8.6")).toBe(true);
    expect(isOmpBtwInjectVersion("19.8.5")).toBe(false);
    expect(isOmpBtwInjectVersion("18.22.0")).toBe(false);
    expect(isOmpBtwInjectVersion(null)).toBe(false);
  });

  it("gates the todo_updated event to 19.8.7 and later", () => {
    expect(OMP_TODO_UPDATED_MINIMUM_VERSION).toBe("19.8.7");
    expect(supportsOmpTodoUpdated("21.0.0")).toBe(true);
    expect(supportsOmpTodoUpdated("19.8.7")).toBe(true);
    expect(supportsOmpTodoUpdated("19.8.6")).toBe(false);
    expect(supportsOmpTodoUpdated("18.22.0")).toBe(false);
    expect(supportsOmpTodoUpdated(null)).toBe(false);
  });
});
