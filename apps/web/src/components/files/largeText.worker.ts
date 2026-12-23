import { filePreviewResponseSize } from "@t3tools/client-runtime/file-preview";
import { createCsvPreviewDetector, parseDelimitedPreview } from "@t3tools/shared/delimitedPreview";
import { PreviewError, previewFailure } from "./previewFailure";
import {
  createLegacyTextEncodingDetector,
  FILE_TEXT_SAMPLE_BYTES,
  filePreviewEncoding,
  type LegacyTextEncoding,
} from "@t3tools/shared/filePreview";
import {
  LARGE_TEXT_MAX_BYTES,
  LARGE_TEXT_MAX_ROWS,
  LARGE_TEXT_MAX_COLUMNS,
  PREVIEW_PAGE_ROWS,
  type TextPreviewRequest,
  type TextPreviewResult,
} from "./largeTextProtocol";

const chunks: { start: number; blob: Blob }[] = [];
const offsets: Float64Array[] = [new Float64Array(65536)];
let entries = 1;
let size = 0;
let downloaded = 0;
let delimiter: "," | ";" | "\t" | null = null;
let complete = false;
let columns = 1;
let encoding: "utf-8" | LegacyTextEncoding = "utf-8";
const wantedPages = new Set<number>();
const MAX_RECORD_BYTES = 1024 * 1024;
function reply(value: TextPreviewResult) {
  self.postMessage(value, { transfer: [] });
}
function meta() {
  reply({
    type: "meta",
    count: entries - 1,
    columns: Math.min(LARGE_TEXT_MAX_COLUMNS, columns),
    columnsTruncated: columns > LARGE_TEXT_MAX_COLUMNS,
    complete,
    sizeBytes: downloaded,
  });
}
function at(index: number) {
  return offsets[index >>> 16]![index & 65535]!;
}
function set(index: number, value: number) {
  offsets[index >>> 16] ??= new Float64Array(65536);
  offsets[index >>> 16]![index & 65535] = value;
}
async function read(start: number, end: number, as = encoding) {
  let low = 0;
  let high = chunks.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (chunks[mid]!.start <= start) low = mid;
    else high = mid;
  }
  const parts: Blob[] = [];
  for (let i = low; i < chunks.length; i++) {
    const part = chunks[i]!;
    if (part.start >= end) break;
    parts.push(part.blob.slice(Math.max(0, start - part.start), end - part.start));
  }
  const bytes = await new Blob(parts).arrayBuffer();
  try {
    return new TextDecoder(as, { fatal: true, ignoreBOM: start > 0 }).decode(bytes);
  } catch {
    throw new PreviewError({ code: "text-not-utf8" });
  }
}
async function page(index: number) {
  const start = index * PREVIEW_PAGE_ROWS;
  const end = Math.min(entries - 1, start + PREVIEW_PAGE_ROWS);
  if (start >= end) return;
  wantedPages.add(index);
  const as = encoding;
  const text = await read(at(start), at(end), as);
  if (as !== encoding) return page(index);
  const rows = delimiter
    ? parseDelimitedPreview(text, delimiter, {
        maxRows: PREVIEW_PAGE_ROWS,
        maxColumns: LARGE_TEXT_MAX_COLUMNS,
        maxCellLength: MAX_RECORD_BYTES,
        detectCsv: false,
        stripBom: false,
      }).rows
    : text
        .replace(/\r?\n$|\r$/, "")
        .split(/\r\n|\n|\r/)
        .map((line) => [line]);
  reply({ type: "page", index, rows });
}

function decodeUtf16Chunk(decoder: TextDecoder, bytes?: Uint8Array<ArrayBuffer>) {
  try {
    return decoder.decode(bytes, { stream: bytes !== undefined });
  } catch {
    throw new PreviewError({ code: "text-not-utf8" });
  }
}

