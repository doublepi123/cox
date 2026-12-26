import { EnvironmentId, ProjectId, type PullRequestReviewThread } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { setLanguagePreference } from "~/i18n";
import { registerCommands } from "~/shortcuts/dispatcher";
import { act, render } from "../../../test/render";
import { RightPanelSheet } from "../RightPanelSheet";
import { PendingReviewCommentCard, ReviewThreadCard } from "./PullRequestReviewAnnotation";
import { usePullRequestReviewStore } from "./pullRequestReviewStore";
import { Collapsible, CollapsibleTrigger } from "../ui/collapsible";
import "~/index.css";

function isolateReviewDrafts() {
  const { commentBodies } = usePullRequestReviewStore.getState();
  usePullRequestReviewStore.setState({ commentBodies: {} });
  return { [Symbol.dispose]: () => usePullRequestReviewStore.setState({ commentBodies }) };
}

it("sets RTL direction on a pending review comment", async () => {
  const body = "שלום review";
  await using screen = await render(
    <PendingReviewCommentCard
      comment={{ id: "pending", path: "a.ts", position: { kind: "added", newLine: 1 }, body }}
      onRemove={() => {}}
    />,
  );
  await expect.element(screen.getByText(body)).toHaveAttribute("dir", "rtl");
});

const thread: PullRequestReviewThread = {
  id: "thread",
  path: "a.ts",
  line: 3,
  side: "right",
  isResolved: false,
  isOutdated: false,
  comments: [
    {
      id: "comment",
      author: { login: "reviewer", name: null, avatarUrl: null },
      body: "Rename this.",
      createdAt: "2026-09-01T00:00:00Z",
      url: null,
    },
  ],
};

it("aligns an RTL review preview with the collapsible primitive", async () => {
  const body = "שלום review";
  await using screen = await render(
    <Collapsible>
      <CollapsibleTrigger dir="rtl" variant="review-preview">
        {body}
      </CollapsibleTrigger>
    </Collapsible>,
  );
  const trigger = screen.getByRole("button", { name: body });
  expect(trigger.element().getAttribute("dir")).toBe("rtl");
  expect(getComputedStyle(trigger.element()).textAlign).toBe("start");
});

it("leaves IME keys in a review reply to the composition", async () => {
  using _drafts = isolateReviewDrafts();
  const onReply = vi.fn(async () => true);
  await using screen = await render(
    <ReviewThreadCard
      thread={thread}
      workspaceRoot="/workspace"
      canReply
      canResolve={false}
      canReact={false}
      environmentId={EnvironmentId.make("environment")}
      reference={{ projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 }}
      completionScope={null}
      pending={false}
      onReply={onReply}
      onLoadMore={async () => null}
      canEditComment={() => false}
      onEditComment={async () => false}
      onToggleResolved={() => {}}
      onReacted={() => {}}
    />,
  );
  const heard: Array<{ key: string; consumed: boolean }> = [];
  using _observer = {
    [Symbol.dispose]: registerCommands(
      {},
      { observe: (event, consumed) => heard.push({ key: event.key, consumed }) },
    ),
  };
  const reply = () => screen.getByRole("textbox", { name: "Reply to this conversation" });
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await reply().fill("Draft");

  for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const keys of [
      { key: "Escape" },
      { key: "Enter", ctrlKey: true },
      { key: "Enter", metaKey: true },
    ]) {
      const label = JSON.stringify({ ...keys, ...composing });
      const event = new KeyboardEvent("keydown", {
        ...keys,
        ...composing,
        bubbles: true,
        cancelable: true,
      });
      await act(() => reply().element().dispatchEvent(event));
      expect(event.defaultPrevented, label).toBe(false);
      // The pull requests page leaves on an Escape nothing consumed.
      expect(heard, label).toEqual([]);
      await expect.element(reply()).toHaveValue("Draft");
    }
  }
  expect(onReply).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  await expect.element(reply()).not.toBeInTheDocument();
  expect(heard).toEqual([]);

  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await reply().fill("Draft");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  expect(onReply).toHaveBeenCalledExactlyOnceWith("Draft");
});

