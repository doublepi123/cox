import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

export function SettingsGroup({
  variant = "grouped",
  divided = true,
  className,
  ...props
}: ComponentProps<"div"> & {
  variant?: "grouped" | "plain";
  divided?: boolean;
}) {
  return (
    <div
      data-slot="settings-group"
      {...props}
      className={cn(
        "relative overflow-visible text-foreground",
        variant === "grouped" &&
          cn(
            "rounded-2xl border border-border/45 bg-muted/30 sm:rounded-none sm:border-x-0 sm:border-b-0 sm:border-t sm:bg-transparent",
            "[&>[data-slot=settings-row]]:rounded-none sm:[&>[data-slot=settings-row]]:px-0",
            divided && "[&>*+*]:border-t [&>*+*]:border-border/45",
          ),
        variant === "plain" && "space-y-1",
        className,
      )}
    />
  );
}
