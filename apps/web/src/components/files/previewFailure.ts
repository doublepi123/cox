import { ZipError } from "@t3tools/client-runtime/zip/error";
import * as Schema from "effect/Schema";

export const PREVIEW_FAILURE_MESSAGES = {
  "file-too-large": "Preview limited to files under 50 MB.",
  "archive-too-many-entries": "This archive contains more than 2,048 entries.",
  "archive-path-too-long": "An archive path is too long to preview.",
  "archive-expanded-too-large":
    "The expanded archive exceeds the preview size or compression ratio limit.",
  "password-required": "This file requires a password.",
  "password-incorrect": "Incorrect password. Try again.",
  "encryption-unsupported": "This file uses encryption that the preview cannot open.",
  "zip-unreadable": "This is not a readable ZIP archive.",
  "zip64-unsupported": "Unsupported ZIP64 directory.",
  "zip64-damaged": "This ZIP64 directory is too large or damaged.",
  "zip-directory-damaged": "This ZIP directory is damaged.",
  "file-load-failed": "The file could not be loaded. Close it and try again.",
  "file-unavailable": "The file is unavailable.",
  "document-unavailable": "This file is unavailable.",
  "document-too-large": "This file is too large to preview.",
  "preview-failed": "Could not preview this file.",
  "read-failed": "Could not read this file.",
  "parse-failed": "Could not parse this file.",
  "tar-numeric-format": "This TAR uses an unsupported numeric format.",
  "tar-header-damaged": "The TAR header is damaged.",
  "archive-entry-damaged": "An archive entry is too large or damaged.",
  "archive-metadata-too-large": "Archive metadata is too large.",
  "tar-metadata-damaged": "The TAR metadata is damaged.",
  "archive-empty": "This archive has no readable entries.",
  "archive-entry-unavailable": "This archive entry is unavailable.",
  "archive-entry-too-large": "Entry previews are limited to 10 MB.",
  "disk-image-damaged": "This disk image is damaged.",
  "disk-image-unsupported": "Previews support disk images with an HFS+ volume.",
  "disk-image-apfs": "This disk image uses APFS, which cannot be previewed yet.",
  "disk-image-encrypted": "This disk image is encrypted.",
  "disk-image-too-large": "Listing this disk image needs more than 128 MB of data.",
  "disk-image-too-many-entries": "This disk image contains more than 100,000 entries.",
  "disk-image-compression-unsupported":
    "This disk image uses a compression format that cannot be previewed. Zlib and ADC images are supported.",
  "disk-image-entry-compressed": "This file is stored compressed and cannot be previewed.",
  "table-unavailable": "This table is unavailable.",
  "database-too-many-tables": "Database previews are limited to 100 tables.",
  "text-binary": "This file contains binary data.",
  "text-not-utf8": "This file is not UTF-8 text. Open it in another app to view its contents.",
  "text-line-too-long": "A line or record exceeds the 1 MB preview limit.",
  "text-too-many-rows": "Text previews support up to 5 million rows.",
  "text-download-incomplete": "The file download was incomplete. Close it and try again.",
  "text-copy-before-loaded": "Wait for the file to finish loading before copying.",
  "sheet-unavailable": "This sheet is unavailable.",
  "xml-invalid": "This document contains invalid or unsupported XML.",
  "xml-too-deep": "This document is nested too deeply to preview.",
  "xml-too-much-content": "This document has too much content to preview.",
  "rendered-too-large": "The rendered document is too large to preview.",
  "repeated-content-invalid": "This document contains invalid repeated content.",
  "odf-no-content": "This OpenDocument file has no readable content.",
  "ods-sheet-count": "This workbook has no visible sheets or too many sheets to preview.",
  "ods-cell-too-large": "A spreadsheet cell is too large to preview.",
  "ods-too-much-text": "This spreadsheet has too much text to preview.",
  "odf-page-count": "This document has no pages or too many pages to preview.",
  "epub-no-package": "This EPUB has no readable package.",
  "epub-chapter-count": "This EPUB has no chapters or too many chapters to preview.",
  "epub-no-chapters": "This EPUB has no readable chapters or image pages.",
  "notebook-cell-too-large": "A notebook cell is too large to preview.",
  "notebook-unsupported": "Preview supports version 4 notebooks with up to 500 cells.",
  "notebook-too-many-outputs": "A notebook cell has too many outputs to preview.",
  "rtf-invalid": "This is not a valid rich text document.",
  "rtf-too-many-pages": "Rich text preview limited to 500 pages.",
  "rtf-too-much-content": "This rich text document has too much content to preview.",
  "rtf-too-deep": "This rich text document is nested too deeply.",
  "rtf-damaged": "This rich text document is damaged.",
  "rtf-byte-escape": "Invalid rich text byte escape.",
  "rtf-binary-data": "Invalid rich text binary data.",
  "rtf-code-page": "This rich text code page is not supported.",
  "office-xml-declarations": "This document contains unsupported XML declarations.",
  "word-xml-nesting": "This Word document has excessive XML nesting.",
  "word-section-markup": "This Word document has too much section markup.",
  "word-limited-section-markup": "Preview limited: this Word document has too much section markup.",
  "word-no-body": "This Word document has no readable body.",
  "word-limited-aliased-part": "Preview limited: this Word document has an aliased document part.",
  "word-limited-relationship":
    "Preview limited: this Word document has an unsupported document relationship.",
  "word-limited-xml-nesting": "Preview limited: this Word document has excessive XML nesting.",
  "word-limited-archive-paths":
    "Preview limited: this Word document has unsupported archive paths.",
  "word-limited-auxiliary-markup":
    "Preview limited: this Word document has too much auxiliary markup.",
  "word-limited-expanded-markup":
    "Preview limited: this Word document has too much expanded markup.",
  "word-fonts-unprepared": "The document's fonts could not be prepared",
  "word-no-pages": "The document produced no pages",
  "workbook-cell-coordinates": "This workbook contains invalid cell coordinates.",
  "workbook-dimensions": "This workbook contains invalid worksheet dimensions.",
  "workbook-xml-nesting": "This workbook contains excessive XML nesting.",
  "workbook-structure": "This workbook contains invalid worksheet structure.",
  "workbook-row-coordinates": "This workbook contains invalid row coordinates.",
  "workbook-too-many-rows": "This workbook exceeds the preview limit: 250,000 rows.",
  "workbook-inconsistent-rows": "This workbook contains inconsistent cell rows.",
  "workbook-too-many-cells":
    "This workbook exceeds the preview limit: 2 million cells or 8 million grid positions.",
  "workbook-cell-metadata": "This workbook contains invalid cell metadata.",
  "workbook-no-data": "This workbook has no worksheet data.",
  "workbook-duplicate-styles": "This workbook contains duplicate stylesheet blocks.",
  "workbook-sheet-count": "This workbook has invalid or too many sheets.",
  "workbook-missing-sheet": "This workbook has a missing worksheet.",
  "office-too-large-expanded": "The expanded document is too large to preview safely.",
  "office-decryption-limit": "This document requires too much work to decrypt in the preview.",
  "office-invalid": "This file is damaged or is not a valid Office document.",
  "epub-drm": "This ebook requires a reader that supports its DRM.",
  "office-too-many-entries": "This file contains too many archive entries to preview.",
  "office-not-open-xml": "This is not a valid Office Open XML file.",
  "office-timeout": "This document took too long to preview. Open it in another app.",
  "office-engine-stopped": "The Office engine stopped",
  "office-engine-unreadable": "The Office engine sent an unreadable reply",
  "presentation-no-worker-fonts": "This browser has no fonts in workers",
  "tiff-metadata-invalid": "Invalid TIFF metadata.",
  "tiff-metadata-truncated": "This TIFF has too much or truncated metadata.",
  "tiff-metadata-type": "Unsupported TIFF metadata type.",
  "tiff-metadata-pointer": "Invalid TIFF metadata pointer.",
  "image-too-large": "Image previews are limited to 32 megapixels and 16,384 pixels per side.",
  "image-metadata-too-large": "This image has too much metadata.",
  "heif-metadata-invalid": "Invalid HEIF metadata.",
  "heif-dimensions-invalid": "Invalid HEIF dimensions.",
  "heif-no-dimensions": "This HEIF image has no readable dimensions.",
  "tiff-strip-invalid-or-oversized": "Invalid or oversized TIFF strip.",
  "tiff-lzw-invalid": "Invalid TIFF LZW dictionary.",
  "tiff-strip-truncated": "Truncated TIFF strip.",
  "tiff-strip-layout": "Unsupported TIFF strip layout.",
  "tiff-strip-invalid": "Invalid TIFF strip.",
  "tiff-strip-oversized": "Oversized TIFF strip.",
  "tiff-compression": "This TIFF compression is not supported.",
  "tiff-data-too-large": "This TIFF has too much image data.",
  "tiff-no-image": "This TIFF has no readable image.",
  "tiff-orientation": "This TIFF orientation is not supported.",
  "tiff-color-format": "This TIFF color format is not supported.",
  "image-decoding-unavailable": "Image decoding is unavailable.",
  "image-decode-failed": "Could not decode this image.",
} as const;

