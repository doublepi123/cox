import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { InfoIcon, RotateCwIcon } from "lucide-react";
import { Button } from "../ui/button";

export function DiffFileStatus({ error, retry }: { error: boolean; retry: () => void }) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={error ? "Retry loading diff" : "Partial diff preview"}
          onClick={(event) => {
            event.stopPropagation();
            if (error) retry();
          }}
        />
      }
      label={
        <>
          {error
            ? "Retry loading diff"
            : "This file is too large to show in full. Counts include all changes."}
        </>
      }
    >
      {error ? <RotateCwIcon className="size-3" /> : <InfoIcon className="size-3" />}
    </SharedTooltipTrigger>
  );
}
