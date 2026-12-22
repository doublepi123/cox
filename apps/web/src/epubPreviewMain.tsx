import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import { OfficeFilePreview } from "./components/files/OfficeFilePreview";
import { SharedTooltipProvider } from "./components/ui/shared-tooltip";
import { refreshTheme } from "./hooks/useTheme";
import { useTranslation } from "./i18n";

function EpubPreviewContent({ src, name }: { src: string | null; name: string | null }) {
  const { t } = useTranslation();
  return src && name ? (
    <OfficeFilePreview src={src} name={name} kind="epub" />
  ) : (
    <p className="p-4 text-sm">{t("The file is unavailable.")}</p>
  );
}

const url = new URL(location.href);
const src = url.searchParams.get("src");
const name = url.searchParams.get("name");
const root = document.getElementById("t3-epub-preview");
if (root) {
  refreshTheme();
  createRoot(root).render(
    <SharedTooltipProvider>
      <EpubPreviewContent src={src} name={name} />
    </SharedTooltipProvider>,
  );
}
