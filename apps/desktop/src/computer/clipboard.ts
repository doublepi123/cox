import type { DesktopNativeCommand } from "@t3tools/contracts";
import type { NativeContext } from "./native.ts";

type Failure = { code: string; message: string; recovery?: string };
export type ClipboardImage = { isEmpty(): boolean; toPNG(): Buffer };
export type ClipboardInput = {
  text?: string | undefined;
  html?: string | undefined;
  image?: ClipboardImage | undefined;
  rtf?: string | undefined;
  bookmark?: string | undefined;
};
export type ClipboardApi = {
  availableFormats(): string[];
  read?(): ClipboardInput;
  readText?(): string;
  readHTML?(): string;
  readImage?(): ClipboardImage;
  write?(data: ClipboardInput): void;
  writeText?(text: string): void;
  writeHTML?(html: string): void;
  writeImage?(image: ClipboardImage): void;
  clear?(): void;
};
export type ClipboardDependency = {
  clipboard: ClipboardApi;
  createImage?(pngBase64: string): ClipboardImage;
};
export type ClipboardSnapshot = {
  formats: string[];
  text: string;
  html: string;
  image: ClipboardImage | null;
  imagePng: string;
};

const supportedFormats: Record<string, true> = {
  "text/plain": true,
  "text/html": true,
  "image/png": true,
  "public.utf8-plain-text": true,
  "public.html": true,
  "public.png": true,
  nsstringpboardtype: true,
  "html pasteboard type": true,
  "png pasteboard type": true,
};
const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function fail(code: string, message: string, recovery?: string): never {
  throw recovery === undefined ? { code, message } : { code, message, recovery };
}

function isFailure(value: unknown): value is Failure {
  const candidate = record(value);
  return (
    candidate !== undefined &&
    typeof candidate.code === "string" &&
    typeof candidate.message === "string" &&
    (candidate.recovery === undefined || typeof candidate.recovery === "string")
  );
}

function normalizeError(error: unknown): Failure {
  if (isFailure(error)) return error;
  return {
    code: "unavailable",
    message: error instanceof Error ? error.message : "The clipboard operation failed.",
    recovery: "Try the clipboard action again.",
  };
}

function normalizeFormat(value: string): string {
  return value.split(";")[0]!.trim().toLowerCase();
}

function requireSupportedFormats(formats: readonly string[]): string[] {
  const normalized = formats.map(normalizeFormat);
  const unsupported = normalized.filter((format) => supportedFormats[format] !== true);
  if (unsupported.length > 0)
    fail(
      "invalid",
      "The clipboard holds a format Cox cannot safely preserve.",
      "Copy plain text, rich text, or a PNG image, then try again.",
    );
  return normalized;
}

async function loadElectron(): Promise<ClipboardDependency> {
  let loaded: unknown;
  try {
    loaded = await import("electron");
  } catch {
    fail(
      "unavailable",
      "The system clipboard is unavailable in this environment.",
      "Run Cox desktop and try again.",
    );
  }
  const module = record(loaded);
  const raw = record(module?.clipboard) ?? record(record(module?.default)?.clipboard);
  if (
    !raw ||
    typeof raw.availableFormats !== "function" ||
    (typeof raw.write !== "function" &&
      typeof raw.writeText !== "function" &&
      typeof raw.writeHTML !== "function" &&
      typeof raw.writeImage !== "function")
  )
    fail("unavailable", "The system clipboard is unavailable.", "Run Cox desktop and try again.");
  const nativeImage = record(module?.nativeImage) ?? record(record(module?.default)?.nativeImage);
  const createFromBuffer = nativeImage?.createFromBuffer;
  return {
    clipboard: raw as unknown as ClipboardApi,
    ...(typeof createFromBuffer === "function"
      ? {
          createImage: (pngBase64: string) => {
            const created = createFromBuffer.call(nativeImage, Buffer.from(pngBase64, "base64"));
            const candidate = record(created);
            if (
              !candidate ||
              typeof candidate.isEmpty !== "function" ||
              typeof candidate.toPNG !== "function"
            )
              fail("invalid", "The image could not be decoded for the clipboard.");
            return candidate as unknown as ClipboardImage;
          },
        }
      : {}),
  };
}

