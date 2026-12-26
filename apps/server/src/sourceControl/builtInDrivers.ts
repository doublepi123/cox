import type { SourceControlProviderKind } from "@t3tools/contracts";
import type { SourceControlDriver } from "@t3tools/source-control-core/server/driver";
import type { SourceControlDriverInstance } from "@t3tools/source-control-core/server/driver";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as ServerSourceControlHost from "./ServerSourceControlHost.ts";
import { sourceControlDefinitions } from "./sourceControlDefinitions.ts";

export class SourceControlDrivers extends Context.Service<
  SourceControlDrivers,
  {
    readonly kinds: ReadonlyArray<SourceControlProviderKind>;
    readonly get: (
      kind: SourceControlProviderKind,
    ) => Effect.Effect<SourceControlDriverInstance | null>;
    readonly loaded: () => ReadonlyArray<SourceControlDriverInstance>;
  }
>()("cox/sourceControl/builtInDrivers/SourceControlDrivers") {}

export function fromInstances(
  instances: ReadonlyArray<SourceControlDriverInstance>,
): SourceControlDrivers["Service"] {
  const byKind = new Map(instances.map((instance) => [instance.sourceControl.kind, instance]));
  return {
    kinds: [...byKind.keys()],
    get: (kind) => Effect.succeed(byKind.get(kind) ?? null),
    loaded: () => instances,
  };
}

type DriverImport = () => Promise<{ readonly driver: SourceControlDriver }>;
const DRIVERS: Readonly<Record<string, DriverImport>> = {
  github: () => import("@t3tools/source-control-github/server/driver"),
  gitlab: () => import("@t3tools/source-control-gitlab/server/driver"),
  gitcafe: () => import("@t3tools/source-control-gitcafe/server/driver"),
  forgejo: () => import("@t3tools/source-control-forgejo/server/driver"),
  bitbucket: () => import("@t3tools/source-control-bitbucket/server/driver"),
  "bitbucket-data-center": () =>
    import("@t3tools/source-control-bitbucket-data-center/server/driver"),
  "azure-devops": () => import("@t3tools/source-control-azure-devops/server/driver"),
};

export const make = Effect.gen(function* () {
  const serverScope = yield* Effect.scope;
  const loaded = new Map<SourceControlProviderKind, SourceControlDriverInstance>();
  const build = Effect.fn("SourceControlDrivers.build")(function* (
    kind: SourceControlProviderKind,
    load: DriverImport,
  ) {
    const { driver } = yield* Effect.promise(load);
    const scope = yield* Scope.fork(serverScope);
    const instance = yield* driver.make.pipe(
      Scope.provide(scope),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
    );
    loaded.set(kind, instance);
    return instance;
  });
  const builds = yield* Cache.makeWith(
    (driver: { readonly kind: SourceControlProviderKind; readonly load: DriverImport }) =>
      build(driver.kind, driver.load),
    {
      capacity: Number.POSITIVE_INFINITY,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );
  const drivers = new Map(
    sourceControlDefinitions.definitions.flatMap(({ kind }) => {
      const load = DRIVERS[kind];
      return load === undefined ? [] : [[kind, { kind, load }] as const];
    }),
  );
  const kinds = [...drivers.keys()];
  return SourceControlDrivers.of({
    kinds,
    get: Effect.fn("SourceControlDrivers.get")(function* (kind) {
      const driver = drivers.get(kind);
      return driver === undefined ? null : yield* Cache.get(builds, driver);
    }),
    loaded: () => kinds.flatMap((kind) => loaded.get(kind) ?? []),
  });
});

export const layer = Layer.effect(SourceControlDrivers, make).pipe(
  Layer.provideMerge(ServerSourceControlHost.layer),
  Layer.provideMerge(SourceControlRateLimit.layer),
);
