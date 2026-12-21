import { RegistryContext } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type AuthEnvironmentScope,
  type AuthSessionState,
  type KnowledgeEntry,
  type KnowledgeSnapshot,
} from "@t3tools/contracts";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { GUEST_PAGE_PATH } from "~/guestPage";
import { environmentSession } from "~/state/session";
import { environmentThreadShells } from "~/state/threads";
import { render } from "../../../test/render";
import { KnowledgeLauncher } from "./KnowledgeLauncher";
import {
  SaveKnowledgeButton,
  SaveKnowledgeDialogView,
  SaveKnowledgeProvider,
  type SaveDialogKnowledge,
} from "./SaveKnowledgeButton";
import { useKnowledgeRequest } from "./knowledgeEvents";

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const threadRef = { environmentId, threadId: ThreadId.make("thread") };
const source = { threadId: threadRef.threadId, messageId: "message" };
const body = "# Release notes\nKeep this line.";

function messageSession(permissions: readonly AuthEnvironmentScope[], guest = false) {
  const session: AuthSessionState = {
    authenticated: true,
    auth: {
      policy: "loopback-browser",
      loginMode: "local",
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "session",
    },
    permissions: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope, ...permissions],
  };
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(
        environmentSession.sessionStateAtom(environmentId),
        AsyncResult.success(session),
      ),
      Atom.initialValue(environmentThreadShells.threadWorkspaceAtom(threadRef), {
        projectId,
        worktreePath: null,
      }),
    ],
  });
  let reads = 0;
  registry.onNodeAdded = ({ atom }) => {
    if (atom.label?.[0].startsWith("environment-data:projects:knowledge:")) reads++;
  };
  const url = window.location.href;
  const state: unknown = window.history.state;
  if (guest) window.history.replaceState(state, "", GUEST_PAGE_PATH);
  return {
    registry,
    get reads() {
      return reads;
    },
    [Symbol.dispose]() {
      if (guest) window.history.replaceState(state, "", url);
      registry.dispose();
      useKnowledgeRequest.setState({ request: null });
    },
  };
}

it.each([
  { mode: "thread-only", permissions: [], guest: false, canRead: false },
  { mode: "read-only", permissions: [AuthFilesystemReadScope], guest: false, canRead: true },
  {
    mode: "guest",
    permissions: [AuthFilesystemReadScope, AuthFilesystemWriteScope],
    guest: true,
    canRead: false,
  },
] as const)(
  "hides save in $mode mode without reading notes",
  async ({ permissions, guest, canRead }) => {
    const { innerWidth, innerHeight } = window;
    await using _viewport = { [Symbol.asyncDispose]: () => page.viewport(innerWidth, innerHeight) };
    await page.viewport(1280, 800);
    using session = messageSession(permissions, guest);
    await using screen = await render(
      <RegistryContext value={session.registry}>
        <KnowledgeLauncher environmentId={environmentId} projectId={projectId} threadId={null} />
        <SaveKnowledgeProvider threadRef={threadRef}>
          <SaveKnowledgeButton variant="message" messageId={source.messageId} body={body} />
        </SaveKnowledgeProvider>
      </RegistryContext>,
      { router: false },
    );
    const launcher = screen.getByRole("button", { name: "Project knowledge" });
    if (canRead) await expect.element(launcher).toBeVisible();
    else expect(launcher).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save as project note" })).not.toBeInTheDocument();
    expect(session.reads).toBe(0);
  },
);

it("opens the new note when the same message was already saved and preserves its local source", async () => {
  const previous: KnowledgeEntry = {
    id: "1f024cd3-b815-4d03-a417-9ad8eda1135f",
    kind: "note",
    title: "Release notes",
    body,
    source,
    category: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    author: "user",
    planId: null,
    dependsOn: [],
    priority: "normal",
    done: false,
    threadId: null,
    personal: false,
    shared: false,
    comments: [],
  };
  const saved = { ...previous, id: "b817491c-fbe1-402f-a7dd-9ef97444d86e" };
  const snapshot: KnowledgeSnapshot = {
    revision: "before",
    entries: [previous],
    pins: [],
    memoryEnabled: false,
    repositoryEnabled: true,
    toolsEnabled: true,
  };
  using session = messageSession([AuthFilesystemReadScope, AuthFilesystemWriteScope]);
  const mutate = vi.fn<SaveDialogKnowledge["mutate"]>();
  mutate.mockResolvedValue({ ...snapshot, revision: "after", entries: [previous, saved] });
  const read = vi.fn<(environmentId: EnvironmentId, projectId: ProjectId) => SaveDialogKnowledge>();
  read.mockReturnValue({
    data: snapshot,
    canWrite: true,
    saving: false,
    error: null,
    mutate,
    refresh: vi.fn(),
  });
  await using screen = await render(
    <RegistryContext value={session.registry}>
      <SaveKnowledgeProvider
        threadRef={threadRef}
        dialog={(props) => (
          <SaveKnowledgeDialogView
            {...props}
            knowledge={read(props.draft.threadRef.environmentId, props.draft.projectId)}
          />
        )}
      >
        <SaveKnowledgeButton variant="message" messageId={source.messageId} body={body} />
      </SaveKnowledgeProvider>
    </RegistryContext>,
    { router: false },
  );
  const save = screen.getByRole("button", { name: "Save as project note" });
  await expect.element(save).toBeVisible();
  expect(session.reads).toBe(0);
  expect(read).not.toHaveBeenCalled();
  await save.click();
  await expect
    .element(
      page.getByText(
        "This note will be saved in the repository. The link to this message stays local.",
      ),
    )
    .toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  expect(read).toHaveBeenCalledWith(environmentId, projectId);
  expect(mutate).toHaveBeenCalledWith(
    { type: "create", fields: { kind: "note", title: "Release notes", body, source } },
    snapshot.revision,
  );
  await expect
    .poll(() => useKnowledgeRequest.getState().request)
    .toEqual({
      environmentId,
      projectId,
      entryId: saved.id,
    });
});
