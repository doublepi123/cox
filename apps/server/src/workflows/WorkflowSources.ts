import * as Digest from "effect/crypto/Digest";
import type * as Effect from "effect/Effect";
import type * as Path from "effect/Path";

import type { WorkflowDefinition } from "./workflow.ts";

/** A local file a workflow definitions file imported, or failed to find, as it was when loaded. */
export interface WorkflowSourceDependency {
  readonly file: string;
  readonly source: string | null;
}

const dependencyName = (path: Path.Path, root: string, file: string) => {
  const relative = path.relative(path.dirname(root), file).split(path.sep).join("/");
  return relative === "" ? path.basename(file) : relative;
};

/**
 * What a definitions file and its local dependencies held when it was accepted. Root paths are
 * kept out, so the same content keeps the same snapshot wherever the folder is moved.
 */
export const sourceSnapshot = (
  path: Path.Path,
  root: string,
  source: string,
  dependencies: ReadonlyArray<WorkflowSourceDependency>,
): string =>
  JSON.stringify([
    source,
    dependencies
      .map(
        (dependency) => [dependencyName(path, root, dependency.file), dependency.source] as const,
      )
      .toSorted(([left], [right]) => left.localeCompare(right)),
  ]);

/** A stable fingerprint of a definitions file and the local files it loaded. */
export const fingerprintSource = (
  digest: Digest.Digest["Service"],
  path: Path.Path,
  root: string,
  source: string,
  dependencies: ReadonlyArray<WorkflowSourceDependency> = [],
): Effect.Effect<string> =>
  digest.digestHex(
    Digest.sha256,
    new TextEncoder().encode(sourceSnapshot(path, root, source, dependencies)),
  );

/** The definitions a file loaded, with what identifies that accepted version of the file. */
export const decorateDefinitions = (
  definitions: ReadonlyArray<WorkflowDefinition>,
  decoration: {
    readonly file: string;
    readonly source: string;
    readonly fingerprint: string;
    readonly projectId?: string | undefined;
  },
): ReadonlyArray<WorkflowDefinition> =>
  definitions.map((definition) => ({
    ...definition,
    file: decoration.file,
    source: decoration.source,
    fingerprint: decoration.fingerprint,
    ...(decoration.projectId === undefined ? {} : { projectId: decoration.projectId }),
  }));
