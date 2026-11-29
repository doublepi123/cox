import type { SDKModel, SDKUser } from "@cursor/sdk";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import * as CursorSdkCatalog from "./CursorSdkCatalog.ts";
import { tagCursorSdkError } from "./sdk.ts";

const user = {
  apiKeyName: "test-key",
  userEmail: "cursor@example.com",
  createdAt: "2026-01-01T00:00:00.000Z",
} satisfies SDKUser;

const model = {
  id: "claude-opus-4-8",
  displayName: "Opus 4.8",
  parameters: [],
} satisfies SDKModel;

const catalogError = () =>
  new CursorSdkCatalog.CursorSdkCatalogError({
    authenticationFailure: false,
    cause: new Error("catalog unavailable"),
  });

describe("CursorSdkCatalog", () => {
  it("treats only a 4xx answer as a rejection worth the full interval", () => {
    const sdkFailure = (status?: number) => {
      const error = tagCursorSdkError(new Error("cursor sdk"), "CursorSdkError");
      if (status !== undefined) Reflect.set(error, "status", status);
      return new CursorSdkCatalog.CursorSdkCatalogError({
        authenticationFailure: false,
        cause: error,
      });
    };
    expect(sdkFailure(429).rejectedByServer).toBe(true);
    expect(sdkFailure(503).rejectedByServer).toBe(false);
    expect(sdkFailure(undefined).rejectedByServer).toBe(false);
    expect(catalogError().rejectedByServer).toBe(false);
  });

  it.effect("does not cache failed or empty model discovery", () =>
    Effect.gen(function* () {
      let modelCalls = 0;
      const catalog = yield* CursorSdkCatalog.makeCursorSdkCatalog({
        readUser: () => Effect.succeed(user),
        readModels: () =>
          Effect.suspend(() => {
            modelCalls += 1;
            if (modelCalls === 1) return Effect.fail(catalogError());
            if (modelCalls === 2) return Effect.succeed([]);
            return Effect.succeed([model]);
          }),
      });

      expect(Exit.isFailure(yield* Effect.exit(catalog.read("test-key")))).toBe(true);
      expect((yield* catalog.read("test-key")).models).toEqual([]);
      expect((yield* catalog.read("test-key")).models).toEqual([model]);
      expect((yield* catalog.read("test-key")).models).toEqual([model]);
      expect(modelCalls).toBe(3);
    }),
  );
});
