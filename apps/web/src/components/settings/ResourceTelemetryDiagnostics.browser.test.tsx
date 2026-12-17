import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { ResourceTelemetryDiagnostics } from "./ResourceTelemetryDiagnostics";

const LABELS = [
  "Current CPU",
  "Resident memory",
  "Process count",
  "Read throughput",
  "Write throughput",
  "CPU speed limit",
];

it("shows whole Diagnostics metric labels in a narrow Settings window", async () => {
  const previous = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(700, 900);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previous.width, previous.height),
  };
  await using screen = await render(
    <AppAtomRegistryProvider>
      <div style={{ width: 300 }}>
        <ResourceTelemetryDiagnostics environmentId={null} />
      </div>
    </AppAtomRegistryProvider>,
  );
  for (const label of LABELS) {
    const element = screen.getByText(label, { exact: true });
    await expect.element(element).toBeInTheDocument();
    const span = element.element() as HTMLElement;
    expect(span.scrollWidth, label).toBeLessThanOrEqual(span.clientWidth);
  }
});
