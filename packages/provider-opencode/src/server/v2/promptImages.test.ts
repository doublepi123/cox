import { assert, it } from "@effect/vitest";
import { InvalidRequestError } from "@opencode/protocol/errors";
import * as Effect from "effect/Effect";

import * as PromptImages from "./promptImages.ts";

const refused = (name: string) =>
  new InvalidRequestError({ message: `Image could not be decoded: ${name}` });

it.effect("retries without only the refused image and keeps good duplicates", () => {
  const attempts: Array<ReadonlyArray<string>> = [];
  const images = [
    { path: "/tmp/a.png", name: "chart.webp" },
    { path: "/tmp/b.png", name: "chart.webp" },
  ];
  return PromptImages.promptWithoutDamagedImages(images, ({ images, leftOut }) => {
    attempts.push(images.map((image) => image.name));
    if (attempts.length === 1) return Effect.fail(refused("chart.webp"));
    if (attempts.length === 2) {
      assert.deepEqual(leftOut, []);
      return Effect.fail(refused("/tmp/a.png"));
    }
    return Effect.void;
  }).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        assert.deepEqual(attempts, [
          ["chart.webp", "chart.webp"],
          ["/tmp/a.png", "/tmp/b.png"],
          ["/tmp/b.png"],
        ]);
      }),
    ),
  );
});

it.effect("records left-out images after refusal", () => {
  const images = [{ path: "/tmp/a.png", name: "a.png" }];
  const seen: Array<ReadonlyArray<string>> = [];
  return PromptImages.promptWithoutDamagedImages(images, ({ images, leftOut }) => {
    seen.push(leftOut.map((image) => image.name));
    return images.length === 0 ? Effect.void : Effect.fail(refused("a.png"));
  }).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        assert.deepEqual(seen, [[], ["a.png"]]);
      }),
    ),
  );
});

it.effect("rethrows an invalid request that names no attached image", () => {
  const images = [{ path: "/tmp/a.png", name: "a.png" }];
  return PromptImages.promptWithoutDamagedImages(images, () =>
    Effect.fail(new InvalidRequestError({ message: "bad request" })),
  ).pipe(
    Effect.flip,
    Effect.tap((error) => Effect.sync(() => assert.equal(error.message, "bad request"))),
  );
});
