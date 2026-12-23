import type { EnvironmentProject } from "./models.ts";

/** The English title the server gives a new scratch project; shown translated. */
export const SCRATCH_PROJECT_TITLE = "No project";

/**
 * A scratch project still named by the server shows "No project" in the viewer's language.
 * Null for other projects and for a scratch project the user renamed, which keeps its name.
 */
export function scratchProjectDefaultLabel(
  project: Pick<EnvironmentProject, "isScratch" | "hasCustomTitle" | "title">,
  resolve: (message: string) => string,
): string | null {
  if (project.isScratch !== true) return null;
  return project.hasCustomTitle !== true || project.title === SCRATCH_PROJECT_TITLE
    ? resolve(SCRATCH_PROJECT_TITLE)
    : null;
}
