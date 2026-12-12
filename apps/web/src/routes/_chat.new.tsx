import { useRawLocationSearch } from "../components/promptLinks/useRawLocationSearch";
import { useTranslation } from "../i18n";
import { parseNewThreadLink } from "@t3tools/client-runtime/prompt-links";
import { createFileRoute } from "@tanstack/react-router";
import { NewThreadLinkView } from "../components/promptLinks/NewThreadLinkView";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "../components/ui/empty";
import { SidebarInset } from "../components/ui/sidebar";

// The query is read raw: the router's own search parsing turns `prompt=123` into a number.
function NewThreadLinkRoute() {
  const { t: translateUi } = useTranslation();
  const search = useRawLocationSearch();
  const parsed = parseNewThreadLink(search);
  if (!parsed.ok) {
    return (
      <SidebarInset viewport="dynamic">
        <Empty>
          <EmptyHeader width="md">
            <EmptyTitle>{translateUi("Could not open the link")}</EmptyTitle>
            <EmptyDescription>{parsed.error}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </SidebarInset>
    );
  }
  return <NewThreadLinkView key={search} link={parsed.value} />;
}

export const Route = createFileRoute("/_chat/new")({
  component: NewThreadLinkRoute,
});
