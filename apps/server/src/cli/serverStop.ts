import * as Effect from "effect/Effect";

let serverRunning = false;

export const markServerRunning = Effect.sync(() => {
  serverRunning = true;
});

export const isServerRunning = () => serverRunning;
