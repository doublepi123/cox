type Owner = "progress" | "complete" | "missing" | "blocked";
type Review = "pass" | "changes" | "refused";
type Round = { by: "owner"; action: Owner } | { by: "verify"; action: Review };
type Trace = readonly Round[];

function next(trace: Trace, limit: number): Round[] {
  if (trace.length >= limit) return [];
  const last = trace.at(-1)?.action;
  if (last === "blocked" || last === "pass" || last === "refused") return [];
  if (last === "complete") {
    return [
      { by: "verify", action: "pass" },
      { by: "verify", action: "changes" },
      { by: "verify", action: "refused" },
    ];
  }
  if (last === "changes" && limit - trace.length < 2) return [];
  if (trace.filter((step) => step.action === "missing").length > 1) return [];
  return [
    { by: "owner", action: "progress" },
    { by: "owner", action: "complete" },
    { by: "owner", action: "blocked" },
    { by: "owner", action: "missing" },
  ];
}

export function* deliveryTraces(limit: number, trace: Trace = []): Generator<Trace> {
  const choices = next(trace, limit);
  if (!choices.length) yield trace;
  for (const round of choices) yield* deliveryTraces(limit, [...trace, round]);
}
