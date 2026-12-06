import { translateCurrent } from "~/i18n";

import type { PreviewFailure } from "./previewFailure";
import { previewFailureText } from "./previewFailureMessages";
import { readBoundedDocument } from "./readBoundedDocument";
import { BINARY_PREVIEW_MAX_BYTES } from "./binaryPreviewProtocol";

export async function decodeImagePreview(
  src: string,
  heif: boolean,
  signal: AbortSignal,
  allowLargeFile = false,
) {
  const worker = new Worker(new URL("./imageDecode.worker.ts", import.meta.url), {
    type: "module",
  });
  const controller = new AbortController();
  try {
    return await new Promise<Blob>((resolve, reject) => {
      const fail = (message: string) => reject(new Error(message));
      const abort = () => fail("Image decoding cancelled.");
      signal.addEventListener("abort", abort, { signal: controller.signal });
      if (signal.aborted) return abort();
      const startTimeout = () =>
        setTimeout(() => fail(translateCurrent("This image took too long to decode.")), 30_000);
      let timer = allowLargeFile ? undefined : startTimeout();
      controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
      worker.addEventListener("error", () =>
        fail(translateCurrent("Could not load the image decoder.")),
      );
      worker.addEventListener(
        "message",
        (event: MessageEvent<{ blob?: Blob; error?: string; failure?: PreviewFailure }>) => {
          if (event.data.blob) resolve(event.data.blob);
          else if (event.data.failure)
            fail(previewFailureText(event.data.failure, translateCurrent));
          else if (event.data.error) fail(event.data.error);
          else fail(translateCurrent("Could not decode this image."));
        },
      );
      void readBoundedDocument(
        src,
        controller.signal,
        allowLargeFile ? Infinity : BINARY_PREVIEW_MAX_BYTES,
      ).then((bytes) => {
        if (controller.signal.aborted) return;
        timer ??= startTimeout();
        worker.postMessage({ bytes, heif }, [bytes]);
      }, reject);
    });
  } finally {
    controller.abort();
    worker.terminate();
  }
}
