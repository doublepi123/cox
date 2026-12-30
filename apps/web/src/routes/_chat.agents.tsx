import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { ListTodoIcon } from "lucide-react";
import { AgentManager } from "~/components/knowledge/AgentManager";
import { WorkspacePageHeader } from "~/components/WorkspacePageHeader";
import { Button } from "~/components/ui/button";
import { SidebarInset } from "~/components/ui/sidebar";
import { useTranslation } from "~/i18n";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import { useProjects, useServerConfigs } from "~/state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "~/state/environments";

const environment = Schema.decodeUnknownOption(EnvironmentId);
const project = Schema.decodeUnknownOption(ProjectId);

export const Route = createFileRoute("/_chat/agents")({
  validateSearch: (
    raw: Record<string, unknown>,
  ): {
    env?: EnvironmentId | undefined;
    project?: ProjectId | undefined;
  } => ({
    env: Option.getOrUndefined(environment(raw.env)),
    project: Option.getOrUndefined(project(raw.project)),
  }),
  component: AgentsPage,
});

function AgentsPage() {
  const { t } = useTranslation();
  const search = Route.useSearch();
  const navigate = useNavigate();
  const primary = usePrimaryEnvironmentId();
  const environmentId = search.env ?? primary;
  const connected = useConnectedEnvironmentIds();
  const configs = useServerConfigs();
  const root = environmentId ? configs.get(environmentId)?.scratchWorkspaceRoot : undefined;
  const projects = useProjects().filter(
    (p) => p.environmentId === environmentId && !p.archivedAt && !isScratchProject(p, root),
  );
  const selected = projects.find((p) => p.id === search.project);
  const unavailable = Boolean(search.project && !selected);
  return (
    <SidebarInset viewport="dynamic" {...workspaceAreaProps("agents", 1)}>
      <WorkspacePageHeader className="gap-2 border-b">
        <h1 className="shrink-0 text-base font-semibold">{t("Manage agents")}</h1>
        <select
          aria-label={t("Project")}
          className="min-h-9 min-w-0 max-w-72 flex-1 truncate rounded-md border bg-background px-2 text-sm max-sm:min-h-11"
          value={unavailable ? "unavailable" : (selected?.id ?? "")}
          onChange={(event) => {
            const target = projects.find((p) => p.id === event.target.value);
            void navigate({
              to: "/agents",
              search: { env: environmentId ?? undefined, project: target?.id },
            });
          }}
        >
          {unavailable && (
            <option value="unavailable" disabled>
              {t("Project unavailable")}
            </option>
          )}
          <option value="">{t("Global")}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <div className="ms-auto">
          <Button
            size="sm-touch"
            variant="ghost-muted"
            aria-label={t("Go to tasks")}
            onClick={() =>
              void navigate({
                to: "/tasks",
                search: {
                  env: environmentId ?? undefined,
                  project: selected?.id,
                  all: !selected || undefined,
                },
              })
            }
          >
            <ListTodoIcon />
            <span className="max-sm:sr-only">{t("Go to tasks")}</span>
          </Button>
        </div>
      </WorkspacePageHeader>
      {!environmentId || !connected.includes(environmentId) || unavailable ? (
        <p className="m-auto text-sm" role="status">
          {unavailable ? t("Project unavailable") : t("Offline")}
        </p>
      ) : (
        <AgentManager
          key={JSON.stringify([environmentId, selected?.id])}
          environmentId={environmentId}
          projectId={selected?.id ?? null}
          openProviders={() =>
            void navigate({ to: "/settings/providers", search: { environmentId } })
          }
        />
      )}
    </SidebarInset>
  );
}
