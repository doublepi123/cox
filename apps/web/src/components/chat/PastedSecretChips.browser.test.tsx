import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { AddSecretDialog, PastedSecretChips } from "./PastedSecretChips";
import { getPendingKeys, setPendingKeys, stagePastedKeys } from "./pendingKeys";
import { DraftId, composerTargetKey, useComposerDraftStore } from "../../composerDraftStore";
import { recoverQueuedMessageEdit } from "./queuedMessageEdit";
import "~/index.css";

const environmentId = EnvironmentId.make("local");

it("ignores a late secure result after queue recovery and reuse of the edit", async () => {
  const editTarget = DraftId.make("queued-edit:late");
  const threadTarget = DraftId.make("destination");
  const owner = composerTargetKey(editTarget);
  const destination = composerTargetKey(threadTarget);
  const fake = `ghp_${"aB12".repeat(9)}`;
  useComposerDraftStore.getState().setPrompt(editTarget, "original");
  stagePastedKeys(owner, fake, "original");
  let finishSave: (ref: string) => void = () => {};
  const save = vi.fn(
    () =>
      new Promise<string>((resolve) => {
        finishSave = resolve;
      }),
  );
  const insert = vi.fn(() => true);
  await using screen = await render(
    <PastedSecretChips owner={owner} save={save} insert={insert} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Secure all" }));
  expect(save).toHaveBeenCalledOnce();
  recoverQueuedMessageEdit({ editTarget, threadTarget, originalText: "original" });
  stagePastedKeys(owner, fake, "new draft");
  finishSave("secret-ref:late");
  await expect.element(screen.getByRole("button", { name: "Secure all" })).toBeEnabled();
  expect(insert).not.toHaveBeenCalled();
  expect(getPendingKeys(destination)).toEqual([{ name: "GITHUB_TOKEN", source: { value: fake } }]);
  expect(getPendingKeys(owner)).toHaveLength(1);
  setPendingKeys(owner, []);
  setPendingKeys(destination, []);
});

it("reviews multiple keys, keeps failures private and inserts only one-use references", async () => {
  const owner = "fake-review";
  const fake = `ghp_${"aB12".repeat(9)}`;
  const insert = vi.fn(() => true);
  expect(stagePastedKeys(owner, `${fake}\n${fake}`, "")).toBe("");
  const save = vi.fn(async () => "secret-ref:fake").mockRejectedValueOnce(new Error(fake));
  await using screen = await render(
    <PastedSecretChips owner={owner} save={save} insert={insert} />,
  );
  const secure = screen.getByRole("button", { name: "Secure all" });
  await expect.element(screen.getByText("GITHUB_TOKEN_2")).toBeVisible();
  await userEvent.click(secure);
  await expect.element(screen.getByRole("alert")).toBeVisible();
  expect(screen.container.innerHTML).not.toContain(fake);
  expect(insert).not.toHaveBeenCalled();
  await userEvent.click(secure);
  expect(insert.mock.calls).toEqual([
    ["GITHUB_TOKEN (secretRef: secret-ref:fake) "],
    ["GITHUB_TOKEN_2 (secretRef: secret-ref:fake) "],
  ]);
  expect(getPendingKeys(owner)).toHaveLength(0);
});

it("masks manual entry and extracts an assignment without exposing its value in the name", async () => {
  const owner = "fake-manual";
  const close = vi.fn();
  await using screen = await render(
    <AddSecretDialog environmentId={environmentId} owner={owner} prompt="" close={close} />,
  );
  const value = page.getByLabelText("Value", { exact: true });
  await expect.element(value).toHaveAttribute("type", "password");
  const fake = `ghp_${"fA12".repeat(9)}`;
  await userEvent.fill(value, `CUSTOM_TOKEN=${fake}`);
  await expect.element(page.getByLabelText("Name", { exact: true })).toHaveValue("CUSTOM_TOKEN");
  await userEvent.click(page.getByRole("button", { name: "Add a secret" }));
  expect(close).toHaveBeenCalled();
  expect(getPendingKeys(owner)).toEqual([{ name: "CUSTOM_TOKEN", source: { value: fake } }]);
  expect(screen.container.textContent).not.toContain(fake);
});
