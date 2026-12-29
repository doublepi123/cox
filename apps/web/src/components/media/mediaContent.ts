import { base64Bytes } from "~/lib/base64";
export type AttachPreviewFile = (readFile: () => Promise<File>) => Promise<void>;

/** Resolves web references without inheriting the desktop renderer's custom app scheme. */
export function resolveProtocolRelativeMediaUrl(src: string): string {
  if (!src.startsWith("//")) return src;
  const protocol =
    typeof window !== "undefined" && window.location.protocol === "http:" ? "http:" : "https:";
  return `${protocol}${src}`;
}

function decodePercentBytes(payload: string): Uint8Array<ArrayBuffer> {
  const bytes = new TextEncoder().encode(payload);
  const percent = "%".charCodeAt(0);
  let write = bytes.indexOf(percent);
  if (write === -1) return bytes;
  for (let read = write; read < bytes.length; read++) {
    const byte = bytes[read]!;
    if (byte === percent && read + 2 < bytes.length) {
      const hex = String.fromCharCode(bytes[read + 1]!, bytes[read + 2]!);
      if (/^[0-9a-f]{2}$/i.test(hex)) {
        bytes[write++] = Number.parseInt(hex, 16);
        read += 2;
        continue;
      }
    }
    bytes[write++] = byte;
  }
  return bytes.subarray(0, write);
}

function readDataUrlBlob(src: string): Blob {
  const url = src.split("#", 1)[0] ?? src;
  const comma = url.indexOf(",");
  const header = url.slice("data:".length, comma);
  const mimeType = (header.split(";", 1)[0] ?? "").trim();
  const payload = url.slice(comma + 1);
  try {
    if (comma < 0) throw new Error("Missing data URL payload.");
    const isBase64 = /;\s*base64\s*$/i.test(header);
    const bytes = isBase64
      ? base64Bytes(payload.includes("%") ? decodeURIComponent(payload) : payload)
      : decodePercentBytes(payload);
    return new Blob([bytes], { type: mimeType || "text/plain" });
  } catch (cause) {
    throw new Error("This inline media could not be decoded.", { cause });
  }
}

export async function readMediaBlob(src: string): Promise<Blob> {
  if (/^data:/i.test(src)) return readDataUrlBlob(src);
  let response: Response;
  try {
    response = await fetch(src);
  } catch (cause) {
    throw new Error(
      "The file could not be fetched. The host may block browser access (CORS), or the connection may be unavailable.",
      { cause },
    );
  }
  if (!response.ok) throw new Error(`The file could not be fetched (HTTP ${response.status}).`);
  const blob = await response.blob();
  if (blob.type.split(";", 1)[0] === "text/html") {
    throw new Error("This link returned a web page instead of media. Open the original URL.");
  }
  return blob;
}

export async function downloadMedia(src: string, name: string): Promise<void> {
  downloadBlob(await readMediaBlob(src), name);
}

export function downloadBlob(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}

export async function readMediaPng(src: string): Promise<Blob> {
  const blob = await readMediaBlob(src);
  if (blob.type.split(";", 1)[0] === "image/png") return blob;

  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.src = url;
  try {
    try {
      await image.decode();
    } catch (cause) {
      throw new Error(
        "The browser could not decode this image for copying. Try saving it instead.",
        {
          cause,
        },
      );
    }
    const { naturalWidth: width, naturalHeight: height } = image;
    if (width <= 0 || height <= 0 || width * height > 64_000_000) {
      throw new Error(
        "This image is too large or has no usable dimensions. Try saving it instead.",
      );
    }
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image copying is unavailable in this browser.");
    context.drawImage(image, 0, 0);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (png) =>
          png ? resolve(png) : reject(new Error("The image could not be converted to PNG.")),
        "image/png",
      );
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}