function readRaw(api: ClipboardApi): ClipboardInput {
  try {
    if (typeof api.read === "function") {
      const value = api.read();
      if (!value || typeof value !== "object")
        fail("unavailable", "The clipboard contents could not be read.");
      return value;
    }
    const result: ClipboardInput = {};
    if (typeof api.readText === "function") result.text = api.readText();
    if (typeof api.readHTML === "function") result.html = api.readHTML();
    if (typeof api.readImage === "function") result.image = api.readImage();
    return result;
  } catch (error) {
    if (isFailure(error)) throw error;
    fail(
      "unavailable",
      "The clipboard contents could not be read.",
      "Allow clipboard access in the system settings and try again.",
    );
  }
}

function snapshot(api: ClipboardApi): ClipboardSnapshot {
  let rawFormats: string[];
  try {
    rawFormats = api.availableFormats();
  } catch {
    fail(
      "unavailable",
      "The clipboard formats could not be read.",
      "Allow clipboard access in the system settings and try again.",
    );
  }
  if (!Array.isArray(rawFormats)) fail("unavailable", "The clipboard formats could not be read.");
  const formats = requireSupportedFormats(rawFormats);
  const contents = readRaw(api);
  if (
    (typeof contents.rtf === "string" && contents.rtf.length > 0) ||
    contents.bookmark !== undefined
  )
    fail(
      "invalid",
      "The clipboard holds a format Cox cannot safely preserve.",
      "Copy plain text, rich text, or a PNG image, then try again.",
    );
  const text = typeof contents.text === "string" ? contents.text : "";
  const html = typeof contents.html === "string" ? contents.html : "";
  let image: ClipboardImage | null = null;
  let imagePng = "";
  const candidate = contents.image;
  if (
    candidate &&
    typeof candidate === "object" &&
    typeof candidate.isEmpty === "function" &&
    typeof candidate.toPNG === "function"
  ) {
    try {
      if (!candidate.isEmpty()) {
        const png = candidate.toPNG();
        if (Buffer.isBuffer(png) && png.length > 0) {
          image = candidate;
          imagePng = png.toString("base64");
        }
      }
    } catch {
      fail(
        "invalid",
        "The clipboard image could not be read safely.",
        "Copy a PNG image or plain text, then try again.",
      );
    }
  }
  if (
    formats.some(
      (format) =>
        format === "image/png" || format === "public.png" || format === "png pasteboard type",
    ) &&
    !image
  )
    fail(
      "invalid",
      "The clipboard image could not be read safely.",
      "Copy a PNG image or plain text, then try again.",
    );
  return { formats: [...new Set(formats)].sort(), text, html, image, imagePng };
}

function signature(value: ClipboardSnapshot): string {
  return JSON.stringify([value.formats, value.text, value.html, value.imagePng]);
}

function buildImage(
  electron: ClipboardDependency,
  pngBase64: string | undefined,
): ClipboardImage | undefined {
  if (pngBase64 === undefined) return undefined;
  if (pngBase64.length === 0)
    fail("invalid", "The clipboard image is empty.", "Provide a valid PNG artifact.");
  const buffer = Buffer.from(pngBase64, "base64");
  if (
    buffer.length < pngSignature.length ||
    !buffer.subarray(0, pngSignature.length).equals(pngSignature)
  )
    fail("invalid", "The clipboard image is not a PNG.", "Provide a valid PNG artifact.");
  if (!electron.createImage)
    fail(
      "unavailable",
      "Clipboard images are unavailable in this environment.",
      "Run Cox desktop and try again.",
    );
  let image: ClipboardImage;
  try {
    image = electron.createImage(pngBase64);
  } catch (error) {
    if (isFailure(error)) throw error;
    fail("invalid", "The clipboard image could not be decoded.", "Provide a valid PNG artifact.");
  }
  if (typeof image.isEmpty !== "function" || image.isEmpty())
    fail("invalid", "The clipboard image could not be decoded.", "Provide a valid PNG artifact.");
  return image;
}

