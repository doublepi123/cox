import { v2Project, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";
import {
  EnvironmentId,
  ThreadId,
  type OrchestrationV2ArchivedShellSnapshot,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it } from "vite-plus/test";

import {
  createArchivedThreadSnapshotsAtomFamily,
  makeArchivedThreadsEnvironmentKey,
} from "./archivedThreads.ts";

it("does not expose an archived snapshot failure message", () => {
  const environmentId = EnvironmentId.make("env-sensitive");
  const snapshotsAtom = createArchivedThreadSnapshotsAtomFamily<Error>({
    getSnapshotAtom: () =>
      Atom.make(
        AsyncResult.failure<OrchestrationV2ArchivedShellSnapshot, Error>(
          Cause.fail(new Error("credential=secret-value")),
        ),
      ),
    labelPrefix: "test:archived-thread-snapshots",
  });
  const registry = AtomRegistry.make();

  expect(registry.get(snapshotsAtom(makeArchivedThreadsEnvironmentKey([environmentId])))).toEqual({
    snapshots: [],
    error: "Failed to load archived threads.",
    isLoading: false,
  });

  registry.dispose();
});

it("drops a thread another client unarchived, keeping one with the same id on another machine", () => {
  const environmentId = EnvironmentId.make("env-a");
  const unarchivedId = ThreadId.make("thread-unarchived");
  const archivedId = ThreadId.make("thread-archived");
  const liveThreadRefsAtom = Atom.make<
    ReadonlyArray<{ environmentId: EnvironmentId; threadId: ThreadId }>
  >([]);
  const snapshotsAtom = createArchivedThreadSnapshotsAtomFamily<Error>({
    getSnapshotAtom: () =>
      Atom.make(
        AsyncResult.success<OrchestrationV2ArchivedShellSnapshot>({
          schemaVersion: 1,
          snapshotSequence: 1,
          projects: [v2Project],
          threads: [
            { ...v2ThreadShell, id: unarchivedId },
            { ...v2ThreadShell, id: archivedId },
          ],
        }),
      ),
    liveThreadRefsAtom,
    labelPrefix: "test:archived-thread-snapshots",
  });
  const registry = AtomRegistry.make();
  const archive = snapshotsAtom(makeArchivedThreadsEnvironmentKey([environmentId]));
  const unmount = registry.mount(archive);
  const archivedIds = () =>
    registry.get(archive).snapshots[0]?.snapshot.threads.map((thread) => thread.id);
  expect(archivedIds()).toEqual([unarchivedId, archivedId]);
  registry.set(liveThreadRefsAtom, [
    { environmentId, threadId: unarchivedId },
    { environmentId: EnvironmentId.make("env-b"), threadId: archivedId },
  ]);
  expect(archivedIds()).toEqual([archivedId]);
  unmount();
  registry.dispose();
});
