import type { ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { Atom, AtomRegistry } from "effect/reactivity";

import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

const MAX_IDLE_PAGES_PER_UPDATE = 8;

type ListedThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "settledOverride"> &
  Parameters<typeof isThreadWorking>[0] &
  Parameters<typeof effectiveSnoozed>[0];

interface SeenThread {
  readonly working: boolean;
  readonly runId: string | null;
}

export function threadsThatWentIdle(
  seen: ReadonlyMap<string, SeenThread>,
  threads: ReadonlyArray<ListedThread>,
  now: string,
) {
  const next = new Map<string, SeenThread>();
  const idle: ListedThread[] = [];
  for (const thread of threads) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    const working = isThreadWorking(thread);
    const runId = thread.latestRun?.runId ?? null;
    const previous = seen.get(key);
    next.set(key, { working, runId });
    if (previous === undefined || working) continue;
    if (!previous.working && previous.runId === runId) continue;
    if (thread.settledOverride === "settled" || effectiveSnoozed(thread, { now })) continue;
    idle.push(thread);
  }
  const finishedAt = (thread: ListedThread) => thread.latestRun?.completedAt ?? "";
  return {
    seen: next,
    idle: idle
      .sort((left, right) => finishedAt(right).localeCompare(finishedAt(left)))
      .slice(0, MAX_IDLE_PAGES_PER_UPDATE)
      .map((thread) => ({ environmentId: thread.environmentId, threadId: thread.id })),
  };
}

export function startIdleThreadPageSaver(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly threadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  readonly save: (ref: ScopedThreadRef) => void;
}): () => void {
  let seen = new Map<string, SeenThread>();
  const update = (threads: ReadonlyArray<EnvironmentThreadShell>) => {
    const result = threadsThatWentIdle(seen, threads, DateTime.formatIso(DateTime.nowUnsafe()));
    seen = result.seen;
    for (const ref of result.idle) input.save(ref);
  };
  return input.registry.subscribe(input.threadsAtom, update, { immediate: true });
}