function writeRaw(api: ClipboardApi, input: ClipboardInput): void {
  const hasImage = input.image !== undefined;
  const hasText = input.text !== undefined;
  const hasHtml = input.html !== undefined;
  try {
    if (hasImage && !hasText && !hasHtml && typeof api.writeImage === "function") {
      api.writeImage(input.image!);
      return;
    }
    if (!hasImage && !hasHtml && typeof api.writeText === "function") {
      api.writeText(input.text ?? "");
      return;
    }
    if (typeof api.write === "function") {
      api.write(input);
      return;
    }
    if (hasImage) fail("unavailable", "The clipboard cannot store a combined image.");
    if (hasHtml) {
      if (typeof api.writeHTML !== "function")
        fail("unavailable", "The clipboard cannot store rich text.");
      if (typeof api.writeText === "function" && hasText) api.writeText(input.text ?? "");
      api.writeHTML(input.html ?? "");
      return;
    }
    if (typeof api.writeText === "function") {
      api.writeText(input.text ?? "");
      return;
    }
    fail("unavailable", "The clipboard cannot be written.");
  } catch (error) {
    if (isFailure(error)) throw error;
    fail(
      "input-failed",
      "The clipboard could not be written.",
      "Allow clipboard access in the system settings and try again.",
    );
  }
}

function restoreSnapshot(api: ClipboardApi, previous: ClipboardSnapshot): void {
  if (
    previous.formats.length === 0 &&
    previous.text === "" &&
    previous.html === "" &&
    !previous.image
  ) {
    try {
      if (typeof api.clear === "function") api.clear();
      else writeRaw(api, { text: "" });
      return;
    } catch (error) {
      if (isFailure(error)) throw error;
      fail("input-failed", "The previous clipboard contents could not be restored.");
    }
  }
  writeRaw(api, {
    ...(previous.text !== "" ||
    previous.formats.includes("text/plain") ||
    previous.formats.includes("public.utf8-plain-text") ||
    previous.formats.includes("nsstringpboardtype")
      ? { text: previous.text }
      : {}),
    ...(previous.formats.includes("text/html") ||
    previous.formats.includes("public.html") ||
    previous.formats.includes("html pasteboard type")
      ? { html: previous.html }
      : {}),
    ...(previous.image ? { image: previous.image } : {}),
  });
}

function restoreIfUntouched(
  api: ClipboardApi,
  previous: ClipboardSnapshot,
  expected: string,
): void {
  let current: ClipboardSnapshot;
  try {
    current = snapshot(api);
  } catch {
    return;
  }
  if (signature(current) !== expected) return;
  try {
    restoreSnapshot(api, previous);
  } catch (error) {
    if (isFailure(error)) throw error;
    fail("input-failed", "The previous clipboard contents could not be restored.");
  }
}

export type ClipboardAdapter = {
  contentFromCommand(
    command: Extract<DesktopNativeCommand, { op: "clipboard_write" | "paste" }>,
    ctx: NativeContext,
  ): ClipboardInput;
  snapshot(): ClipboardSnapshot;
  write(input: ClipboardInput): void;
  restoreIfUntouched(previous: ClipboardSnapshot, expected: string): void;
};

export function createClipboardAdapter(electron: ClipboardDependency): ClipboardAdapter {
  return {
    contentFromCommand: (command, ctx) => contentFromCommand(electron, command, ctx),
    snapshot: () => snapshot(electron.clipboard),
    write: (input) => writeRaw(electron.clipboard, input),
    restoreIfUntouched: (previous, expected) =>
      restoreIfUntouched(electron.clipboard, previous, expected),
  };
}

async function approved(ctx: NativeContext, detail: string): Promise<void> {
  ctx.guard();
  const accepted = await ctx.confirm(detail);
  if (!accepted)
    fail(
      "declined",
      "The clipboard action was not approved.",
      "Ask the user to approve the clipboard action before trying again.",
    );
  ctx.guard();
  await ctx.verify();
  ctx.guard();
}

