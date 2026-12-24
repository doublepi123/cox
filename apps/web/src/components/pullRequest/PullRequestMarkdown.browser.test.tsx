import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { type AssetResource, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { PullRequestMarkdown, PullRequestMarkdownContext } from "./PullRequestMarkdown";

const requested = vi.hoisted(() => [] as Array<AssetResource | null>);
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: (_environmentId, resource) => {
    requested.push(resource);
    return { _tag: "Loading" };
  },
}));

function setup() {
  requested.length = 0;
}

async function renderBody(
  host: string,
  options: { lineBreaks?: boolean; repository?: string; text?: string } = {},
) {
  const { repository = null, text = "first line\nsecond line", ...props } = options;
  const context = {
    extensions: {},
    lineBreaks: sourceControlClients.get(host).hardLineBreaks ?? false,
    threadRef: null,
    repository,
  };
  return render(
    <PullRequestMarkdownContext value={context}>
      <PullRequestMarkdown
        text={text}
        cwd="/repo"
        environmentId={EnvironmentId.make("local")}
        {...props}
      />
    </PullRequestMarkdownContext>,
  );
}

it.each(["github", "forgejo", "azure-devops"])("%s breaks a single newline", async (host) => {
  await using screen = await renderBody(host);
  await expect.element(screen.getByText(/first line/)).toBeInTheDocument();
  expect(screen.container.querySelectorAll("p br")).toHaveLength(1);
});

it.each(["gitlab", "bitbucket", "gitcafe", "unknown"])(
  "%s joins a single newline",
  async (host) => {
    await using screen = await renderBody(host);
    await expect.element(screen.getByText(/first line/)).toBeInTheDocument();
    expect(screen.container.querySelectorAll("p br")).toHaveLength(0);
  },
);

it("lets text the host did not write opt out of the host's breaks", async () => {
  await using screen = await renderBody("github", { lineBreaks: false });
  await expect.element(screen.getByText(/first line/)).toBeInTheDocument();
  expect(screen.container.querySelectorAll("p br")).toHaveLength(0);
});

it("keeps issue and PR paths out of the viewer's workspace", async () => {
  setup();
  const environmentId = EnvironmentId.make("local");
  await using screen = await render(
    <PullRequestMarkdown
      text={[
        "Check `~/.agents/skills` and `~/.cursor/skills`, then /tmp/example.ts.",
        "[local](src/main.ts) and [online](https://example.com/docs)",
        "![screenshot](./shot.png)",
      ].join("\n\n")}
      cwd="/repo"
      environmentId={environmentId}
      threadRef={{ environmentId, threadId: ThreadId.make("review") }}
    />,
  );
  await expect.element(screen.getByRole("link", { name: "online" })).toBeInTheDocument();
  expect(screen.container.textContent).toContain(
    "Check ~/.agents/skills and ~/.cursor/skills, then /tmp/example.ts.",
  );
  expect(screen.container.querySelectorAll("a")).toHaveLength(1);
  expect(requested.some((resource) => resource?._tag === "media-file")).toBe(false);
});

it("loads the body's host media in the pull request's repository, not the checkout's", async () => {
  setup();
  const image = "https://github.com/user-attachments/assets/7195f963-51a9-4331-be74-3e06be760422";
  const video = "https://github.com/user-attachments/assets/2f8c1a90-1b2c-4d5e-8f90-abcdef123456";
  await using _screen = await renderBody("github", {
    repository: "enterprise/private",
    text: `![shot](${image})\n\n${video}`,
  });
  await vi.waitFor(() =>
    expect(requested).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          cwd: "/repo",
          url: expect.stringContaining("7195f963"),
          repository: "enterprise/private",
        }),
        expect.objectContaining({
          cwd: "/repo",
          url: expect.stringContaining("2f8c1a90"),
          repository: "enterprise/private",
        }),
      ]),
    ),
  );
});

it("does not edit an earlier task through a recovered task's synthetic source position", async () => {
  const text =
    "This PR updates local tool config\n\n- [ ] Earlier\n-       Prose\n\n        - [ ] Nested\n";
  const onTaskListChange = vi.fn();
  await using screen = await render(
    <PullRequestMarkdown
      text={text}
      cwd="/repo"
      environmentId={EnvironmentId.make("local")}
      onTaskListChange={onTaskListChange}
    />,
  );
  const boxes = screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect(boxes).toHaveLength(2);
  expect(screen.container.textContent).toContain("Earlier");
  expect(screen.container.textContent).toContain("Prose");
  expect(screen.container.textContent).toContain("Nested");
  expect(boxes[0]!.disabled).toBe(false);
  expect(boxes[1]!.disabled).toBe(true);
  await userEvent.click(boxes[0]!);
  expect(onTaskListChange).toHaveBeenCalledExactlyOnceWith({
    markerOffset: text.indexOf("[ ]"),
    checked: true,
  });
});

it("keeps original nested and quoted task source offsets writable beside inert HTML", async () => {
  const text = '- [ ] Parent\n  - [x] Nested\n\n> 12. [X] Quoted\n\n<input type="checkbox">\n';
  const onTaskListChange = vi.fn();
  await using screen = await render(
    <PullRequestMarkdown
      text={text}
      cwd="/repo"
      environmentId={EnvironmentId.make("local")}
      onTaskListChange={onTaskListChange}
    />,
  );
  const boxes = screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect([...boxes].map((box) => box.disabled)).toEqual([false, false, false, true]);
  for (const box of [...boxes].slice(0, 3)) await userEvent.click(box);
  expect(onTaskListChange.mock.calls.map(([input]) => input)).toEqual([
    { markerOffset: text.indexOf("[ ]"), checked: true },
    { markerOffset: text.indexOf("[x]"), checked: false },
    { markerOffset: text.indexOf("[X]"), checked: false },
  ]);
});

it("keeps valid nested and quoted tasks writable after media segmentation", async () => {
  const text =
    "## 𝄞\r\n\r\nhttps://example.com/a.png\r\n\r\n- [ ] Parent\r\n  - [X] Nested\r\n\r\n> 1. [ ] Quoted\r\n";
  const onTaskListChange = vi.fn();
  await using screen = await render(
    <PullRequestMarkdown
      text={text}
      cwd="/repo"
      environmentId={EnvironmentId.make("local")}
      onTaskListChange={onTaskListChange}
    />,
  );
  const boxes = screen.container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect([...boxes].map((box) => box.disabled)).toEqual([false, false, false]);
  expect([...boxes].map((box) => box.checked)).toEqual([false, true, false]);
  await userEvent.click(boxes[1]!);
  await userEvent.click(boxes[2]!);
  expect(onTaskListChange.mock.calls).toEqual([
    [{ markerOffset: text.indexOf("[X]"), checked: false }],
    [{ markerOffset: text.lastIndexOf("[ ]"), checked: true }],
  ]);
});

it("decodes a media link label's character references as the host does", async () => {
  await using screen = await renderBody("github", {
    text: "[Fix &amp; demo](https://example.com/shot.png)",
  });
  await expect.element(screen.getByRole("img", { name: "Fix & demo" })).toBeInTheDocument();
});
