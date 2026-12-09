import * as Effect from "effect/Effect";
import type { PiRpcRecord } from "./rpc.ts";
import { projectOmoHistory, readOmoHistoryTree, type OmoHistoryEntry } from "./omoHistory.ts";

type OmoHistoryRead = {
  readonly entries: ReadonlyArray<OmoHistoryEntry>;
  readonly leafId: string | null;
};

export type OmoHistorySnapshot = {
  readonly leafId: string | null;
  readonly projection: NonNullable<ReturnType<typeof projectOmoHistory>>;
};

export function readOmoHistoryAfterMutation<E>(
  readEntries: () => Effect.Effect<OmoHistoryRead, E>,
  request: (command: PiRpcRecord) => Effect.Effect<unknown, E>,
): Effect.Effect<OmoHistorySnapshot | null, E> {
  return Effect.gen(function* () {
    const entries = yield* readEntries();
    const projection = projectOmoHistory(entries.entries, entries.leafId);
    if (projection !== null) return { leafId: entries.leafId, projection };
    const tree = readOmoHistoryTree(yield* request({ type: "get_tree" }));
    if (tree === null) return null;
    const treeProjection = projectOmoHistory(tree.entries, tree.leafId);
    return treeProjection === null ? null : { leafId: tree.leafId, projection: treeProjection };
  });
}