export type PreviewFailureCode = keyof typeof PREVIEW_FAILURE_MESSAGES;

export type PreviewFailure = {
  readonly message: string;
  readonly code?: PreviewFailureCode;
  readonly sizeBytes?: number | undefined;
};

export class PreviewError extends Schema.TaggedError<PreviewError>()("PreviewError", {
  code: Schema.declare((value: unknown): value is PreviewFailureCode => typeof value === "string"),
  sizeBytes: Schema.optional(Schema.Number),
}) {
  override get message(): string {
    return PREVIEW_FAILURE_MESSAGES[this.code] ?? String(this.code);
  }
}

export const isPreviewError = Schema.is(PreviewError);

export function previewDownloadFailure(cause: unknown): PreviewFailure | null {
  return isPreviewError(cause) && cause.code === "document-too-large"
    ? { code: cause.code, message: cause.message, sizeBytes: cause.sizeBytes }
    : null;
}

export function previewFailure(cause: unknown, fallback: PreviewFailureCode): PreviewFailure {
  if (isPreviewError(cause))
    return { code: cause.code, message: cause.message, sizeBytes: cause.sizeBytes };
  if (cause instanceof ZipError) return { code: cause.code, message: cause.message };
  if (cause instanceof Error) return { message: cause.message };
  return { code: fallback, message: PREVIEW_FAILURE_MESSAGES[fallback] };
}
