import { SearchIcon } from "lucide-react";
import { useTranslation } from "~/i18n";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { RefreshIcon } from "../ui/refresh-icon";

export function TaskSearchTools({
  query,
  setQuery,
  loading,
  refresh,
}: {
  query: string;
  setQuery: (value: string) => void;
  loading: boolean;
  refresh: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="min-w-0 flex-1 basis-40 sm:max-w-sm">
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            aria-label={t("Search tasks")}
            placeholder={t("Search tasks")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </InputGroup>
      </div>
      <Button
        size="icon-xl"
        variant="ghost-muted"
        aria-label={t("Refresh")}
        title={t("Refresh")}
        disabled={loading}
        onClick={refresh}
      >
        <RefreshIcon refreshing={loading} />
      </Button>
    </>
  );
}