async function* textChunks(
  reader: ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
  limit: number,
) {
  const sample = new Uint8Array(FILE_TEXT_SAMPLE_BYTES);
  let sampleLength = 0;
  const addSample = (chunk: Uint8Array<ArrayBuffer>) => {
    if (sampleLength >= FILE_TEXT_SAMPLE_BYTES) return;
    const take = Math.min(chunk.length, FILE_TEXT_SAMPLE_BYTES - sampleLength);
    sample.set(chunk.subarray(0, take), sampleLength);
    sampleLength += take;
  };
  const sampleBytes = () => sample.subarray(0, sampleLength);
  const pending: Uint8Array<ArrayBuffer>[] = [];
  let detected: ReturnType<typeof filePreviewEncoding> | undefined;
  let provisional = false;
  while (detected === undefined) {
    const next = await reader.read();
    if (next.done) break;
    pending.push(next.value);
    addSample(next.value);
    if (
      sampleLength >= 2 &&
      ((sample[0] === 0xff && sample[1] === 0xfe) || (sample[0] === 0xfe && sample[1] === 0xff))
    ) {
      detected = filePreviewEncoding(sampleBytes());
      break;
    }
    if (sampleLength >= FILE_TEXT_SAMPLE_BYTES) {
      detected = filePreviewEncoding(sampleBytes());
      break;
    }
    if (sampleLength >= 2 && filePreviewEncoding(sampleBytes()) === "utf-8") {
      detected = "utf-8";
      provisional = true;
      break;
    }
  }
  if (detected === undefined) {
    if (!pending.length) return;
    detected = filePreviewEncoding(sampleBytes());
  }
  if (detected === "binary") throw new PreviewError({ code: "text-binary" });
  const decoder =
    detected === "utf-8" ? null : new TextDecoder(detected, { fatal: true, ignoreBOM: true });
  const encoder = new TextEncoder();
  const encode = (chunk: Uint8Array<ArrayBuffer>) => {
    downloaded += chunk.length;
    if (downloaded > limit) throw new PreviewError({ code: "document-too-large" });
    if (decoder) {
      const text = decodeUtf16Chunk(decoder, chunk);
      return text ? encoder.encode(text) : undefined;
    }
    return chunk.length ? chunk : undefined;
  };
  for (const chunk of pending) {
    const out = encode(chunk);
    if (out) yield out;
  }
  pending.length = 0;
  if (!provisional) {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      const out = encode(next.value);
      if (out) yield out;
    }
    if (decoder) decodeUtf16Chunk(decoder);
    return;
  }
  let held: Uint8Array<ArrayBuffer>[] = [];
  while (true) {
    const next = await reader.read();
    if (next.done) {
      if (filePreviewEncoding(sampleBytes()) === "binary")
        throw new PreviewError({ code: "text-binary" });
      for (const chunk of held) {
        const out = encode(chunk);
        if (out) yield out;
      }
      return;
    }
    addSample(next.value);
    if (sampleBytes().includes(0)) throw new PreviewError({ code: "text-binary" });
    const sampled = filePreviewEncoding(sampleBytes());
    if (held.length > 0 || sampled !== "utf-8") {
      held.push(next.value);
      if (sampleLength < FILE_TEXT_SAMPLE_BYTES) continue;
      if (sampled === "binary") throw new PreviewError({ code: "text-binary" });
      for (const chunk of held) {
        const out = encode(chunk);
        if (out) yield out;
      }
      held = [];
      break;
    }
    if (sampleLength >= FILE_TEXT_SAMPLE_BYTES) {
      const out = encode(next.value);
      if (out) yield out;
      break;
    }
    const out = encode(next.value);
    if (out) yield out;
  }
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    const out = encode(next.value);
    if (out) yield out;
  }
}

