import { sha256 } from "@noble/hashes/sha2";

export function textDigest(value: string): Uint8Array {
  return sha256(new TextEncoder().encode(value));
}
