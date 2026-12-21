import type { PiRpcRecord } from "@t3tools/provider-pi/server";
import { ompRecord } from "./framing.ts";

const FALLBACK = /; trying the next (?:preferred compaction )?method\.$/;
const NO_OP =
  /^(?:Already compacted|Nothing to (?:compact|shake)\b.*|Conversation is changing; cannot compact|[\w-]+ compaction would not reduce context\.)$/;

type InlineAction = "shake" | "spotlight";

interface InlineAttempt {
  readonly action: InlineAction;
  readonly overflow: boolean;
  counts?: { tokensBefore: number; estimatedTokensAfter?: number };
}

function inlineAction(action: unknown): action is InlineAction {
  return action === "shake" || action === "spotlight";
}

function tokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export class OmpCompactionFrames {
  private active: InlineAttempt | undefined;

  reset() {
    this.active = undefined;
  }

  start(record: PiRpcRecord) {
    this.active =
      record.type === "auto_compaction_start" && inlineAction(record.action)
        ? { action: record.action, overflow: record.reason === "overflow" }
        : undefined;
  }

  marker(value: unknown) {
    if (!this.active) return;
    const message = ompRecord(value);
    if (message.role !== "custom" || message.customType !== "idle-compaction-marker") return;
    const { method, tokensBefore, tokensAfter, tokensFreed } = ompRecord(message.details);
    if (method !== this.active.action || !tokenCount(tokensBefore)) return;
    const counts: InlineAttempt["counts"] = { tokensBefore };
    if (tokenCount(tokensAfter) && tokensAfter <= tokensBefore) {
      counts.estimatedTokensAfter = tokensAfter;
    } else if (tokenCount(tokensFreed) && tokensFreed <= tokensBefore) {
      counts.estimatedTokensAfter = tokensBefore - tokensFreed;
    }
    this.active.counts = counts;
  }

  mayRetryOverflow(record: PiRpcRecord): boolean {
    if (record.type !== "auto_compaction_end" || !this.active?.overflow) return false;
    const reason = typeof record.errorMessage === "string" ? record.errorMessage.trim() : "";
    return (
      this.active.action === record.action &&
      (record.result === null || record.result === undefined) &&
      record.aborted !== true &&
      record.skipped !== true &&
      record.willRetry !== true &&
      reason.length > 0 &&
      !FALLBACK.test(reason)
    );
  }

  finish(record: PiRpcRecord) {
    const active = this.active;
    this.reset();
    return record.type === "auto_compaction_end" && record.action === active?.action
      ? active
      : undefined;
  }
}

export function ompCompactionEvent(
  record: PiRpcRecord,
  frames?: OmpCompactionFrames,
  next?: PiRpcRecord,
): PiRpcRecord {
  switch (record.type) {
    case "manual_compaction_start":
    case "auto_compaction_start":
      frames?.start(record);
      return { ...record, type: "compaction_start" };
    case "message_start":
      frames?.marker(record.message);
      return record;
    case "manual_compaction_end":
    case "auto_compaction_end": {
      const attempt = frames?.finish(record);
      const end: PiRpcRecord = { ...record, type: "compaction_end" };
      if ((record.result !== null && record.result !== undefined) || record.aborted === true)
        return end;
      const automatic = record.type === "auto_compaction_end";
      const reason = typeof record.errorMessage === "string" ? record.errorMessage.trim() : "";
      if (
        automatic &&
        reason &&
        (FALLBACK.test(reason) ||
          (attempt?.overflow &&
            next?.type === "auto_compaction_start" &&
            next.reason === "overflow" &&
            typeof next.action === "string" &&
            next.action.trim().length > 0 &&
            next.action !== attempt.action))
      ) {
        end.coxCompactionTitle = "Context compaction fallback";
        end.result = { summary: reason, ...attempt?.counts };
      } else if (record.skipped === true && (!reason || NO_OP.test(reason))) {
        end.coxCompactionTitle = "Context compaction skipped";
        end.result = { summary: reason || "Nothing to compact" };
      } else if (automatic && inlineAction(record.action) && !reason) {
        end.coxCompactionTitle =
          record.action === "shake" ? "Context compacted · Shake" : "Context compacted · Spotlight";
        end.result = attempt?.counts ?? {};
      }
      return end;
    }
    default:
      return record;
  }
}
