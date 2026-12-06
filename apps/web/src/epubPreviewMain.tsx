import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import { OfficeFilePreview } from "./components/files/OfficeFilePreview";
import { SharedTooltipProvider } from "./components/ui/shared-tooltip";
import { refreshTheme } from "./hooks/useTheme";

const url = new URL(location.href);
const src = url.searchParams.get("src");
const name = url.searchParams.get("name");
const root = document.getElementById("t3-epub-preview");
if (root) {
  refreshTheme();
  createRoot(root).render(
    <SharedTooltipProvider>
      {src && name ? (
        <OfficeFilePreview src={src} name={name} kind="epub" />
      ) : (
        <p className="p-4 text-sm">The file is unavailable.</p>
      )}
    </SharedTooltipProvider>,
  );
}
