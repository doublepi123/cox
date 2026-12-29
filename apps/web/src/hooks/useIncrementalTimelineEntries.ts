import { useState } from "react";
import { useTranslation } from "../i18n";
import {
  deriveTimelineEntriesFromVisibleTurnItemsWithState,
  type TimelineEntriesInput,
  type TimelineEntriesProjection,
} from "../session-logic";

function sameOptionalArray<T>(
  left: ReadonlyArray<T> | undefined,
  right: ReadonlyArray<T> | undefined,
): boolean {
  return left === right || ((left?.length ?? 0) === 0 && (right?.length ?? 0) === 0);
}

function sameOptionalMap<K, V>(
  left: ReadonlyMap<K, V> | undefined,
  right: ReadonlyMap<K, V> | undefined,
): boolean {
  return left === right || ((left?.size ?? 0) === 0 && (right?.size ?? 0) === 0);
}

function sameInput(left: TimelineEntriesInput, right: TimelineEntriesInput): boolean {
  return (
    left.visibleTurnItems === right.visibleTurnItems &&
    left.optimisticMessages === right.optimisticMessages &&
    sameOptionalArray(left.anchoredMessages, right.anchoredMessages) &&
    sameOptionalMap(left.attachmentUrlById, right.attachmentUrlById) &&
    left.attempts === right.attempts &&
    left.nodes === right.nodes &&
    left.plans === right.plans &&
    left.locale === right.locale
  );
}

function createEntriesProjector() {
  let current: { threadKey: string | null; projection: TimelineEntriesProjection } | undefined;
  return (threadKey: string | null, input: TimelineEntriesInput) => {
    const previous = current?.threadKey === threadKey ? current.projection : null;
    if (previous && sameInput(previous.input, input)) return previous.entries;
    const projection = deriveTimelineEntriesFromVisibleTurnItemsWithState(input, previous);
    current = { threadKey, projection };
    return projection.entries;
  };
}

export function useIncrementalTimelineEntries(
  threadKey: string | null,
  input: TimelineEntriesInput,
): TimelineEntriesProjection["entries"] {
  const { language } = useTranslation();
  const [project] = useState(createEntriesProjector);
  return project(threadKey, { ...input, locale: input.locale ?? language });
}
