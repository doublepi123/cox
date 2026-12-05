import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { prefillOmoWorkflowPrompt } from "./omo-workflow-prompt";

export function OmoWorkflowStarter({
  onEditDraft,
}: {
  readonly onEditDraft: (edit: (prompt: string) => string) => void;
}) {
  const { t } = useTranslation();
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost"
      onClick={() => onEditDraft(prefillOmoWorkflowPrompt)}
    >
      {t("Start a parallel workflow")}
    </Button>
  );
}
