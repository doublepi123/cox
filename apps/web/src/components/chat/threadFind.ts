import type {
  OrchestrationV2SearchThreadInput,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";

export type ThreadFindStart = NonNullable<OrchestrationV2SearchThreadInput["start"]>;
export type ThreadFindPositionReader = (query: string) => ThreadFindStart | undefined;

export function buildThreadFindInput({
  threadId,
  query,
  theme,
  start,
  offset,
  skills,
  serverSkills,
  providerInstanceId,
  noneSelectedLabel,
}: {
  readonly threadId: ThreadId;
  readonly query: string;
  readonly theme: "dark" | "light";
  readonly start: ThreadFindStart | undefined;
  readonly offset: number;
  readonly skills: readonly {
    readonly name: string;
    readonly displayName?: string | undefined;
  }[];
  readonly serverSkills: boolean;
  readonly providerInstanceId?: ProviderInstanceId | null | undefined;
  readonly noneSelectedLabel: string;
}): OrchestrationV2SearchThreadInput {
  return {
    threadId,
    query,
    theme,
    noneSelectedLabel,
    ...(start ? { start } : {}),
    ...(offset !== 0 ? { offset } : {}),
    ...(serverSkills
      ? providerInstanceId
        ? { providerInstanceId }
        : {}
      : {
          skills: skills.map(({ name, displayName }) => ({
            name,
            ...(displayName === undefined ? {} : { displayName }),
          })),
        }),
  };
}

export interface ThreadFindMatch {
  readonly entryId: string;
  readonly runId: RunId | null;
  readonly occurrence: number;
}

function clampThreadFindIndex(index: number, total: number): number {
  if (total <= 0 || !Number.isFinite(index) || index < 0) return 0;
  return Math.min(Math.trunc(index), total - 1);
}

export function stepThreadFindIndex(index: number, total: number, delta: number): number {
  if (total <= 0) return 0;
  const clamped = clampThreadFindIndex(index, total);
  return (((clamped + delta) % total) + total) % total;
}

export function formatThreadFindCount(index: number, total: number): string {
  return total <= 0 ? "0/0" : `${clampThreadFindIndex(index, total) + 1}/${total}`;
}
