import { useEffect, useEffectEvent, useState } from "react";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { updateClientSettings, useClientSettings } from "../../hooks/useSettings";
import { localSidebarRowLayoutSetAt } from "../../hooks/useDefaultTheme";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { SettingsRow } from "./settingsLayout";
import {
  SIDEBAR_ROW_ITEMS,
  insertSidebarRowSpacer,
  moveSidebarRowToken,
  resolveSidebarRowLayout,
  setSidebarRowLineKept,
  setSidebarRowTokenForm,
  sidebarRowItemForms,
  storedSidebarRowLayout,
  type SidebarRowLayout,
  type SidebarRowLine,
} from "../sidebar/sidebarRowLayout";

const lines = ["top", "middle", "bottom", "hidden"] as const;
const names = {
  top: "Top line",
  middle: "Middle line",
  bottom: "Bottom line",
  hidden: "Hidden items",
} as const;
const forms = {
  wide: "Icon and name",
  compact: "Icon only",
  truncate: "Truncate",
  wrap: "Wrap",
} as const;

export function SidebarRowLayoutRow() {
  const { t } = useTranslation();
  const stored = useClientSettings((settings) => settings.sidebarRowLayout);
  const layout = resolveSidebarRowLayout(stored);
  const [dragged, setDragged] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const save = (next: SidebarRowLayout) =>
    updateClientSettings({
      sidebarRowLayout: storedSidebarRowLayout(next),
      sidebarRowLayoutSetAt: localSidebarRowLayoutSetAt(),
    });
  const label = (id: string) => t(SIDEBAR_ROW_ITEMS.find((item) => item.id === id)?.label ?? id);
  const cancelOnEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || dragged === null) return;
    event.preventDefault();
    event.stopPropagation();
    const draggedItem = [...layout.top, ...layout.middle, ...layout.bottom, ...layout.hidden].find(
      (token) => token.key === dragged,
    );
    setAnnouncement(t("Put {item} back.", { item: label(draggedItem?.id ?? dragged) }));
    setDragged(null);
  });
  useEffect(() => {
    if (dragged === null) return;
    const listener = (event: KeyboardEvent) => cancelOnEscape(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, [dragged]);
  return (
    <SettingsRow
      id="sidebar-row-layout"
      title={t("Sidebar thread rows")}
      description={t("Choose the items and order shown in sidebar thread rows.")}
      devicePreference
      control={
        <Dialog>
          <DialogTrigger render={<Button size="sm" variant="outline" />}>
            {t("Customize")}
          </DialogTrigger>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{t("Sidebar thread rows")}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-4">
                <div role="status" aria-live="polite" className="sr-only">
                  {announcement}
                </div>
                <div
                  aria-label={t("Sidebar row preview")}
                  className="space-y-1 rounded-lg border bg-muted/30 p-3 text-xs"
                >
                  {lines.slice(0, 3).map((line) => (
                    <div key={line} className="flex min-h-5 items-center gap-2">
                      {layout[line].map((token) =>
                        token.id === "spacer" ? (
                          <span key={token.key} className="flex-1" />
                        ) : (
                          <span key={token.key} className="truncate">
                            {label(token.id)}
                          </span>
                        ),
                      )}
                    </div>
                  ))}
                </div>
                {lines.map((line) => (
                  <section
                    key={line}
                    className="space-y-1 rounded-md border p-2"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (dragged !== null)
                        void save(moveSidebarRowToken(layout, dragged, line, layout[line].length));
                      setDragged(null);
                    }}
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-medium">{t(names[line])}</h3>
                      {line === "hidden" ? null : (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            void save(
                              insertSidebarRowSpacer(layout, line, layout[line].length).layout,
                            )
                          }
                        >
                          {t("Add spacer")}
                        </Button>
                      )}
                    </div>
                    {layout[line]
                      .filter((token) => token.id !== "issues")
                      .map((token, index) => (
                        <div
                          key={token.key}
                          data-layout-key={token.key}
                          data-layout-item-line={line}
                          draggable
                          className="flex items-center gap-1 rounded px-1 py-0.5 text-xs"
                          onPointerDown={() => setDragged(token.key)}
                          onPointerUp={() => {
                            if (dragged !== null && dragged !== token.key)
                              void save(moveSidebarRowToken(layout, dragged, line, index));
                            setDragged(null);
                          }}
                          onDragStart={(event) => {
                            event.dataTransfer.setData("text/plain", token.key);
                            setDragged(token.key);
                          }}
                          onDragEnd={(event) => {
                            event.currentTarget.dispatchEvent(
                              new MouseEvent("mouseup", { bubbles: true }),
                            );
                            setDragged(null);
                          }}
                          onDragOver={(event) => event.preventDefault()}
                          onDrop={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                            if (dragged !== null)
                              void save(moveSidebarRowToken(layout, dragged, line, index));
                            setDragged(null);
                          }}
                        >
                          <button
                            type="button"
                            aria-label={t("Move {item}", { item: label(token.id) })}
                            aria-pressed={dragged === token.key}
                            className="min-w-0 flex-1 truncate text-left"
                          >
                            {label(token.id)}
                          </button>
                          {token.form !== null ? (
                            <select
                              aria-label={t("Display form")}
                              value={token.form}
                              onChange={(event) => {
                                const form = sidebarRowItemForms(token.id).find(
                                  (candidate) => candidate === event.target.value,
                                );
                                if (form !== undefined)
                                  void save(setSidebarRowTokenForm(layout, token.key, form));
                              }}
                            >
                              {sidebarRowItemForms(token.id).map((form) => (
                                <option key={form} value={form}>
                                  {t(forms[form])}
                                </option>
                              ))}
                            </select>
                          ) : null}
                          <select
                            aria-label={t("Move item to line")}
                            value={line}
                            onChange={(event) => {
                              const target: SidebarRowLine | undefined = lines.find(
                                (candidate) => candidate === event.target.value,
                              );
                              if (target !== undefined)
                                void save(
                                  moveSidebarRowToken(
                                    layout,
                                    token.key,
                                    target,
                                    layout[target].length,
                                  ),
                                );
                            }}
                          >
                            {lines
                              .filter((target) => token.id !== "title" || target !== "hidden")
                              .map((target) => (
                                <option key={target} value={target}>
                                  {t(names[target])}
                                </option>
                              ))}
                          </select>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t("Move up")}
                            disabled={index === 0}
                            onClick={() =>
                              void save(moveSidebarRowToken(layout, token.key, line, index - 1))
                            }
                          >
                            <ArrowUpIcon />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            aria-label={t("Move down")}
                            disabled={index === layout[line].length - 1}
                            onClick={() =>
                              void save(moveSidebarRowToken(layout, token.key, line, index + 1))
                            }
                          >
                            <ArrowDownIcon />
                          </Button>
                        </div>
                      ))}
                  </section>
                ))}
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={layout.keepLines.length > 0}
                    onChange={(event) =>
                      void save(
                        setSidebarRowLineKept(
                          setSidebarRowLineKept(layout, "middle", event.target.checked),
                          "bottom",
                          event.target.checked,
                        ),
                      )
                    }
                  />
                  {t("Keep empty lines")}
                </label>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      void updateClientSettings({
                        sidebarRowLayout: {},
                        sidebarRowLayoutSetAt: localSidebarRowLayoutSetAt(),
                      })
                    }
                  >
                    {t("Reset")}
                  </Button>
                  <DialogClose render={<Button size="sm" />}>{t("Done")}</DialogClose>
                </div>
              </div>
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      }
    />
  );
}
