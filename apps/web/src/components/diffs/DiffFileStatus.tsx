import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { InfoIcon, RotateCwIcon } from "lucide-react";
import { Button } from "../ui/button";
import { useTranslation } from "~/i18n";

export function DiffFileStatus({ error, retry }: { error: boolean; retry: () => void }) {
  const { t } = useTranslation();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={error ? t("Retry loading diff") : t("Partial diff preview")}
          onClick={(event) => {
            event.stopPropagation();
            if (error) retry();
          }}
        />
      }
      label={
        <>
          {error
            ? t("Retry loading diff")
            : t("This file is too large to show in full. Counts include all changes.")}
        </>
      }
    >
      {error ? <RotateCwIcon className="size-3" /> : <InfoIcon className="size-3" />}
    </SharedTooltipTrigger>
  );
}
