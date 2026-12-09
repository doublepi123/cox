import { piRecordField as field, piRecordString as string } from "./rpc.ts";

interface NativeHistoryEntry {
  readonly parentId: string | null;
  readonly isLabel?: boolean;
  readonly message?: {
    readonly id: string;
    readonly role: "user" | "assistant";
    readonly text: string;
  };
}

export function readOmoHistoryEntry(value: unknown): [string, NativeHistoryEntry] | null {
  const id = string(value, "id");
  const parentId = field(value, "parentId");
  if (id === undefined || (parentId !== null && typeof parentId !== "string")) return null;
  const message = field(value, "message");
  const role = string(message, "role");
  if (field(value, "type") === "label") return [id, { parentId, isLabel: true }];
  if (field(value, "type") !== "message" || (role !== "user" && role !== "assistant")) {
    return [id, { parentId }];
  }
  const content = field(message, "content");
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .map((block) => (field(block, "type") === "text" ? (string(block, "text") ?? "") : ""))
            .join("")
        : "";
  return [id, { parentId, ...(text.trim() === "" ? {} : { message: { id, role, text } }) }];
}

export type OmoHistoryEntry = NonNullable<ReturnType<typeof readOmoHistoryEntry>>;

export function projectOmoHistory(entries: readonly OmoHistoryEntry[], leafId: string | null) {
  const byId = new Map(entries);
  const messages: NonNullable<NativeHistoryEntry["message"]>[] = [];
  const visited = new Set<string>();
  let current = leafId;
  while (current !== null) {
    const entry = byId.get(current);
    if (entry === undefined || visited.has(current)) return null;
    visited.add(current);
    if (entry.message !== undefined) messages.push(entry.message);
    current = entry.parentId;
  }
  messages.reverse();
  const label = (text: string) => text.trim().replace(/\s+/g, " ").slice(0, 100);
  const visibleLeaf = messages.at(-1);
  const hasChildren = new Set(
    entries.flatMap(([, entry]) =>
      entry.parentId === null || entry.isLabel ? [] : [entry.parentId],
    ),
  );
  const visibleAncestors = new Map<string, NonNullable<NativeHistoryEntry["message"]>>();
  const tips = new Map<string, { entryId: string; label: string }>();
  for (const [id, entry] of entries) {
    if (entry.isLabel) continue;
    const visible =
      entry.message ?? (entry.parentId === null ? undefined : visibleAncestors.get(entry.parentId));
    if (visible === undefined) continue;
    visibleAncestors.set(id, visible);
    if (!hasChildren.has(id) && visible.id !== visibleLeaf?.id) {
      tips.set(visible.id, { entryId: id, label: label(visible.text) });
    }
  }
  const branches = [...tips.values()];
  if (leafId !== null && visibleLeaf !== undefined) {
    branches.unshift({ entryId: leafId, label: label(visibleLeaf.text) });
  }
  return { messages, branches, canContinue: visibleLeaf?.role === "assistant" };
}

type OmoHistorySnapshot = {
  readonly leafId: string | null;
  readonly messages: ReadonlyArray<NonNullable<NativeHistoryEntry["message"]>>;
};

export function matchesOmoHistoryLeaf(input: {
  readonly expectedLeafId: string | null;
  readonly current: OmoHistorySnapshot;
  readonly previous: OmoHistorySnapshot | undefined;
}): boolean {
  if (input.current.leafId === input.expectedLeafId) return true;
  if (input.expectedLeafId === null) return false;
  if (
    input.previous === undefined ||
    input.previous.leafId !== input.expectedLeafId ||
    input.previous.messages.length !== input.current.messages.length
  )
    return false;
  return input.previous.messages.every((message, index) => {
    const current = input.current.messages[index];
    return (
      current !== undefined &&
      current.id === message.id &&
      current.role === message.role &&
      current.text === message.text
    );
  });
}

export function readOmoHistoryTree(value: unknown): {
  readonly entries: ReadonlyArray<OmoHistoryEntry>;
  readonly leafId: string | null;
} | null {
  const tree = field(value, "tree");
  const leafId = field(value, "leafId");
  if (!Array.isArray(tree) || (leafId !== null && typeof leafId !== "string")) return null;
  const pending: Array<unknown> = [...tree].reverse();
  const entries: OmoHistoryEntry[] = [];
  while (pending.length > 0) {
    const node = pending.pop();
    const entry = readOmoHistoryEntry(field(node, "entry"));
    const children = field(node, "children");
    if (entry === null || !Array.isArray(children)) return null;
    entries.push(entry);
    for (let index = children.length - 1; index >= 0; index--) pending.push(children[index]);
  }
  return { entries, leafId };
}

export async function archivedOmoBranchId(
  threadId: string,
  file: string,
  entryId: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([threadId, file, entryId]));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return "archive-" + Buffer.from(digest).toString("hex");
}
