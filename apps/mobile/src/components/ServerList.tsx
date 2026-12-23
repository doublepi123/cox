import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { SavedServerProfile } from "../connections/store";
import { hapticTick } from "../haptics";
import type { Translator } from "../i18n";

const HOLD_TO_REORDER_MS = 280;
const HOLD_SLOP = 10;
const SCROLL_EDGE = 72;

interface DragState {
  readonly id: string;
  readonly index: number;
  readonly button: HTMLButtonElement;
  readonly pointerId: number;
  readonly timer: number;
  readonly startX: number;
  readonly startY: number;
  preview: ReturnType<typeof previewReorder> | null;
}

function previewReorder(list: HTMLUListElement, card: HTMLElement, from: number, startY: number) {
  const { top, bottom, height } = card.getBoundingClientRect();
  const step = height + Number.parseFloat(getComputedStyle(list).rowGap);
  const slots = Array.from(list.querySelectorAll<HTMLElement>(".server-card"), (item) => {
    const rect = item.getBoundingClientRect();
    return { item, midpoint: rect.top + rect.height / 2 };
  });
  const listTop = list.getBoundingClientRect().top;
  const headerBottom = document.querySelector(".app-header")?.getBoundingClientRect().bottom ?? 0;
  const edge = Math.min(SCROLL_EDGE, (window.innerHeight - headerBottom) / 2);
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  let target = from;
  let clientY = startY;
  let lastDy = 0;
  let frame = 0;
  let scrollStep = 0;

  const place = () => {
    const dy = clientY - startY + listTop - list.getBoundingClientRect().top;
    if (dy === lastDy) return;
    lastDy = dy;
    card.style.transform = `translateY(${dy}px)`;
    const direction = dy > 0 ? 1 : -1;
    const leadingEdge = (dy > 0 ? bottom : top) + dy;
    let next = from;
    let neighbor = slots[next + direction];
    while (
      neighbor &&
      (dy > 0 ? leadingEdge >= neighbor.midpoint : leadingEdge <= neighbor.midpoint)
    ) {
      next += direction;
      neighbor = slots[next + direction];
    }
    if (next === target) return;
    target = next;
    for (const [index, { item }] of slots.entries()) {
      if (index > from && index <= target) item.style.transform = `translateY(${-step}px)`;
      else if (index < from && index >= target) item.style.transform = `translateY(${step}px)`;
      else if (item !== card) item.style.removeProperty("transform");
    }
    hapticTick();
  };

  const scroll = () => {
    frame = 0;
    const before = window.scrollY;
    const next = Math.max(0, Math.min(maxScroll, before + scrollStep));
    if (next === before) return;
    window.scrollTo(0, next);
    if (window.scrollY === before) return;
    place();
    frame = requestAnimationFrame(scroll);
  };

  window.addEventListener("scroll", place);
  return {
    move(y: number) {
      clientY = y;
      place();
      scrollStep = 0;
      if (maxScroll && Math.abs(y - startY) > HOLD_SLOP) {
        if (y < headerBottom + edge && window.scrollY > 0) scrollStep = -14;
        else if (y > window.innerHeight - edge && window.scrollY < maxScroll) scrollStep = 14;
      }
      if (scrollStep && !frame) frame = requestAnimationFrame(scroll);
      return target;
    },
    stop() {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", place);
      for (const { item } of slots) item.style.removeProperty("transform");
    },
  };
}

interface ServerListProps {
  readonly profiles: readonly SavedServerProfile[];
  readonly busyId: string | null;
  readonly onConnect: (id: string) => void;
  readonly onEdit: (profile: SavedServerProfile) => void;
  readonly onForget: (profile: SavedServerProfile) => void;
  readonly onMove: (id: string, index: number) => void;
  readonly t: Translator;
}

