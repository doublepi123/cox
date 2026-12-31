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
  useAttention.setState((s) => {
    const returning = s.returning && (!environmentId || s.environmentId === environmentId);
    return {
      open: true,
      returning: false,
      resume: returning ? s.resume : null,
      environmentId: environmentId ?? s.environmentId,
      filter: returning ? s.filter : "",
    };
  });
}
