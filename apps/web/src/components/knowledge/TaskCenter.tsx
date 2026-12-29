import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useState } from "react";
import { openCommandPalette } from "~/commandPaletteBus";
import { useTranslation } from "~/i18n";
import { useProjects } from "~/state/entities";
import { Button } from "../ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../ui/sheet";
import { KnowledgePanel } from "./KnowledgePanel";
import { useTaskCenter } from "./taskViewEvents";

function close() {
  useTaskCenter.setState({ target: null });
}

export default function TaskCenter({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
}) {
  const { t } = useTranslation();
  const projects = useProjects().filter((p) => p.environmentId === environmentId && !p.archivedAt);
  const [selected, setSelected] = useState(projectId);
  const project = projects.find((p) => p.id === selected) ?? projects[0];
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetPopup side="right" variant="right-panel" width="wide" showCloseButton={!project}>
        <SheetHeader visuallyHidden={Boolean(project)}>
          <SheetTitle>{t("Tasks")}</SheetTitle>
        </SheetHeader>
        {project ? (
          <KnowledgePanel
            environmentId={environmentId}
            projectId={project.id}
            threadId={null}
            initialKind="todo"
            onClose={close}
            fromWorkflow
            taskPicker={
              <select
                className="min-h-9 min-w-0 flex-1 truncate rounded-md border bg-background px-2 text-sm max-sm:min-h-11"
                aria-label={t("Project")}
                value={project.id}
                onChange={(e) =>
                  setSelected(projects.find((p) => p.id === e.target.value)?.id ?? null)
                }
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            }
          />
        ) : (
          <div className="grid flex-1 place-content-center gap-3 text-center text-sm">
            <p>{t("No projects yet")}</p>
            <Button
              onClick={() => {
                close();
                openCommandPalette({ open: "add-project" });
              }}
            >
              {t("Add project")}
            </Button>
          </div>
        )}
      </SheetPopup>
    </Sheet>
  );
}
