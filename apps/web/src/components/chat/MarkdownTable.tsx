import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useTranslation } from "../../i18n";
import { Check, Copy } from "lucide";
import { useRef, type ComponentProps } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import {
  serializeTableElementForChat,
  serializeTableElementToCsv,
  serializeTableElementToHtml,
  serializeTableElementToMarkdown,
} from "../../markdown-clipboard";
import { MorphIcon } from "../MorphIcon";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";

import { reportMarkdownActionFailure, type TableCopyFormat } from "./markdownActionFailure";
import { loadTablePng } from "./loadTablePng";

type TableTextFormat = Exclude<TableCopyFormat, "png" | "chat">;
const TABLE_COPY_SERIALIZERS: Record<TableTextFormat, (table: Element) => string> = {
  markdown: serializeTableElementToMarkdown,
  csv: serializeTableElementToCsv,
  html: serializeTableElementToHtml,
};

export function MarkdownTable({ children, ...props }: ComponentProps<"table">) {
  const { t: translateUi } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const {
    copyToClipboard,
    copyPngToClipboard,
    isCopied: copied,
  } = useCopyToClipboard<TableCopyFormat>({
    timeout: 1200,
    onError: (cause, format) =>
      reportMarkdownActionFailure({ operation: "copy-table", format }, cause),
  });
  const copyLabel = copied ? "Copied" : "Copy table";

  const canCopyPng =
    typeof ClipboardItem !== "undefined" && typeof navigator.clipboard?.write === "function";
  const handleCopy = (format: TableTextFormat) => {
    const table = containerRef.current?.querySelector("table");
    if (!table) return;
    const text = TABLE_COPY_SERIALIZERS[format](table);
    // Plain-text targets get the markup; rich targets (mail, docs, wikis) paste a real table.
    copyToClipboard(
      text,
      format,
      format === "html" ? { "text/html": `<meta charset="utf-8">${text}` } : undefined,
      { requireHtml: format === "html" },
    );
  };

  return (
    <div ref={containerRef} className="chat-markdown-table-container">
      <ScrollArea radius="none" chainVerticalScroll scrollFade="horizontal">
        <table {...props}>{children}</table>
      </ScrollArea>
      {/* Stays within the row's px-1: the chat lane clips sideways overflow. */}
      <div className="mt-0.5 -mx-1 flex items-center justify-end select-none">
        <Menu>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    type="button"
                    variant="ghost-muted"
                    size="icon-xs"
                    aria-label={copyLabel}
                  />
                }
              />
            }
            side="top"
            label={copyLabel}
          >
            <MorphIcon className="size-3" icon={copied ? Check : Copy} />
          </SharedTooltipTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => handleCopy("markdown")}>
              {translateUi("Copy as Markdown")}
            </MenuItem>
            <MenuItem onClick={() => handleCopy("csv")}>{translateUi("Copy as CSV")}</MenuItem>
            <MenuItem onClick={() => handleCopy("html")}>{translateUi("Copy as HTML")}</MenuItem>
            <MenuItem
              onClick={() => {
                const table = containerRef.current?.querySelector("table");
                if (!table) return;
                const { text, html } = serializeTableElementForChat(table);
                copyToClipboard(text, "chat", { "text/html": html });
              }}
            >
              {translateUi("Copy for chat apps")}
            </MenuItem>
            {canCopyPng ? (
              <MenuItem
                onClick={() => {
                  const table = containerRef.current?.querySelector("table");
                  if (table) copyPngToClipboard(() => loadTablePng(table), "png");
                }}
              >
                {translateUi("Copy as PNG")}
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
      </div>
    </div>
  );
}
