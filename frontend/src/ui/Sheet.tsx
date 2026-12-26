import {
  type ComponentProps,
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import { pictureOf, stillMotion } from "./motion";
import { type CloseOverlay, useOverlay } from "./overlay";
import { useSheetPull } from "./useSheetPull";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The modal dialog a sheet opens from. A modal dialog puts everything outside itself out of
 * reach, so its sheets have to render inside it. Outside one, a sheet renders on the body, where
 * no moving row or block can carry it along. */
export const SheetHost = createContext<HTMLElement | null>(null);

/** A sheet that is open, and where focus goes when it closes. */
type Open = { panel: HTMLElement; returnTo: HTMLElement | null };
const open: Open[] = [];
/** Counts sheets as they open, to tell one sheet replacing another from a sheet that closes. */
let opened = 0;

const tabStops = (root: Element | null) =>
  [...(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])].filter(
    (element) => element.offsetParent !== null,
  );

/** Tab goes round the sheet and through the buttons of a toast, which lies above it. */
function goRound(event: KeyboardEvent, dialog: HTMLElement) {
  if (event.key !== "Tab" || event.defaultPrevented) return;
  const back = event.shiftKey;
  const toasts = document.querySelector("[data-toasts]");
  const active = document.activeElement ?? document.body;
  const here = [dialog, toasts].find((part) => part?.contains(active));
  // Focus is in something else that is modal, such as the camera.
  if (!here && active !== document.body) return;
  const ahead = back ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
  if (here && tabStops(here).some((stop) => active.compareDocumentPosition(stop) & ahead)) return;
  const parts = (here === dialog) === back ? [dialog, toasts] : [toasts, dialog];
  const round = parts.flatMap(tabStops);
  if (back) round.reverse();
  // The buttons of a toast do not take focus below a modal that the browser itself opened.
  const next = [...round, dialog].find((stop) => {
    stop.focus();
    return document.activeElement === stop;
  });
  if (next) event.preventDefault();
}

/** A sheet over the page. Closes on Escape, browser Back, the backdrop and its Close button, and on
 * a phone when a finger pulls it down by the bar or the heading.
 * Its head reads the same on every sheet: what it is about, the question, one quiet line. */
