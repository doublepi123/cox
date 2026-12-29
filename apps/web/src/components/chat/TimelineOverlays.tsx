import { ChevronDownIcon, PaperclipIcon } from "lucide-react";

import { Button } from "../ui/button";
import { useTranslation } from "../../i18n";

export function WorkspaceFileDropOverlay() {
  const { t } = useTranslation();
  return (
    <div
      className="pointer-events-none absolute inset-2 z-40 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-primary/[0.035]"
      data-chat-workspace-drop-overlay="true"
    >
      <div
        role="status"
        className="flex items-center gap-2 rounded-full border border-primary/25 bg-background/95 px-4 py-2.5 text-sm font-medium text-foreground shadow-lg"
      >
        <PaperclipIcon className="size-4 text-primary" aria-hidden="true" />
        {t("Drop files to attach")}
      </div>
    </div>
  );
}

/**
 * Sits `bottom` pixels up, clear of the composer and its attached banners. The summary names
 * what waits at the end of the timeline, which is out of view while it shows.
 */
export function ScrollToEndButton(props: {
  readonly bottom: number;
  readonly summary: string | null;
  readonly onScrollToEnd: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex select-none justify-center py-1.5"
      style={{ bottom: props.bottom }}
    >
      <span className="inline-flex min-w-0 pointer-events-auto">
        <Button
          data-scroll-to-end="true"
          onPointerDown={(event) => event.preventDefault()}
          onClick={props.onScrollToEnd}
          size="xs"
          variant="glass"
        >
          <ChevronDownIcon className="size-3.5" />
          {t("Scroll to end")}
          {props.summary === null ? null : (
            <span className="text-muted-foreground">
              <span aria-hidden>· </span>
              {props.summary}
            </span>
          )}
        </Button>
      </span>
    </div>
  );
}
