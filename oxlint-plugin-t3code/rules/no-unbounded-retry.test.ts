import { describe } from "@effect/vitest";

import { createOxlintRuleHarness } from "../test/utils.ts";

const rule = createOxlintRuleHarness("t3code/no-unbounded-retry");

describe("t3code/no-unbounded-retry", () => {
  rule.invalid(
    "reports an unbounded stream without a subscription owner",
    `
      import { Stream, Schedule } from "effect";
      source.pipe(Stream.retry(Schedule.exponential("1 second")));
    `,
  );

  rule.valid(
    "allows a stream whose lifetime is controlled by subscription replacement",
    `
      import { Stream, Schedule, SubscriptionRef } from "effect";
      SubscriptionRef.changes(active).pipe(
        Stream.switchMap(s => s.pipe(Stream.retry(Schedule.exponential("1 second")))),
      );
    `,
  );

  rule.invalid(
    "requires the limit to be applied, not merely referenced",
    `
      import { Effect, Schedule } from "effect";
      Effect.retry(Schedule.spaced("1 second").pipe(Schedule.upTo));
    `,
  );

  rule.invalid(
    "resolves aliased imports and chained policies without mistaking strings for limits",
    `
      import { Effect as E, Schedule as S } from "effect";
      const delay = S.exponential("1 second");
      const policy = { schedule: delay, while: () => Boolean("Schedule.recurs(1)") };
      E.retry(policy);
    `,
  );

  rule.invalid(
    "inspects the policy before the fallback handler",
    `
      import { Effect, Schedule } from "effect";
      Effect.retryOrElse(Schedule.forever, () => Effect.void);
    `,
  );

  rule.valid(
    "ignores unrelated objects and shadowed bindings",
    `
      import { Effect } from "effect";
      const Schedule = { spaced: () => ({}) };
      Effect.retry(Schedule.spaced());
    `,
  );

  rule.valid(
    "recognizes a bounded schedule step stored in a constant",
    `
      import { Effect, Schedule } from "effect";
      const cap = Schedule.recurs(2);
      Effect.retry(Schedule.spaced("1 second").pipe(Schedule.both(cap)));
    `,
  );

  rule.invalid(
    "reports a schedule that recurs forever",
    `
      import * as Effect from "effect/Effect";
      import * as Schedule from "effect/Schedule";

      declare const connect: Effect.Effect<void, Error>;

      export const program = connect.pipe(Effect.retry(Schedule.spaced("1 second")));
    `,
  );

  rule.invalid(
    "follows a const schedule in a policy object",
    `
      import * as Effect from "effect/Effect";
      import * as Schedule from "effect/Schedule";

      declare const connect: Effect.Effect<void, Error>;
      const BACKOFF = Schedule.exponential("100 millis");

      export const program = connect.pipe(Effect.retry({ schedule: BACKOFF, while: () => true }));
    `,
  );

  rule.valid(
    "allows a count or duration bound",
    `
      import * as Effect from "effect/Effect";
      import * as Schedule from "effect/Schedule";

      declare const connect: Effect.Effect<void, Error>;

      export const counted = connect.pipe(
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 3 }),
      );
      export const limited = connect.pipe(
        Effect.retry(Schedule.exponential("100 millis").pipe(Schedule.upTo({ duration: "1 minute" }))),
      );
    `,
  );

  rule.valid(
    "allows a later timeout in the same pipeline",
    `
      import * as Effect from "effect/Effect";
      import * as Schedule from "effect/Schedule";

      declare const connect: Effect.Effect<void, Error>;

      export const program = connect.pipe(
        Effect.retry(Schedule.spaced("1 second")),
        Effect.timeout("30 seconds"),
      );
      export const dataFirst = Effect.retry(connect, Schedule.spaced("1 second")).pipe(
        Effect.timeout("30 seconds"),
      );
    `,
  );

  rule.invalid(
    "does not take a later argument of an unrelated call for a timeout",
    `
      import * as Effect from "effect/Effect";
      import * as Schedule from "effect/Schedule";

      declare const connect: Effect.Effect<void, Error>;
      declare const first: <A>(a: A, b: unknown) => A;

      export const program = first(
        Effect.retry(connect, Schedule.spaced("1 second")),
        Effect.timeout("30 seconds"),
      );
    `,
  );
});
