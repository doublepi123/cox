import type { ComposerWorkflow } from "@t3tools/contracts";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { ProviderWorkflowStarter } from "./ProviderWorkflowStarter";

it.each(["omo", "omp"] as const)(
  "toggles %s without submitting or modifying the message",
  async (provider) => {
    const existing = "Review @src/main.ts\nThen suggest a fix.  ";
    const submit = vi.fn();
    function ComposerFixture() {
      const [value, setValue] = useState<ComposerWorkflow>();
      return (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submit(value);
          }}
        >
          <ProviderWorkflowStarter
            provider={provider}
            disabled={false}
            value={value}
            onChange={setValue}
          />
          <textarea aria-label="Draft" defaultValue={existing} />
          <button type="submit">Send</button>
        </form>
      );
    }
    await using screen = await render(<ComposerFixture />);
    const first = screen.getByRole("button", {
      name: provider === "omo" ? "Start a parallel workflow" : "Orchestrate",
    });
    const second = screen.getByRole("button", { name: "Workflowz" });
    await first.click();
    await expect.element(first).toHaveAttribute("aria-pressed", "true");
    if (provider === "omp") {
      await second.click();
      await expect.element(second).toHaveAttribute("aria-pressed", "true");
    } else {
      await expect.element(second).not.toBeInTheDocument();
      const ulw = screen.getByRole("button", { name: "Ultrawork" });
      await ulw.click();
      await expect.element(ulw).toHaveAttribute("aria-pressed", "true");
      await expect.element(first).toHaveAttribute("aria-pressed", "false");
      await ulw.click();
      await expect.element(ulw).toHaveAttribute("aria-pressed", "false");
      await ulw.click();
      await first.click();
      await expect.element(ulw).toHaveAttribute("aria-pressed", "false");
      await expect.element(first).toHaveAttribute("aria-pressed", "true");
    }
    await first.click();
    await expect.element(first).toHaveAttribute("aria-pressed", "false");
    await expect.element(screen.getByRole("textbox")).toHaveValue(existing);
    expect(submit).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Send" }).click();
    expect(submit).toHaveBeenCalledExactlyOnceWith(
      provider === "omp" ? "omp-workflowz" : undefined,
    );
  },
);
