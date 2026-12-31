import type { EnvironmentId, ProjectId, TeamProfile } from "@t3tools/contracts";
import { TeamManager } from "./TeamManager";

export function AgentManager(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly openProviders?: () => void;
  readonly onDispatch?: (team: TeamProfile) => void;
}) {
  return <TeamManager {...props} />;
}
