import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { HttpServerResponse } from "effect/http";

export const eventStreamResponse = <A, E, E2>(
  events: Stream.Stream<A, E>,
  encode: (event: A) => Effect.Effect<string, E2>,
) =>
  HttpServerResponse.stream(
    events.pipe(
      Stream.mapEffect(encode),
      Stream.map((event) => `data: ${event}\n\n`),
      Stream.encodeText,
    ),
    {
      contentType: "text/event-stream",
      headers: {
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    },
  );
