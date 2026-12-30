import type { KnowledgeEntry } from "@t3tools/contracts";
import { FileTextIcon } from "lucide-react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import type { KnowledgeSectionProps } from "./KnowledgePanel";

function canChangePlan(task: KnowledgeEntry, entries: readonly KnowledgeEntry[]) {
  return !task.dependsOn.length && !entries.some((item) => item.dependsOn.includes(task.id));
}

export function TaskPlan({
  task,
  section,
  disabled,
  save,
}: {
  task: KnowledgeEntry;
  section: KnowledgeSectionProps;
  disabled: boolean;
  save: (planId: string | null) => void;
}) {
  const { t } = useTranslation();
  const plans = section.data.entries.filter((item) => item.kind === "plan");
  const current = plans.find((item) => item.id === task.planId);
  if (!plans.length || (!section.canWrite && !current)) return null;
  const locked = !canChangePlan(task, section.data.entries);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="text-muted-foreground">{t("Plan")}</span>
      {current ? (
        <Button variant="link" size="sm-touch" shrink onClick={() => section.openEntry(current.id)}>
          <FileTextIcon />
          <span className="truncate">{current.title}</span>
        </Button>
      ) : null}
      {section.canWrite && !current && (
        <select
          className="min-h-9 min-w-0 max-w-full flex-1 truncate rounded-md border bg-background px-2 max-sm:min-h-11"
          aria-label={t("Link plan")}
          disabled={disabled}
          value=""
          onChange={(event) => {
            if (event.target.value) save(event.target.value);
          }}
        >
          <option value="">{t("Link plan")}</option>
          {plans.map((plan) => (
            <option key={plan.id} value={plan.id}>
              {plan.title}
            </option>
          ))}
        </select>
      )}
      {section.canWrite && current && (
        <Button
          size="sm-touch"
          variant="ghost-muted"
          disabled={disabled || locked}
          onClick={() => save(null)}
        >
          {t("Unlink plan")}
        </Button>
      )}
      {locked && (
        <span className="text-xs text-muted-foreground">
          {t("Remove dependencies before unlinking.")}
        </span>
      )}
    </div>
  );
}
