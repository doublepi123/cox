export * from "./errorTrace.ts";
export * from "./git.ts";
export * from "./orchestration.ts";
export * from "./safeLog.ts";
export * from "./transport.ts";

export function thrownErrorMessage(error: unknown, fallback = "Unknown error"): string {
  if (error instanceof Error && error.message.trim().length > 0) return error.message;
  if (typeof error === "string" && error.trim().length > 0) return error;
  return fallback;
}
