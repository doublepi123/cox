import { converter } from "culori/fn";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { getStandardPaintedThemeColors } from "./themePalette";

const toRgb = converter("rgb");

function paintedChannels(variable: string, canvas: readonly number[] = [0, 0, 0]): number[] {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${variable})`;
  document.body.append(probe);
  try {
    const color = toRgb(getComputedStyle(probe).backgroundColor)!;
    const alpha = color.alpha ?? 1;
    return [color.r, color.g, color.b].map(
      (channel, index) => (channel * alpha + (canvas[index]! / 255) * (1 - alpha)) * 255,
    );
  } finally {
    probe.remove();
  }
}

const paintedSurfaces = [
  ["--background", "canvas"],
  ["--card", "surface"],
  ["--surface-raised", "surfaceRaised"],
  ["--message-surface", "messageSurface"],
] as const;

const paintedLightForegroundAndSidebar = [
  ["--foreground", "text"],
  ["--muted-foreground", "textMuted"],
  ["--sidebar", "sidebar"],
  ["--sidebar-foreground", "sidebarForeground"],
  ["--sidebar-muted-foreground", "sidebarMutedForeground"],
  ["--sidebar-control-surface", "sidebarControlSurface"],
  ["--sidebar-row-hover", "sidebarRowHover"],
  ["--sidebar-row-active", "sidebarRowActive"],
  ["--sidebar-row-selected", "sidebarRowSelected"],
  ["--sidebar-border", "sidebarBorder"],
] as const;

describe("standard painted theme colors", () => {
  it("match the surfaces, foregrounds, and sidebar states index.css paints", () => {
    const root = document.documentElement;
    try {
      for (const appearance of ["light", "dark"] as const) {
        root.classList.toggle("dark", appearance === "dark");
        const colors = getStandardPaintedThemeColors(appearance);
        const canvas = paintedChannels("--background");
        const roles =
          appearance === "light"
            ? [...paintedSurfaces, ...paintedLightForegroundAndSidebar]
            : paintedSurfaces;
        for (const [variable, role] of roles) {
          const expected = toRgb(colors[role])!;
          const painted = paintedChannels(variable, canvas);
          [expected.r, expected.g, expected.b].forEach((channel, index) => {
            expect(Math.abs(channel * 255 - painted[index]!), `${appearance} ${role}`).toBeLessThan(
              1.5,
            );
          });
        }
      }
    } finally {
      root.classList.remove("dark");
    }
  });
});
