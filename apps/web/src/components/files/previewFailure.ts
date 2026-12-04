const messages = {
  "file-unavailable": "The file is unavailable.",
  "file-load-failed": "The file could not be loaded. Close it and try again.",
  "file-too-large": "Preview limited to files under 50 MB.",
  "archive-empty": "This archive has no readable entries.",
  "archive-too-many-entries": "This archive contains more than 2,048 entries.",
  "archive-metadata-too-large": "Archive metadata is too large.",
  "archive-entry-unavailable": "This archive entry is unavailable.",
  "archive-entry-too-large": "Entry previews are limited to 10 MB.",
  "tar-header-damaged": "The TAR header is damaged.",
  "disk-image-damaged": "This disk image is damaged.",
  "disk-image-unsupported": "Previews support disk images with an HFS+ volume.",
  "disk-image-apfs": "This disk image uses APFS, which cannot be previewed yet.",
  "disk-image-encrypted": "This disk image is encrypted.",
  "disk-image-too-large": "Listing this disk image needs more than 128 MB of data.",
  "disk-image-too-many-entries": "This disk image contains more than 100,000 entries.",
  "disk-image-compression-unsupported":
    "This disk image uses a compression format that cannot be previewed. Zlib and ADC images are supported.",
  "disk-image-entry-compressed": "This file is stored compressed and cannot be previewed.",
  "epub-drm": "This EPUB uses unsupported DRM.",
  "password-required": "This file requires a password.",
  "password-incorrect": "Incorrect password. Try again.",
  "encryption-unsupported": "This file uses unsupported encryption.",
  "office-invalid": "This file is damaged, encrypted, or not a valid Office document.",
  "office-not-open-xml": "This file is not an Open XML document.",
  "office-decryption-limit": "This document exceeds the preview decryption limit.",
  "office-too-large-expanded": "The expanded document is too large to preview safely.",
  "xml-invalid": "The document contains invalid XML.",
  "xml-too-deep": "The document XML is nested too deeply.",
  "xml-too-much-content": "The document contains too much XML content.",
  "repeated-content-invalid": "The document contains invalid repeated content.",
  "epub-no-package": "This EPUB has no readable package.",
  "epub-chapter-count": "This EPUB has no chapters or too many chapters to preview.",
  "epub-no-chapters": "This EPUB has no readable chapters or image pages.",
  "rendered-too-large": "The rendered document is too large to preview.",
} as const;

export class PreviewError extends Error {
  readonly code: keyof typeof messages;

  constructor({ code }: { readonly code: keyof typeof messages }) {
    super(messages[code]);
    this.code = code;
  }
}

export const isPreviewError = (cause: unknown): cause is PreviewError =>
  cause instanceof PreviewError;
