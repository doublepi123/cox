import { describe, expect, it } from "vite-plus/test";
import * as DateTime from "effect/DateTime";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AssetCreateUrlResult, AttachmentCreateUploadUrlResult } from "./assets.ts";
import { ClientConnectionLossReport } from "./background.ts";
import { ORCHESTRATION_V2_WS_METHODS } from "./orchestrationV2.ts";
import { WS_METHODS, WsRpcGroup } from "./rpc.ts";

const lostAt = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const legacyConnectionLossReport = {
  reason: "probe_timeout",
  detail: "probe timed out",
  recovery: "reconnected" as const,
  network: "online" as const,
  connectedMs: 10_000,
  lastInboundAgeMs: 1_500,
  lostAt,
};

describe("WebSocket RPC contracts", () => {
  it("only accepts asset and upload URLs on their own server routes", () => {
    const decodeAsset = Schema.decodeUnknownExit(AssetCreateUrlResult);
    const decodeUpload = Schema.decodeUnknownExit(AttachmentCreateUploadUrlResult);
    const expiresAt = 10_000;

    expect(
      Exit.isSuccess(
        decodeAsset({ relativeUrl: "/api/assets/token.sig/my%20file.png", expiresAt }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decodeUpload({
          relativeUrl: "/api/attachments/upload/token.sig",
          expiresAt,
          attachmentId: "attachment",
        }),
      ),
    ).toBe(true);

    for (const relativeUrl of [
      "data:text/plain,hello",
      "file:///tmp/document",
      "https://other.example/document",
      "//other.example/document",
      "/api/assets/token/../../../other",
    ]) {
      expect(Exit.isFailure(decodeAsset({ relativeUrl, expiresAt }))).toBe(true);
      expect(
        Exit.isFailure(decodeUpload({ relativeUrl, expiresAt, attachmentId: "attachment" })),
      ).toBe(true);
    }
  });

  it("rejects server-internal commands sent to dispatchCommand", () => {
    const dispatchCommand = WsRpcGroup.requests.get(ORCHESTRATION_V2_WS_METHODS.dispatchCommand);
    if (dispatchCommand === undefined) throw new Error("dispatchCommand is not registered");
    const decode = Schema.decodeUnknownExit(dispatchCommand.payloadSchema);

    expect(
      Exit.isFailure(
        decode({
          type: "checkpoint.rollback.fail",
          commandId: "forged-rollback-failure",
          threadId: "thread-1",
          requestId: "rollback-1",
          message: "Forged failure.",
        }),
      ),
    ).toBe(true);
    expect(
      Exit.isSuccess(
        decode({
          type: "checkpoint.rollback",
          commandId: "rollback-1",
          threadId: "thread-1",
          scopeId: "scope-1",
          checkpointId: "checkpoint-1",
        }),
      ),
    ).toBe(true);
  });

  it("keeps legacy connection loss reports valid while accepting probe diagnostics", () => {
    const decode = Schema.decodeUnknownSync(ClientConnectionLossReport);

    expect(decode(legacyConnectionLossReport)).not.toHaveProperty("probe");
    expect(
      decode({ ...legacyConnectionLossReport, retransmissionTimeoutMs: 3_000 }),
    ).not.toHaveProperty("probe");

    const probe = {
      trigger: "application-active-long" as const,
      timeoutMs: 1_500,
      elapsedMs: 0,
      replacement: "pending" as const,
    };
    expect(decode({ ...legacyConnectionLossReport, probe })).toMatchObject({ probe });
  });

  it("rejects connection loss probes with invalid triggers, replacements, or timings", () => {
    const decode = Schema.decodeUnknownExit(ClientConnectionLossReport);
    const probe = {
      trigger: "application-active",
      timeoutMs: 1_500,
      elapsedMs: 250,
      replacement: "none",
    };

    expect(Exit.isSuccess(decode({ ...legacyConnectionLossReport, probe }))).toBe(true);
    for (const invalid of [
      { ...probe, trigger: "manual" },
      { ...probe, replacement: "resumed" },
      { ...probe, timeoutMs: -1 },
      { ...probe, timeoutMs: 1.5 },
      { ...probe, elapsedMs: -1 },
      { ...probe, elapsedMs: "250" },
      { trigger: probe.trigger, timeoutMs: probe.timeoutMs, elapsedMs: probe.elapsedMs },
      null,
    ]) {
      expect(Exit.isFailure(decode({ ...legacyConnectionLossReport, probe: invalid }))).toBe(true);
    }
  });

  it("lets the server pick a new worktree's folder", () => {
    const createWorktree = WsRpcGroup.requests.get(WS_METHODS.vcsCreateWorktree);
    if (createWorktree === undefined) throw new Error("vcs.createWorktree is not registered");
    const decode = Schema.decodeUnknownExit(createWorktree.payloadSchema);
    const request = { cwd: "/repo", refName: "main", newRefName: "feature/x" };

    expect(Exit.isSuccess(decode({ ...request, path: null }))).toBe(true);
    expect(Exit.isFailure(decode({ ...request, path: "/repo/.git/hooks" }))).toBe(true);
  });
});
