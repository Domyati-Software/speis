import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toastWords } from "./changeWords";
import { Icon } from "./Icon";
import { Message } from "./messageName";
import { type Place, pictureOf, stillMotion } from "./motion";
import { useLanguage } from "./parts";
import { useToastPlace } from "./toastPlace";
import type { Toast } from "./toasts";
import { buttonOf, usePresses } from "./usePresses";

const TOAST_MS = 5000;

/** Colours only. The tone can change under a finger, so it must not change a size or a place. */
const TOAST_TONE = {
  plain: {
    card: "bg-ink text-canvas",
    icon: "text-chart-eaten dark:text-brand",
    action: "text-chart-eaten dark:text-forest-card",
    time: "bg-chart-eaten dark:bg-brand",
  },
  success: {
    card: "bg-brand text-white",
    icon: "text-white",
    action: "text-white",
    time: "bg-chart-eaten",
  },
  error: {
    card: "bg-danger text-white",
    icon: "text-white",
    action: "text-white",
    time: "bg-white/60",
  },
};

/** A card that was sent away flies on from where the finger let go. */
function flyOff(card: HTMLElement, { x, y }: Place) {
  const layer = card.parentElement;
  if (!layer || stillMotion()) return;
  const picture = pictureOf(card);
  Object.assign(picture.style, {
    animation: "none",
    transition: "none",
    pointerEvents: "none",
    position: "absolute",
    margin: "0",
    top: `${card.offsetTop}px`,
    left: `${card.offsetLeft}px`,
    width: `${card.offsetWidth}px`,
  });
  layer.append(picture);
  const sideways = Math.abs(x) > Math.abs(y);
  const gone = sideways
    ? `${Math.sign(x) * window.innerWidth}px, ${y}px`
    : `${x}px, ${layer.offsetHeight - card.offsetTop}px`;
  const flight = picture.animate(
    [{ transform: `translate(${x}px, ${y}px)` }, { transform: `translate(${gone})` }],
    { duration: 180, easing: "ease-out", fill: "forwards" },
  );
  const remove = () => picture.remove();
  flight.finished.then(remove, remove);
}

/**
 * The card and its five seconds. They stand still while a finger, the mouse or focus is on it, or
 * while something else asks to `keep` it, and begin again after. What it remembers of each ends with
 * its cause: a press with its own lift, focus when it moves on, the mouse when it leaves.
 */
export function ToastCard({
  toast,
  keep,
  onUndo,
  onEnd,
}: {
  toast: Toast;
  keep: boolean;
  onUndo: () => void;
  onEnd: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const card = useRef<HTMLDivElement>(null);
  const { held, pull, minHeight, onPointerDown, act } = usePresses(toast.id, (pulled) => {
    if (card.current) flyOff(card.current, pulled);
    onEnd();
  });
  const [hover, setHover] = useState<number>();
  const [focus, setFocus] = useState<number>();
  const cameFrom = useRef<HTMLElement>(null);
  const marginBottom = useToastPlace(card, toast.id, held);
  const paused = keep || held || (hover === toast.id && !!toast.stop) || focus === toast.id;
  const run = paused ? null : `${toast.id}.${toast.round}`;

  useEffect(() => {
    if (!run) return;
    const timer = setTimeout(onEnd, TOAST_MS);
    return () => clearTimeout(timer);
  }, [run, onEnd]);

  /** Focus that goes with the toast returns to where it was before it came here. */
  const hold = useCallback((element: HTMLDivElement) => {
    card.current = element;
    return () => {
      card.current = null;
      if (element.contains(document.activeElement))
        cameFrom.current?.focus({ preventScroll: true });
    };
  }, []);

  const tone = TOAST_TONE[toast.tone ?? "plain"];
  const button = `pressable inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 font-extrabold ${tone.action}`;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Touch, hover and focus only stop the time.
    <div
      key={toast.id}
      ref={hold}
      onPointerDown={onPointerDown}
      // A press on a button leaves focus where it is. So focus on one was moved there on purpose.
      onMouseDown={(e) => {
        if (buttonOf(e.target)) e.preventDefault();
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setHover(toast.id);
      }}
      onPointerLeave={() => setHover(undefined)}
      onFocus={(e) => {
        const from = e.relatedTarget;
        if (from instanceof HTMLElement && !e.currentTarget.contains(from)) cameFrom.current = from;
        setFocus(toast.id);
      }}
      onBlur={() => setFocus(undefined)}
      role={toast.tone === "error" ? "alert" : "status"}
      style={{ minHeight, marginBottom, transform: pull && `translate(${pull.x}px, ${pull.y}px)` }}
      className={`pointer-events-auto touch-none ${pull ? "" : "transition-transform duration-150"} relative mt-auto flex w-full shrink-0 flex-col justify-end overflow-hidden rounded-2xl pt-1 pr-1.5 pb-1.5 pl-4 text-control font-bold leading-snug shadow-[0_8px_20px_rgba(30,38,33,.3)] animate-[toast-in_160ms_var(--ease-out)] ${tone.card}`}
    >
      <div
        className={`flex items-center gap-2.5 pr-11 ${toast.undo ? "min-h-11 py-1" : "min-h-22 pt-2 pb-0.5"}`}
      >
        {toast.tone === "success" ? (
          <span aria-hidden="true" className="w-5 shrink-0 text-center">
            ★
          </span>
        ) : (
          <Icon
            name={toast.tone === "error" ? "warn" : "check"}
            size={20}
            className={`shrink-0 ${tone.icon}`}
          />
        )}
        <span
          className={`${toast.undo ? "line-clamp-3" : ""} min-w-0 hyphens-auto [overflow-wrap:anywhere]`}
        >
          <Message text={toastWords(toast, t, language)} />
        </span>
      </div>
      {toast.undo && (
        <div className="flex justify-end">
          {toast.stop && (
            <button
              key="stop"
              type="button"
              onClick={act(toast.stop)}
              className={`${button} -ml-3 mr-auto`}
            >
              {t("shopping.stop")}
            </button>
          )}
          <button key="undo" type="button" onClick={act(onUndo)} className={button}>
            <Icon name="undo" size={18} className="shrink-0" />
            {t("common.undo")}
          </button>
        </div>
      )}
      {/* The lower edge never moves, so what is placed from it stays too. */}
      <button
        type="button"
        aria-label={t("common.closeToast")}
        onClick={act(onEnd)}
        className="pressable absolute right-1.5 bottom-12.5 flex size-11 items-center justify-center rounded-full"
      >
        <Icon name="close" size={20} />
      </button>
      <span
        key={run}
        aria-hidden="true"
        className={`absolute inset-x-0 bottom-0 h-[3px] origin-left ${run ? "animate-[toast-progress_5s_linear_forwards]" : ""} ${tone.time}`}
      />
    </div>
  );
}
