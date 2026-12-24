import { expect, it } from "vite-plus/test";
import { entry } from "./localTestFixtures.ts";
import { AVAILABLE_CONNECTION_STATE } from "./model.ts";
import {
  connectionCatalogDisplayUrl,
  environmentMcpUrl,
  localEnvironmentMcpUrl,
  presentConnectionState,
} from "./presentation.ts";
it("presents local server URLs", () => {
  expect(connectionCatalogDisplayUrl(entry)).toBe(entry.target.httpBaseUrl);
  expect(environmentMcpUrl({ entry })).toBe(`${entry.target.httpBaseUrl}/mcp`);
});
it.each([
  ["http://127.0.0.1:3773", "http://127.0.0.1:3773/mcp"],
  ["http://192.168.4.53:3773", null],
  ["https://cox.example.test", "https://cox.example.test/mcp"],
])("offers the MCP URL for %s when agents can sign in", (httpBaseUrl, expected) => {
  expect(
    localEnvironmentMcpUrl({ entry: { ...entry, target: { ...entry.target, httpBaseUrl } } }),
  ).toBe(expected);
});
it("keeps retry available after a lost session resets the attempt counter", () => {
  const firstAttempt = {
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    phase: "connecting" as const,
    attempt: 1,
  };
  expect(presentConnectionState({ ...firstAttempt, generation: 1 }).phase).toBe("connecting");
  expect(presentConnectionState({ ...firstAttempt, generation: 2 })).toMatchObject({
    phase: "reconnecting",
    error: null,
  });
});
it("presents local connection status", () => {
  expect(presentConnectionState({ ...AVAILABLE_CONNECTION_STATE, phase: "connected" }).phase).toBe(
    "connected",
  );
  expect(
    presentConnectionState({ ...AVAILABLE_CONNECTION_STATE, network: "offline", phase: "offline" })
      .phase,
  ).toBe("offline");
});
