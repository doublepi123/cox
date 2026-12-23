import { contentHash } from "./ScreenshotArtifacts.ts";
import { deflateSync, inflateSync } from "node:zlib";
import type { DesktopComputerImage } from "@t3tools/contracts";

export const MAX_UI_TREE_LIMIT = 200;

const MAX_PNG_BYTES = 20 * 1024 * 1024;
const MAX_PNG_BASE64_LENGTH = Math.ceil(MAX_PNG_BYTES / 3) * 4;
const MAX_PNG_DIMENSION = 16_384;
const MAX_PNG_PIXELS = 64 * 1024 * 1024;
const MAX_PNG_RAW_BYTES = 256 * 1024 * 1024;

const MAX_REMEMBERED_SCREENSHOTS = 256;
const recentScreenshotHashes = new Map<string, string>();

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1)
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

const crc32 = (bytes: Uint8Array): number => {
  let value = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1)
    value = CRC_TABLE[(value ^ bytes[index]!) & 0xff]! ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
};

const pngChunk = (type: string, data: Uint8Array): Buffer => {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  chunk.write(type, 4, 4, "ascii");
  chunk.set(data, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return chunk;
};

interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;
}

const paeth = (left: number, up: number, upLeft: number): number => {
  const estimate = left + up - upLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upLeftDistance = Math.abs(estimate - upLeft);
  if (leftDistance <= upDistance && leftDistance <= upLeftDistance) return left;
  return upDistance <= upLeftDistance ? up : upLeft;
};

const decodePng = (bytes: Buffer): DecodedPng | undefined => {
  if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, 8).equals(PNG_SIGNATURE))
    return undefined;
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Buffer | undefined;
  const idat: Array<Buffer> = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) return undefined;
    const data = bytes.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      if (length < 13) return undefined;
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
      if (data[10] !== 0 || data[11] !== 0) return undefined;
    } else if (type === "PLTE") palette = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    offset = dataEnd + 4;
  }
  if (
    width === 0 ||
    height === 0 ||
    idat.length === 0 ||
    interlace !== 0 ||
    (bitDepth !== 8 && bitDepth !== 16)
  )
    return undefined;
  const channels =
    colorType === 0
      ? 1
      : colorType === 2
        ? 3
        : colorType === 3
          ? 1
          : colorType === 4
            ? 2
            : colorType === 6
              ? 4
              : 0;
  if (channels === 0 || (colorType === 3 && (bitDepth !== 8 || palette === undefined)))
    return undefined;
  if (width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION || width * height > MAX_PNG_PIXELS)
    return undefined;
  const bytesPerSample = bitDepth / 8;
  const bytesPerPixel = channels * bytesPerSample;
  const rowBytes = width * bytesPerPixel;
  const scanlineBytes = rowBytes + 1;
  const expectedRawLength = scanlineBytes * height;
  if (!Number.isSafeInteger(expectedRawLength) || expectedRawLength > MAX_PNG_RAW_BYTES)
    return undefined;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat), { maxOutputLength: expectedRawLength });
  } catch {
    return undefined;
  }
  if (raw.length !== expectedRawLength) return undefined;
  const pixels = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(rowBytes);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (rowBytes + 1);
    const filter = raw[rowStart]!;
    const row = new Uint8Array(raw.subarray(rowStart + 1, rowStart + 1 + rowBytes));
    for (let index = 0; index < rowBytes; index += 1) {
      const left = index >= bytesPerPixel ? row[index - bytesPerPixel]! : 0;
      const up = previous[index]!;
      const upLeft = index >= bytesPerPixel ? previous[index - bytesPerPixel]! : 0;
      if (filter === 0) continue;
      if (filter === 1) row[index] = (row[index]! + left) & 255;
      else if (filter === 2) row[index] = (row[index]! + up) & 255;
      else if (filter === 3) row[index] = (row[index]! + ((left + up) >> 1)) & 255;
      else if (filter === 4) row[index] = (row[index]! + paeth(left, up, upLeft)) & 255;
      else return undefined;
    }
    for (let x = 0; x < width; x += 1) {
      const destination = (y * width + x) * 4;
      const source = x * bytesPerPixel;
      if (colorType === 0) {
        const grey = row[source]!;
        pixels[destination] = grey;
        pixels[destination + 1] = grey;
        pixels[destination + 2] = grey;
        pixels[destination + 3] = 255;
      } else if (colorType === 2) {
        pixels[destination] = row[source]!;
        pixels[destination + 1] = row[source + bytesPerSample]!;
        pixels[destination + 2] = row[source + 2 * bytesPerSample]!;
        pixels[destination + 3] = 255;
      } else if (colorType === 3) {
        const paletteIndex = row[source]! * 3;
        if (paletteIndex + 3 > palette!.length) return undefined;
        pixels[destination] = palette![paletteIndex]!;
        pixels[destination + 1] = palette![paletteIndex + 1]!;
        pixels[destination + 2] = palette![paletteIndex + 2]!;
        pixels[destination + 3] = 255;
      } else if (colorType === 4) {
        const grey = row[source]!;
        pixels[destination] = grey;
        pixels[destination + 1] = grey;
        pixels[destination + 2] = grey;
        pixels[destination + 3] = row[source + bytesPerSample]!;
      } else {
        pixels[destination] = row[source]!;
        pixels[destination + 1] = row[source + bytesPerSample]!;
        pixels[destination + 2] = row[source + 2 * bytesPerSample]!;
        pixels[destination + 3] = row[source + 3 * bytesPerSample]!;
      }
    }
    previous = row;
  }
  return { width, height, pixels };
};

