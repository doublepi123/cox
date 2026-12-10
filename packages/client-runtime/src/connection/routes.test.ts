import { expect, it } from "vite-plus/test";
import { entry, target } from "./localTestFixtures.ts";
import {
  isDirectUploadConnection,
  connectionRoutes,
  connectionRouteKind,
  connectionRouteAddress,
} from "./routes.ts";
it("exposes only the co-hosted local route", () => {
  const routes = connectionRoutes(entry);
  expect(routes).toHaveLength(1);
  expect(routes[0]?.target).toEqual(target);
  expect(connectionRouteKind(routes[0]!)).toBe("loopback");
  expect(connectionRouteAddress(routes[0]!)).toBe(target.httpBaseUrl);
});

it("requires a loopback address, tailnet route or server-confirmed peer for a large upload", () => {
  const direct = (host: string, tailscale = false) =>
    isDirectUploadConnection({ target, httpBaseUrl: `http://${host}/` }, tailscale);
  expect(direct("127.0.0.1")).toBe(true);
  expect(direct("100.101.102.103")).toBe(true);
  expect(direct("desk.tail1234.ts.net")).toBe(true);
  expect(direct("192.168.1.10")).toBe(false);
  expect(direct("desk")).toBe(false);
  expect(direct("desk", true)).toBe(true);
  expect(isDirectUploadConnection(null)).toBe(false);
});
