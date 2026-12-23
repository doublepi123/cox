import { describe, expect, it } from "vite-plus/test";
import {
  buildComputerPanelSnapshot,
  COMPUTER_ACTIVITY_LIMIT,
  ComputerControlGate,
  ComputerPanelHistory,
  computerOverlayBounds,
  computerOverlaySize,
  isComputerPanelThreadId,
  parseComputerOverlayAction,
  parseComputerPanelAction,
  selectComputerOverlayDisplay,
} from "./panel.ts";

describe("computer panel validation", () => {
  it("accepts bounded thread ids and rejects malformed ones", () => {
    expect(isComputerPanelThreadId("thread-1")).toBe(true);
    expect(isComputerPanelThreadId("a.b:c_d-9")).toBe(true);
    expect(isComputerPanelThreadId("")).toBe(false);
    expect(isComputerPanelThreadId("a/b")).toBe(false);
    expect(isComputerPanelThreadId("x".repeat(129))).toBe(false);
    expect(isComputerPanelThreadId(7)).toBe(false);
  });

  it("parses simple and process-scoped panel actions", () => {
    expect(parseComputerPanelAction({ kind: "pause" })).toEqual({ kind: "pause" });
    expect(parseComputerPanelAction({ kind: "revoke", pid: 42, processStart: 1_700 })).toEqual({
      kind: "revoke",
      pid: 42,
      processStart: 1_700,
    });
    expect(parseComputerPanelAction({ kind: "observe", pid: 42, processStart: 9 })).toEqual({
      kind: "observe",
      pid: 42,
      processStart: 9,
    });
    expect(parseComputerPanelAction({ kind: "ask", pid: 42, processStart: 9 })).toEqual({
      kind: "ask",
      pid: 42,
      processStart: 9,
    });
    expect(parseComputerPanelAction({ kind: "other" })).toBeUndefined();
    expect(parseComputerPanelAction(null)).toBeUndefined();
    expect(parseComputerPanelAction({ kind: "revoke", pid: 42 })).toBeUndefined();
    expect(parseComputerPanelAction({ kind: "revoke", pid: 0, processStart: 9 })).toBeUndefined();
    expect(parseComputerPanelAction({ kind: "revoke", pid: 4.2, processStart: 9 })).toBeUndefined();
    expect(
      parseComputerPanelAction({ kind: "revoke", pid: 42, processStart: Number.NaN }),
    ).toBeUndefined();
  });

  it("parses only known overlay actions", () => {
    for (const action of ["pause", "takeover", "continue", "resume", "stop", "revoke"]) {
      expect(parseComputerOverlayAction(action)).toBe(action);
    }
    expect(parseComputerOverlayAction("explode")).toBeUndefined();
    expect(parseComputerOverlayAction(1)).toBeUndefined();
  });
});

describe("computer panel history", () => {
  it("keeps a bounded per-thread history and coalesces consecutive duplicates", () => {
    const history = new ComputerPanelHistory(3);
    history.record("thread-a", "click", "operating", 10);
    history.record("thread-a", "click", "operating", 11);
    history.record("thread-a", "type", "operating", 12);
    history.record("thread-b", "screenshot", "operating", 13);
    history.record("thread-a", "scroll", "operating", 14);
    history.record("thread-a", "press", "operating", 15);
    expect(history.list("thread-a")).toEqual([
      { step: "type", state: "operating", at: 12 },
      { step: "scroll", state: "operating", at: 14 },
      { step: "press", state: "operating", at: 15 },
    ]);
    expect(history.list("thread-b")).toEqual([{ step: "screenshot", state: "operating", at: 13 }]);
    history.clear("thread-a");
    expect(history.list("thread-a")).toEqual([]);
    expect(history.list("thread-b")).toHaveLength(1);
  });

  it("replaces non-finite activity timestamps with a wall-clock value", () => {
    const history = new ComputerPanelHistory(2);
    history.record("thread-a", "click", "operating", Number.NaN);
    const [entry] = history.list("thread-a");
    expect(entry?.at).toBeGreaterThan(0);
    expect(Number.isSafeInteger(entry?.at)).toBe(true);
  });

  it("caps long histories and ignores invalid thread ids", () => {
    const history = new ComputerPanelHistory();
    for (let index = 0; index < COMPUTER_ACTIVITY_LIMIT + 25; index++)
      history.record("thread-a", `step-${index}`, "operating", index);
    history.record("", "ignored", "operating", 1);
    expect(history.list("thread-a")).toHaveLength(COMPUTER_ACTIVITY_LIMIT);
    expect(history.list("thread-a")[0]?.step).toBe("step-25");
    expect(history.list("")).toEqual([]);
  });
});

describe("computer control gate", () => {
  it("blocks paused, user takeover, and stopped states distinctly", () => {
    const gate = new ComputerControlGate();
    expect(gate.mode).toBe("active");
    expect(gate.block()).toBeUndefined();
    gate.pause();
    expect(gate.mode).toBe("paused");
    expect(gate.block()?.code).toBe("user-intervened");
    gate.takeover();
    expect(gate.mode).toBe("user");
    expect(gate.block()?.code).toBe("user-intervened");
    gate.stop();
    expect(gate.mode).toBe("stopped");
    expect(gate.block()?.code).toBe("stopped");
    gate.pause();
    gate.takeover();
    expect(gate.mode).toBe("stopped");
    gate.resume();
    expect(gate.mode).toBe("active");
    expect(gate.block()).toBeUndefined();
  });
});

