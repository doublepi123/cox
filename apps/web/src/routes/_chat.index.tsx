import { useTranslation } from "../i18n";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { NoProjectsHero } from "../components/NoProjectsHero";
import { sortScopedProjectsForSidebar } from "../components/Sidebar.logic";
import { Button } from "../components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";

import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import {
  readProject,
  useAllEnvironmentShellsBootstrapped,
  useProjects,
  useThreadShells,
} from "../state/entities";

import { useDeadlinePassed } from "../hooks/useDeadline";
import { useConnectedEnvironmentIds, usePrimaryEnvironment } from "../state/environments";
import { useEnvironmentShellHasSnapshot } from "../state/shell";

const PRIMARY_STARTUP_TIMEOUT_MS = 5_000;

function ChatIndexRouteView() {
  return <IndexDraftLanding />;
}
function IndexDraftLanding() {
  const projects = useProjects();
  const threads = useThreadShells();
  const bootstrapped = useAllEnvironmentShellsBootstrapped();
  const primary = usePrimaryEnvironment();
  const primaryHasSnapshot = useEnvironmentShellHasSnapshot(primary?.environmentId ?? null);
  const connected = useConnectedEnvironmentIds();
  const handleNewThread = useNewThreadHandler();
  const router = useRouter();
  // Read at effect time; this page can stay mounted while the router is already navigating away.
  const isStillOnIndex = useEffectEvent(() => router.state.location.pathname === "/");
  const startedAttemptRef = useRef<number | null>(null);
  const [startState, setStartState] = useState({ failed: false, retryRequest: 0 });
  const [deadline] = useState(() => deadlineAfter(PRIMARY_STARTUP_TIMEOUT_MS));
  const phase = primary?.connection.phase ?? "available";
  const starting = phase === "available" || phase === "connecting";
  const waitingForPrimary =
    !bootstrapped && !primaryHasSnapshot && (starting || phase === "connected");
  const timedOut = useDeadlinePassed(waitingForPrimary ? deadline : null);

  const recentProjects = sortScopedProjectsForSidebar(
    projects.filter((project) => project.archivedAt == null),
    threads,
    "updated_at",
  );
  const availableProject = recentProjects.find(
    (project) =>
      connected.includes(project.environmentId) ||
      (starting && project.environmentId === primary?.environmentId),
  );
  const mostRecentProject =
    waitingForPrimary && !timedOut ? null : (availableProject ?? recentProjects[0] ?? null);
  const attempt = startState.retryRequest;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a draft thread in the most recent project and navigates to it while still on the index
  useEffect(() => {
    // Starting a draft after the user has left would replace the page they picked.
    if (mostRecentProject === null || startedAttemptRef.current === attempt || !isStillOnIndex()) {
      return;
    }
    const projectRef = scopeProjectRef(mostRecentProject.environmentId, mostRecentProject.id);
    if (readProject(projectRef) === null) {
      return;
    }
    startedAttemptRef.current = attempt;
    void handleNewThread(projectRef, { replace: true })
      .then((opened) => {
        if (opened === null) {
          setStartState((state) => ({ ...state, retryRequest: state.retryRequest + 1 }));
        }
      })
      .catch(() => {
        setStartState((state) => ({ ...state, failed: true }));
      });
  }, [attempt, handleNewThread, mostRecentProject]);
  if (mostRecentProject !== null) {
    return startState.failed ? (
      <DraftStartError
        onRetry={() => {
          setStartState((state) => ({
            failed: false,
            retryRequest: state.retryRequest + 1,
          }));
        }}
      />
    ) : null;
  }
  // A pending environment cannot prove the workspace is empty.
  return bootstrapped ? <NoProjectsHero /> : null;
}
function DraftStartError({ onRetry }: { readonly onRetry: () => void }) {
  const { t } = useTranslation();
  const contentArea = workspaceAreaProps("home", 1, "Home");
  return (
    <SidebarInset {...contentArea} role="main" viewport="dynamic">
      {null}
      <Empty>
        <EmptyHeader width="md">
          <EmptyTitle>{t("Couldn’t start a new thread")}</EmptyTitle>
          <EmptyDescription>
            {t("The project is still available. Try opening the draft again.")}
          </EmptyDescription>
          <div className="mt-5 flex justify-center">
            <Button size="sm" onClick={onRetry}>
              <RefreshIcon size="md" />
              {t("Try again")}
            </Button>
          </div>
        </EmptyHeader>
      </Empty>
    </SidebarInset>
  );
}
export const Route = createFileRoute("/_chat/")({
  component: ChatIndexRouteView,
});
