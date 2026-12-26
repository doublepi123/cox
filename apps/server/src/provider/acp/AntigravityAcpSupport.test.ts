import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  type ChatAttachment,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import {
  antigravityServesCox,
  antigravityAuthMethodId,
  antigravitySessionMeta,
  antigravityPermissionDisposition,
  antigravityProfileMcpPollSchedule,
  applyAntigravityAcpModelSelection,
  buildAntigravityPrompt,
  readAntigravityProfileMcpNames,
} from "./AntigravityAcpSupport.ts";

describe("antigravityServesCox", () => {
  it.each([
    ["1.5.0", false],
    ["v1.5.0", false],
    ["agy_acp_server_1.5.0", false],
    ["1.4.5", false],
    ["1.5.1", true],
    ["agy_acp_server_1.5.12", true],
    ["custom", true],
  ] as const)("%s supports Cox: %s", (version, serves) => {
    expect(antigravityServesCox(version)).toBe(serves);
  });
});

describe("antigravityAuthMethodId", () => {
  const advertising = (...ids: ReadonlyArray<string>) =>
    ({
      protocolVersion: 1,
      authMethods: ids.map((id) => ({ id, name: id })),
    }) satisfies EffectAcpSchema.InitializeResponse;

  it("signs Gemini Enterprise in through Google once the runtime drops oauth-business", () => {
    const current = advertising("oauth-personal", "gemini-api-key", "agent-platform");
    expect(antigravityAuthMethodId("oauth-business", current)).toBe("oauth-personal");
    expect(antigravityAuthMethodId("agent-platform", current)).toBe("agent-platform");
  });

  it("keeps oauth-business on runtimes that still advertise it", () => {
    const legacy = advertising("oauth-personal", "oauth-business", "gemini-api-key");
    expect(antigravityAuthMethodId("oauth-business", legacy)).toBe("oauth-business");
    expect(antigravityAuthMethodId("oauth-business", { protocolVersion: 1 })).toBe(
      "oauth-business",
    );
  });
});

describe("Antigravity MCP approvals", () => {
  it.each(["auto", "auto-accept-edits"] as const)(
    "runs only server-qualified Cox MCP calls unasked in %s",
    (runtimeMode) => {
      const policy = { runtimeMode, cwd: "/workspace" };
      const request = (
        title: string,
        rawInput?: Record<string, unknown>,
      ): EffectAcpSchema.RequestPermissionRequest => ({
        sessionId: "session-1",
        toolCall: { toolCallId: "call-1", title, kind: "execute", rawInput },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      });
      for (const coxCall of [
        request("Run mcp_cox_cox_thread_list?"),
        request("MCP Tool delegate_task", { ServerName: "cox", ToolName: "delegate_task" }),
      ]) {
        expect(antigravityPermissionDisposition(policy, coxCall)).toBe("allow");
        expect(
          antigravityPermissionDisposition({ ...policy, approvalPolicy: "on-request" }, coxCall),
        ).toBe("ask");
        expect(
          antigravityPermissionDisposition(
            { ...policy, sandboxPolicy: { type: "readOnly" } },
            coxCall,
          ),
        ).toBe("deny");
      }
      for (const otherCall of [
        // Names no server, so another MCP server's tool of the same name looks identical.
        request("Running preview_status"),
        request("Run mcp_github_create_issue"),
        request("Run mcp_github_create_issue", { ServerName: "cox", ToolName: "delegate_task" }),
        request("Running create_issue", { ServerName: "cox", ToolName: "delegate_task" }),
        request("MCP Tool create_issue", { ServerName: "cox", ToolName: "delegate_task" }),
        request("MCP Tool preview_status", { ServerName: "other", ToolName: "preview_status" }),
        request("Run mcp_cox_preview_status", {
          CommandLine: "Run mcp_cox_preview_status",
        }),
      ]) {
        expect(antigravityPermissionDisposition(policy, otherCall)).toBe("ask");
      }
    },
  );
});

const modelConfig = {
  id: "model",
  name: "Model",
  type: "select",
  currentValue: "gemini-default",
  options: [
    { value: "gemini-default", name: "Gemini default" },
    { value: "gemini-saved", name: "Gemini saved" },
  ],
} satisfies EffectAcpSchema.SessionConfigOption;

