import { cn } from "../../lib/utils";
import type { ThemeCardPreviewColors } from "./ThemePreviewCircles";

function ThemeWireframePane({
  colors,
  clip,
}: {
  colors: ThemeCardPreviewColors;
  clip?: "left" | "right" | undefined;
}) {
  const line = `color-mix(in oklab, ${colors.messageSurface} 78%, ${colors.sidebar})`;
  const ink = `color-mix(in oklab, ${colors.messageAction} 38%, ${colors.messageSurface})`;
  return (
    <span
      className="absolute inset-0"
      style={
        clip === undefined
          ? undefined
          : {
              clipPath:
                clip === "left"
                  ? "polygon(0 0, 57% 0, 43% 100%, 0 100%)"
                  : "polygon(57% 0, 100% 0, 100% 100%, 43% 100%)",
            }
      }
    >
      <span className="absolute inset-0 flex" style={{ backgroundColor: colors.canvas }}>
        <span
          className="flex h-full w-[27%] shrink-0 flex-col gap-0.5 border-r p-1 sm:gap-1 sm:px-1.5 sm:py-2"
          style={{ backgroundColor: colors.sidebar, borderColor: line }}
        >
          <span className="mb-0.5 flex items-center gap-1">
            <span
              className="block size-1 shrink-0 rounded-full"
              style={{ backgroundColor: colors.messageAction }}
            />
            <span
              className="block h-[3px] w-3.5 rounded-full"
              style={{ backgroundColor: ink, opacity: 0.6 }}
            />
          </span>
          {[0, 1, 2, 3].map((row) => (
            <span
              className="flex h-1.5 items-center rounded-[3px] px-0.5 sm:h-2 sm:px-1"
              key={row}
              style={row === 0 ? { backgroundColor: colors.messageSurface } : undefined}
            >
              <span
                className="block h-[2px] rounded-full sm:h-[3px]"
                style={{
                  width: row === 0 ? "64%" : "72%",
                  backgroundColor: row === 0 ? colors.messageAction : ink,
                  opacity: row === 0 ? 0.85 : 0.32,
                }}
              />
            </span>
          ))}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 p-1 sm:gap-1 sm:p-[7px_8px]">
          <span className="mb-0.5 flex items-center justify-between">
            <span
              className="block h-1 w-7 rounded-full sm:w-8"
              style={{ backgroundColor: ink, opacity: 0.55 }}
            />
            <span
              className="block h-1.5 w-3.5 rounded-[3px] sm:h-[7px] sm:w-4"
              style={{ backgroundColor: colors.messageAction, opacity: 0.32 }}
            />
          </span>
          <span
            className="flex w-4/5 flex-col gap-0.5 self-start rounded-[5px] px-1 py-0.5 sm:gap-[3px] sm:px-[5px] sm:py-[3px]"
            style={{ backgroundColor: colors.messageSurface }}
          >
            <span
              className="block h-[2px] rounded-full sm:h-[3px]"
              style={{ backgroundColor: ink, opacity: 0.38 }}
            />
            <span
              className="block h-[2px] w-1/2 rounded-full sm:h-[3px]"
              style={{ backgroundColor: ink, opacity: 0.38 }}
            />
          </span>
          <span
            className="flex w-[58%] flex-col gap-0.5 self-end rounded-[5px] px-1 py-0.5 sm:gap-[3px] sm:px-[5px] sm:py-[3px]"
            style={{ backgroundColor: colors.accentSurface }}
          >
            <span
              className="block h-[2px] w-[84%] rounded-full sm:h-[3px]"
              style={{ backgroundColor: ink, opacity: 0.48 }}
            />
            <span
              className="block h-[2px] w-[44%] rounded-full sm:h-[3px]"
              style={{ backgroundColor: ink, opacity: 0.48 }}
            />
          </span>
          <span
            className="hidden w-[64%] flex-col gap-0.5 self-start rounded-[5px] px-1 py-0.5 sm:flex sm:gap-[3px] sm:px-[5px] sm:py-[3px]"
            style={{ backgroundColor: colors.messageSurface }}
          >
            <span
              className="block h-[2px] rounded-full sm:h-[3px]"
              style={{ backgroundColor: ink, opacity: 0.38 }}
            />
            <span
              className="block h-[2px] w-1/2 rounded-full sm:h-[3px]"
              style={{ backgroundColor: ink, opacity: 0.38 }}
            />
          </span>
          <span
            className="mt-auto flex h-3.5 items-center justify-between rounded-[5px] px-1 sm:h-4 sm:px-1.5"
            style={{
              backgroundColor: colors.surface,
              boxShadow: `inset 0 0 0 1px ${line}`,
            }}
          >
            <span
              className="block h-[2px] w-2/5 rounded-full sm:h-[3px]"
              style={{ backgroundColor: ink, opacity: 0.35 }}
            />
            <span
              className="block size-1.5 rounded-[2px]"
              style={{ backgroundColor: colors.messageAction, opacity: 0.9 }}
            />
          </span>
        </span>
      </span>
    </span>
  );
}

export function ThemeWireframe({
  className,
  panes,
}: {
  className?: string;
  panes: ReadonlyArray<{ colors: ThemeCardPreviewColors; clip?: "left" | "right" }>;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "relative block w-full overflow-hidden rounded-lg border border-border/60",
        className,
      )}
    >
      {panes.map((pane) => (
        <ThemeWireframePane clip={pane.clip} colors={pane.colors} key={pane.clip ?? "pane"} />
      ))}
    </span>
  );
}
