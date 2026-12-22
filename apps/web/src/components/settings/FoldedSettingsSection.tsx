import { SettingsGroup } from "./SettingsGroup";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { useSettingsSearchTarget, useSettingsSearchTargetId } from "./settingsLayout";

export function FoldedSettingsSection({
  id,
  title,
  summary,
  control,
  targetIds,
  headerPlacement = "inside",
  children,
}: {
  readonly id: string;
  readonly title: ReactNode;
  readonly summary?: string | null;
  readonly control?: ReactNode;
  readonly targetIds?: ReadonlyArray<string>;
  readonly headerPlacement?: "inside" | "outside";
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const searchTargetId = useSettingsSearchTargetId();
  const targetRef = useSettingsSearchTarget<HTMLElement>(id);
  // A search jump lands inside the fold, so open it before the scroll runs.
  const [seenSearchTargetId, setSeenSearchTargetId] = useState<string | null>(null);
  if (seenSearchTargetId !== searchTargetId) {
    setSeenSearchTargetId(searchTargetId);
    if (
      searchTargetId !== null &&
      (searchTargetId === id || targetIds?.includes(searchTargetId) === true) &&
      !open
    ) {
      setOpen(true);
    }
  }

  if (headerPlacement === "outside") {
    return (
      <section id={id} ref={targetRef} tabIndex={-1} className="min-w-0 outline-none">
        <Collapsible open={open} onOpenChange={setOpen} className="min-w-0">
          <div className="space-y-2.5">
            <div
              data-settings-scroll-target
              className="flex min-h-11 min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-3 sm:px-4"
            >
              <h2 className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-base font-semibold tracking-[-0.01em] text-foreground">
                <CollapsibleTrigger
                  variant="settings-outside"
                  className="min-h-11 min-w-0 flex-1 gap-2 py-2 text-left text-base font-semibold text-foreground"
                >
                  <ChevronRightIcon
                    aria-hidden
                    className={cn(
                      "size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                      open && "rotate-90",
                    )}
                  />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{title}</span>
                  {summary ? (
                    <span className="min-w-0 max-w-[45%] shrink truncate text-[0.8125rem] font-normal text-muted-foreground">
                      {summary}
                    </span>
                  ) : null}
                </CollapsibleTrigger>
              </h2>
              {control ? (
                <div className="ms-auto flex min-w-0 shrink-0 items-center">{control}</div>
              ) : null}
            </div>
            <CollapsiblePanel>
              <SettingsGroup className="min-w-0">{children}</SettingsGroup>
            </CollapsiblePanel>
          </div>
        </Collapsible>
      </section>
    );
  }

  return (
    <section id={id} ref={targetRef} tabIndex={-1} className="min-w-0 outline-none">
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        render={<SettingsGroup divided={false} className="min-w-0" />}
      >
        <div className="flex min-w-0 items-center gap-3 px-3 sm:px-4">
          <CollapsibleTrigger variant="settings-inside">
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere] text-sm leading-5 font-semibold text-foreground">
              {title}
            </span>
            {summary ? (
              <span className="min-w-0 max-w-[45%] shrink truncate text-[0.8125rem] text-muted-foreground">
                {summary}
              </span>
            ) : null}
          </CollapsibleTrigger>
          {control ? <div className="flex min-w-0 shrink-0 items-center">{control}</div> : null}
        </div>
        <CollapsiblePanel>
          <div className="min-w-0 border-t border-border/50 [&>*+*]:border-t [&>*+*]:border-border/50">
            {children}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </section>
  );
}
