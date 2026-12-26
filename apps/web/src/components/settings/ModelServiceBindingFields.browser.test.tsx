import { ModelServiceConfig, ModelServiceId, type ModelServiceBinding } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { ModelServiceBindingFields } from "./ModelServiceBindingFields";

const primaryId = ModelServiceId.make("primary");
const backupId = ModelServiceId.make("backup");
const tertiaryId = ModelServiceId.make("tertiary");
const decodeService = Schema.decodeSync(ModelServiceConfig);

function service(name: string) {
  return decodeService({
    name,
    baseUrl: `https://${name.toLowerCase()}.test`,
    protocol: "openai-responses",
    models: [{ id: "shared", name: "Shared model", capabilities: null }],
  });
}

const services = {
  [primaryId]: service("Primary"),
  [backupId]: service("Backup"),
  [tertiaryId]: service("Tertiary"),
};

function Harness({
  initial,
  onChange,
}: {
  readonly initial: ModelServiceBinding;
  readonly onChange: (binding: ModelServiceBinding | undefined) => void;
}) {
  const [binding, setBinding] = useState<ModelServiceBinding | undefined>(initial);
  return (
    <ModelServiceBindingFields
      driver="codex"
      services={services}
      binding={binding}
      onChange={(next) => {
        setBinding(next);
        onChange(next);
      }}
    />
  );
}

const primary = { serviceId: primaryId, modelIds: [] };
const backup = { serviceId: backupId, modelIds: [] };
const tertiary = { serviceId: tertiaryId, modelIds: [] };
const legacyBinding: ModelServiceBinding = {
  routingMode: "model",
  modelIds: [],
  sources: [primary, backup, tertiary],
};

async function viewportScope(width: number, height: number) {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(width, height);
  return {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
}

it("keeps legacy array ordering without adding priority or scheduling fields", async () => {
  const onChange = vi.fn();
  await using screen = await render(<Harness initial={legacyBinding} onChange={onChange} />, {
    router: false,
  });
  await expect
    .element(screen.getByText("Primary → Backup → Tertiary", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Scheduling policy" }))
    .toHaveValue("ordered");

  await screen.getByRole("button", { name: "Move Backup up", exact: true }).click();

  expect(onChange.mock.calls.at(-1)?.[0]).toEqual({
    ...legacyBinding,
    sources: [backup, primary, tertiary],
  });
});

it("previews unranked peers together only when a balancing policy is selected", async () => {
  await using screen = await render(<Harness initial={legacyBinding} onChange={vi.fn()} />, {
    router: false,
  });
  const policy = screen.getByRole("combobox", { name: "Scheduling policy" });
  for (const option of ["round-robin", "sticky"]) {
    await policy.selectOptions(option);
    await expect
      .element(screen.getByText("[Primary, Backup, Tertiary]", { exact: true }))
      .toBeVisible();
  }
  await policy.selectOptions("ordered");
  await expect
    .element(screen.getByText("Primary → Backup → Tertiary", { exact: true }))
    .toBeVisible();
});

it("defaults a newly grouped tier to sticky and edits its TTL in minutes and policy", async () => {
  const onChange = vi.fn();
  await using screen = await render(<Harness initial={legacyBinding} onChange={onChange} />, {
    router: false,
  });
  await screen.getByRole("spinbutton", { name: "Priority for Primary", exact: true }).fill("0");
  await expect
    .element(screen.getByText("Primary → [Backup, Tertiary]", { exact: true }))
    .toBeVisible();
  const policy = screen.getByRole("combobox", { name: "Scheduling policy" });
  await expect.element(policy).toHaveValue("sticky");
  await screen.getByRole("spinbutton", { name: "Priority for Backup", exact: true }).fill("0");
  await expect
    .element(screen.getByText("[Primary, Backup] → Tertiary", { exact: true }))
    .toBeVisible();
  const ttl = screen.getByRole("spinbutton", { name: "Sticky TTL (minutes)", exact: true });
  await expect.element(ttl).toHaveValue(30);
  await expect.element(ttl).toHaveAttribute("min", "0");
  await expect.element(ttl).toHaveAttribute("max", "525600");
  await expect.element(ttl).toHaveAttribute("step", "1");
  expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
    schedulingPolicy: "sticky",
    sources: [{ ...primary, priority: 0 }, { ...backup, priority: 0 }, tertiary],
  });

  const changesAfterGrouping = onChange.mock.calls.length;
  await ttl.fill("");
  await expect.element(ttl).toHaveValue(null);
  expect(onChange).toHaveBeenCalledTimes(changesAfterGrouping);
  await ttl.fill("2");
  await expect.element(ttl).toHaveValue(2);
  expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
    schedulingPolicy: "sticky",
    stickyTtlMs: 120000,
  });
  await expect
    .element(screen.getByText("[Primary, Backup] → Tertiary", { exact: true }))
    .toBeVisible();
  await policy.selectOptions("round-robin");
  await expect.element(policy).toHaveValue("round-robin");
  await expect.element(ttl).not.toBeInTheDocument();
  expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
    schedulingPolicy: "round-robin",
    stickyTtlMs: 120000,
    sources: [{ ...primary, priority: 0 }, { ...backup, priority: 0 }, tertiary],
  });
});