const encodePng = (image: DecodedPng): Buffer => {
  const stride = image.width * 4;
  const raw = Buffer.alloc((stride + 1) * image.height);
  for (let y = 0; y < image.height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    raw.set(image.pixels.subarray(y * stride, (y + 1) * stride), rowStart + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header[8] = 8;
  header[9] = 6;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", new Uint8Array()),
  ]);
};

const axisWeights = (
  sourceSize: number,
  targetSize: number,
): Array<Array<readonly [number, number]>> => {
  const scale = sourceSize / targetSize;
  const weights: Array<Array<readonly [number, number]>> = [];
  for (let target = 0; target < targetSize; target += 1) {
    const start = target * scale;
    const end = Math.min(sourceSize, (target + 1) * scale);
    const entries: Array<readonly [number, number]> = [];
    const last = Math.min(sourceSize - 1, Math.floor(end));
    for (let source = Math.max(0, Math.floor(start)); source <= last; source += 1) {
      const overlap = Math.min(end, source + 1) - Math.max(start, source);
      if (overlap > 0) entries.push([source, overlap]);
    }
    if (entries.length === 0) {
      const source = Math.min(sourceSize - 1, Math.floor((start + end) / 2));
      entries.push([source, 1]);
    }
    weights.push(entries);
  }
  return weights;
};

const resizePixels = (source: DecodedPng, width: number, height: number): DecodedPng => {
  if (width === source.width && height === source.height) return source;
  const horizontal = axisWeights(source.width, width);
  const vertical = axisWeights(source.height, height);
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const rows = vertical[y]!;
    for (let x = 0; x < width; x += 1) {
      const columns = horizontal[x]!;
      let red = 0;
      let green = 0;
      let blue = 0;
      let alpha = 0;
      let total = 0;
      for (const [sourceY, verticalWeight] of rows) {
        for (const [sourceX, horizontalWeight] of columns) {
          const weight = horizontalWeight * verticalWeight;
          const index = (sourceY * source.width + sourceX) * 4;
          red += source.pixels[index]! * weight;
          green += source.pixels[index + 1]! * weight;
          blue += source.pixels[index + 2]! * weight;
          alpha += source.pixels[index + 3]! * weight;
          total += weight;
        }
      }
      const destination = (y * width + x) * 4;
      pixels[destination] = Math.round(red / total);
      pixels[destination + 1] = Math.round(green / total);
      pixels[destination + 2] = Math.round(blue / total);
      pixels[destination + 3] = Math.round(alpha / total);
    }
  }
  return { width, height, pixels };
};

export const applyScreenshotMaxWidth = (
  image: DesktopComputerImage,
  maxWidth: number | undefined,
): DesktopComputerImage | undefined => {
  if (maxWidth === undefined || image.mimeType !== "image/png" || image.width <= maxWidth)
    return image;
  if (image.data.length > MAX_PNG_BASE64_LENGTH) return undefined;
  const bytes = Buffer.from(image.data, "base64");
  if (bytes.length > MAX_PNG_BYTES) return undefined;
  const decoded = decodePng(bytes);
  if (decoded === undefined || decoded.width !== image.width || decoded.height !== image.height)
    return undefined;
  const width = Math.max(1, Math.min(maxWidth, decoded.width));
  const height = Math.max(1, Math.round((decoded.height * width) / decoded.width));
  const resized = resizePixels(decoded, width, height);
  return {
    mimeType: "image/png",
    data: encodePng(resized).toString("base64"),
    width,
    height,
    frameId: null,
  };
};

export const applyScreenshotPolicy = (
  key: string,
  image: DesktopComputerImage,
  input: {
    readonly if_sha256?: string | undefined;
    readonly suppress_unchanged?: boolean | undefined;
  },
): { readonly sha256: string; readonly unchanged: boolean } => {
  const sha256 = contentHash(Buffer.from(image.data, "base64"));
  const expected =
    input.if_sha256 ??
    (input.suppress_unchanged === true ? recentScreenshotHashes.get(key) : undefined);
  if (input.suppress_unchanged === true) {
    recentScreenshotHashes.delete(key);
    recentScreenshotHashes.set(key, sha256);
    while (recentScreenshotHashes.size > MAX_REMEMBERED_SCREENSHOTS) {
      const oldest = recentScreenshotHashes.keys().next().value;
      if (oldest === undefined) break;
      recentScreenshotHashes.delete(oldest);
    }
  }
  return { sha256, unchanged: expected !== undefined && expected === sha256 };
};

export const numberUiTargets = (value: unknown): unknown => {
  let next = 0;
  const visit = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(visit);
    if (typeof input !== "object" || input === null) return input;
    const record = input as Record<string, unknown>;
    const copy: Record<string, unknown> = { ...record };
    if (typeof record.ref === "string" && record.ref.length > 0) {
      next += 1;
      copy.number = next;
    }
    for (const key of ["children", "nodes", "root", "tree"]) {
      if (key in copy) copy[key] = visit(copy[key]);
    }
    return copy;
  };
  return visit(value);
};
