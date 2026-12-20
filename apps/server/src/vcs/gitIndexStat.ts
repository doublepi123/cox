const { createHash } = process.getBuiltinModule("node:crypto");

const ENTRY_FIXED_BYTES = 62;
const SHA1_BYTES = 20;
const FLAG_ASSUME_VALID = 0x8000;
const FLAG_EXTENDED = 0x4000;
const FLAG_STAGE = 0x3000;
const FLAG_NAME_LENGTH = 0x0fff;
const EXTENDED_SKIP_WORKTREE = 0x4000;
const UNSAFE_EXTENSIONS = new Set(["link", "FSMN", "sdir", "UNTR"]);

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function indexHasFlaggedEntries(bytes: Uint8Array): boolean | null {
  if (bytes.length < 12 + SHA1_BYTES) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (decoder.decode(bytes.subarray(0, 4)) !== "DIRC") return null;
  const version = view.getUint32(4);
  if (version !== 2 && version !== 3) return null;
  const expected = createHash("sha1")
    .update(bytes.subarray(0, bytes.length - SHA1_BYTES))
    .digest();
  if (!expected.equals(bytes.subarray(bytes.length - SHA1_BYTES))) return null;

  const count = view.getUint32(8);
  let flagged = false;
  let offset = 12;
  for (let index = 0; index < count; index++) {
    if (offset + ENTRY_FIXED_BYTES > bytes.length - SHA1_BYTES) return null;
    const flags = view.getUint16(offset + 60);
    if (flags & FLAG_STAGE) return null;
    if (flags & FLAG_ASSUME_VALID) flagged = true;
    let nameStart = offset + ENTRY_FIXED_BYTES;
    if (flags & FLAG_EXTENDED) {
      if (version < 3 || nameStart + 2 > bytes.length - SHA1_BYTES) return null;
      if (view.getUint16(nameStart) & EXTENDED_SKIP_WORKTREE) flagged = true;
      nameStart += 2;
    }
    const nameLength = flags & FLAG_NAME_LENGTH;
    const nameEnd =
      nameLength < FLAG_NAME_LENGTH ? nameStart + nameLength : bytes.indexOf(0, nameStart);
    if (nameEnd < 0 || nameEnd >= bytes.length - SHA1_BYTES || bytes[nameEnd] !== 0) return null;
    offset += (nameEnd - offset + 8) & ~7;
  }

  while (offset < bytes.length - SHA1_BYTES) {
    if (offset + 8 > bytes.length - SHA1_BYTES) return null;
    if (UNSAFE_EXTENSIONS.has(decoder.decode(bytes.subarray(offset, offset + 4)))) return null;
    offset += 8 + view.getUint32(offset + 4);
  }
  return offset === bytes.length - SHA1_BYTES ? flagged : null;
}
