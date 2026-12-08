import { WorkflowIcon } from "lucide-react";

import { useTranslation } from "../../i18n";
import { prefillOmoWorkflowPrompt } from "./omo-workflow-prompt";

export function OmoWorkflowStarter({
  onEditDraft,
}: {
  readonly onEditDraft: (edit: (prompt: string) => string) => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-border/70 px-2.5 text-xs text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:bg-accent pointer-coarse:h-8 pointer-coarse:px-3"
      onClick={() => onEditDraft(prefillOmoWorkflowPrompt)}
    >
      <WorkflowIcon aria-hidden="true" className="size-3.5 shrink-0" />
      {t("Start a parallel workflow")}
    </button>
  );
}
