const Bytes: typeof Uint8Array & {
  fromBase64?(input: string): Uint8Array<ArrayBuffer>;
} = Uint8Array;

export function base64Bytes(base64: string) {
  if (Bytes.fromBase64) return Bytes.fromBase64(base64);

  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}
