import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadFamily,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const environmentId = EnvironmentId.make("subagents-family-environment");
const threadId = ThreadId.make("subagents-family-parent");

const projectionAtom = Atom.make<unknown>(null);
const shellsAtom = Atom.make<ReadonlyArray<OrchestrationV2ThreadShell>>([]);
const familyAtom = Atom.make<AsyncResult.AsyncResult<OrchestrationV2ThreadFamily, unknown>>(
  AsyncResult.initial(true),
);
const mountAtom = Atom.make(null);

import {
  environmentThreadDetails,
  environmentThreadShells,
  threadFamilies,
} from "../../state/threads";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import { act, render } from "../../../test/render";
import { setLanguagePreference } from "../../i18n";
import { ThreadSubagentsPanel } from "./ThreadSubagentsPanel";

function agent(overrides: Partial<OrchestrationV2Subagent> = {}): OrchestrationV2Subagent {
  return {
    id: NodeId.make("review"),
    threadId,
    runId: null,
    parentNodeId: NodeId.make("parent-node"),
    origin: "app_owned",
    createdBy: "user",
    driver: ProviderDriverKind.make("omo"),
    providerInstanceId: ProviderInstanceId.make("omo-native"),
    providerThreadId: null,
    childThreadId: ThreadId.make("child"),
    nativeTaskRef: null,
    prompt: "Review the changes",
    title: "Review task",
    model: null,
    status: "running",
    result: null,
    startedAt: DateTime.makeUnsafe("2026-11-01T00:00:00Z"),
    completedAt: null,
    updatedAt: DateTime.makeUnsafe("2026-11-01T00:02:00Z"),
    ...overrides,
  };
}

function shell(id: ThreadId): OrchestrationV2ThreadShell {
  return {
    id,
    status: "idle",
    activityRunStatus: null,
    lineage: {
      rootThreadId: threadId,
      parentThreadId: threadId,
      relationshipToParent: "subagent",
    },
    updatedAt: DateTime.makeUnsafe("2026-11-01T00:00:00Z"),
    createdAt: DateTime.makeUnsafe("2026-11-01T00:00:00Z"),
  } as OrchestrationV2ThreadShell;
}

it("keeps ended children without a loaded family and drops only gone settled children once it settles", async () => {
  setLanguagePreference("en");
  using _language = {
    [Symbol.dispose]() {
      setLanguagePreference("en");
    },
  };
  using _projection = vi
    .spyOn(environmentThreadDetails, "quietThreadAtom")
    .mockReturnValue(projectionAtom as never);
  using _shells = vi
    .spyOn(environmentThreadShells, "descendantSubagentsAtom")
    .mockReturnValue(shellsAtom as never);
  using _family = vi.spyOn(threadFamilies, "familyAtom").mockReturnValue(familyAtom as never);
  using _mount = vi.spyOn(threadFamilies, "mountAtom").mockReturnValue(mountAtom as never);
  const goneChild = ThreadId.make("child-gone");
  const runningChild = ThreadId.make("child-running");
  const presentChild = ThreadId.make("child-present");
  const subagents = [
    agent({
      id: NodeId.make("gone"),
      origin: "provider_native",
      title: "Gone review",
      childThreadId: goneChild,
      status: "completed",
      completedAt: DateTime.makeUnsafe("2026-11-01T00:02:00Z"),
    }),
    agent({
      id: NodeId.make("running"),
      title: "Running review",
      childThreadId: runningChild,
      status: "running",
    }),
    agent({
      id: NodeId.make("present"),
      origin: "provider_native",
      title: "Present review",
      childThreadId: presentChild,
      status: "completed",
      completedAt: DateTime.makeUnsafe("2026-11-01T00:01:00Z"),
    }),
  ];
  appAtomRegistry.set(projectionAtom, { projection: { runs: [], subagents } });
  appAtomRegistry.set(shellsAtom, [shell(presentChild)]);
  appAtomRegistry.set(familyAtom, AsyncResult.initial(true));

  await using screen = await render(
    <AppAtomRegistryProvider>
      <ThreadSubagentsPanel environmentId={environmentId} threadId={threadId} />
    </AppAtomRegistryProvider>,
  );
  await expect
    .element(screen.getByLabelText("1 active subagents, 2 recent subagents"))
    .toBeVisible();
  expect(screen.container.textContent).toContain("Gone review");
  expect(screen.container.textContent).toContain("Running review");
  expect(screen.container.textContent).toContain("Present review");

  await act(() => {
    appAtomRegistry.set(
      familyAtom,
      AsyncResult.success({
        snapshotSequence: 2,
        threads: [],
      } satisfies OrchestrationV2ThreadFamily),
    );
  });
  await expect
    .element(screen.getByLabelText("1 active subagents, 1 recent subagents"))
    .toBeVisible();
  expect(screen.container.textContent).not.toContain("Gone review");
  expect(screen.container.textContent).toContain("Running review");
  expect(screen.container.textContent).toContain("Present review");
});