describe("computer panel snapshot", () => {
  it("builds defaults when executor state is partially unavailable", () => {
    expect(
      buildComputerPanelSnapshot({
        threadId: "thread-a",
        activities: [{ step: "click", state: "operating", at: 1 }],
        grants: [{ pid: 7, processStart: 8, app: "Editor", access: "session" }],
      }),
    ).toEqual({
      threadId: "thread-a",
      mode: "active",
      owner: null,
      activities: [{ step: "click", state: "operating", at: 1 }],
      grants: [{ pid: 7, processStart: 8, app: "Editor", access: "session" }],
      foreground: false,
    });
  });

  it("applies gate and stopped overrides while preserving target details", () => {
    const partial = {
      mode: "active" as const,
      owner: "agent-a",
      windowId: "w-1",
      app: "Editor",
      title: "Notes",
      icon: "data:image/png;base64,icon",
      image: "data:image/png;base64,screen",
      point: { x: 0.5, y: 0.25, kind: "click" },
      bounds: { x: 10, y: 20, width: 800, height: 600 },
      receipt: { status: "completed", completed: 2, total: 2, uncertain: false, resumeId: "r-1" },
      foreground: true,
    };
    expect(
      buildComputerPanelSnapshot({ threadId: "thread-a", partial, gate: "paused" }),
    ).toMatchObject({ mode: "paused", owner: "agent-a", foreground: true, windowId: "w-1" });
    expect(
      buildComputerPanelSnapshot({ threadId: "thread-a", partial, gate: "user" }),
    ).toMatchObject({ mode: "user", owner: null });
    expect(
      buildComputerPanelSnapshot({
        threadId: "thread-a",
        partial: { ...partial, owner: null },
        gate: "user",
      }),
    ).toMatchObject({ mode: "user", owner: null });
    expect(
      buildComputerPanelSnapshot({ threadId: "thread-a", partial, stopped: true }),
    ).toMatchObject({ mode: "stopped", owner: null, foreground: false, bounds: partial.bounds });
  });

  it("strips preview images when preview is disabled and caps activities", () => {
    const activities = Array.from({ length: COMPUTER_ACTIVITY_LIMIT + 5 }, (_, at) => ({
      step: `s-${at}`,
      state: "operating",
      at,
    }));
    const withoutPreview = buildComputerPanelSnapshot({
      threadId: "thread-a",
      activities,
      partial: { image: "data:image/png;base64,screen", icon: "icon-only" },
      preview: false,
    });
    expect(withoutPreview.image).toBeUndefined();
    expect(withoutPreview.icon).toBe("icon-only");
    expect(withoutPreview.activities).toHaveLength(COMPUTER_ACTIVITY_LIMIT);
    expect(withoutPreview.activities[0]?.step).toBe("s-5");
    expect(
      buildComputerPanelSnapshot({
        threadId: "thread-a",
        partial: { image: "data:image/png;base64,screen" },
        preview: true,
      }).image,
    ).toBe("data:image/png;base64,screen");
  });

  it("prefers an explicitly resolved icon over executor data", () => {
    expect(
      buildComputerPanelSnapshot({
        threadId: "thread-a",
        partial: { icon: "old" },
        icon: "resolved",
      }).icon,
    ).toBe("resolved");
  });
});

describe("computer overlay layout", () => {
  const left = { bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
  const right = {
    bounds: { x: 1920, y: 0, width: 1600, height: 900 },
    workArea: { x: 1920, y: 24, width: 1600, height: 860 },
  };

  it("sizes collapsed, image, and text overlays", () => {
    expect(computerOverlaySize(false, false)).toEqual({ width: 350, height: 164 });
    expect(computerOverlaySize(true, false)).toEqual({ width: 350, height: 314 });
    expect(computerOverlaySize(true, true)).toEqual({ width: 350, height: 44 });
  });

  it("selects the display containing or overlapping the target", () => {
    expect(selectComputerOverlayDisplay(undefined, [])).toBeUndefined();
    expect(selectComputerOverlayDisplay(undefined, [left, right])).toBe(left);
    const containing = { x: 2000, y: 100, width: 400, height: 300 };
    expect(selectComputerOverlayDisplay(containing, [left, right])).toBe(right);
    const overlapping = { x: 1800, y: 100, width: 400, height: 300 };
    expect(selectComputerOverlayDisplay(overlapping, [left, right])).toBe(right);
    const outside = { x: 20000, y: 100, width: 400, height: 300 };
    expect(selectComputerOverlayDisplay(outside, [left, right])).toBe(right);
  });

  it("follows the target inside the selected display and clamps at edges", () => {
    expect(
      computerOverlayBounds({
        target: { x: 100, y: 100, width: 800, height: 600 },
        displays: [left],
        width: 350,
        height: 164,
      }),
    ).toEqual({ x: 532, y: 118, width: 350, height: 164 });
    expect(
      computerOverlayBounds({
        target: { x: 2900, y: 700, width: 500, height: 300 },
        displays: [left, right],
        width: 350,
        height: 314,
      }),
    ).toEqual({ x: 3032, y: 570, width: 350, height: 314 });
    expect(
      computerOverlayBounds({
        displays: [left],
        width: 350,
        height: 164,
      }),
    ).toEqual({ x: 1552, y: 18, width: 350, height: 164 });
  });

  it("anchors to the selected display when the target is on another screen", () => {
    const bounds = computerOverlayBounds({
      target: { x: 2000, y: 100, width: 1200, height: 700 },
      displays: [left, right],
      width: 350,
      height: 164,
    });
    expect(bounds.x).toBe(2832);
    expect(bounds.y).toBe(118);
  });
});
