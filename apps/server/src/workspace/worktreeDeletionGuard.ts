// @effect-diagnostics nodeBuiltinImport:off -- The guard resolves symlink aliases before comparing paths.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  isNetworkPath,
  isSameOrInsideProjectPath,
  normalizeProjectPathForComparison,
} from "@t3tools/shared/path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";

export class WorktreeBindingDeletionInProgressError extends Schema.TaggedError<WorktreeBindingDeletionInProgressError>()(
  "WorktreeBindingDeletionInProgressError",
  { path: Schema.String },
) {
  override get message(): string {
    return `The worktree at ${this.path} is being removed; retry after removal finishes.`;
  }
}

export class WorktreeBindingOuterGuardRequiredError extends Schema.TaggedError<WorktreeBindingOuterGuardRequiredError>()(
  "WorktreeBindingOuterGuardRequiredError",
  { path: Schema.String },
) {
  override get message(): string {
    return `The worktree binding at ${this.path} must be committed under its outermost guard.`;
  }
}

const BindingGuardActive = Context.Reference<ReadonlyArray<string>>(
  "cox/workspace/worktreeDeletionGuard/bindingActive",
  { defaultValue: () => [] },
);

const canonical = (value: string): string => {
  const resolved = NodePath.resolve(value);
  if (isNetworkPath(resolved)) return normalizeProjectPathForComparison(resolved);
  const suffix: string[] = [];
  let current = resolved;
  for (;;) {
    try {
      const real = NodeFS.realpathSync.native(current);
      const combined = suffix.length === 0 ? real : NodePath.join(real, ...[...suffix].reverse());
      return normalizeProjectPathForComparison(combined);
    } catch {
      const parent = NodePath.dirname(current);
      if (parent === current) return normalizeProjectPathForComparison(resolved);
      suffix.push(NodePath.basename(current));
      current = parent;
    }
  }
};

const overlap = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.some((a) =>
    right.some((b) => isSameOrInsideProjectPath(a, b) || isSameOrInsideProjectPath(b, a)),
  );

type Holder = {
  readonly kind: "binding" | "deletion";
  readonly paths: ReadonlyArray<string>;
};

type Waiter = {
  readonly paths: ReadonlyArray<string>;
  readonly holder: Holder;
  readonly resume: (effect: Effect.Effect<Holder, WorktreeBindingDeletionInProgressError>) => void;
};

const holders = new Set<Holder>();
const waiters: Array<Waiter> = [];

const conflictFor = (kind: Holder["kind"], paths: ReadonlyArray<string>) =>
  [...holders].find(
    (holder) => (kind === "deletion" || holder.kind === "deletion") && overlap(holder.paths, paths),
  );

const pendingDeletionFor = (paths: ReadonlyArray<string>) =>
  waiters.some((waiter) => overlap(waiter.paths, paths));

const drain = () => {
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (let index = 0; index < waiters.length; index++) {
      const waiter = waiters[index]!;
      if (conflictFor("deletion", waiter.paths) !== undefined) continue;
      waiters.splice(index, 1);
      index--;
      holders.add(waiter.holder);
      waiter.resume(Effect.succeed(waiter.holder));
      progressed = true;
    }
  }
};

const acquire = (kind: Holder["kind"], paths: ReadonlyArray<string>) =>
  Effect.callback<Holder, WorktreeBindingDeletionInProgressError>((resume) => {
    const holder = { kind, paths } satisfies Holder;
    if (kind === "binding") {
      if (conflictFor(kind, paths) !== undefined || pendingDeletionFor(paths)) {
        resume(Effect.fail(new WorktreeBindingDeletionInProgressError({ path: paths[0] ?? "" })));
        return;
      }
      holders.add(holder);
      resume(Effect.succeed(holder));
      return;
    }
    if (conflictFor(kind, paths) === undefined) {
      holders.add(holder);
      resume(Effect.succeed(holder));
      return;
    }
    const waiter = { paths, holder, resume } satisfies Waiter;
    waiters.push(waiter);
    return Effect.sync(() => {
      const index = waiters.indexOf(waiter);
      if (index !== -1) waiters.splice(index, 1);
    });
  });

const release = (holder: Holder) =>
  Effect.sync(() => {
    holders.delete(holder);
    drain();
  });

const uniqueCanonical = (paths: ReadonlyArray<string>) => [
  ...new Set(paths.filter((value) => value.length > 0).map(canonical)),
];

