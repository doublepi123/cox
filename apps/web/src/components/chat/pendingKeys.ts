import { detectPastedSecrets } from "@t3tools/client-runtime/secret-request";
import type { SecretReference } from "@t3tools/contracts";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

export type PendingKey = {
  readonly name: string;
  readonly source: { readonly value: string } | { readonly reference: SecretReference };
};

const empty: readonly PendingKey[] = [];
const keys = create<ReadonlyMap<string, readonly PendingKey[]>>(() => new Map());

export const getPendingKeys = (owner: string) => keys.getState().get(owner) ?? empty;
export const hasPendingKeys = (owner: string) => keys.getState().has(owner);
export const usePendingKeys = (owner: string) => keys((state) => state.get(owner) ?? empty);
export const usePendingKeyOwners = () => keys(useShallow((state) => new Set(state.keys())));

export function setPendingKeys(owner: string, entries: readonly PendingKey[]) {
  if (!entries.length && !hasPendingKeys(owner)) return;
  const next = new Map(keys.getState());
  if (entries.length) next.set(owner, entries);
  else next.delete(owner);
  keys.setState(next, true);
}

export function clearPendingKeysWhere(matches: (owner: string) => boolean) {
  for (const owner of keys.getState().keys()) {
    if (matches(owner)) setPendingKeys(owner, empty);
  }
}

function appendPendingKeys(owner: string, incoming: readonly PendingKey[], prompt: string) {
  const entries = [...getPendingKeys(owner)];
  const names = new Set(entries.map((entry) => entry.name));
  for (const secret of incoming) {
    let name = secret.name;
    for (let i = 2; names.has(name) || prompt.includes(`${name} (secretRef:`); i++) {
      const suffix = `_${i}`;
      name = secret.name.slice(0, 64 - suffix.length) + suffix;
    }
    names.add(name);
    entries.push({ name, source: secret.source });
  }
  return entries;
}

export function movePendingKeys(source: string, target: string, prompt: string) {
  const incoming = getPendingKeys(source);
  if (!incoming.length || source === target) return false;
  const next = new Map(keys.getState());
  next.delete(source);
  next.set(target, appendPendingKeys(target, incoming, prompt));
  keys.setState(next, true);
  return true;
}

export function stagePastedKeys(owner: string, text: string, prompt: string) {
  const paste = detectPastedSecrets(text);
  if (!paste) return null;
  const incoming = paste.secrets.map(({ name, value }) => ({ name, source: { value } }));
  setPendingKeys(owner, appendPendingKeys(owner, incoming, prompt));
  return paste.text;
}
