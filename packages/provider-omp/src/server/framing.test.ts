import { describe, expect, it } from "@effect/vitest";
import { OmpFrameDecoder, OmpPromptFrames } from "./framing.ts";
import type { PiRpcRecord } from "@t3tools/provider-pi/server";

function chunks(value: PiRpcRecord): PiRpcRecord[] {
  const bytes = Buffer.from(JSON.stringify(value));
  const count = Math.ceil(bytes.length / (256 * 1024));
  return Array.from({ length: count }, (_, index) => ({
    type: "rpc_chunk",
    chunkId: "native-1",
    index,
    count,
    byteLength: bytes.length,
    data: bytes.subarray(index * 256 * 1024, (index + 1) * 256 * 1024).toString("base64"),
  }));
}

describe("OMP native approval responses", () => {
  it.each([
    [
      { confirmed: true, decision: "acceptForSession" },
      "Approve mcp__cox__delegate_task for this session",
    ],
    [{ confirmed: true, decision: "accept" }, "Approve"],
    [{ confirmed: false, decision: "decline" }, "Deny"],
    [{ cancelled: true, confirmed: true, decision: "acceptForSession" }, "Deny"],
  ])("preserves the native choice for %j", (response, value) => {
    const frames = new OmpPromptFrames();
    const request = frames.uiRequest({
      id: "approval",
      method: "select",
      title: "Allow tool: mcp__cox__delegate_task\nTask: first",
      options: ["Approve", "Approve mcp__cox__delegate_task for this session", "Deny"],
      timeout: 123,
    });
    expect(request).toMatchObject({ method: "confirm", nativeSessionApproval: true, timeout: 123 });
    expect(frames.uiResponse({ id: "approval", ...response })).toMatchObject({ value });
  });

  it("uses approval metadata and keeps the label fallback", () => {
    const frames = new OmpPromptFrames();
    const metadata = frames.uiRequest({
      id: "metadata",
      method: "select",
      approval: true,
      title: "Allow bash?",
      options: ["Approve Once", "Approve for this session", "Deny"],
    });
    expect(metadata).toMatchObject({ method: "confirm" });
    expect(metadata).not.toHaveProperty("nativeSessionApproval");
    expect(
      frames.uiResponse({ id: "metadata", confirmed: true, decision: "accept" }),
    ).toMatchObject({ value: "Approve Once" });
    const fallback = frames.uiRequest({
      id: "fallback",
      method: "select",
      title: "Allow bash?",
      options: ["Approve", "Deny"],
    });
    expect(fallback).toMatchObject({ method: "confirm" });
    const unrecognised = frames.uiRequest({
      id: "unrecognised",
      method: "select",
      approval: true,
      title: "Pick",
      options: ["Yes", "No"],
    });
    expect(unrecognised.method).toBe("select");
  });

  it("never converts plan approval selects to confirm", () => {
    const frames = new OmpPromptFrames();
    const plan = {
      id: "plan",
      method: "select",
      approval: true,
      title: 'Approve plan "Ship it" and start implementation?\n\n# Plan',
      options: ["Approve and execute", "Refine plan"],
      planFilePath: "/sessions/session/local/PLAN.md",
    };
    expect(frames.uiRequest(plan)).toEqual(plan);
    expect(frames.uiResponse({ id: "plan", value: "Refine plan" })).toEqual({
      id: "plan",
      value: "Refine plan",
    });
  });

  it("clears form and approval mappings on native cancel", () => {
    const frames = new OmpPromptFrames();
    frames.uiRequest({
      id: "approval",
      method: "select",
      approval: true,
      title: "Allow bash?",
      options: ["Approve", "Deny"],
    });
    frames.uiRequest({ id: "cancel", method: "cancel", targetId: "approval" });
    expect(
      frames.uiResponse({ id: "approval", confirmed: true, decision: "accept" }),
    ).not.toHaveProperty("value");
  });

  it("keeps nonapproval questions and their responses unchanged", () => {
    const frames = new OmpPromptFrames();
    const question = { id: "question", method: "select", options: ["One", "Two"] };
    expect(frames.uiRequest(question)).toEqual(question);
    const answer = { id: "question", value: "Two", extra: 1 };
    expect(frames.uiResponse(answer)).toEqual(answer);
  });
});

describe("OMP protocol v2 frames", () => {
  it("restores a large UTF-8 response without losing its request id", () => {
    const record = {
      type: "response",
      command: "get_messages",
      id: "t3-1",
      success: true,
      data: { text: "한글🙂".repeat(120_000) },
    };
    const decoder = new OmpFrameDecoder();
    const results = chunks(record).map((chunk) => decoder.push(chunk));
    expect(results.filter((result) => result !== undefined)).toEqual([record]);
  });

  it.each([
    { index: 1 },
    { count: 257 },
    { byteLength: 64 * 1024 * 1024 + 1 },
    { data: "AA=A" },
    { data: "AB==" },
  ])("rejects malformed native chunk metadata %j", (override) => {
    const decoder = new OmpFrameDecoder();
    expect(() =>
      decoder.push({
        type: "rpc_chunk",
        chunkId: "native",
        index: 0,
        count: 5,
        byteLength: 1024 * 1024,
        data: "YQ==",
        ...override,
      }),
    ).toThrow();
  });

  it("rejects interleaving and mismatched chunk owners", () => {
    const frames = chunks({ type: "message_end", text: "x".repeat(1024 * 1024) });
    const first = frames[0];
    const second = frames[1];
    if (first === undefined || second === undefined) throw new Error("fixture chunks missing");
    const interrupted = new OmpFrameDecoder();
    interrupted.push(first);
    expect(() => interrupted.push({ type: "agent_start" })).toThrow(/interrupted/);
    const mismatched = new OmpFrameDecoder();
    mismatched.push(first);
    expect(() => mismatched.push({ ...second, chunkId: "other" })).toThrow(/mismatch/);
  });
});
