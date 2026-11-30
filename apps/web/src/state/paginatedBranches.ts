import type { VcsListRefsResult, VcsRef } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";

const DEFAULT_NEXT_PAGE_DISTANCE_PX = 96;

export function mergeBranchRefPages(pages: ReadonlyArray<VcsListRefsResult>): VcsRef[] {
  const refs = new Map<string, VcsRef>();
  for (const { refs: pageRefs } of pages) {
    for (const ref of pageRefs) {
      const existing = refs.get(ref.name);
      if (!existing || existing.isRemote || !ref.isRemote) refs.set(ref.name, ref);
    }
  }
  return [...refs.values()];
}

export function isPaginatedBranchesNextPagePending<E>(
  results: ReadonlyArray<AsyncResult.AsyncResult<VcsListRefsResult, E>>,
): boolean {
  const lastResult = results.at(-1);
  return (
    results.length > 1 &&
    lastResult?.waiting === true &&
    Option.isNone(AsyncResult.value(lastResult))
  );
}

export function shouldLoadNextBranchPageAfterScroll({
  previousScrollTop,
  scrollTop,
  scrollHeight,
  clientHeight,
  distanceThreshold = DEFAULT_NEXT_PAGE_DISTANCE_PX,
}: {
  previousScrollTop: number | null;
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
  distanceThreshold?: number;
}): boolean {
  if (previousScrollTop === null || scrollTop <= previousScrollTop) {
    return false;
  }

  return scrollHeight - scrollTop - clientHeight <= distanceThreshold;
}