it("preserves explicit priorities through arrow and drag reordering", async () => {
  await using _viewport = await viewportScope(1024, 900);
  const prioritizedBinding: ModelServiceBinding = {
    ...legacyBinding,
    schedulingPolicy: "sticky",
    stickyTtlMs: 45000,
    sources: [
      { ...primary, priority: 0 },
      { ...backup, priority: 0 },
      { ...tertiary, priority: 10 },
    ],
  };
  const onChange = vi.fn();
  await using screen = await render(<Harness initial={prioritizedBinding} onChange={onChange} />, {
    router: false,
  });
  await expect
    .element(screen.getByText("[Primary, Backup] → Tertiary", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("spinbutton", { name: "Sticky TTL (minutes)", exact: true }))
    .toHaveValue(0.75);

  await screen.getByRole("button", { name: "Move Backup up", exact: true }).click();
  await expect
    .element(screen.getByText("[Backup, Primary] → Tertiary", { exact: true }))
    .toBeVisible();
  expect(onChange.mock.calls.at(-1)?.[0].sources).toEqual([
    { ...backup, priority: 0 },
    { ...primary, priority: 0 },
    { ...tertiary, priority: 10 },
  ]);

  const dataTransfer = new DataTransfer();
  const drag = (element: Element, type: string) =>
    act(() => {
      element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    });
  const handle = screen.getByRole("button", { name: "Drag Primary", exact: true });
  const target = screen
    .getByRole("button", { name: "Remove model source Tertiary", exact: true })
    .element()
    .closest("fieldset");
  expect(target).not.toBeNull();
  await drag(handle.element(), "dragstart");
  await drag(target!, "dragover");
  await drag(target!, "drop");

  await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(2));
  expect(onChange.mock.calls.at(-1)?.[0]).toEqual({
    ...prioritizedBinding,
    sources: [
      { ...backup, priority: 0 },
      { ...tertiary, priority: 10 },
      { ...primary, priority: 0 },
    ],
  });
  await expect
    .element(screen.getByText("[Backup, Primary] → Tertiary", { exact: true }))
    .toBeVisible();
});

it("does not replace an explicit ordered policy when a tier is grouped", async () => {
  const onChange = vi.fn();
  await using screen = await render(
    <Harness initial={{ ...legacyBinding, schedulingPolicy: "ordered" }} onChange={onChange} />,
    { router: false },
  );

  await screen.getByRole("spinbutton", { name: "Priority for Primary", exact: true }).fill("0");

  await expect
    .element(screen.getByText("Primary → [Backup, Tertiary]", { exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("combobox", { name: "Scheduling policy" }))
    .toHaveValue("ordered");
  expect(onChange.mock.calls.at(-1)?.[0]).toMatchObject({
    schedulingPolicy: "ordered",
    sources: [{ ...primary, priority: 0 }, backup, tertiary],
  });
});
