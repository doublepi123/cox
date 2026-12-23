import { compareSemverVersions } from "@t3tools/shared/semver";

export const OMP_MINIMUM_VERSION = "18.20.2";
export const OMP_PLAN_MODE_MINIMUM_VERSION = "19.8.6";
export const OMP_BTW_INJECT_VERSION = "19.8.6";
export const OMP_TODO_UPDATED_MINIMUM_VERSION = "19.8.7";
export const OMP_INSTALL_SPEC = "latest";

export function isSupportedOmpVersion(version: string): boolean {
  return compareSemverVersions(version, OMP_MINIMUM_VERSION) >= 0;
}

export function supportsOmpPlanMode(version: string): boolean {
  return (
    isSupportedOmpVersion(version) &&
    compareSemverVersions(version, OMP_PLAN_MODE_MINIMUM_VERSION) >= 0
  );
}

export function isOmpBtwInjectVersion(version: string | null | undefined): boolean {
  return version != null && compareSemverVersions(version, OMP_BTW_INJECT_VERSION) >= 0;
}

export function supportsOmpTodoUpdated(version: string | null | undefined): boolean {
  return version != null && compareSemverVersions(version, OMP_TODO_UPDATED_MINIMUM_VERSION) >= 0;
}
