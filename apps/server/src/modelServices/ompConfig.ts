import { ModelServiceError } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { isMap, isScalar, parseDocument, type YAMLMap } from "yaml";

export const OMP_MANAGED_ROLE_MODELS_KEY = "coxModelServiceAutoRoles";
const OMP_CONFIG_WRITE_ATTEMPTS = 5;
const isModelServiceError = Schema.is(ModelServiceError);

export interface OmpConfigReconcileInput {
  readonly desiredRoles: Readonly<Record<string, string>>;
  readonly timeoutSeconds: number;
}

export interface OmpConfigReconcileResult {
  readonly changed: boolean;
  readonly text: string;
}

export interface OmpConfigUpdateOps {
  readonly read: (configPath: string) => Effect.Effect<string | undefined, ModelServiceError>;
  readonly stage: (configPath: string, text: string) => Effect.Effect<string, ModelServiceError>;
  readonly remove: (file: string) => Effect.Effect<void>;
  readonly commit: (
    temporary: string,
    configPath: string,
  ) => Effect.Effect<void, ModelServiceError>;
}

function configShapeError(detail: string): ModelServiceError {
  return new ModelServiceError({
    detail: `Could not update the existing omp config.yml: ${detail}`,
  });
}

function pairForKey(map: YAMLMap, key: string) {
  return map.items.find((pair) => {
    const pairKey = isScalar(pair.key) ? pair.key.value : pair.key;
    return pairKey === key;
  });
}

function scalarValue(node: unknown): unknown {
  if (isScalar(node)) return node.value;
  if (
    node === null ||
    node === undefined ||
    typeof node === "string" ||
    typeof node === "number" ||
    typeof node === "boolean"
  ) {
    return node;
  }
  return undefined;
}

function setMapValue(
  doc: ReturnType<typeof parseDocument>,
  path: ReadonlyArray<string>,
  map: YAMLMap,
  key: string,
  value: unknown,
): void {
  const pair = pairForKey(map, key);
  if (pair === undefined) {
    doc.setIn([...path, key], doc.createNode(value));
    return;
  }
  if (isScalar(pair.value)) {
    (pair.value as { value: unknown }).value = value;
    return;
  }
  (pair as { value: unknown }).value = doc.createNode(value);
}

function stringMapRecord(map: YAMLMap | undefined): Record<string, string> {
  if (map === undefined) return {};
  const result: Record<string, string> = {};
  for (const pair of map.items) {
    const key = scalarValue(pair.key);
    const value = scalarValue(pair.value);
    if (typeof key === "string" && typeof value === "string") result[key] = value;
  }
  return result;
}

function sameStringRecord(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => Object.hasOwn(right, key) && left[key] === right[key])
  );
}

function optionalMapping(root: YAMLMap, key: string, label: string): YAMLMap | undefined {
  const pair = pairForKey(root, key);
  if (pair === undefined) return undefined;
  if (!isMap(pair.value)) throw configShapeError(`${label} must be a mapping.`);
  return pair.value;
}

function ensureMapping(doc: ReturnType<typeof parseDocument>, root: YAMLMap, key: string): YAMLMap {
  const existing = optionalMapping(root, key, key);
  if (existing !== undefined) return existing;
  doc.setIn([key], doc.createNode({}));
  const created = optionalMapping(root, key, key);
  if (created === undefined) throw configShapeError(`${key} must be a mapping.`);
  return created;
}

