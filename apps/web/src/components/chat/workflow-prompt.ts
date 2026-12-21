import type { ComposerWorkflow } from "@t3tools/contracts";

export function toggleOmpWorkflow(
  value: ComposerWorkflow | undefined,
  key: "omp-orchestrate" | "omp-workflowz",
): ComposerWorkflow | undefined {
  if (value === key) return undefined;
  if (value === "omp-both") return key === "omp-orchestrate" ? "omp-workflowz" : "omp-orchestrate";
  return value === "omp-workflowz" || value === "omp-orchestrate" ? "omp-both" : key;
}
