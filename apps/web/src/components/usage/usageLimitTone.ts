export type UsageTone = "error" | "warning" | null;

export function limitTone(left: number): UsageTone {
  if (left <= 10) return "error";
  if (left <= 20) return "warning";
  return null;
}
