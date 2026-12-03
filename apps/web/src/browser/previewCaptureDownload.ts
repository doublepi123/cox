import type { PreviewStreamDownload } from "@t3tools/client-runtime/preview/server-browser-stream";

export async function downloadPreviewCapture(
  download: PreviewStreamDownload,
  file: Pick<File, "name" | "type">,
  failureMessage: string,
): Promise<File> {
  const response = await fetch(download.url, {
    credentials: "include",
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok || !response.body) throw new Error(failureMessage);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(download.sizeBytes);
  let offset = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      if (offset + part.value.byteLength > bytes.byteLength) {
        throw new Error(failureMessage);
      }
      bytes.set(part.value, offset);
      offset += part.value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if (offset !== bytes.byteLength) throw new Error(failureMessage);
  return new File([bytes], file.name, { type: file.type });
}