it("Escape cancels a review reply without closing the right panel sheet", async () => {
  using _drafts = isolateReviewDrafts();
  const onCloseSheet = vi.fn();
  await using _screen = await render(
    <RightPanelSheet animationDurationMs={0} open onClose={onCloseSheet}>
      <ReviewThreadCard
        thread={thread}
        workspaceRoot="/workspace"
        canReply
        canResolve={false}
        canReact={false}
        environmentId={EnvironmentId.make("environment")}
        reference={{ projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 }}
        completionScope={null}
        pending={false}
        onReply={async () => true}
        onLoadMore={async () => null}
        canEditComment={() => false}
        onEditComment={async () => false}
        onToggleResolved={() => {}}
        onReacted={() => {}}
      />
    </RightPanelSheet>,
  );
  await act(() =>
    (page.getByRole("button", { name: "Reply", exact: true }).element() as HTMLElement).focus(),
  );
  await userEvent.keyboard("{Enter}");
  const reply = page.getByRole("textbox", { name: "Reply to this conversation" });
  await reply.fill("Draft");

  await userEvent.keyboard("{Escape}");
  await expect.element(reply).not.toBeInTheDocument();
  expect(onCloseSheet).not.toHaveBeenCalled();

  await userEvent.keyboard("{Escape}");
  expect(onCloseSheet).toHaveBeenCalledOnce();
});

it("renders the outdated label in the UI language", async () => {
  setLanguagePreference("zh");
  using _locale = { [Symbol.dispose]: () => setLanguagePreference("system") };
  await using screen = await render(
    <ReviewThreadCard
      thread={{ ...thread, isOutdated: true }}
      workspaceRoot="/workspace"
      canReply
      canResolve={false}
      canReact={false}
      environmentId={EnvironmentId.make("environment")}
      reference={{ projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 }}
      completionScope={null}
      pending={false}
      onReply={async () => true}
      onLoadMore={async () => null}
      canEditComment={() => false}
      onEditComment={async () => false}
      onToggleResolved={() => {}}
      onReacted={() => {}}
    />,
  );

  await expect.element(screen.getByText("已过时", { exact: true })).toBeVisible();
});

it("keeps a reply typed while the previous one was sending", async () => {
  using _drafts = isolateReviewDrafts();
  const sends: Array<(sent: boolean) => void> = [];
  const onReply = vi.fn(() => new Promise<boolean>((resolve) => sends.push(resolve)));
  await using screen = await render(
    <ReviewThreadCard
      thread={{ ...thread, id: "typing-while-sending" }}
      workspaceRoot="/workspace"
      canReply
      canResolve={false}
      canReact={false}
      environmentId={EnvironmentId.make("environment")}
      reference={{ projectId: ProjectId.make("project"), repository: "owner/repo", number: 1 }}
      completionScope={null}
      pending={false}
      onReply={onReply}
      onLoadMore={async () => null}
      canEditComment={() => false}
      onEditComment={async () => false}
      onToggleResolved={() => {}}
      onReacted={() => {}}
    />,
  );
  const reply = () => screen.getByRole("textbox", { name: "Reply to this conversation" });
  await screen.getByRole("button", { name: "Reply", exact: true }).click();
  await reply().fill("First");
  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await reply().fill("Second");
  await act(() => sends[0]?.(true));
  await expect.element(reply()).toHaveValue("Second");
  // The review store is what survives a reload.
  const savedReplies = () => Object.values(usePullRequestReviewStore.getState().commentBodies);
  expect(savedReplies()).toEqual(["Second"]);

  await userEvent.keyboard("{Control>}{Enter}{/Control}");
  await act(() => sends[1]?.(true));
  expect(onReply.mock.calls).toEqual([["First"], ["Second"]]);
  expect(savedReplies()).toEqual([]);
  await expect.element(reply()).not.toBeInTheDocument();
});