function contentFromCommand(
  electron: ClipboardDependency,
  command: Extract<DesktopNativeCommand, { op: "clipboard_write" | "paste" }>,
  ctx: NativeContext,
): ClipboardInput {
  const image = buildImage(electron, ctx.pngBase64);
  if (command.text === undefined && command.html === undefined && image === undefined)
    fail(
      "invalid",
      "No clipboard content was provided.",
      "Provide text, HTML, or a PNG image artifact.",
    );
  return {
    ...(command.text !== undefined ? { text: command.text } : {}),
    ...(command.html !== undefined ? { html: command.html } : {}),
    ...(image !== undefined ? { image } : {}),
  };
}

function focusedWindow(windows: unknown[], windowId: string): boolean {
  return windows.some((candidate) => {
    const entry = record(candidate);
    return entry?.id === windowId && entry.focused === true;
  });
}

async function paste(
  command: Extract<DesktopNativeCommand, { op: "paste" }>,
  ctx: NativeContext,
  adapter: ClipboardAdapter,
): Promise<unknown> {
  const content = adapter.contentFromCommand(command, ctx);
  await approved(ctx, `Allow pasting into window ${command.windowId}?`);
  const previous = adapter.snapshot();
  await ctx.requireForeground();
  ctx.guard();
  const windows = await ctx.windows();
  if (!Array.isArray(windows) || !focusedWindow(windows, command.windowId))
    fail(
      "control-required",
      "The target window is no longer in the foreground.",
      "Bring the target window forward and approve foreground control before pasting.",
    );
  ctx.guard();
  await ctx.verify();
  ctx.guard();
  const keys = [ctx.platform === "darwin" ? "cmd" : "ctrl", "v"];
  let expected: string | undefined;
  let failure: unknown;
  try {
    adapter.write(content);
    expected = signature(adapter.snapshot());
    ctx.guard();
    await ctx.rpc("keyChord", {
      target: command.windowId,
      keys,
      opts: { deliveryMode: "foreground" },
    });
    ctx.guard();
    await ctx.verify();
  } catch (error) {
    failure = error;
  }
  if (expected !== undefined) {
    try {
      adapter.restoreIfUntouched(previous, expected);
    } catch (error) {
      if (failure === undefined) failure = error;
    }
  }
  if (failure !== undefined) throw failure;
  return { windowId: command.windowId, keys };
}

export async function executeClipboard(
  command: DesktopNativeCommand,
  ctx: NativeContext,
  dependency?: ClipboardDependency,
): Promise<unknown> {
  try {
    if (command.op === "clipboard_read") {
      const adapter = createClipboardAdapter(dependency ?? (await loadElectron()));
      await approved(ctx, "Allow reading the system clipboard?");
      const current = adapter.snapshot();
      if (current.image)
        return {
          ...(current.text !== "" ? { text: current.text } : {}),
          ...(current.html !== "" ? { html: current.html } : {}),
          pngBase64: current.imagePng,
        };
      if (current.html !== "") return { text: current.text, html: current.html };
      return { text: current.text };
    }
    if (command.op === "clipboard_write") {
      const adapter = createClipboardAdapter(dependency ?? (await loadElectron()));
      const content = adapter.contentFromCommand(command, ctx);
      await approved(ctx, "Allow replacing the system clipboard?");
      ctx.guard();
      await ctx.verify();
      adapter.write(content);
      ctx.guard();
      return {
        ...(command.text !== undefined ? { text: true } : {}),
        ...(command.html !== undefined ? { html: true } : {}),
        ...(content.image !== undefined ? { image: true } : {}),
      };
    }
    if (command.op === "paste")
      return await paste(
        command,
        ctx,
        createClipboardAdapter(dependency ?? (await loadElectron())),
      );
    fail("invalid", "Unsupported clipboard operation.");
  } catch (error) {
    throw normalizeError(error);
  }
}