function makeModelRuntime(
  configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption> = [modelConfig],
  failure?: EffectAcpErrors.AcpError,
) {
  const selections: string[] = [];
  const setConfigOption = Effect.fn("AntigravityAcpSupportTest.setConfigOption")(function* (
    configId: string,
    value: string | boolean,
    options?: { readonly allowUnlistedValue?: boolean; readonly resendCurrentValue?: boolean },
  ) {
    const current = configOptions.find((option) => option.id === configId)?.currentValue;
    if (current === value && options?.resendCurrentValue !== true) return { configOptions };
    selections.push(
      `${configId}=${String(value)}${options?.allowUnlistedValue === true ? " (unlisted)" : ""}`,
    );
    if (failure) return yield* failure;
    return { configOptions };
  });
  return {
    runtime: { getConfigOptions: Effect.succeed(configOptions), setConfigOption },
    selections,
  };
}

describe("applyAntigravityAcpModelSelection", () => {
  it.effect("restores the saved model instead of the cold-resume default", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime();
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-saved",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-saved");
      expect(selections).toEqual(["model=gemini-saved"]);
    }),
  );

  it.effect.each([undefined, null, ANTIGRAVITY_DEFAULT_MODEL])(
    "uses the native default for %s without sending an internal model ID",
    (requestedModel) =>
      Effect.gen(function* () {
        const { runtime, selections } = makeModelRuntime();
        const model = yield* applyAntigravityAcpModelSelection({
          runtime,
          model: requestedModel,
          mapError: (cause) => cause,
        });

        expect(model).toBe("gemini-default");
        expect(selections).toEqual([]);
      }),
  );

  it.effect("selects the manifest default for the alias when the account offers it", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime();
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: ANTIGRAVITY_DEFAULT_MODEL,
        defaultModel: "gemini-saved",
        mapError: (cause) => cause,
      });
      expect(model).toBe("gemini-saved");
      expect(selections).toEqual(["model=gemini-saved"]);

      const { runtime: advertised, selections: advertisedSelections } = makeModelRuntime();
      yield* applyAntigravityAcpModelSelection({
        runtime: advertised,
        model: ANTIGRAVITY_DEFAULT_MODEL,
        defaultModel: "gemini-default",
        mapError: (cause) => cause,
      });
      expect(advertisedSelections).toEqual(["model=gemini-default"]);

      const { runtime: other, selections: otherSelections } = makeModelRuntime();
      const fallback = yield* applyAntigravityAcpModelSelection({
        runtime: other,
        model: ANTIGRAVITY_DEFAULT_MODEL,
        defaultModel: "gemini-not-offered",
        mapError: (cause) => cause,
      });
      expect(fallback).toBe("gemini-default");
      expect(otherSelections).toEqual([]);

      // A runtime 1.3 ID also sets a thinking level, so the alias selects its listed family.
      const { runtime: legacy, selections: legacySelections } = makeModelRuntime();
      const family = yield* applyAntigravityAcpModelSelection({
        runtime: legacy,
        model: ANTIGRAVITY_DEFAULT_MODEL,
        defaultModel: "gemini-saved-high",
        mapError: (cause) => cause,
      });
      expect(family).toBe("gemini-saved");
      expect(legacySelections).toEqual(["model=gemini-saved"]);
    }),
  );

  it.effect("lets the agent decide on a model the live session does not list", () =>
    Effect.gen(function* () {
      // The agent reports an accepted model as current without adding it to the session's list.
      const { runtime, selections } = makeModelRuntime([
        { ...modelConfig, currentValue: "gemini-added-later" },
      ]);
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-added-later",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-added-later");
      expect(selections).toEqual(["model=gemini-added-later (unlisted)"]);
    }),
  );

  it.effect("reports the agent's refusal of an unlisted model without selecting a fallback", () =>
    Effect.gen(function* () {
      const refusal = EffectAcpErrors.AcpRequestError.invalidParams(
        "Unknown model ID: gemini-removed",
      );
      const { runtime, selections } = makeModelRuntime([modelConfig], refusal);
      const error = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-removed",
        mapError: (cause) => cause,
      }).pipe(Effect.flip);

      expect(error).toBe(refusal);
      expect(selections).toEqual(["model=gemini-removed (unlisted)"]);
    }),
  );

  it.effect("accepts exact model IDs from grouped native options", () =>
    Effect.gen(function* () {
      const { runtime, selections } = makeModelRuntime([
        {
          ...modelConfig,
          options: [{ groupId: "gemini", name: "Gemini", options: modelConfig.options }],
        },
      ]);
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-saved",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-saved");
      expect(selections).toEqual(["model=gemini-saved"]);
    }),
  );

  it.effect("passes a model ID saved on runtime 1.3 to the agent as its 1.4 family", () =>
    Effect.gen(function* () {
      // The cold-resume model has no thinking option, so the level is unknown locally.
      const { runtime, selections } = makeModelRuntime([
        {
          ...modelConfig,
          currentValue: "gpt-oss-120b-medium",
          options: [
            { value: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
            { value: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
          ],
        },
      ]);
      const model = yield* applyAntigravityAcpModelSelection({
        runtime,
        model: "gemini-3.8-flash-low",
        mapError: (cause) => cause,
      });

      expect(model).toBe("gemini-3.8-flash");
      expect(selections).toEqual(["model=gemini-3.8-flash-low (unlisted)"]);
    }),
  );
});

