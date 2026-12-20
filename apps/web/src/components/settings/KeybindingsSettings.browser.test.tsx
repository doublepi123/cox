import { compileResolvedKeybindingsConfig } from "@t3tools/shared/keybindings";
import { RegistryProvider } from "@effect/atom-react";
import { page, userEvent, type Locator } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import appCss from "~/index.css?inline";
import { act, render } from "../../../test/render";

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => commandFixture.mutate) as never,
}));
const platformFixture = vi.hoisted(() => ({ enabled: false }));
const commandFixture = vi.hoisted(() => ({ mutate: vi.fn() }));

const settingsScope = vi.hoisted(() => ({ kind: "environment" }));
vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => {
    const environment = {
      environmentId: "env",
      label: "Build workstation",
      serverConfig: {
        keybindings: platformFixture.enabled
          ? compileResolvedKeybindingsConfig([
              { command: "terminal.toggle", key: "shift+meta+[" },
              { command: "terminal.toggle", key: "ctrl+alt+[" },
              { command: "thread.editQueuedMessage", key: "alt+up" },
              { command: "workspace.focusNext", key: "f6" },
            ])
          : [],
        keybindingsConfigPath: null,
        availableEditors: [],
      },
    };
    return {
      scope: { kind: settingsScope.kind, members: [] },
      environment,
      environments: [environment],
      connectedEnvironments: [environment],
      targets: [],
      target: null,
    };
  }) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: ((environments: ReadonlyArray<{ environmentId: string }>) =>
    new Set(environments.map((environment) => environment.environmentId))) as never,
  readEnvironmentScope: () => true,
}));

const shownCommands = new Set([
  "sidebar.toggle",
  "composer.sendBackground",
  "terminal.toggle",
  "thread.editQueuedMessage",
  "workspace.focusNext",
]);
vi.mock(import("./KeybindingsSettings.logic"), async (original) => {
  const logic = await original();
  return {
    ...logic,
    buildKeybindingRows: (...args) =>
      logic.buildKeybindingRows(...args).filter((row) => shownCommands.has(row.command)),
  };
});

import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { KeybindingsSettingsPanel } from "./KeybindingsSettings";

async function activate(locator: Locator, action: "click" | "focus") {
  await expect.element(locator).toBeVisible();
  (locator.element() as HTMLElement)[action]();
}

const existingField = page.getByRole("textbox", { name: "Keybinding for Sidebar: Toggle" });
const existingPill = page.getByRole("button", { name: /^Edit shortcut for Sidebar: Toggle:/ });
const newField = page.getByRole("textbox", { name: "Keybinding for new keybinding" });

