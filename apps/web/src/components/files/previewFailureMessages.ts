import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { ZipError } from "@t3tools/client-runtime/zip/error";

import { translateCurrent } from "~/i18n";

import {
  isPreviewError,
  PREVIEW_FAILURE_MESSAGES,
  type PreviewFailure,
  type PreviewFailureCode,
} from "./previewFailure";

export type { PreviewFailureCode };

export function previewFailureText(
  failure: PreviewFailure,
  resolve: (text: string) => string = translateCurrent,
): string {
  return failure.code ? resolve(PREVIEW_FAILURE_MESSAGES[failure.code]) : failure.message;
}

export function previewErrorText(cause: unknown, fallback: string): string {
  if (isPreviewError(cause) || cause instanceof ZipError)
    return translateCurrent(PREVIEW_FAILURE_MESSAGES[cause.code]);
  return thrownErrorMessage(cause) || fallback;
}
