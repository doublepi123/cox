import type {
  PiRpcConnection,
  PiRpcRecord,
  PiRuntimeStatusEntry,
} from "@t3tools/provider-pi/server";
import * as Effect from "effect/Effect";

export const OMP_NATIVE_STATUS_PREFIX = "omp-native:";
const MAX_ADVISORS = 8;
const MAX_LABEL_CHARS = 48;
const MAX_STATUS_CHARS = 16;

function sliceCodePoints(value: string, max: number): string {
  const codePoints = Array.from(value);
  return codePoints.length > max ? codePoints.slice(0, max).join("") : value;
}

function encodedKeyPart(value: string, maxChars: number, maxEncoded: number): string {
  let part = sliceCodePoints(value, maxChars);
  while (part.length > 0 && encodeURIComponent(part).length > maxEncoded)
    part = Array.from(part).slice(0, -1).join("");
  return encodeURIComponent(part);
}

function record(value: unknown): PiRpcRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as PiRpcRecord)
    : {};
}

function advisorModel(advisor: PiRpcRecord): string | undefined {
  const model = advisor.model;
  if (typeof model === "string" && model.trim().length > 0) return model.trim();
  const parsed = record(model);
  const provider = typeof parsed.provider === "string" ? parsed.provider.trim() : "";
  const id = typeof parsed.id === "string" ? parsed.id.trim() : "";
  if (provider.length > 0 && id.length > 0) return `${provider}/${id}`;
  if (typeof advisor.name === "string" && advisor.name.trim().length > 0)
    return advisor.name.trim();
  return undefined;
}

export const readOmpNativeStatus = Effect.fn("OmpNativeStatus.read")(function* (
  connection: PiRpcConnection,
) {
  const state = record(yield* connection.request({ type: "get_state" }));
  const statuses: Array<PiRuntimeStatusEntry> = [];
  if (state.planModeEnabled === true) {
    statuses.push({ key: `${OMP_NATIVE_STATUS_PREFIX}plan`, text: "Plan mode" });
  }
  const fastActive =
    state.fastModeActive === true ||
    (state.fastModeActive === undefined && state.fastModeEnabled === true);
  if (fastActive) {
    statuses.push({ key: `${OMP_NATIVE_STATUS_PREFIX}fast`, text: "Fast active" });
  }
  if (state.extendedContextEnabled === true) {
    statuses.push({ key: `${OMP_NATIVE_STATUS_PREFIX}long-context`, text: "Long context" });
  }
  if (state.slowModeEnabled === true) {
    statuses.push({ key: `${OMP_NATIVE_STATUS_PREFIX}slow`, text: "Slow mode active" });
  }
  if (state.computerActive === true) {
    statuses.push({ key: `${OMP_NATIVE_STATUS_PREFIX}computer`, text: "Computer use active" });
  }
  if (state.dictationAvailable === true) {
    statuses.push({ key: `${OMP_NATIVE_STATUS_PREFIX}dictation`, text: "Dictation available" });
  }
  const advisors = state.advisors;
  if (state.advisorEnabled === true && Array.isArray(advisors)) {
    if (advisors.length === 0) {
      statuses.push({ key: `${OMP_NATIVE_STATUS_PREFIX}advisor-empty`, text: "Advisor: no model" });
    }
    for (const value of advisors.slice(0, MAX_ADVISORS)) {
      const advisor = record(value);
      const model = advisorModel(advisor);
      if (model === undefined) continue;
      const label = sliceCodePoints(model, MAX_LABEL_CHARS);
      const rawStatus =
        typeof advisor.status === "string" && advisor.status.trim().length > 0
          ? advisor.status.trim()
          : "running";
      const status = sliceCodePoints(rawStatus, MAX_STATUS_CHARS);
      statuses.push({
        key: `${OMP_NATIVE_STATUS_PREFIX}advisor:${encodedKeyPart(model, MAX_LABEL_CHARS, 160)}:${encodedKeyPart(status, MAX_STATUS_CHARS, 32)}`,
        text: status === "running" ? `Advisor: ${label}` : `Advisor: ${label} (${status})`,
      });
    }
  }
  return statuses;
});