describe("Esc in a shortcut recorder", () => {
  it.each<{
    name: string;
    field: Locator;
    open: () => Promise<void>;
    expectReset: () => Promise<void>;
  }>([
    {
      name: "existing binding",
      field: existingField,
      open: () => activate(existingPill, "click"),
      expectReset: async () => {
        await expect.element(existingField).not.toBeInTheDocument();
        await expect.element(existingPill).toHaveFocus();
        await expect.element(page.getByRole("button", { name: "Save" })).not.toBeInTheDocument();
      },
    },
    {
      name: "new binding",
      field: newField,
      open: async () => {
        await activate(page.getByRole("button", { name: "Add keybinding" }), "click");
        await activate(newField, "focus");
      },
      expectReset: async () => {
        await expect.element(newField).toHaveValue("");
        await expect.element(newField).toHaveAttribute("placeholder", "Unassigned");
      },
    },
  ])("leaves the $name field without closing Settings", async ({ field, open, expectReset }) => {
    const onOpenChange = vi.fn();
    await using _screen = await render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogPopup>
          <DialogTitle>Settings</DialogTitle>
          <KeybindingsSettingsPanel />
        </DialogPopup>
      </Dialog>,
    );

    await open();
    await userEvent.keyboard("{Control>}k{/Control}");
    await expect.element(field).not.toHaveValue("");
    await userEvent.tab();
    await activate(field, "focus");
    await expect.element(field).toHaveAttribute("placeholder", "Press shortcut");

    await userEvent.keyboard("{Escape}");

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(document.activeElement?.matches("[data-keybinding-capture]")).toBe(false);
    await expectReset();

    await userEvent.keyboard("{Escape}");
    expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
  });

  it.each([
    { name: "existing binding", field: existingField, open: () => activate(existingPill, "click") },
    {
      name: "new binding",
      field: newField,
      open: async () => {
        await activate(page.getByRole("button", { name: "Add keybinding" }), "click");
        await activate(newField, "focus");
      },
    },
  ])("records Shift+Esc in the $name field", async ({ field, open }) => {
    const onOpenChange = vi.fn();
    await using _screen = await render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogPopup>
          <DialogTitle>Settings</DialogTitle>
          <KeybindingsSettingsPanel />
        </DialogPopup>
      </Dialog>,
    );

    await open();
    await userEvent.keyboard("{Shift>}{Escape}{/Shift}");

    await expect.element(field).toHaveValue("shift+esc");
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

it("Esc in the keybindings search clears the query without closing Settings", async () => {
  const onOpenChange = vi.fn();
  await using _screen = await render(
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup>
        <DialogTitle>Settings</DialogTitle>
        <KeybindingsSettingsPanel />
      </DialogPopup>
    </Dialog>,
  );
  const search = page.getByRole("searchbox", { name: "Search keybindings" });
  await search.fill("sidebar");
  for (const composition of [
    { key: "Escape", isComposing: true, keyCode: 27 },
    { key: "Escape", isComposing: false, keyCode: 229 },
  ]) {
    const keydown = new KeyboardEvent("keydown", {
      ...composition,
      bubbles: true,
      cancelable: true,
    });
    await act(() => {
      // Safari ends the composition just before the Escape keydown.
      if (!composition.isComposing)
        search.element().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      search.element().dispatchEvent(keydown);
    });
    expect(keydown.defaultPrevented).toBe(false);
    await expect.element(search).toHaveValue("sidebar");
    await expect.element(search).toHaveFocus();
  }
  expect(search.element().getAttribute("type")).toBe("text");

  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();

  await act(() =>
    search.element().dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        repeat: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
  expect(onOpenChange).not.toHaveBeenCalled();

  await search.fill("sidebar");
  await userEvent.keyboard("{Shift>}{Escape}{/Shift}");
  await expect.element(search).toHaveValue("sidebar");
  await expect.element(search).toHaveFocus();
  expect(onOpenChange).toHaveBeenCalledWith(false, expect.anything());
});

it("re-enables Save when a When editor closes on an expression it could not parse", async () => {
  await using screen = await render(
    <RegistryProvider>
      <KeybindingsSettingsPanel />
    </RegistryProvider>,
  );
  const whenTrigger = screen.getByRole("button", { name: "Edit when clause for Terminal: Toggle" });
  const expression = screen.getByRole("textbox", { name: "When expression" });

  await whenTrigger.click();
  await userEvent.type(expression, "terminalFocus");
  await userEvent.type(expression, " &&");
  await expect.element(screen.getByRole("button", { name: "Save" })).toBeDisabled();

  await userEvent.keyboard("{Escape}");
  await whenTrigger.click();

  await expect.element(expression).toHaveValue("terminalFocus");
  await expect.element(screen.getByRole("button", { name: "Save" })).toBeEnabled();
});

it("blocks visual When edits while the expression cannot be parsed", async () => {
  await using screen = await render(<KeybindingsSettingsPanel />);
  await screen.getByRole("button", { name: "Edit when clause for Terminal: Toggle" }).click();
  const expression = screen.getByRole("textbox", { name: "When expression" });
  await expression.fill("terminalFocus");
  const negate = screen
    .getByRole("button", { name: "Negate terminalFocus" })
    .element() as HTMLButtonElement;
  await expression.fill("terminalFocus &&");
  const buttons = screen.getByRole("button", { name: "Condition", exact: true });
  await expect.element(buttons).toBeDisabled();
  negate.focus();
  await expect.element(expression).toHaveFocus();
  await expression.fill("terminalFocus");
  await expect.element(buttons).toBeEnabled();
  await screen.getByRole("button", { name: "Negate terminalFocus" }).click();
  await expect.element(expression).toHaveValue("!terminalFocus");
});

it("keeps an unfinished new keybinding row open when another row saves", async () => {
  await commandFixture.mutate.withImplementation(
    async () => ({ _tag: "Success" as const, value: [] }),
    async () => {
      await using screen = await render(<KeybindingsSettingsPanel />);
      await screen.getByRole("button", { name: "Add keybinding" }).click();
      await userEvent.keyboard("composer.cycleHost");
      await page.getByRole("option", { name: "Composer: Cycle Host" }).click();
      await existingPill.click();
      await userEvent.keyboard("{Control>}{Alt>}j{/Alt}{/Control}");
      const saves = screen.getByRole("button", { name: "Save", exact: true });
      await vi.waitFor(() => expect(saves.elements()).toHaveLength(2));
      const save = saves.elements().find((button) => !button.matches(":disabled"));
      if (!(save instanceof HTMLButtonElement)) throw new Error("Existing row cannot be saved");
      await act(async () => {
        save.click();
        await vi.waitFor(() => expect(commandFixture.mutate).toHaveBeenCalled());
        await commandFixture.mutate.mock.results.at(-1)?.value;
      });
      await expect
        .element(screen.getByRole("combobox", { name: "Command", exact: true }))
        .toHaveTextContent("Composer: Cycle Host");
    },
  );
});

it("filters actions and allows additional shortcuts for assigned commands", async () => {
  await using screen = await render(<KeybindingsSettingsPanel />);
  await screen.getByRole("button", { name: "Add keybinding" }).click();
  const dialog = page.getByRole("dialog", { name: "Command", exact: true });
  const search = dialog.getByRole("combobox", { name: "Search", exact: true });
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("sidebar.toggle");
  const assigned = page.getByRole("option", { name: /Sidebar: Toggle/ });
  await expect.element(assigned).not.toHaveAttribute("aria-disabled", "true");
  await expect.element(assigned.element().querySelector("kbd")!).toBeVisible();
  await vi.waitFor(() => expect(page.getByRole("option").elements()).toHaveLength(1));
  await assigned.click();
  const command = screen.getByRole("combobox", { name: "Command", exact: true });
  await expect.element(command).toHaveTextContent("Sidebar: Toggle");
  await command.click();
  await search.fill("Opposite Queue");
  await expect
    .element(page.getByRole("option", { name: /Composer: Opposite Queue or Steer Action/ }))
    .toBeVisible();
  await vi.waitFor(() => expect(page.getByRole("option").elements()).toHaveLength(1));
  await search.fill("no-such-action");
  await expect.element(page.getByText("No results found.")).toBeVisible();
  await search.fill("composer.cycleHost");
  const available = page.getByRole("option", { name: "Composer: Cycle Host" });
  await expect.element(available).not.toHaveAttribute("aria-disabled", "true");
  await available.click();
  await expect
    .element(screen.getByRole("combobox", { name: "Command", exact: true }))
    .toHaveTextContent("Composer: Cycle Host");
});

it.each([
  {
    name: "macOS",
    platform: "MacIntel",
    terminalPreviousMac: {
      ariaLabel: "Edit shortcut for Terminal: Toggle: ⇧⌘[",
      keys: ["⇧", "⌘", "["],
    },
    terminalPreviousCtrl: {
      ariaLabel: "Edit shortcut for Terminal: Toggle: ⌃⌥[",
      keys: ["⌃", "⌥", "["],
    },
    editQueued: {
      ariaLabel: "Edit shortcut for Queue: Edit Last Queued Message: ⌥Up",
      keys: ["⌥", "Up"],
    },
    focusNext: { ariaLabel: "Edit shortcut for Focus Next Workspace Area: F6", keys: ["F6"] },
  },
  {
    name: "Linux",
    platform: "Linux x86_64",
    terminalPreviousMac: {
      ariaLabel: "Edit shortcut for Terminal: Toggle: Shift+Meta+[",
      keys: ["Shift", "Meta", "["],
    },
    terminalPreviousCtrl: {
      ariaLabel: "Edit shortcut for Terminal: Toggle: Ctrl+Alt+[",
      keys: ["Ctrl", "Alt", "["],
    },
    editQueued: {
      ariaLabel: "Edit shortcut for Queue: Edit Last Queued Message: Alt+Up",
      keys: ["Alt", "Up"],
    },
    focusNext: { ariaLabel: "Edit shortcut for Focus Next Workspace Area: F6", keys: ["F6"] },
  },
])(
  "renders platform modifier symbols and formatted key labels in shortcut pills on $name",
  async ({ platform, terminalPreviousMac, terminalPreviousCtrl, editQueued, focusNext }) => {
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    platformFixture.enabled = true;
    using _fixture = {
      [Symbol.dispose]: () => {
        platformFixture.enabled = false;
      },
    };
    await using screen = await render(<KeybindingsSettingsPanel />);

    for (const expected of [terminalPreviousMac, terminalPreviousCtrl, editQueued, focusNext]) {
      const button = screen.getByRole("button", { name: expected.ariaLabel, exact: true });
      await expect.element(button).toBeVisible();
      const kbdTexts = Array.from(
        button.element().querySelectorAll('[data-slot="kbd"]'),
        (el) => el.textContent,
      );
      expect(kbdTexts).toEqual(expected.keys);
    }
  },
);

it("keeps environment-wide keybindings read-only while a project is selected", async () => {
  settingsScope.kind = "project";
  try {
    await using screen = await render(<KeybindingsSettingsPanel />);

    await expect.element(screen.getByRole("button", { name: "Add keybinding" })).toBeDisabled();
    await expect
      .element(screen.getByText("Environment-wide setting. Select All projects to change it."))
      .toBeVisible();
  } finally {
    settingsScope.kind = "environment";
  }
});

it("wraps Add keybinding inside a narrow Settings window", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  await using screen = await render(
    <RegistryProvider>
      <div style={{ width: 170 }}>
        <KeybindingsSettingsPanel />
      </div>
    </RegistryProvider>,
  );
  const button = screen.getByRole("button", { name: "Add keybinding" });
  await expect.element(button).toBeVisible();
  const element = button.element() as HTMLElement;
  const column = screen.container.querySelector("div[style]")!.getBoundingClientRect();
  expect(element.getBoundingClientRect().right).toBeLessThanOrEqual(column.right);
  expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth);
});