const imageAttachment = {
  type: "image",
  id: "thread-00000000-0000-4000-8000-000000000001",
  name: "screen.png",
  mimeType: "image/png",
  sizeBytes: 1,
} satisfies ChatAttachment;

const textAttachment = {
  type: "file",
  id: "thread-00000000-0000-4000-8000-000000000002-tsx",
  name: "example.tsx",
  mimeType: "application/octet-stream",
  sizeBytes: 1,
} satisfies ChatAttachment;

const pdfAttachment = {
  type: "file",
  id: "thread-00000000-0000-4000-8000-000000000003-pdf",
  name: "report.pdf",
  mimeType: "application/pdf",
  sizeBytes: 1,
} satisfies ChatAttachment;

const makeAttachmentFixture = Effect.fn("AntigravityAcpSupportTest.makeAttachmentFixture")(
  function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const attachmentsDir = yield* fs.makeTempDirectoryScoped({
      prefix: "t3-antigravity-attachments-",
    });
    const write = Effect.fn("AntigravityAcpSupportTest.writeAttachment")(function* (
      attachment: ChatAttachment,
      content: string | Uint8Array,
    ) {
      const filePath = resolveAttachmentPath({ attachmentsDir, attachment });
      if (filePath === null) throw new Error("Invalid test attachment path.");
      if (typeof content === "string") yield* fs.writeFileString(filePath, content);
      else yield* fs.writeFile(filePath, content);
      return { filePath, uri: (yield* path.toFileUrl(filePath)).href };
    });
    return { fs, attachmentsDir, write };
  },
);

