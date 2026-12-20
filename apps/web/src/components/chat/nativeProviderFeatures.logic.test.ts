import { describe, expect, it } from "vite-plus/test";

import {
  projectionSupportsNativeSubagentConsole,
  providerSessionSupportsNativeSubagentConsole,
  subagentInstanceSupportsNativeConsole,
  threadSupportsNativeHandoff,
} from "./nativeProviderFeatures.logic";

describe("native provider feature capabilities", () => {
  it("gates the subagent console by capability and keeps the legacy OMO fallback", () => {
    expect(
      providerSessionSupportsNativeSubagentConsole({
        driver: "omp",
        capabilities: { subagents: { supportsNativeSubagentConsole: true } },
      }),
    ).toBe(true);
    expect(
      providerSessionSupportsNativeSubagentConsole({
        driver: "omp",
        capabilities: { subagents: { supportsNativeSubagentConsole: false } },
      }),
    ).toBe(false);
    expect(providerSessionSupportsNativeSubagentConsole({ driver: "omo" })).toBe(true);
    expect(providerSessionSupportsNativeSubagentConsole({ driver: "omp" })).toBe(false);
    expect(providerSessionSupportsNativeSubagentConsole(null)).toBe(false);
    expect(
      subagentInstanceSupportsNativeConsole({
        driver: "omp",
        providerInstanceId: "omp-native",
        projection: {
          providerSessions: [
            {
              driver: "omp",
              providerInstanceId: "omp-native",
              capabilities: { subagents: { supportsNativeSubagentConsole: true } },
            },
          ],
        },
      }),
    ).toBe(true);
    expect(
      subagentInstanceSupportsNativeConsole({
        driver: "omp",
        providerInstanceId: "omp-native",
        projection: {
          providerSessions: [
            {
              driver: "omp",
              providerInstanceId: "omp-native",
              capabilities: { subagents: { supportsNativeSubagentConsole: false } },
            },
          ],
        },
      }),
    ).toBe(false);
    expect(
      subagentInstanceSupportsNativeConsole({
        driver: "omo",
        providerInstanceId: "omo-native",
        projection: null,
      }),
    ).toBe(true);
    expect(
      subagentInstanceSupportsNativeConsole({
        driver: "omp",
        providerInstanceId: "omp-native",
        projection: null,
      }),
    ).toBe(false);
    expect(projectionSupportsNativeSubagentConsole(null)).toBe(true);
    expect(
      projectionSupportsNativeSubagentConsole(
        {
          providerSessions: [
            {
              driver: "omo",
              providerInstanceId: "omo-native",
              capabilities: { subagents: { supportsNativeSubagentConsole: false } },
            },
          ],
        },
        "omo-native",
      ),
    ).toBe(false);
  });

  it("gates native handoff on the active provider session capability", () => {
    const projection = (supportsNativeHandoff?: boolean) => ({
      thread: { activeProviderThreadId: "provider-thread" },
      providerThreads: [{ id: "provider-thread", providerSessionId: "session" }],
      providerSessions: [
        {
          id: "session",
          capabilities:
            supportsNativeHandoff === undefined ? {} : { context: { supportsNativeHandoff } },
        },
      ],
    });
    expect(threadSupportsNativeHandoff(projection(true))).toBe(true);
    expect(threadSupportsNativeHandoff(projection(false))).toBe(false);
    expect(threadSupportsNativeHandoff(projection())).toBe(false);
    expect(threadSupportsNativeHandoff(null)).toBe(false);
    expect(
      threadSupportsNativeHandoff({
        thread: { activeProviderThreadId: "provider-thread" },
        providerThreads: [{ id: "provider-thread", providerSessionId: null }],
        providerSessions: [],
      }),
    ).toBe(false);
  });
});
