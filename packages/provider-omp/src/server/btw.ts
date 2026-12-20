import type { PiRpcRecord } from "@t3tools/provider-pi/server";

const INJECT_OPEN = "<inject>";
const INJECT_CLOSE = "</inject>";

function isRecord(value: unknown): value is PiRpcRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function ompBtwInject(answer: string): string | undefined {
  const lastClose = answer.lastIndexOf(INJECT_CLOSE);
  if (lastClose === -1) return undefined;
  const open = answer.lastIndexOf(INJECT_OPEN, lastClose - INJECT_OPEN.length);
  if (open === -1) return undefined;
  const close = answer.indexOf(INJECT_CLOSE, open + INJECT_OPEN.length);
  if (close === -1) return undefined;
  const text = answer.slice(open + INJECT_OPEN.length, close).trim();
  return text.length > 0 ? text : undefined;
}

function latestBtwTurn(record: PiRpcRecord): PiRpcRecord {
  const followUps = Array.isArray(record.followUps) ? record.followUps : [];
  const latestCandidate = followUps.at(-1);
  return isRecord(latestCandidate) ? latestCandidate : record;
}

export function ompBtwRecordWithInject(record: PiRpcRecord): PiRpcRecord {
  const latest = latestBtwTurn(record);
  const inject =
    latest.status === "complete" && typeof latest.answer === "string"
      ? ompBtwInject(latest.answer)
      : undefined;
  if (inject === undefined) {
    if (record.inject === undefined) return record;
    const { inject: _inject, ...rest } = record;
    return rest;
  }
  return { ...record, inject };
}

export function ompBtwEnrichedRecords(
  records: ReadonlyArray<unknown>,
  injectSupported: boolean,
): ReadonlyArray<unknown> {
  if (!injectSupported) return records;
  return records.map((record) => (isRecord(record) ? ompBtwRecordWithInject(record) : record));
}

export function ompBtwFrame(event: PiRpcRecord): PiRpcRecord | undefined {
  if (event.type === "btw_delta") {
    if (typeof event.recordId !== "string" || typeof event.delta !== "string") return undefined;
    return {
      type: "extension_event",
      name: "cox.omp.btw.updated",
      data: { type: "btw_delta", recordId: event.recordId, delta: event.delta },
    };
  }
  if (event.type === "btw_record") {
    if (!isRecord(event.record)) return undefined;
    const record = ompBtwRecordWithInject(event.record);
    const inject =
      typeof event.inject === "string"
        ? event.inject
        : typeof record.inject === "string"
          ? record.inject
          : undefined;
    return {
      type: "extension_event",
      name: "cox.omp.btw.updated",
      data: {
        type: "btw_record",
        record: inject === undefined ? record : { ...record, inject },
        ...(inject === undefined ? {} : { inject }),
      },
    };
  }
  return undefined;
}
