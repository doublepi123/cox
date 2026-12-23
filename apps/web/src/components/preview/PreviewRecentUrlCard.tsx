import type { ScopedThreadRef } from "@t3tools/contracts";
import { X } from "lucide-react";

import { useTranslation } from "../../i18n";
import { isValidHistoryTimestamp, type BrowserHistoryEntry } from "~/browserHistoryStore";
import { RelativeTime } from "~/components/RelativeTime";
import { textDirection } from "~/textDirection";

import { PreviewFaviconIcon } from "./PreviewFaviconIcon";

interface Props {
  threadRef: ScopedThreadRef;
  entry: BrowserHistoryEntry;
  disabled: boolean;
  onOpen: () => void;
  onRemove: () => void;
}

export function PreviewRecentUrlCard({ threadRef, entry, disabled, onOpen, onRemove }: Props) {
  const { t } = useTranslation();
  const parsed = new URL(entry.url);
  const path = parsed.pathname === "/" ? "" : parsed.pathname;
  const label = `${parsed.host}${path}${parsed.search}${parsed.hash}`;
  const visitedAt = isValidHistoryTimestamp(entry.lastVisitedAt) ? (
    <RelativeTime timestamp={new Date(entry.lastVisitedAt).toISOString()} />
  ) : null;
  return (
    <div className="group relative flex min-h-11 w-full items-center">
      <button
        type="button"
        disabled={disabled}
        onClick={onOpen}
        className="flex min-w-0 w-full items-center gap-3 px-3 py-2.5 pe-12 text-start hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64 sm:py-3 sm:pe-11"
      >
        <PreviewFaviconIcon threadRef={threadRef} url={entry.url} />
        <div className="flex min-w-0 flex-1 flex-col">
          <span
            className="truncate text-sm font-medium text-foreground"
            dir={textDirection(entry.title ?? label)}
          >
            {entry.title ?? label}
          </span>
          <span className="truncate text-xs text-muted-foreground" dir="auto">
            {entry.title ? `${label} · ` : ""}
            {visitedAt}
          </span>
        </div>
      </button>
      <button
        type="button"
        aria-label={t("Remove {label} from history", { label })}
        onClick={(event) => {
          event.stopPropagation();
          onRemove();
        }}
        className="absolute end-1.5 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <X className="size-4 sm:size-3.5" />
      </button>
    </div>
  );
}
