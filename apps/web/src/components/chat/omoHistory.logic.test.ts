import { describe, expect, it } from "vite-plus/test";

import {
  omoHistoryAssistantEntryId,
  omoHistoryBranchNeighbor,
  orderOmoHistoryBranches,
  threadSupportsOmoHistory,
} from "./omoHistory.logic";

type Projection = NonNullable<Parameters<typeof threadSupportsOmoHistory>[0]>;

function projection(input: {
  readonly driver?: string;
  readonly nativeThreadId?: string | null;
  readonly providerSessionId?: string | null;
  readonly session?: { readonly canUseOmoHistory?: boolean } | null;
}): Projection {
  const providerSessionId =
    input.providerSessionId === undefined ? "session-1" : input.providerSessionId;
  return {
    thread: { activeProviderThreadId: "provider-thread-1" },
    providerThreads: [
      {
        id: "provider-thread-1",
        driver: input.driver ?? "omo",
        providerSessionId,
        nativeThreadRef:
          input.nativeThreadId === null
            ? null
            : {
                driver: input.driver ?? "omo",
                nativeId: input.nativeThreadId ?? "/sessions/one.jsonl",
                strength: "strong",
              },
      },
    ],
    providerSessions:
      input.session === null || providerSessionId === null
        ? []
        : [
            {
              id: providerSessionId,
              capabilities: {
                threads:
                  input.session?.canUseOmoHistory === undefined
                    ? {}
                    : { canUseOmoHistory: input.session.canUseOmoHistory },
              },
            },
          ],
  } as never;
}

describe("threadSupportsOmoHistory", () => {
  it("follows the live session capability of the active provider thread", () => {
    expect(threadSupportsOmoHistory(projection({ session: { canUseOmoHistory: true } }))).toBe(
      true,
    );
    expect(threadSupportsOmoHistory(projection({ session: { canUseOmoHistory: false } }))).toBe(
      false,
    );
    expect(threadSupportsOmoHistory(projection({ session: {} }))).toBe(false);
  });

  it("stays reachable after the session detaches when the OMO session file persists", () => {
    expect(threadSupportsOmoHistory(projection({ session: null }))).toBe(true);
    expect(threadSupportsOmoHistory(projection({ session: null, nativeThreadId: null }))).toBe(
      false,
    );
    expect(threadSupportsOmoHistory(projection({ session: null, driver: "pi" }))).toBe(false);
    expect(threadSupportsOmoHistory(projection({ providerSessionId: null }))).toBe(false);
    expect(threadSupportsOmoHistory(null)).toBe(false);
  });

  it("gates Oh My Pi history on the live session capability and persisted session file", () => {
    expect(
      threadSupportsOmoHistory(projection({ driver: "omp", session: { canUseOmoHistory: true } })),
    ).toBe(true);
    expect(
      threadSupportsOmoHistory(projection({ driver: "omp", session: { canUseOmoHistory: false } })),
    ).toBe(false);
    expect(threadSupportsOmoHistory(projection({ driver: "omp", session: {} }))).toBe(false);
    expect(threadSupportsOmoHistory(projection({ driver: "omp", session: null }))).toBe(true);
    expect(
      threadSupportsOmoHistory(projection({ driver: "omp", session: null, nativeThreadId: null })),
    ).toBe(false);
    expect(threadSupportsOmoHistory(projection({ driver: "omp", providerSessionId: null }))).toBe(
      false,
    );
  });

  it("never offers session history for Pi", () => {
    expect(
      threadSupportsOmoHistory(projection({ driver: "pi", session: { canUseOmoHistory: true } })),
    ).toBe(false);
    expect(threadSupportsOmoHistory(projection({ driver: "pi", session: null }))).toBe(false);
  });
});

describe("omoHistoryAssistantEntryId", () => {
  const reply = (nativeItemRef: unknown, type = "assistant_message") =>
    ({ type, nativeItemRef }) as Parameters<typeof omoHistoryAssistantEntryId>[0];

  it("reads only replies whose native ref is marked as an OMO session entry", () => {
    expect(
      omoHistoryAssistantEntryId(
        reply({
          driver: "pi",
          nativeId: "entry-7",
          strength: "strong",
          fingerprint: "omo-session-entry",
        }),
      ),
    ).toBe("entry-7");
    expect(
      omoHistoryAssistantEntryId(reply({ driver: "omo", nativeId: "entry-7", strength: "strong" })),
    ).toBeNull();
    expect(omoHistoryAssistantEntryId(reply(null))).toBeNull();
    expect(
      omoHistoryAssistantEntryId(
        reply(
          {
            driver: "omo",
            nativeId: "entry-1",
            strength: "strong",
            fingerprint: "omo-session-entry",
          },
          "user_message",
        ),
      ),
    ).toBeNull();
  });
});

describe("branch tips", () => {
  const branches = (...ids: ReadonlyArray<string>) =>
    ids.map((entryId) => ({ entryId, label: entryId }));

  it("keeps the first-seen order while the current tip moves", () => {
    const first = orderOmoHistoryBranches([], branches("a", "b", "c"));
    expect(first).toEqual(["a", "b", "c"]);
    expect(orderOmoHistoryBranches(first, branches("b", "a", "c", "d"))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(orderOmoHistoryBranches(first, branches("c", "a"))).toEqual(["a", "c"]);
  });

  it("cycles both ways and starts from either end without an active tip", () => {
    const order = ["a", "b", "c"];
    expect(omoHistoryBranchNeighbor(order, "a", 1)).toBe("b");
    expect(omoHistoryBranchNeighbor(order, "c", 1)).toBe("a");
    expect(omoHistoryBranchNeighbor(order, "a", -1)).toBe("c");
    expect(omoHistoryBranchNeighbor(order, null, 1)).toBe("a");
    expect(omoHistoryBranchNeighbor(order, "hidden-leaf", -1)).toBe("c");
    expect(omoHistoryBranchNeighbor(["a"], "a", 1)).toBeNull();
    expect(omoHistoryBranchNeighbor([], null, 1)).toBeNull();
  });
});
