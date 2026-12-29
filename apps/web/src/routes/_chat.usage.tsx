import { createFileRoute } from "@tanstack/react-router";
import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";

import { UsagePage } from "../components/usage/UsagePage";

const decodeEnvironment = Schema.decodeUnknownOption(EnvironmentId);

export const Route = createFileRoute("/_chat/usage")({
  validateSearch: (search: Record<string, unknown>): { environmentId?: EnvironmentId } => {
    const environmentId = Option.getOrUndefined(decodeEnvironment(search.environmentId));
    return environmentId ? { environmentId } : {};
  },
  component: UsageRoute,
});

function UsageRoute() {
  const { environmentId } = Route.useSearch();
  return <UsagePage key={environmentId} initialEnvironmentId={environmentId} />;
}
