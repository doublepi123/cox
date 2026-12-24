import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, type ServerConfig } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { makeServerConfigReuse } from "./serverConfigReuse.ts";

describe("makeServerConfigReuse", () => {
  it.effect("reuses the last decode while the stored text is unchanged", () =>
    Effect.gen(function* () {
      const reuse = makeServerConfigReuse();
      const environmentId = EnvironmentId.make("environment");
      let decodes = 0;
      const decode = (raw: string) =>
        Effect.succeedSome({ label: raw } as unknown as ServerConfig).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              decodes += 1;
            }),
          ),
        );

      const first = yield* reuse.load(environmentId, "one", decode);
      expect(yield* reuse.load(environmentId, "one", decode)).toEqual(first);
      expect(decodes).toBe(1);

      yield* reuse.load(environmentId, "two", decode);
      expect(decodes).toBe(2);

      reuse.forget(environmentId);
      yield* reuse.load(environmentId, "two", decode);
      expect(decodes).toBe(3);
    }),
  );

  it.effect("does not retain a missing config", () =>
    Effect.gen(function* () {
      const reuse = makeServerConfigReuse();
      const environmentId = EnvironmentId.make("environment");
      let decodes = 0;
      const decode = () => {
        decodes += 1;
        return Effect.succeedNone;
      };

      yield* reuse.load(environmentId, "one", decode);
      yield* reuse.load(environmentId, "one", decode);
      expect(decodes).toBe(2);
    }),
  );
});
