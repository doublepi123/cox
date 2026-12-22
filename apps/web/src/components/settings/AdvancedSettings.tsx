import { useTranslation } from "../../i18n";
import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { useSettingsSearchTargetId } from "./settingsLayout";

/**
 * Folds power-user rows at the end of a section. `targetIds` names the search targets inside, so a
 * search jump opens the fold before its row mounts.
 */
export function AdvancedSettings({
  targetIds,
  children,
}: {
  readonly targetIds: ReadonlyArray<string>;
  readonly children: ReactNode;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const searchTargetId = useSettingsSearchTargetId();
  const [seenSearchTargetId, setSeenSearchTargetId] = useState<string | null>(null);
  if (seenSearchTargetId !== searchTargetId) {
    setSeenSearchTargetId(searchTargetId);
    if (searchTargetId !== null && targetIds.includes(searchTargetId)) setOpen(true);
  }

  return (
    <div className="min-w-0">
      <Collapsible open={open} onOpenChange={setOpen}>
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
              {t("Advanced")}
            </span>
          </CollapsibleTrigger>
        </div>
        <CollapsiblePanel>
          <div className="min-w-0 border-t border-border/50 [&>*+*]:border-t [&>*+*]:border-border/50 [&_[data-slot=settings-row]]:rounded-none">
            {children}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}
