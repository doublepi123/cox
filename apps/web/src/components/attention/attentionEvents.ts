import { create } from "zustand";
import type { EnvironmentId } from "@t3tools/contracts";

export const useAttention = create<{
  open: boolean;
  returning: boolean;
  environmentId: EnvironmentId | null;
  filter: string;
  resume: { key: string; top: number } | null;
}>(() => ({ open: false, returning: false, environmentId: null, filter: "", resume: null }));

export function openAttention(environmentId?: EnvironmentId | null) {
  useAttention.setState((s) => ({
    open: true,
    returning: false,
    resume: environmentId && s.environmentId !== environmentId ? null : s.resume,
    environmentId: environmentId ?? s.environmentId,
    filter: environmentId && s.environmentId !== environmentId ? "" : s.filter,
  }));
}
