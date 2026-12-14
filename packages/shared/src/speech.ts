/** Duration in seconds for Cox voice recordings attached as WAV files. */
export function voiceMessageDuration(file: {
  readonly name: string;
  readonly mimeType?: string | undefined;
  readonly sizeBytes: number;
}): number | null {
  if (
    (file.mimeType && file.mimeType !== "audio/wav") ||
    !/^(?:Voice(?: [1-9]\d*)?|recording-\d{13})\.wav$/.test(file.name) ||
    file.sizeBytes <= 44 ||
    file.sizeBytes % 2 !== 0
  ) {
    return null;
  }
  return (file.sizeBytes - 44) / 32_000;
}
