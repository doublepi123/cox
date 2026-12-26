import type { ChatFileAttachment } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient } from "effect/http";
import type * as CodexSchema from "effect-codex-app-server/schema";

import { createAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import { isCodexAudio } from "./CodexAudio.ts";

type McpItem = Extract<
  CodexSchema.V2ItemCompletedNotification__ThreadItem,
  { type: "mcpToolCall" }
>;

export function isCodexSoundTool(item: Pick<McpItem, "server" | "tool">) {
  return (
    item.server === "codex_apps" &&
    (item.tool === "sound.generate_audio" ||
      item.tool === "sound.extend_audio" ||
      item.tool === "sound.get_audio_result")
  );
}

const SoundReference = Schema.Struct({
  type: Schema.Literal("resource_link"),
  uri: Schema.String.check(Schema.isPattern(/^sediment:\/\/[^\s]+$/)),
  mimeType: Schema.Literal("audio/wav"),
  name: Schema.String.check(
    Schema.isPattern(/^(?:music|sound)-\d{1,3}(?:\.\d{1,2})?s-[a-f0-9]{12}\.wav$/),
  ),
  size: Schema.Int.check(Schema.isGreaterThan(44), Schema.isLessThanOrEqualTo(116_000_000)),
  _meta: Schema.Struct({
    "openai/downloadUrl": Schema.String.check(
      Schema.isMaxLength(16_384),
      Schema.isPattern(/^https:\/\/sdmnt[a-z0-9]+\.oaiusercontent\.com\/[^\s\\#]+$/),
    ),
  }),
});
const isSoundReference = Schema.is(SoundReference);
export type CodexSoundClip = typeof SoundReference.Type;

export function codexSoundFailure(item: McpItem, interrupted = false): McpItem {
  return {
    ...item,
    status: "failed",
    result: null,
    error: {
      message: interrupted
        ? "The turn ended before Cox could deliver the audio."
        : "Cox could not save the generated audio.",
    },
  };
}

export function codexSoundResult(item: McpItem): { item: McpItem; clip?: CodexSoundClip } {
  if (!isCodexSoundTool(item) || !item.result) return { item };
  const { content, structuredContent } = item.result;
  const text = content.flatMap((block) =>
    Predicate.isObject(block) && block.type === "text" && typeof block.text === "string"
      ? [{ type: "text", text: block.text }]
      : [],
  );
  const sanitized = { ...item, result: text.length ? { content: text } : null };
  if (item.status !== "completed") return { item: sanitized };
  if (
    item.error != null ||
    (Predicate.isObject(structuredContent) && structuredContent.isError === true) ||
    content.some((block) => Predicate.isObject(block) && block.isError === true)
  ) {
    return { item: { ...sanitized, status: "failed" } };
  }
  const reference = content.find(isSoundReference);
  if (reference) return { item: sanitized, clip: reference };
  if (
    content.some(
      (block) =>
        Predicate.isObject(block) &&
        block.type === "resource_link" &&
        block.mimeType === "audio/wav",
    )
  ) {
    return {
      item: {
        ...sanitized,
        status: "failed",
        error: { message: "Cox could not verify the audio reference." },
      },
    };
  }
  return { item: sanitized };
}

export const saveCodexSound = Effect.fn("CodexSound.save")(
  function* (clip: CodexSoundClip, attachmentsDir: string, threadId: string) {
    if (!isSoundReference(clip)) return;
    const id = createAttachmentId(threadId, ".wav");
    if (!id) return;
    const attachment: ChatFileAttachment = {
      type: "file",
      id,
      name: clip.name,
      mimeType: clip.mimeType,
      sizeBytes: clip.size,
    };
    const path = resolveAttachmentPath({ attachmentsDir, attachment });
    if (!path) return;
    const fs = yield* FileSystem.FileSystem;
    const response = yield* HttpClient.get(clip._meta["openai/downloadUrl"]);
    if (response.status !== 200) return;
    let owned = false;
    yield* Effect.addFinalizer(() =>
      owned ? fs.remove(path, { force: true }).pipe(Effect.ignore) : Effect.void,
    );
    const valid = yield* Effect.scoped(
      Effect.gen(function* () {
        const file = yield* fs.open(path, { flag: "wx+", mode: 0o600 }).pipe(
          Effect.tap(() => Effect.sync(() => (owned = true))),
          Effect.uninterruptible,
        );
        let bytes = 0;
        yield* response.stream.pipe(
          Stream.takeWhile((chunk) => (bytes += chunk.byteLength) <= clip.size),
          Stream.runForEach((chunk) => file.writeAll(chunk)),
        );
        if (bytes !== clip.size) return false;
        yield* file.seek(0n, "start");
        return yield* isCodexAudio(file, ".wav", bytes);
      }),
    );
    if (!valid) return;
    return { path, attachment, retain: () => (owned = false) };
  },
  Effect.timeout("60 seconds"),
  Effect.provide(FetchHttpClient.layer),
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual", credentials: "omit" }),
  Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
  Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  Effect.orElseSucceed(() => undefined),
);
