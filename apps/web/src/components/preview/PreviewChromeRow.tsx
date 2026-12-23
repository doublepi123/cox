import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { Tooltip, TooltipTrigger } from "~/components/ui/tooltip";
import { useTranslation } from "../../i18n";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { ArrowLeft, ArrowRight, ExternalLink, PictureInPicture2 } from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from "react";

import { Button } from "~/components/ui/button";

import { cn } from "~/lib/utils";
import { preloadThreadPreviewMiniPlayer } from "./ThreadPreviewMiniPlayerHost";

interface Props {
  url: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  refreshDisabled: boolean;
  inputDisabled?: boolean | undefined;
  /** Owned by the caller so its shortcut handler can focus the address bar directly. */
  urlInputRef: RefObject<HTMLInputElement | null>;
  onBack: () => void;
  onForward: () => void;
  onRefresh: () => void;
  onSubmit: (url: string) => void;
  onOpenInBrowser?: (() => void) | undefined;
  onPictureInPicture?: (() => void) | undefined;
  pictureInPicture?: boolean | undefined;
  pictureInPictureDisabled?: boolean | undefined;
  trailingActions?: ReactNode;
  leadingActions?: ReactNode;
}

const NOOP = () => {};

export function PreviewChromeRow({
  url,
  loading,
  canGoBack,
  canGoForward,
  refreshDisabled,
  inputDisabled,
  urlInputRef: inputRef,
  onBack,
  onForward,
  onRefresh,
  onSubmit,
  onOpenInBrowser,
  onPictureInPicture,
  pictureInPicture,
  pictureInPictureDisabled,
  trailingActions,
  leadingActions,
}: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(url);
  const [inputFocused, setInputFocused] = useState(false);
  const composingRef = useRef(false);

  const submit = () => {
    const next = draft.trim();
    if (next.length === 0) return;
    onSubmit(next);
    inputRef.current?.blur();
  };
  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    submit();
  };

  return (
    <div className="@container/chrome relative">
      <form
        onSubmit={handleSubmit}
        className="flex h-10 min-h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2 max-sm:h-12 max-sm:min-h-12 max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11 in-data-[preview-panel-mode=inline]:mb-3 in-data-[preview-panel-mode=inline]:h-7 in-data-[preview-panel-mode=inline]:min-h-7 in-data-[preview-panel-mode=inline]:border-b-transparent @max-[30rem]/chrome:h-auto! @max-[30rem]/chrome:min-h-0! @max-[30rem]/chrome:flex-wrap @max-[30rem]/chrome:gap-y-1"
        data-surface-subheader
      >
        <div
          className="flex items-center gap-0.5 @max-[30rem]/chrome:order-2"
          role="group"
          aria-label={t("Navigation")}
        >
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={canGoBack ? onBack : NOOP}
                disabled={!canGoBack}
                aria-label={t("Back")}
                type="button"
              />
            }
            label={t("Back")}
          >
            <ArrowLeft />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={canGoForward ? onForward : NOOP}
                disabled={!canGoForward}
                aria-label={t("Forward")}
                type="button"
              />
            }
            label={t("Forward")}
          >
            <ArrowRight />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={refreshDisabled ? NOOP : onRefresh}
                disabled={refreshDisabled}
                aria-label={t("Refresh")}
                aria-busy={loading || undefined}
                type="button"
              />
            }
            label={t("Refresh")}
          >
            <RefreshIcon refreshing={loading} />
          </SharedTooltipTrigger>
        </div>

        {leadingActions ? (
          <div className="flex min-w-0 max-w-28 shrink items-center overflow-hidden [&_*]:min-w-0 [&_*]:max-w-full @max-[30rem]/chrome:order-3">
            {leadingActions}
          </div>
        ) : null}

        <div className="group/address h-7 min-w-0 flex-1 max-sm:h-[2.875rem] @max-[30rem]/chrome:order-1 @max-[30rem]/chrome:grow-0 @max-[30rem]/chrome:shrink-0 @max-[30rem]/chrome:basis-full @max-[30rem]/chrome:w-full">
          <div
            className="relative flex h-full w-full min-w-0 cursor-text items-center rounded-[var(--control-radius)] border border-border/60 bg-muted/35 text-base text-foreground ring-ring/24 shadow-none transition-colors hover:bg-muted/40 has-[input:disabled]:opacity-64 has-[input:focus-visible]:border-ring has-[input:focus-visible]:bg-background has-[input:focus-visible]:ring-[3px] has-[input:focus-visible]:ring-inset sm:text-sm"
            onMouseDown={(event) => {
              const target = event.target as HTMLElement;
              if (target.closest("button, a, input, select, textarea, [role='button']")) return;
              event.preventDefault();
              inputRef.current?.focus();
            }}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  <input
                    ref={inputRef}
                    value={inputFocused ? draft : url}
                    onChange={(event) => setDraft(event.target.value)}
                    onFocus={() => {
                      setDraft(url);
                      setInputFocused(true);
                      queueMicrotask(() => inputRef.current?.select());
                    }}
                    onBlur={() => {
                      setInputFocused(false);
                    }}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      composingRef.current = false;
                    }}
                    onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                      if (event.key === "Enter") {
                        if (
                          composingRef.current ||
                          event.nativeEvent.isComposing ||
                          event.keyCode === 229
                        ) {
                          return;
                        }
                        event.preventDefault();
                        if (event.repeat) return;
                        submit();
                        return;
                      }
                      if (event.key === "Escape") {
                        if (
                          composingRef.current ||
                          event.nativeEvent.isComposing ||
                          event.keyCode === 229
                        ) {
                          return;
                        }
                        event.preventDefault();
                        setDraft(url);
                        inputRef.current?.blur();
                      }
                    }}
                    dir="auto"
                    placeholder={t("Search or enter URL")}
                    aria-label={t("Search or enter URL")}
                    data-workspace-focus-default
                    spellCheck={false}
                    autoCapitalize="none"
                    autoCorrect="off"
                    inputMode="url"
                    enterKeyHint="go"
                    disabled={inputDisabled}
                    data-preview-url-input
                    className="h-full min-w-0 flex-1 rounded-[inherit] bg-transparent px-[calc(--spacing(2.5)-1px)] text-base leading-normal text-foreground outline-none placeholder:text-placeholder max-sm:min-h-11 sm:text-sm"
                  />
                }
              />
            </Tooltip>
            {onOpenInBrowser && !inputFocused ? (
              <div className="flex items-center pe-1 pointer-coarse:hidden max-sm:hidden @max-[30rem]/chrome:hidden">
                <span className="pointer-events-none flex opacity-0 transition-opacity focus-within:pointer-events-auto focus-within:opacity-100 group-hover/address:pointer-events-auto group-hover/address:opacity-100">
                  <SharedTooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={onOpenInBrowser}
                        aria-label={t("Open in system browser")}
                        type="button"
                      />
                    }
                    label={t("Open in system browser")}
                  >
                    <ExternalLink />
                  </SharedTooltipTrigger>
                </span>
              </div>
            ) : null}
            <div className="hidden items-center pe-1 pointer-coarse:flex max-sm:flex">
              <Button
                variant="ghost"
                size="icon-xs"
                type="submit"
                aria-label={t("Open")}
                disabled={inputDisabled}
              >
                <ArrowRight />
              </Button>
            </div>
          </div>
        </div>

        {onPictureInPicture || trailingActions ? (
          <div className="flex items-center gap-1 @max-[30rem]/chrome:order-4 @max-[30rem]/chrome:ms-auto">
            {onPictureInPicture ? (
              <SharedTooltipTrigger
                render={
                  <Button
                    variant={pictureInPicture ? "secondary" : "ghost"}
                    size="icon-xs"
                    onPointerEnter={
                      pictureInPictureDisabled ? undefined : preloadThreadPreviewMiniPlayer
                    }
                    onFocus={pictureInPictureDisabled ? undefined : preloadThreadPreviewMiniPlayer}
                    onClick={onPictureInPicture}
                    aria-label={
                      pictureInPicture ? t("Close floating preview") : t("Float preview over chat")
                    }
                    aria-pressed={pictureInPicture ? "true" : "false"}
                    type="button"
                    disabled={pictureInPictureDisabled}
                  />
                }
                label={
                  <>
                    {pictureInPicture ? t("Close floating preview") : t("Float preview over chat")}
                  </>
                }
              >
                <PictureInPicture2 className={cn(pictureInPicture && "text-primary")} />
              </SharedTooltipTrigger>
            ) : null}
            {trailingActions}
          </div>
        ) : null}
      </form>
      <div
        aria-hidden
        data-loading={loading}
        className="preview-loading-progress pointer-events-none absolute bottom-0 left-0 z-10 h-0.5 w-full origin-left rounded-r-full bg-primary"
        style={{ boxShadow: "0 0 6px 1px var(--color-ring)" }}
      />
    </div>
  );
}