async function open(input: Extract<TextPreviewRequest, { type: "open" }>) {
  delimiter = input.delimiter;
  const limit = input.allowLargeFile ? Infinity : LARGE_TEXT_MAX_BYTES;
  if (input.sizeBytes !== undefined && input.sizeBytes > limit)
    throw new PreviewError({ code: "document-too-large", sizeBytes: input.sizeBytes });
  let response =
    input.sizeBytes === 0
      ? new Response(new Blob([]))
      : input.text !== undefined
        ? new Response(new Blob([input.text]))
        : await fetch(input.src!, {
            headers: input.allowLargeFile ? {} : { Range: `bytes=0-${limit}` },
            cache: "no-store",
          });
  if (!response.ok) void response.body?.cancel().catch(() => undefined);
  if (response.status === 416 && response.headers.get("content-range") === "bytes */0") {
    response = new Response(new Blob([]));
  }
  if (response.status === 413) throw new PreviewError({ code: "document-too-large" });
  if (!response.ok || !response.body) throw new PreviewError({ code: "document-unavailable" });
  const total = filePreviewResponseSize(response);
  if (total !== undefined && total > limit) {
    void response.body.cancel().catch(() => undefined);
    throw new PreviewError({ code: "document-too-large", sizeBytes: total });
  }
  const reader = response.body.getReader();
  const stream = textChunks(reader, limit);
  let state = 0;
  let fieldStart = true;
  let cr = false;
  let rowColumns = 1;
  let first = false;
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let legacy: ReturnType<typeof createLegacyTextEncodingDetector> | undefined;
  const checkEncoding = async (value?: Uint8Array) => {
    if (legacy) {
      if (value) legacy.push(value);
    } else {
      try {
        utf8.decode(value, { stream: value !== undefined });
        return;
      } catch {
        legacy = createLegacyTextEncodingDetector();
        for (const chunk of chunks) legacy.push(new Uint8Array(await chunk.blob.arrayBuffer()));
      }
    }
    const next = legacy.encoding();
    if (next === encoding) return;
    encoding = next;
    for (const index of wantedPages) await page(index);
  };
  const bomBytes = [239, 187, 191];
  let bom = 0;
  try {
    let prefix: Uint8Array<ArrayBuffer> | undefined;
    if (delimiter === ",") {
      const parts: Uint8Array<ArrayBuffer>[] = [];
      const detector = createCsvPreviewDetector();
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      let length = 0;
      let detected: "," | ";" | undefined;
      while (length <= 1024 * 1024 && detected === undefined) {
        const next = await stream.next();
        if (next.done) {
          detected = detector.push(decoder.decode()) ?? detector.finish(!input.truncated);
          break;
        }
        parts.push(next.value);
        length += next.value.length;
        detected = detector.push(decoder.decode(next.value, { stream: true }));
      }
      prefix = new Uint8Array(await new Blob(parts).arrayBuffer());
      delimiter = detected ?? detector.finish(false);
    }
    const separator = delimiter?.charCodeAt(0);
    while (true) {
      const next = prefix ? { value: prefix, done: false as const } : await stream.next();
      prefix = undefined;
      if (next.done) break;
      const value = next.value;
      chunks.push({ start: size, blob: new Blob([value]) });
      await checkEncoding(value);
      for (let i = 0; i < value.length; i++) {
        // Past the BOM, check the record limit once per run of ordinary bytes.
        if (
          !cr &&
          state < 2 &&
          size + i >= 3 &&
          (state === 1 || value[i]! > 13 || value[i] === separator)
        ) {
          const lastAllowed = at(entries - 1) + MAX_RECORD_BYTES - size;
          if (state === 1) {
            for (;;) {
              while (i < value.length && value[i] !== 34 && value[i] !== 0) i++;
              if (i + 2 >= value.length || value[i] !== 34) break;
              if (value[i + 1] === 34) i += 2;
              else if (value[i + 1] === separator && value[i + 2] === 34) {
                rowColumns++;
                i += 3;
              } else break;
            }
          } else if (separator === undefined) {
            while (i < value.length && value[i]! > 13) i++;
          } else {
            const len = value.length;
            const sep = separator;
            for (;;) {
              const start = i;
              let b = 0;
              while (i < len && (b = value[i]!) > 13 && b !== sep && b !== 34) i++;
              if (i < len && b === sep) {
                rowColumns++;
                fieldStart = true;
                i++;
                continue;
              }
              if (i > start) fieldStart = false;
              break;
            }
          }
          if (i - 1 > lastAllowed) throw new PreviewError({ code: "text-line-too-long" });
          if (i === value.length) break;
        }
        const byte = value[i]!;
        const pos = size + i;
        if (pos === bom && byte === bomBytes[bom]) {
          bom++;
          continue;
        }
        if (bom > 0 && bom < bomBytes.length) {
          bom = bomBytes.length;
          fieldStart = false;
        }
        if (byte === 0) throw new PreviewError({ code: "text-binary" });
        if (pos - at(entries - 1) > MAX_RECORD_BYTES)
          throw new PreviewError({ code: "text-line-too-long" });
        if (cr) {
          cr = false;
          if (byte === 10) {
            set(entries - 1, pos + 1);
            continue;
          }
        }
        if (delimiter) {
          if (state === 1) {
            if (byte === 34) state = 2;
            continue;
          }
          if (state === 2) {
            if (byte === 34) {
              state = 1;
              continue;
            }
            state = 0;
          }
          if (byte === 34 && fieldStart) {
            state = 1;
            fieldStart = false;
            continue;
          }
          if (byte === separator) {
            rowColumns++;
            fieldStart = true;
            continue;
          }
        }
        if (byte === 10 || byte === 13) {
          if (delimiter && entries === 1 && fieldStart && rowColumns === 1) {
            set(0, pos + 1);
          } else {
            if (entries > LARGE_TEXT_MAX_ROWS)
              throw new PreviewError({ code: "text-too-many-rows" });
            set(entries++, pos + 1);
            columns = Math.max(columns, rowColumns);
          }
          rowColumns = 1;
          fieldStart = true;
          cr = byte === 13;
        } else fieldStart = false;
      }
      size += value.length;
      if (!first && entries > 1) {
        meta();
        await page(0);
        first = true;
      }
    }
    await checkEncoding();
    if (total !== undefined && downloaded !== total)
      throw new PreviewError({ code: "text-download-incomplete" });
    if (size > at(entries - 1)) {
      if (size - at(entries - 1) > MAX_RECORD_BYTES)
        throw new PreviewError({ code: "text-line-too-long" });
      if (entries > LARGE_TEXT_MAX_ROWS) throw new PreviewError({ code: "text-too-many-rows" });
      set(entries++, size);
      columns = Math.max(columns, rowColumns);
    }
    complete = true;
    meta();
    await page(0);
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
self.addEventListener("message", (event: MessageEvent<TextPreviewRequest>) => {
  const input = event.data;
  void (
    input.type === "open"
      ? open(input)
      : input.type === "page"
        ? page(input.index)
        : complete
          ? read(0, size).then((text) => reply({ type: "copy", text }))
          : Promise.reject(new PreviewError({ code: "text-copy-before-loaded" }))
  ).catch((cause: unknown) =>
    reply({
      type: "error",
      operation: input.type,
      ...previewFailure(cause, "read-failed"),
    }),
  );
});