export const withWorktreeDeletionGuard = <A, E, R>(
  paths: ReadonlyArray<string>,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => {
  const normalized = uniqueCanonical(paths);
  if (normalized.length === 0) return effect;
  return Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(Effect.orDie(restore(acquire("deletion", normalized))), (holder) =>
      Effect.onExit(restore(effect), () => release(holder)),
    ),
  );
};

const coveredBy = (active: ReadonlyArray<string>, normalized: ReadonlyArray<string>) =>
  normalized.every((path) => active.some((outer) => isSameOrInsideProjectPath(outer, path)));

const uncoveredBy = (active: ReadonlyArray<string>, normalized: ReadonlyArray<string>) =>
  normalized.filter((path) => !coveredBy(active, [path]));

export const worktreeBindingGuardCovers = (
  paths: ReadonlyArray<string>,
): Effect.Effect<boolean> => {
  const normalized = uniqueCanonical(paths);
  if (normalized.length === 0) return Effect.succeed(true);
  return Effect.map(BindingGuardActive, (active) => coveredBy(active, normalized));
};

export interface WorktreeBindingGuardBatch {
  readonly protect: (
    paths: ReadonlyArray<string>,
  ) => Effect.Effect<void, WorktreeBindingDeletionInProgressError>;
  readonly release: () => Effect.Effect<void>;
}

export const makeWorktreeBindingGuardBatch = (): WorktreeBindingGuardBatch => {
  const protectedPaths: Array<string> = [];
  const acquired: Array<Holder> = [];
  let released = false;
  return {
    protect: (paths) =>
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (released) {
            return Effect.die(new Error("Worktree binding guard batch was already released."));
          }
          const normalized = uniqueCanonical(paths);
          if (normalized.length === 0) return Effect.void;
          const uncovered = uncoveredBy(protectedPaths, normalized);
          if (uncovered.length === 0) return Effect.void;
          if (conflictFor("binding", uncovered) !== undefined || pendingDeletionFor(uncovered)) {
            return Effect.fail(
              new WorktreeBindingDeletionInProgressError({ path: uncovered[0] ?? "" }),
            );
          }
          const holder = { kind: "binding", paths: uncovered } satisfies Holder;
          holders.add(holder);
          acquired.push(holder);
          protectedPaths.push(...uncovered);
          return Effect.void;
        }),
      ),
    release: () =>
      Effect.uninterruptible(
        Effect.sync(() => {
          if (released) return;
          released = true;
          const toRelease = acquired.splice(0);
          protectedPaths.length = 0;
          for (const holder of toRelease) holders.delete(holder);
          if (toRelease.length > 0) drain();
        }),
      ),
  };
};

export const withWorktreeBindingGuardScope = <A, E, R>(
  paths: ReadonlyArray<string>,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => {
  const normalized = uniqueCanonical(paths);
  if (normalized.length === 0) return effect;
  return Effect.gen(function* () {
    const active = yield* BindingGuardActive;
    return yield* Effect.provideService(effect, BindingGuardActive, [...active, ...normalized]);
  });
};

export const withWorktreeBindingGuard = <A, E, R>(
  paths: ReadonlyArray<string>,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | WorktreeBindingDeletionInProgressError, R> => {
  const normalized = uniqueCanonical(paths);
  if (normalized.length === 0) return effect;
  return Effect.gen(function* () {
    const active = yield* BindingGuardActive;
    const uncovered = uncoveredBy(active, normalized);
    if (uncovered.length === 0) return yield* effect;
    return yield* Effect.provideService(
      Effect.uninterruptibleMask((restore) =>
        Effect.acquireUseRelease(
          acquire("binding", uncovered),
          () => restore(effect),
          (holder) => release(holder),
        ),
      ),
      BindingGuardActive,
      [...active, ...normalized],
    );
  });
};

export const worktreeBindingPathsForEvent = (
  event: OrchestrationV2DomainEvent,
): ReadonlyArray<string> => {
  if (event.type !== "thread.created" && event.type !== "thread.metadata-updated") return [];
  const worktreePath = (event.payload as { readonly worktreePath?: string | null }).worktreePath;
  return typeof worktreePath === "string" && worktreePath.length > 0 ? [worktreePath] : [];
};

export const withWorktreeBindingGuardForEvents = <A, E, R>(
  events: ReadonlyArray<OrchestrationV2DomainEvent>,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | WorktreeBindingDeletionInProgressError, R> =>
  withWorktreeBindingGuard(events.flatMap(worktreeBindingPathsForEvent), effect);
