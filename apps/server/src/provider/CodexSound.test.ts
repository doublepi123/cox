import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient } from "effect/http";
import * as TestClock from "effect/testing/TestClock";

import { codexSoundResult, saveCodexSound } from "./CodexSound.ts";

const link = {
  type: "resource_link",
  uri: "sediment://synthetic",
  name: "sound-2.5s-abcdef012345.wav",
  mimeType: "audio/wav",
  size: 100,
  _meta: { "openai/downloadUrl": "https://sdmntmock.oaiusercontent.com/mock?sig=private" },
};
const item = {
  type: "mcpToolCall",
  id: "mock",
  server: "codex_apps",
  tool: "sound.get_audio_result",
  arguments: {},
  status: "completed",
  result: { content: [link] },
} as const;

it("only recognizes completed Sound results from codex_apps", () => {
  for (const tool of ["sound.generate_audio", "sound.extend_audio", "sound.get_audio_result"]) {
    assert.equal(codexSoundResult({ ...item, tool }).clip?.name, link.name);
  }
  for (const other of [
    { ...item, server: "other" },
    { ...item, tool: "other" },
  ]) {
    assert.deepEqual(codexSoundResult(other), { item: other });
  }
  assert.isUndefined(codexSoundResult({ ...item, status: "inProgress" }).clip);
  assert.isUndefined(codexSoundResult({ ...item, status: "failed" }).clip);
});

it("rejects forged WAV metadata and ignores private continuation resources", () => {
  for (const invalid of [
    { size: 44 },
    { size: 116_000_001 },
    { name: "../mock.wav" },
    { uri: "file:///mock.wav" },
    { _meta: { "openai/downloadUrl": "https://sdmntmock.oaiusercontent.com.invalid/mock" } },
  ]) {
    const result = codexSoundResult({ ...item, result: { content: [{ ...link, ...invalid }] } });
    assert.isUndefined(result.clip);
    assert.equal(result.item.status, "failed");
    assert.isNull(result.item.result);
  }
  const continuation = { ...link, mimeType: "application/octet-stream", name: "private.dat" };
  assert.isUndefined(codexSoundResult({ ...item, result: { content: [continuation] } }).clip);
});

it("keeps only actionable text on Sound errors", () => {
  const text = { type: "text", text: "Unavailable" };
  for (const result of [
    { content: [link, { ...text, isError: true, _meta: link._meta }] },
    { content: [link, text], structuredContent: { isError: true } },
  ]) {
    const projected = codexSoundResult({ ...item, result });
    assert.equal(projected.item.status, "failed");
    assert.isUndefined(projected.clip);
    assert.deepEqual(projected.item.result, { content: [text] });
  }
});

it.effect("does not follow redirects or retain partial, oversized or invalid WAV files", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    const clip = codexSoundResult(item).clip!;
    const requests: string[] = [];
    for (const response of [
      new Response(null, { status: 302, headers: { location: "https://untrusted.invalid/" } }),
      new Response(null, { status: 403 }),
      new Response(new Uint8Array(99)),
      new Response(new Uint8Array(100)),
      new Response(new Uint8Array(101)),
    ]) {
      const saved = yield* saveCodexSound(clip, dir, "thread").pipe(
        Effect.scoped,
        Effect.provideService(FetchHttpClient.Fetch, (url, init) => {
          assert.equal(init?.redirect, "manual");
          assert.equal(init?.credentials, "omit");
          requests.push(String(url));
          return Promise.resolve(response);
        }),
      );
      assert.isUndefined(saved);
      assert.isEmpty(yield* fs.readDirectory(dir));
    }
    assert.deepEqual(requests, Array(5).fill(link._meta["openai/downloadUrl"]));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("cancels a stalled Sound response and removes the partial file at the deadline", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dir = yield* fs.makeTempDirectoryScoped();
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(20));
      },
      cancel() {
        cancelled = true;
      },
    });
    const save = yield* saveCodexSound(codexSoundResult(item).clip!, dir, "thread").pipe(
      Effect.scoped,
      Effect.provideService(FetchHttpClient.Fetch, () => Promise.resolve(new Response(body))),
      Effect.forkChild,
    );
    yield* TestClock.adjust("59 seconds");
    assert.lengthOf(yield* fs.readDirectory(dir), 1);
    yield* TestClock.adjust("1 second");
    assert.isUndefined(yield* Fiber.join(save));
    assert.isTrue(cancelled);
    assert.isEmpty(yield* fs.readDirectory(dir));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
