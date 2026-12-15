import { newestAgentSidebarRowLayout } from "@t3tools/client-runtime/thread-row-layout";
import { describe, expect, it } from "vite-plus/test";
import {
  applySidebarRowLayout,
  defaultThemeGeneration,
  defaultThemeToApply,
} from "./useDefaultTheme";

const BASE = {
  environmentId: "env-1",
  defaultTheme: "nightfall",
  defaultThemeSetAt: "2026-08-28T00:00:00.000Z",
  appliedGeneration: null,
  resolves: true,
} as const;

describe("default theme adoption", () => {
  it("does not replay a generation it already applied", () => {
    const generation = defaultThemeGeneration(BASE.defaultTheme, BASE.defaultThemeSetAt);
    expect(defaultThemeToApply({ ...BASE, appliedGeneration: generation })).toBe(null);
  });

  it("applies the same theme again when the environment re-sets it", () => {
    const applied = defaultThemeGeneration(BASE.defaultTheme, "2026-08-28T00:00:00.000Z");
    const next = defaultThemeToApply({
      ...BASE,
      defaultThemeSetAt: "2026-08-29T00:00:00.000Z",
      appliedGeneration: applied,
    });
    expect(next).not.toBe(null);
    expect(next).not.toBe(applied);
  });
});

describe("environment sidebar row layout adoption", () => {
  it("applies the newest set once and leaves a later local edit intact", () => {
    const layout = {
      top: ["projectIcon", "projectName", "spacer", "time"],
      middle: ["title"],
      bottom: [
        "environment:wide",
        "spacer",
        "terminals",
        "subagents",
        "pullRequest",
        "issues",
        "agents",
      ],
      hidden: ["branch:wide"],
    } as const;
    const configs = ["2026-11-27T10:00:00.000Z", "2026-11-29T10:00:00.000Z"].map((setAt) => ({
      settings: { defaultSidebarRowLayout: layout, defaultSidebarRowLayoutSetAt: setAt },
    }));
    const local = { sidebarRowLayout: {}, sidebarRowLayoutSetAt: "" };
    const newest = newestAgentSidebarRowLayout(configs, local.sidebarRowLayoutSetAt);
    expect(newest).not.toBeNull();
    const applied = applySidebarRowLayout(local, newest!);
    expect(applied).toEqual({
      sidebarRowLayout: layout,
      sidebarRowLayoutSetAt: "2026-11-29T10:00:00.000Z",
    });
    expect(newestAgentSidebarRowLayout(configs, applied.sidebarRowLayoutSetAt)).toBeNull();
    const queued = newestAgentSidebarRowLayout(
      [
        {
          settings: {
            defaultSidebarRowLayout: {},
            defaultSidebarRowLayoutSetAt: "2026-11-30T10:00:00.000Z",
          },
        },
      ],
      applied.sidebarRowLayoutSetAt,
    );
    const edited = {
      sidebarRowLayout: { middle: ["title:wrap"] },
      sidebarRowLayoutSetAt: "2026-12-01T10:00:00.000Z",
    };
    expect(applySidebarRowLayout(edited, queued!)).toBe(edited);
  });
});
