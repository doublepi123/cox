import { ArchiveIcon } from "lucide-react";
import { useRef, useState } from "react";
import { requestConfirmDialog } from "~/confirmDialog";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

export function ArchiveCompleted({
  count,
  disabled,
  archive,
}: {
  count: number;
  disabled: boolean;
  archive: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  if (!count) return null;
  const confirm = async () => {
    if (disabled || lock.current) return;
    lock.current = true;
    setPending(true);
    const message = t(
      "Archive {count} completed tasks in this view? You can restore them from Archived.",
      { count },
    );
    const perform = async () => {
      if (await requestConfirmDialog(message)) await archive();
    };
    await perform()
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: error instanceof Error ? error.message : t("Could not update task."),
        });
      })
      .finally(() => {
        lock.current = false;
        setPending(false);
      });
  };
  return (
    <Button
      variant="ghost-muted"
      size="sm-touch"
      disabled={disabled || pending}
      onClick={() => void confirm()}
    >
      <ArchiveIcon aria-hidden />
      {t("Archive completed ({count})", { count })}
    </Button>
  );
}