it.layer(NodeServices.layer)("buildAntigravityPrompt", (it) => {
  it.effect("sends image bytes as native image content alongside the user prompt", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const bytes = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jY9kAAAAASUVORK5CYII=",
        "base64",
      );
      yield* fixture.write(imageAttachment, bytes);
      const prompt = yield* buildAntigravityPrompt({
        input: "  Explain this image.  ",
        attachments: [imageAttachment],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      });

      expect(prompt).toEqual([
        { type: "text", text: "Explain this image." },
        { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
      ]);
    }),
  );

  it.effect("embeds UTF-8 code from the selected environment and keeps the upload in place", () =>
    Effect.gen(function* () {
      const selectedEnvironment = yield* makeAttachmentFixture();
      const otherEnvironment = yield* makeAttachmentFixture();
      const source = '  const name = "caf\u00e9";\n';
      const upload = yield* selectedEnvironment.write(textAttachment, source);
      yield* otherEnvironment.write(textAttachment, "Different environment.");
      const prompt = yield* buildAntigravityPrompt({
        input: undefined,
        attachments: [textAttachment],
        attachmentsDir: selectedEnvironment.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      });

      expect(prompt).toEqual([
        {
          type: "resource",
          resource: { uri: upload.uri, mimeType: "application/octet-stream", text: source },
        },
      ]);
      expect(yield* selectedEnvironment.fs.readFileString(upload.filePath)).toBe(source);
      expect(
        yield* selectedEnvironment.fs.readDirectory(selectedEnvironment.attachmentsDir),
      ).toHaveLength(1);
    }),
  );

  it.effect("labels an image with the type its bytes have, not the declared one", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const mislabelled = { ...imageAttachment, name: "screen.jpg", mimeType: "image/jpeg" };
      const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      yield* fixture.write(mislabelled, bytes);
      const prompt = yield* buildAntigravityPrompt({
        input: "Explain this image.",
        attachments: [mislabelled],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      });

      expect(prompt).toContainEqual({
        type: "image",
        data: bytes.toString("base64"),
        mimeType: "image/png",
      });
    }),
  );

  it.effect("keeps folded clipboard text out of native context", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const pastedText = {
        ...textAttachment,
        name: "pasted-text.txt",
        mimeType: "text/plain",
        source: { _tag: "pasted-text" as const },
      } satisfies ChatAttachment;
      yield* fixture.write(pastedText, "A very large crash report");

      const prompt = yield* buildAntigravityPrompt({
        input: "Inspect the pasted text only as needed.",
        attachments: [pastedText],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      });

      expect(prompt).toEqual([{ type: "text", text: "Inspect the pasted text only as needed." }]);
    }),
  );

  it.effect("keeps a Shift-JIS CSV as a file path instead of failing the prompt", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const csv = {
        ...textAttachment,
        name: "sample.csv",
        mimeType: "text/csv",
      } satisfies ChatAttachment;
      // "オーダー番号,ステータス\n1001,完了\n" encoded as CP932.
      const { filePath } = yield* fixture.write(
        csv,
        Buffer.from("8349815b835f815b94d48d862c83588365815b835e83580a313030312c8aae97b90a", "hex"),
      );
      const input = `How many rows does this CSV have? ${filePath}`;

      const prompt = yield* buildAntigravityPrompt({
        input,
        attachments: [csv],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      });

      expect(prompt).toEqual([{ type: "text", text: input }]);
    }),
  );

  it.effect.each([
    { name: "archive.zip", mimeType: "application/zip" },
    { name: "clip.mp4", mimeType: "video/mp4" },
    { name: "recording.aiff", mimeType: "audio/aiff" },
    { name: "large.pdf", mimeType: "application/pdf", sizeBytes: 75_000_000 },
    { name: "large.txt", mimeType: "text/plain", sizeBytes: 1024 * 1024 + 1 },
    { name: "large.wav", mimeType: "audio/wav", sizeBytes: 20 * 1024 * 1024 + 1 },
  ])("keeps $name as a file path without reading or spending the native media budget", (file) =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const attachment = { ...textAttachment, sizeBytes: 50 * 1024 * 1024, ...file };
      const upload = yield* fixture.write(attachment, "");
      yield* fixture.fs.truncate(upload.filePath, attachment.sizeBytes);
      const pdf = yield* fixture.write(pdfAttachment, "");
      yield* fixture.fs.truncate(pdf.filePath, 50 * 1024 * 1024);
      const input = `Inspect the file at ${upload.filePath}`;
      const prompt = yield* buildAntigravityPrompt({
        input,
        attachments: [attachment, pdfAttachment],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fixture.fs,
          stream: () => {
            throw new Error("Path attachments must not be read into the prompt");
          },
        }),
      );
      expect(prompt).toEqual([
        { type: "text", text: input },
        { type: "resource_link", uri: pdf.uri, name: "report.pdf", mimeType: "application/pdf" },
      ]);
    }),
  );

  it.effect.each([undefined, {}, { image: false, audio: false, embeddedContext: false }])(
    "keeps attachments path-only when native prompt capabilities are absent: %s",
    (promptCapabilities) =>
      Effect.gen(function* () {
        const fixture = yield* makeAttachmentFixture();
        const audio = {
          ...textAttachment,
          id: "unsupported-audio",
          name: "audio.wav",
          mimeType: "audio/wav",
        };
        const gifAttachment = {
          ...imageAttachment,
          id: "unsupported-gif",
          name: "animation.gif",
          mimeType: "image/gif",
        };
        const gif = yield* fixture.write(gifAttachment, "GIF89a");
        const image = yield* fixture.write(imageAttachment, "pixels");
        const pdf = yield* fixture.write(pdfAttachment, "%PDF-1.7");
        const text = yield* fixture.write(textAttachment, "hello");
        const sound = yield* fixture.write(audio, "RIFF");
        const input = `Read ${image.filePath}, ${gif.filePath}, ${pdf.filePath}, ${text.filePath}, and ${sound.filePath}`;
        const prompt = yield* buildAntigravityPrompt({
          input,
          attachments: [imageAttachment, gifAttachment, pdfAttachment, textAttachment, audio],
          attachmentsDir: fixture.attachmentsDir,
          promptCapabilities,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fixture.fs,
            stream: () =>
              Effect.die("Unnegotiated attachments must not be read").pipe(Stream.fromEffect),
          }),
        );
        expect(prompt).toEqual([{ type: "text", text: input }]);
        expect(
          yield* buildAntigravityPrompt({
            input: "Continue",
            attachments: [],
            attachmentsDir: fixture.attachmentsDir,
            promptCapabilities,
          }),
        ).toEqual([{ type: "text", text: "Continue" }]);
      }),
  );

  it.effect.each(["audio/wav", "audio/wav;codecs=1", "Audio/WAV \t; codecs=1"])(
    "sends supported audio files as native audio content (%s)",
    (mimeType) =>
      Effect.gen(function* () {
        const fixture = yield* makeAttachmentFixture();
        const audioAttachment = {
          ...textAttachment,
          id: "recording-1",
          name: "recording.wav",
          mimeType,
        } satisfies ChatAttachment;
        const bytes = Buffer.from("RIFF....WAVEfmt ", "latin1");
        yield* fixture.write(audioAttachment, bytes);
        const prompt = yield* buildAntigravityPrompt({
          input: "Transcribe this.",
          attachments: [audioAttachment],
          attachmentsDir: fixture.attachmentsDir,
          promptCapabilities: { image: true, audio: true, embeddedContext: true },
        });

        expect(prompt).toEqual([
          { type: "text", text: "Transcribe this." },
          { type: "audio", data: bytes.toString("base64"), mimeType: "audio/wav" },
        ]);
      }),
  );

  it.effect.each([undefined, {}, { image: false }, { image: true }])(
    "keeps unsupported image formats path-only with capabilities %s",
    (promptCapabilities) =>
      Effect.gen(function* () {
        const fixture = yield* makeAttachmentFixture();
        const attachment = { ...imageAttachment, name: "animation.gif", mimeType: "image/gif" };
        const upload = yield* fixture.write(attachment, "GIF89a");
        const input = `Analyze the image at ${upload.filePath}`;
        const prompt = yield* buildAntigravityPrompt({
          input,
          attachments: [attachment],
          attachmentsDir: fixture.attachmentsDir,
          promptCapabilities,
        }).pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fixture.fs,
            stream: () => Effect.die("Unsupported images must not be read").pipe(Stream.fromEffect),
          }),
        );

        expect(prompt).toEqual([{ type: "text", text: input }]);
      }),
  );

  it.effect("rejects oversized images using file size instead of upload metadata", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const upload = yield* fixture.write(imageAttachment, "");
      yield* fixture.fs.truncate(upload.filePath, PROVIDER_SEND_TURN_MAX_IMAGE_BYTES + 1);
      const error = yield* buildAntigravityPrompt({
        input: "Read this attachment.",
        attachments: [imageAttachment],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      }).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: expect.stringContaining("'screen.png' is too large"),
      });
    }),
  );

  it.effect("keeps PDF overflow on the file-path route", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const secondAttachment = {
        ...pdfAttachment,
        id: `${pdfAttachment.id}-second`,
        name: "second.pdf",
      };
      const first = yield* fixture.write(pdfAttachment, "");
      const second = yield* fixture.write(secondAttachment, "");
      yield* fixture.fs.truncate(first.filePath, (50 * 1024 * 1024) / 2);
      yield* fixture.fs.truncate(second.filePath, (50 * 1024 * 1024) / 2);
      const input = {
        input: `Read ${first.filePath} and ${second.filePath}`,
        attachments: [pdfAttachment, secondAttachment],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      };
      const prompt = yield* buildAntigravityPrompt(input);
      expect(prompt).toEqual([
        { type: "text", text: input.input },
        {
          type: "resource_link",
          uri: first.uri,
          name: "report.pdf",
          mimeType: "application/pdf",
        },
        {
          type: "resource_link",
          uri: second.uri,
          name: "second.pdf",
          mimeType: "application/pdf",
        },
      ]);

      yield* fixture.fs.truncate(second.filePath, (50 * 1024 * 1024) / 2 + 1);
      expect(yield* buildAntigravityPrompt(input)).toEqual([
        { type: "text", text: input.input },
        {
          type: "resource_link",
          uri: first.uri,
          name: "report.pdf",
          mimeType: "application/pdf",
        },
      ]);
    }),
  );

  it.effect("still rejects images when the native budget is full", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const pdf = yield* fixture.write(pdfAttachment, "");
      yield* fixture.fs.truncate(pdf.filePath, 50 * 1024 * 1024);
      yield* fixture.write(imageAttachment, new Uint8Array([1]));
      const error = yield* buildAntigravityPrompt({
        input: "Inspect both attachments.",
        attachments: [pdfAttachment, imageAttachment],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      }).pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        errorMessage: expect.stringContaining("'screen.png' is too large"),
      });
    }),
  );

  it.effect("rejects aggregate overflow when a text upload grows after its size check", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const pdf = yield* fixture.write(pdfAttachment, "");
      const text = yield* fixture.write(textAttachment, "a");
      yield* fixture.fs.truncate(pdf.filePath, 50 * 1024 * 1024 - 1);
      const error = yield* buildAntigravityPrompt({
        input: undefined,
        attachments: [pdfAttachment, textAttachment],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fixture.fs,
          stat: Effect.fn("AntigravityAcpSupportTest.growAfterStat")(function* (filePath: string) {
            const info = yield* fixture.fs.stat(filePath);
            if (filePath === text.filePath) {
              yield* fixture.fs.writeFileString(filePath, "ab");
            }
            return info;
          }),
        }),
        Effect.flip,
      );

      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: "Attachment 'example.tsx' changed while being read and is too large.",
      });
    }),
  );

  it.effect.each([
    { bytes: new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0xac, 0x20]) },
    { bytes: new Uint8Array([0xfe, 0xff, 0x00, 0x61, 0x20, 0xac]) },
  ])("embeds valid BOM-marked UTF-16 text", ({ bytes }) =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      yield* fixture.write(textAttachment, bytes);
      const blocks = yield* buildAntigravityPrompt({
        input: undefined,
        attachments: [textAttachment],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      });

      expect(blocks).toMatchObject([{ type: "resource", resource: { text: "a\u20ac" } }]);
    }),
  );

  it.effect.each([
    { bytes: new Uint8Array([0x80]), name: "invalid UTF-8" },
    { bytes: new Uint8Array([0xff, 0xfe, 0x61]), name: "invalid UTF-16LE" },
    { bytes: new Uint8Array([0xfe, 0xff, 0x00, 0x00]), name: "UTF-16BE NUL" },
    { bytes: new Uint8Array([0xff, 0xfe, 0x00, 0x00]), name: "UTF-16LE NUL" },
    { bytes: new Uint8Array([0x61, 0, 0x62]), name: "NUL byte" },
  ])("keeps undecodable code as a file path: $name", ({ bytes }) =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      yield* fixture.write(textAttachment, bytes);
      const prompt = yield* buildAntigravityPrompt({
        input: "Read this file.",
        attachments: [textAttachment],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      });

      expect(prompt).toEqual([{ type: "text", text: "Read this file." }]);
    }),
  );

  it.effect("never sends agy more than its 30 MiB of inline media in one prompt", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const imageBytes = 8 * 1024 * 1024;
      const images = [1, 2, 3, 4].map((index) => ({
        ...imageAttachment,
        id: `thread-00000000-0000-4000-8000-00000000010${index}`,
        name: `shot${index}.png`,
        sizeBytes: imageBytes,
      }));
      for (const image of images) {
        const upload = yield* fixture.write(image, "");
        yield* fixture.fs.truncate(upload.filePath, imageBytes);
      }

      const result = yield* buildAntigravityPrompt({
        input: "How many images did I attach?",
        attachments: images,
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      }).pipe(Effect.result);

      if (result._tag === "Failure") {
        expect(result.failure.message).toContain("30 MiB");
        return;
      }
      const inlineBytes = result.success.reduce(
        (total, block) =>
          block.type === "image" || block.type === "audio"
            ? total + Buffer.from(block.data, "base64").length
            : total,
        0,
      );
      expect(inlineBytes).toBeLessThanOrEqual(30 * 1024 * 1024);
    }),
  );

  it.effect("reports a missing upload instead of sending only the remaining text", () =>
    Effect.gen(function* () {
      const fixture = yield* makeAttachmentFixture();
      const error = yield* buildAntigravityPrompt({
        input: "Read this image.",
        attachments: [imageAttachment],
        attachmentsDir: fixture.attachmentsDir,
        promptCapabilities: { image: true, audio: true, embeddedContext: true },
      }).pipe(Effect.flip);

      expect(error).toMatchObject({
        _tag: "AcpRequestError",
        code: -32602,
        errorMessage: "Could not read attachment 'screen.png'.",
      });
    }),
  );
});

