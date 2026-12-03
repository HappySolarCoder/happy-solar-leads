"use client";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
const query = "(max-width: 900px)";
const subscribe = (fn: () => void) => {
  const media = window.matchMedia(query);
  media.addEventListener("change", fn);
  return () => media.removeEventListener("change", fn);
};
const snapshot = () => window.matchMedia(query).matches;

export function usePhoneSheet() {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}

/** Handle owns the gesture, so scrolling form fields never drags the sheet. */
export default function TerritorySheet({
  collapsed,
  onCollapse,
  title,
  children,
  className = "",
  lead = null,
  message = null,
}: {
  collapsed: boolean;
  onCollapse: (value: boolean) => void;
  title: string;
  children: ReactNode;
  className?: string;
  /** Draw tools. They sit above the sheet and share its transform. */
  lead?: ReactNode;
  /** Replaces the handle title at the same height. Null keeps the title. */
  message?: ReactNode;
}) {
  const compact = usePhoneSheet();
  const hidden = compact && collapsed;
  const panel = useRef<HTMLElement>(null);
  const motion = useRef<HTMLDivElement>(null);
  const gesture = useRef<{ id: number; y: number; delta: number } | null>(null);
  const swiped = useRef(false);
  useEffect(() => {
    const node = motion.current;
    if (!node) return;
    if (!hidden) {
      node.classList.remove("is-settled");
      return;
    }
    const duration = getComputedStyle(node).transitionDuration;
    if (!duration || duration === "0s") {
      node.classList.add("is-settled");
      return;
    }
    node.classList.remove("is-settled");
    const done = (event: Event) => {
      if (event instanceof TransitionEvent && event.propertyName !== "transform") return;
      node.classList.add("is-settled");
    };
    node.addEventListener("transitionend", done);
    return () => node.removeEventListener("transitionend", done);
  }, [hidden]);
  function reset() {
    gesture.current = null;
    motion.current?.classList.remove("is-dragging");
    motion.current?.style.removeProperty("--rt-sheet-drag");
  }
  return (
    <div ref={motion} className={`rt-sheet-motion${hidden ? " is-collapsed" : ""}${className.includes("rt-sheet-assign") ? " is-assign" : ""}`}>
      {compact ? lead : null}
    <section
      ref={panel}
      className={`rt-panel rt-sheet${hidden ? " is-collapsed" : ""}${className ? ` ${className}` : ""}`}
      aria-label="Territory controls"
    >
      <div className="rt-sheet-handle">
        <span className="rt-sheet-grip" aria-hidden="true" />
        <div className="rt-sheet-title">
          {compact && message ? <div className="rt-sheet-message">{message}</div> : <span>{title}</span>}
        </div>
        <button
          className="rt-sheet-toggle"
          aria-expanded={!hidden}
          aria-controls="rt-sheet-content"
          aria-label={hidden ? "Show territory details" : "Hide territory details"}
          onPointerDown={(e) => {
            if (!e.isPrimary || e.button !== 0) return;
            swiped.current = false;
            motion.current?.classList.add("is-dragging");
            gesture.current = { id: e.pointerId, y: e.clientY, delta: 0 };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const g = gesture.current;
            if (!g || g.id !== e.pointerId) return;
            g.delta = e.clientY - g.y;
            const limit = Math.max(0, (panel.current?.offsetHeight || 52) - 52);
            const delta = hidden
              ? Math.max(-limit, Math.min(0, g.delta))
              : Math.min(limit, Math.max(0, g.delta));
            motion.current?.classList.add("is-dragging");
            motion.current?.style.setProperty("--rt-sheet-drag", `${delta}px`);
          }}
          onPointerUp={(e) => {
            const g = gesture.current;
            if (!g || g.id !== e.pointerId) return;
            if (Math.abs(g.delta) > 35) {
              swiped.current = true;
              onCollapse(g.delta > 0);
            }
            reset();
            if (e.currentTarget.hasPointerCapture(e.pointerId))
              e.currentTarget.releasePointerCapture(e.pointerId);
          }}
          onPointerCancel={reset}
          onClick={(e) => {
            if (swiped.current && e.detail !== 0) {
              swiped.current = false;
              return;
            }
            swiped.current = false;
            onCollapse(!hidden);
          }}
        >
          {hidden ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
        </button>
      </div>
      <div
        id="rt-sheet-content"
        className="rt-sheet-content"
        inert={hidden}
        aria-hidden={hidden || undefined}
      >
        {children}
      </div>
    </section>
    </div>
  );
}