export function Sheet({
  title,
  subtitle,
  eyebrow,
  lead,
  label,
  focus,
  history = true,
  guarded = false,
  tone,
  onClose,
  children,
  tall = false,
  surface = "canvas",
  toasts = false,
}: {
  /** The heading, beside the round Close button. It names the dialog. */
  title: ReactNode;
  /** One quiet line under the heading: what the sheet is about right now. */
  subtitle?: ReactNode;
  /** A short label or tag above the heading: what kind of thing this is. */
  eyebrow?: ReactNode;
  /** Before the heading: the tile of the food the sheet is about, or a step back. */
  lead?: ReactNode;
  /** The dialog's name where the heading changes while the sheet is open. */
  label?: string;
  /** False for the question asked when someone leaves a screen: Back has just been pressed and
   * is being held by the router, so this sheet must not take Back for itself. */
  history?: boolean;
  /** A tap beside the sheet keeps it open: a stray tap must not throw away what someone chose in
   * it. Pulled down, it gives a little and goes back. Its Close button, Escape and Back still
   * close it. */
  guarded?: boolean;
  /** Start on the heading instead of the first control: for a list to browse that begins with a
   * search field, where a phone would raise its keyboard over the list. Start on Close where the
   * other controls wait for something to load. */
  focus?: "title" | "close";
  /** A sheet that throws food away says so with its heading. */
  tone?: "danger";
  onClose: CloseOverlay;
  children: ReactNode;
  tall?: boolean;
  surface?: "canvas" | "card";
  /** Toasts appear while this sheet is open, so it leaves room for one above it. It does so without
   * being asked when a toast is there as it opens. */
  toasts?: boolean;
}) {
  const { t } = useTranslation();
  useOverlay(onClose, { history });
  const [room] = useState(() => toasts || document.querySelector("[data-toasts] > *") !== null);
  const host = use(SheetHost) ?? (typeof document === "undefined" ? null : document.body);
  const titleId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const pull = useSheetPull({ panel, guarded, onClose });
  useSheetExit(wrapper);
  const opener = useRef<HTMLElement | null | undefined>(undefined);
  if (opener.current === undefined && typeof document !== "undefined") {
    // Focus on the body is no focus: the button that had it was disabled or is gone.
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active !== document.body ? active : null;
  }

  useEffect(() => {
    const dialog = panel.current;
    if (!dialog) return;
    const self: Open = { panel: dialog, returnTo: opener.current ?? null };
    open.push(self);
    const onKey = (event: KeyboardEvent) => {
      if (open.at(-1) === self) goRound(event, dialog);
    };
    window.addEventListener("keydown", onKey);
    if (!dialog.contains(document.activeElement)) {
      const target =
        dialog.querySelector<HTMLElement>("[data-autofocus]") ??
        [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].find(
          (element) => !element.hasAttribute("data-sheet-close"),
        ) ??
        dialog;
      // The sheet is still below the screen edge on its way in. Scrolling to it would jerk the page.
      target.focus({ preventScroll: true });
    }
    return () => {
      window.removeEventListener("keydown", onKey);
      open.splice(open.indexOf(self), 1);
      queueMicrotask(() => {
        // Strict Mode replays this effect while the sheet is still open.
        if (dialog.isConnected) return;
        const top = open.at(-1);
        // Another sheet took this one's place. Focus stays there, and that sheet gives it back
        // to whatever opened this one.
        if (top && !top.panel.contains(self.returnTo)) {
          if (!top.returnTo?.isConnected) top.returnTo = self.returnTo;
        } else if (self.returnTo?.isConnected) self.returnTo.focus();
      });
    };
  }, []);

  // The same sheet asking its next question, with the control that had focus gone: focus goes to
  // the question, so it is read out and never falls out of the sheet.
  const asked = useRef(title);
  useEffect(() => {
    if (asked.current === title) return;
    asked.current = title;
    if (!panel.current?.contains(document.activeElement)) heading.current?.focus();
  }, [title]);

  if (!host) return null;
  return createPortal(
    <div
      ref={wrapper}
      className={`fixed inset-0 z-[60] flex flex-col items-center justify-end sm:justify-center ${room ? "pt-(--toast-room)" : ""}`}
    >
      <button
        type="button"
        aria-hidden="true"
        tabIndex={-1}
        disabled={guarded}
        onClick={onClose}
        className={`sheet-backdrop absolute inset-0 ${surface === "card" ? "bg-black/40" : "bg-black/45"}`}
      />
      <section
        ref={panel}
        data-toasts-above=""
        data-pulled={pull.down === undefined ? undefined : ""}
        style={{ transform: pull.down ? `translateY(${pull.down}px)` : undefined }}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        aria-labelledby={label === undefined ? titleId : undefined}
        tabIndex={-1}
        className={`relative flex ${room ? "min-h-0 overflow-y-auto" : ""} w-full max-w-xl flex-col gap-3 rounded-t-3xl px-4 text-ink outline-none sm:rounded-3xl sm:p-6 sheet-panel ${pull.down === undefined ? "ease-out motion-safe:transition-transform motion-safe:duration-200" : ""} ${surface === "card" ? "max-h-[92dvh] bg-card pt-3 pb-[max(20px,env(safe-area-inset-bottom))] shadow-2xl" : `bg-canvas pt-2.5 pb-[max(16px,env(safe-area-inset-bottom))] ${tall ? "h-[88dvh]" : "max-h-[80dvh]"}`}`}
      >
        {/* What the finger takes is at least 44 px high, whatever the text size, and as wide as the
            sheet. */}
        <span
          ref={pull.bar}
          aria-hidden="true"
          className={`w-10 shrink-0 select-none self-center rounded-full before:absolute before:inset-x-0 before:top-0 before:h-11 before:min-h-[44px] sm:hidden ${surface === "card" ? "h-1 bg-track" : "h-[5px] bg-bar-off"}`}
        />
        {/* With large text on a phone the heading goes under the tile and the Close button. */}
        <header ref={pull.heading} className="sheet-header relative max-[15rem]:flex-wrap">
          {lead}
          <div
            className={`min-w-0 flex-1 self-center ${lead ? "max-[15rem]:order-last max-[15rem]:basis-full" : ""}`}
          >
            {eyebrow}
            <h2
              ref={heading}
              id={titleId}
              tabIndex={-1}
              data-autofocus={focus === "title" || undefined}
              className="sheet-title outline-none"
              data-tone={tone}
            >
              {title}
            </h2>
            {subtitle && <div className="sheet-subtitle">{subtitle}</div>}
          </div>
          <button
            type="button"
            data-sheet-close
            data-autofocus={focus === "close" || undefined}
            className="pressable icon-button ml-auto"
            aria-label={t("common.close")}
            onClick={onClose}
          >
            <Icon name="close" size={20} />
          </button>
        </header>
        {children}
      </section>
    </div>,
    host,
  );
}

/** A question asked before something is lost: what happens, then the choices, the safe one first. */
export function ConfirmSheet({
  children,
  ...head
}: Pick<ComponentProps<typeof Sheet>, "title" | "subtitle" | "onClose" | "history" | "children">) {
  return (
    <Sheet {...head}>
      <div className="flex flex-col gap-1">{children}</div>
    </Sheet>
  );
}

/** The choice of a question that throws something away. */
export function DangerButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      data-tone="danger"
      className="pressable action-text w-full text-base"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** A closing sheet leaves the way it came. React has removed it by then, so a copy that nobody can
 * reach takes its place for the moment, and `index.css` plays the way out on `.sheet-leaving`.
 * One sheet replacing another fades where it stands, so the two do not cross. */
function useSheetExit(wrapper: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const live = wrapper.current;
    const host = live?.parentElement;
    if (!live || !host) return;
    opened += 1;
    return () => {
      if (stillMotion()) return;
      const copy = frozenCopy(live);
      const before = opened;
      queueMicrotask(() => {
        // Strict Mode replays this effect while the sheet is still open.
        if (live.isConnected) return;
        if (opened !== before) copy.picture.dataset.swap = "";
        copy.showIn(host);
      });
    };
  }, [wrapper]);
}

/** A picture of a sheet as it stands, scrolled as it was. Shown, it removes itself when its way
 * out has played. */
function frozenCopy(element: HTMLElement) {
  // Scroll offsets are not part of a clone, and only apply once it is in the document.
  const scrolled = [...element.querySelectorAll("*")].map((node) => node.scrollTop);
  const picture = pictureOf(element);
  picture.classList.add("sheet-leaving");
  return {
    picture,
    showIn(host: HTMLElement) {
      host.append(picture);
      const nodes = picture.querySelectorAll("*");
      scrolled.forEach((top, index) => {
        const node = nodes[index];
        if (top && node) node.scrollTop = top;
      });
      const remove = () => picture.remove();
      const playing = picture.getAnimations({ subtree: true }).map((each) => each.finished);
      Promise.allSettled(playing).then(remove);
      // A tab in the background never finishes an animation.
      setTimeout(remove, 600);
    },
  };
}