export function reconcileOmpConfigText(
  source: string | undefined,
  input: OmpConfigReconcileInput,
): OmpConfigReconcileResult {
  const original = source ?? "";
  const doc = parseDocument(original);
  if (doc.errors.length > 0) {
    throw new ModelServiceError({ detail: "Could not parse the existing omp config.yml." });
  }
  if (doc.contents === null) {
    const created = doc.createNode({});
    if (!isMap(created)) throw configShapeError("the document root must be a mapping.");
    (doc as { contents: unknown }).contents = created;
  }
  if (!isMap(doc.contents)) {
    throw configShapeError("the document root must be a mapping.");
  }
  const root = doc.contents;
  const providers = optionalMapping(root, "providers", "providers");
  const retry = optionalMapping(root, "retry", "retry");
  const initialModelRoles = optionalMapping(root, "modelRoles", "modelRoles");
  const ownership = optionalMapping(root, OMP_MANAGED_ROLE_MODELS_KEY, OMP_MANAGED_ROLE_MODELS_KEY);
  const previousManaged = stringMapRecord(ownership);
  const desiredRoles = input.desiredRoles;
  let mutated = false;
  let providersMap = providers;
  for (const key of ["streamFirstEventTimeoutSeconds", "streamIdleTimeoutSeconds"] as const) {
    const map = providersMap ?? ensureMapping(doc, root, "providers");
    providersMap = map;
    const pair = pairForKey(map, key);
    if (pair !== undefined && scalarValue(pair.value) === input.timeoutSeconds) continue;
    setMapValue(doc, ["providers"], map, key, input.timeoutSeconds);
    mutated = true;
  }
  const retryMap = retry ?? ensureMapping(doc, root, "retry");
  if (retry === undefined) mutated = true;
  const enabledPair = pairForKey(retryMap, "enabled");
  if (enabledPair === undefined || scalarValue(enabledPair.value) !== true) {
    setMapValue(doc, ["retry"], retryMap, "enabled", true);
    mutated = true;
  }
  const maxRetriesPair = pairForKey(retryMap, "maxRetries");
  if (maxRetriesPair !== undefined && scalarValue(maxRetriesPair.value) === 0) {
    doc.deleteIn(["retry", "maxRetries"]);
    mutated = true;
  }
  let modelRolesMap = initialModelRoles;
  const names = [
    ...new Set([...Object.keys(previousManaged), ...Object.keys(desiredRoles)]),
  ].sort();
  const nextManaged: Record<string, string> = {};
  let removedManagedRole = false;
  for (const name of names) {
    const pair = modelRolesMap === undefined ? undefined : pairForKey(modelRolesMap, name);
    const currentExists = pair !== undefined;
    const currentValue = pair === undefined ? undefined : scalarValue(pair.value);
    const ownedValue = previousManaged[name];
    const desiredValue = desiredRoles[name];
    if (
      ownedValue !== undefined &&
      currentExists &&
      typeof currentValue === "string" &&
      currentValue === ownedValue
    ) {
      if (desiredValue === undefined) {
        doc.deleteIn(["modelRoles", name]);
        mutated = true;
        removedManagedRole = true;
      } else {
        if (currentValue !== desiredValue && modelRolesMap !== undefined) {
          setMapValue(doc, ["modelRoles"], modelRolesMap, name, desiredValue);
          mutated = true;
        }
        nextManaged[name] = desiredValue;
      }
      continue;
    }
    if (desiredValue === undefined || currentExists) continue;
    if (modelRolesMap === undefined) {
      modelRolesMap = ensureMapping(doc, root, "modelRoles");
    }
    setMapValue(doc, ["modelRoles"], modelRolesMap, name, desiredValue);
    mutated = true;
    nextManaged[name] = desiredValue;
  }
  if (removedManagedRole && modelRolesMap !== undefined && modelRolesMap.items.length === 0) {
    doc.deleteIn(["modelRoles"]);
    mutated = true;
  }
  if (!sameStringRecord(previousManaged, nextManaged)) {
    if (Object.keys(nextManaged).length > 0) {
      if (ownership === undefined) {
        doc.setIn([OMP_MANAGED_ROLE_MODELS_KEY], doc.createNode(nextManaged));
      } else {
        const managedNames = new Set(Object.keys(nextManaged));
        const removedKeys = ownership.items.flatMap((pair) => {
          const key = scalarValue(pair.key);
          return typeof key === "string" && !managedNames.has(key) ? [key] : [];
        });
        for (const key of removedKeys) {
          doc.deleteIn([OMP_MANAGED_ROLE_MODELS_KEY, key]);
        }
        for (const [key, value] of Object.entries(nextManaged)) {
          const pair = pairForKey(ownership, key);
          if (pair !== undefined && scalarValue(pair.value) === value) continue;
          setMapValue(doc, [OMP_MANAGED_ROLE_MODELS_KEY], ownership, key, value);
        }
      }
      mutated = true;
    } else if (ownership !== undefined) {
      doc.deleteIn([OMP_MANAGED_ROLE_MODELS_KEY]);
      mutated = true;
    }
  }
  if (!mutated) return { changed: false, text: original };
  return { changed: true, text: doc.toString() };
}

export const updateOmpConfigFile = Effect.fn("updateOmpConfigFile")(function* (input: {
  readonly configPath: string;
  readonly reconcile: OmpConfigReconcileInput;
  readonly ops: OmpConfigUpdateOps;
}) {
  let source = yield* input.ops.read(input.configPath);
  for (let attempt = 0; attempt < OMP_CONFIG_WRITE_ATTEMPTS; attempt += 1) {
    const result = yield* Effect.try({
      try: () => reconcileOmpConfigText(source, input.reconcile),
      catch: (error) =>
        isModelServiceError(error)
          ? error
          : new ModelServiceError({
              detail: "Could not update the existing omp config.yml.",
              cause: error,
            }),
    });
    if (!result.changed) return;
    const temporary = yield* input.ops.stage(input.configPath, result.text);
    const current = yield* input.ops.read(input.configPath);
    if (current !== source) {
      yield* input.ops.remove(temporary);
      source = current;
      continue;
    }
    yield* input.ops.commit(temporary, input.configPath);
    return;
  }
  return yield* new ModelServiceError({
    detail: "Could not update the existing omp config.yml after concurrent changes.",
  });
});
