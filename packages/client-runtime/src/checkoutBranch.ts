export type CheckoutBranchStatus = {
  readonly refName: string | null;
  readonly isRepo?: boolean | null | undefined;
};

/**
 * The branch a checkout is on, from its live VCS status: `null` on a detached HEAD.
 * Until the status says it is a repository (still loading, not a repo, or an older server
 * without `isRepo`), it falls back to the caller's guess, such as the thread's branch.
 */
export function resolveCheckoutBranch(
  status: CheckoutBranchStatus | null | undefined,
  fallbackBranch: string | null,
): string | null {
  return status?.isRepo ? status.refName : fallbackBranch;
}
