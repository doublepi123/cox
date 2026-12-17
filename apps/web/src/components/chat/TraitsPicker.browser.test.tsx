import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderOptionSelection,
  type ServerProviderModel,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { TraitsPicker } from "./TraitsPicker";

const models: ReadonlyArray<ServerProviderModel> = [
  {
    slug: "gpt-test",
    name: "GPT Test",
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select",
          role: "reasoning",
          currentValue: "medium",
          options: [
            { id: "low", label: "Low" },
            { id: "medium", label: "Medium" },
            { id: "high", label: "High" },
          ],
        },
        { id: "fastMode", label: "Fast Mode", type: "boolean", currentValue: false },
      ],
    }),
  },
];

function Picker(props: { closeOnClick: boolean | undefined }) {
  const [options, setOptions] = useState<ReadonlyArray<ProviderOptionSelection>>([]);
  return (
    <TraitsPicker
      provider={ProviderDriverKind.make("codex")}
      instanceId={ProviderInstanceId.make("codex")}
      models={models}
      model="gpt-test"
      planModeEnabled={false}
      modelOptions={options}
      allowPromptInjectedEffort={false}
      onModelOptionsChange={(next) => setOptions(next ?? [])}
      {...(props.closeOnClick === undefined ? {} : { closeOnClick: props.closeOnClick })}
    />
  );
}

it.each([
  { closeOnClick: false, staysOpen: true },
  { closeOnClick: undefined, staysOpen: false },
])(
  "keeps the menu open after a choice only when closeOnClick is false ($closeOnClick)",
  async ({ closeOnClick, staysOpen }) => {
    await using _screen = await render(<Picker closeOnClick={closeOnClick} />, { router: false });
    await userEvent.click(page.getByRole("button"));
    await userEvent.click(page.getByRole("menuitemradio", { name: /High/ }));
    if (staysOpen) {
      await expect.element(page.getByRole("menuitemradio", { name: /High/ })).toBeVisible();
      await expect.element(page.getByRole("button")).toHaveAccessibleName(/High/);
    } else {
      await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    }
  },
);