export function ServerList(props: ServerListProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClick = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const t = props.t;

  const stopDrag = useCallback((tap: boolean) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    clearTimeout(drag.timer);
    if (!tap) suppressClick.current = drag.id;
    if (drag.button.hasPointerCapture(drag.pointerId)) {
      drag.button.releasePointerCapture(drag.pointerId);
    }
    if (drag.preview) {
      drag.preview.stop();
      setDraggingId(null);
    }
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || props.busyId !== null || props.profiles.length < 2) return;
    const listeners = new AbortController();
    const { signal } = listeners;
    const cancel = () => stopDrag(false);
    const preventScroll = (event: TouchEvent) => {
      if (dragRef.current?.preview && event.cancelable) event.preventDefault();
    };
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") cancel();
    };
    list.addEventListener("touchmove", preventScroll, { passive: false, signal });
    window.addEventListener("pointerdown", cancel, { capture: true, signal });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener("resize", cancel, { signal });
    document.addEventListener("visibilitychange", cancel, { signal });
    window.addEventListener("keydown", cancelOnEscape, { signal });
    return () => {
      listeners.abort();
      cancel();
    };
  }, [props.busyId, props.profiles, stopDrag]);

  if (props.profiles.length === 0) {
    return (
      <div className="empty-state">
        <h3>{t("noServersTitle")}</h3>
        <p>{t("noServersBody")}</p>
      </div>
    );
  }

  const startDrag = (event: PointerEvent<HTMLButtonElement>, id: string, index: number) => {
    if (!event.isPrimary || event.button !== 0) return;
    suppressClick.current = null;
    if (props.busyId !== null || props.profiles.length < 2) return;
    const button = event.currentTarget;
    const timer = window.setTimeout(() => {
      const drag = dragRef.current;
      const list = listRef.current;
      const card = button.closest<HTMLElement>(".server-card");
      if (!drag || !list || !card) return;
      drag.preview = previewReorder(list, card, index, drag.startY);
      setMenuId(null);
      setDraggingId(id);
      hapticTick();
    }, HOLD_TO_REORDER_MS);
    dragRef.current = {
      id,
      index,
      button,
      pointerId: event.pointerId,
      timer,
      startX: event.clientX,
      startY: event.clientY,
      preview: null,
    };
    button.setPointerCapture(event.pointerId);
  };

  const moveDrag = (event: PointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.preview) {
      drag.preview.move(event.clientY);
    } else if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > HOLD_SLOP) {
      stopDrag(false);
    }
  };

  const finishDrag = (event: PointerEvent<HTMLElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const next = commit ? drag.preview?.move(event.clientY) : undefined;
    stopDrag(commit && !drag.preview);
    if (next !== undefined && next !== drag.index) props.onMove(drag.id, next);
  };

  return (
    <ul className="server-list" ref={listRef} data-reordering={draggingId !== null || undefined}>
      {props.profiles.map((profile, index) => {
        const menuOpen = menuId === profile.id;
        return (
          <li key={profile.id} data-server-row data-server-id={profile.id}>
            <article
              className="server-card"
              data-dragging={draggingId === profile.id ? "true" : undefined}
              aria-busy={props.busyId === profile.id}
            >
              <button
                type="button"
                className="server-card-main"
                aria-label={t("connect")}
                disabled={props.busyId !== null}
                data-connecting={props.busyId === profile.id ? "true" : undefined}
                onPointerDown={(event) => startDrag(event, profile.id, index)}
                onPointerMove={moveDrag}
                onPointerUp={(event) => finishDrag(event, true)}
                onPointerCancel={(event) => finishDrag(event, false)}
                onLostPointerCapture={(event) => finishDrag(event, false)}
                onContextMenu={(event) => event.preventDefault()}
                onClick={(event) => {
                  if (event.detail !== 0 && suppressClick.current === profile.id) {
                    suppressClick.current = null;
                    return;
                  }
                  setMenuId(null);
                  props.onConnect(profile.id);
                }}
              >
                <span className="server-identity">
                  <h3>{profile.label}</h3>
                  <span className="server-origin" title={profile.pinnedEnvironmentId}>
                    {profile.origin}
                  </span>
                </span>
                <span className="badge-row">
                  <span
                    className={`badge ${profile.origin.startsWith("http://") ? "badge-warning" : "badge-safe"}`}
                  >
                    {profile.origin.startsWith("http://") ? t("httpOptIn") : t("https")}
                  </span>
                  <span
                    className={`badge ${profile.healthStatus === "verified" ? "badge-safe" : profile.healthStatus === "unverified" ? "" : "badge-danger"}`}
                    data-testid="health-badge"
                  >
                    {t(profile.healthStatus)}
                  </span>
                  {profile.hasSavedPassword ? (
                    <span className="badge">{t("vaultSaved")}</span>
                  ) : null}
                </span>
                <span className="server-connect-state">
                  {props.busyId === profile.id ? t("connectingServer") : t("connect")}
                </span>
              </button>
              <div className="server-card-tools">
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t("serverActions")}
                  aria-expanded={menuOpen}
                  aria-haspopup="menu"
                  disabled={props.busyId !== null}
                  onClick={() => setMenuId(menuOpen ? null : profile.id)}
                >
                  ···
                </button>
                {menuOpen ? (
                  <div className="server-menu" role="menu">
                    <button type="button" role="menuitem" onClick={() => props.onEdit(profile)}>
                      {t("edit")}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={index === 0}
                      onClick={() => props.onMove(profile.id, index - 1)}
                    >
                      {t("moveUp")}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      disabled={index === props.profiles.length - 1}
                      onClick={() => props.onMove(profile.id, index + 1)}
                    >
                      {t("moveDown")}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="server-menu-danger"
                      onClick={() => {
                        setMenuId(null);
                        props.onForget(profile);
                      }}
                    >
                      {t("forget")}
                    </button>
                  </div>
                ) : null}
              </div>
            </article>
          </li>
        );
      })}
    </ul>
  );
}