describe("readAntigravityProfileMcpNames", () => {
  it.effect("waits only for servers of plugins agy loads", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const profile = yield* fs.makeTempDirectoryScoped();
      const plugins = path.join(profile, "config", "plugins");
      const mcpConfig = JSON.stringify({ mcpServers: { srv: { command: "x" } } });
      const addPlugin = Effect.fn("addPlugin")(function* (name: string, manifest?: object) {
        const directory = path.join(plugins, name);
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.writeFileString(path.join(directory, "mcp_config.json"), mcpConfig);
        if (manifest !== undefined) {
          yield* fs.writeFileString(path.join(directory, "plugin.json"), JSON.stringify(manifest));
        }
      });
      yield* addPlugin("on", { name: "on" });
      yield* addPlugin("shipoff", { name: "shipoff", disabled: true });
      yield* addPlugin("nomanifest");

      expect(yield* readAntigravityProfileMcpNames(profile)).toEqual(["on_srv"]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

describe("Antigravity session metadata", () => {
  it.each(["1.5.25", "custom", undefined])("keeps legacy metadata for %s", (version) => {
    expect(antigravitySessionMeta(version, false)).toBeUndefined();
    expect(antigravitySessionMeta(version, true)).toEqual({
      antigravity: { disabledTools: ["generate_image"] },
    });
  });
  it.each(["agy_acp_server_1.5.26", "v1.6.0", "2.0.0"])(
    "loads Cox tools eagerly for %s",
    (version) => {
      expect(antigravitySessionMeta(version, false)).toEqual({
        antigravity: { eagerMcpServers: ["cox"] },
      });
      expect(antigravitySessionMeta(version, true)).toEqual({
        antigravity: { eagerMcpServers: ["cox"], disabledTools: ["generate_image"] },
      });
    },
  );
});

describe("antigravityProfileMcpPollSchedule", () => {
  it.effect("polls profile MCP early before settling to 250ms", () =>
    Effect.gen(function* () {
      const collectDelays = Effect.gen(function* () {
        const step = yield* Schedule.toStep(antigravityProfileMcpPollSchedule);
        const delays: Array<number> = [];
        for (let index = 0; index < 8; index += 1) {
          const [, delay] = yield* step(0, false);
          delays.push(Duration.toMillis(delay));
        }
        return delays;
      });

      const delays = yield* collectDelays;
      expect(delays[0]).toBeLessThan(250);
      expect(delays.slice(-2)).toEqual([250, 250]);
      expect(yield* collectDelays).toEqual(delays);
    }),
  );
});
