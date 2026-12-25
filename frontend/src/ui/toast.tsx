import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { learnedShelfLife } from "../data/apply";
import { setMinQuantityCommand } from "../data/commands";
import type { Outcome } from "../data/outcome";
import { meQuery, useCommands, useFoodMap, useHousehold, useSpeis } from "../data/queries";
import type { Command, CommandResult } from "../data/speis";
import { type Ended, endedWords } from "./changeWords";
import { Icon } from "./Icon";
import { Message, nameIn } from "./messageName";
import { durationLabel, type StockItem } from "./model";
import { type Place, pictureOf, stillMotion } from "./motion";
import { useLanguage, useLotName, useName } from "./parts";

/** A change that waits until nobody can undo it any more. */
type Change = {
  /** Its name in a message about how it ended. */
  what: string;
  /** Sends it. Only the toast calls it, and goes in the same step, so there is never an undo for a
   * change that is on its way. */
  save: () => Promise<Outcome>;
};

/** A change that is on its way. `tell` says how it ended, unless it was saved. */
type Sent = { what: string; ended: Promise<Outcome>; tell: (outcome: Outcome) => void };

type Toast = {
  id: number;
  /** Counts the server's answers that changed it. Each one starts its time again. */
  round: number;
  message: string;
  /** An error is red with a warning sign, so a failure never looks like a success. */
  tone?: "success" | "error";
  /** Why the server rejected the command this toast is about. */
  rejected?: CommandResult["reason"];
  commandId?: string;
  onSaving?: (saving: NonNullable<CommandResult["saving"]>) => string;
  undo?: () => void;
  restock?: { commandId: string; name: string; stop: () => void }[];
  stop?: () => void;
  change?: Change;
  /** The changes whose end it tells. */
  ended?: readonly Ended[];
};

type NewToast = Omit<Toast, "id" | "round">;

const TOAST_MS = 5000;
/** A finger that goes further than this is no longer a tap. Browsers draw the line here too. */
const TAP_PX = 16;
/** A finger that lifts this far from where it began has sent the toast away. */
const AWAY_PX = 40;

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

const ToastContext = createContext<{
  show: (toast: NewToast) => void;
  dismissCommand: (commandId: string) => void;
  send: (change: Change) => Promise<Outcome>;
  end: (gaveUp: AbortSignal) => Promise<Ended[]>;
}>({
  show: () => undefined,
  dismissCommand: () => undefined,
  send: ({ save }) => save(),
  end: () => Promise.resolve([]),
});

/** A finger, pen or mouse button that went down on a toast. */
type Press = {
  pointer: number;
  toast: number;
  /** The button it began on. */
  button: Element | null;
  /** False for good once it went too far, also when it comes back. */
  tap: boolean;
  /** The first finger pulls the card. A mouse does not: it selects the text. */
  swipes: boolean;
  from: Place;
  /** How far it is from where it began. */
  way: Place;
};

const buttonOf = (target: EventTarget) =>
  target instanceof Element ? target.closest("button") : null;

/** A busy page gets several moves as one. The way out and back is then only in their list. */
function follow(press: Press, e: PointerEvent): Press {
  const wayTo = (at: PointerEvent) => ({
    x: at.clientX - press.from.x,
    y: at.clientY - press.from.y,
  });
  const way = wayTo(e);
  const all = [...(e.getCoalescedEvents?.() ?? []).map(wayTo), way];
  return { ...press, way, tap: press.tap && all.every(({ x, y }) => Math.hypot(x, y) <= TAP_PX) };
}

/** Where a finger has pulled the card: up and to the sides with it, and not down. */
function pullOf({ way }: Press) {
  const x = Math.sign(way.x) * Math.max(0, Math.abs(way.x) - Math.max(0, way.y));
  const y = Math.min(0, way.y);
  const far = Math.hypot(x, y);
  const share = far > TAP_PX ? 1 - TAP_PX / far : 0;
  return { x: x * share, y: y * share, away: far >= AWAY_PX };
}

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
    bottom: "0",
    left: `${card.offsetLeft}px`,
    width: `${card.offsetWidth}px`,
  });
  layer.append(picture);
  const sideways = Math.abs(x) > Math.abs(y);
  const gone = sideways
    ? `${Math.sign(x) * window.innerWidth}px, ${y}px`
    : `${x}px, ${-layer.offsetHeight}px`;
  const flight = picture.animate(
    [{ transform: `translate(${x}px, ${y}px)` }, { transform: `translate(${gone})` }],
    { duration: 180, easing: "ease-out", fill: "forwards" },
  );
  const remove = () => picture.remove();
  flight.finished.then(remove, remove);
}

/**
 * The card and its five seconds. They stand still while a finger, the mouse or focus is on it, and
 * begin again after. What it remembers of each ends with its cause: a finger with its own lift,
 * whatever the others do, focus when it moves on, the mouse when it leaves.
 */
function ToastCard({
  toast,
  onUndo,
  onEnd,
}: {
  toast: Toast;
  onUndo: () => void;
  onEnd: () => void;
}) {
  const { t } = useTranslation();
  const card = useRef<HTMLDivElement>(null);
  const presses = useRef<readonly Press[]>([]);
  const [down, setDown] = useState(presses.current);
  const update = useCallback((next: readonly Press[]) => {
    presses.current = next;
    setDown(next);
  }, []);
  /** The press that ended last. Its click comes next. */
  const lifted = useRef<Press>(undefined);
  // The click comes after the lift, so the height lasts until the toast it lands on is gone.
  const [floor, setFloor] = useState<{ toast: number; height: number }>();
  const [hover, setHover] = useState<number>();
  const [focus, setFocus] = useState<number>();
  const cameFrom = useRef<HTMLElement>(null);
  const paused = down.length > 0 || (hover === toast.id && !!toast.stop) || focus === toast.id;
  const run = paused ? null : `${toast.id}.${toast.round}`;
  const swipe = down.find((press) => press.swipes && press.toast === toast.id);
  const pull = swipe && pullOf(swipe);

  useEffect(() => {
    if (!run) return;
    const timer = setTimeout(onEnd, TOAST_MS);
    return () => clearTimeout(timer);
  }, [run, onEnd]);

  // The window sees a press all the way. The button it began on does not: the pointer can leave it
  // in one move, and the button itself can go.
  useEffect(() => {
    const isOf = (e: PointerEvent) => (press: Press) => press.pointer === e.pointerId;
    const move = (e: PointerEvent) => {
      if (!presses.current.some(isOf(e))) return;
      update(presses.current.map((press) => (isOf(e)(press) ? follow(press, e) : press)));
    };
    const end = (e: PointerEvent) => {
      const began = presses.current.find(isOf(e));
      if (!began) return;
      update(presses.current.filter((other) => other !== began));
      setFloor((last) => last && { ...last, toast: toast.id });
      if (e.type !== "pointerup") return;
      const press = follow(began, e);
      lifted.current = press;
      if (!press.swipes || press.toast !== toast.id) return;
      const pulled = pullOf(press);
      if (!pulled.away) return;
      if (card.current) flyOff(card.current, pulled);
      onEnd();
    };
    const hide = () => update([]);
    window.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", end, true);
    window.addEventListener("pointercancel", end, true);
    window.addEventListener("visibilitychange", hide, true);
    return () => {
      window.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", end, true);
      window.removeEventListener("pointercancel", end, true);
      window.removeEventListener("visibilitychange", hide, true);
    };
  }, [toast.id, onEnd, update]);

  /** Focus that goes with the toast returns to where it was before it came here. */
  const hold = useCallback((element: HTMLDivElement) => {
    card.current = element;
    return () => {
      card.current = null;
      if (element.contains(document.activeElement))
        cameFrom.current?.focus({ preventScroll: true });
    };
  }, []);

  /**
   * The server can change the toast while a finger is down, and the click then goes to whatever is
   * under the finger when it lifts. So a button acts only on a press that began on it and stayed a
   * tap. The keyboard and assistive tools click without a press.
   */
  const act = (action: () => void) => (e: MouseEvent<HTMLButtonElement>) => {
    const press = lifted.current;
    lifted.current = undefined;
    // In an older Safari a click does not say which pointer it came from.
    const { pointerId = press?.pointer } = e.nativeEvent as Partial<PointerEvent>;
    const tapped = press?.tap && press.pointer === pointerId && press.button === e.currentTarget;
    if (tapped || e.detail === 0) action();
  };

  const tone = TOAST_TONE[toast.tone ?? "plain"];
  const button = `pressable inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 font-extrabold ${tone.action}`;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Touch, hover and focus only stop the time.
    <div
      key={toast.id}
      ref={hold}
      onPointerDown={(e) => {
        lifted.current = undefined;
        // The end of an earlier press can get lost, as when a menu opens over the page.
        const others = presses.current.filter((press) => press.pointer !== e.pointerId);
        const press = {
          pointer: e.pointerId,
          toast: toast.id,
          button: buttonOf(e.target),
          tap: true,
          swipes: others.length === 0 && e.pointerType !== "mouse",
          from: { x: e.clientX, y: e.clientY },
          way: { x: 0, y: 0 },
        };
        update([...others, press]);
        setFloor({ toast: toast.id, height: e.currentTarget.getBoundingClientRect().height });
      }}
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
      // A toast that got shorter under a finger would let its click through to the page.
      style={{
        minHeight: down.length > 0 || floor?.toast === toast.id ? floor?.height : undefined,
        transform: pull && `translate(${pull.x}px, ${pull.y}px)`,
      }}
      className={`pointer-events-auto touch-none ${pull ? "" : "transition-transform duration-150"} relative flex w-full flex-col justify-end overflow-hidden rounded-2xl pt-1 pr-1.5 pb-1.5 pl-4 text-control font-bold leading-snug shadow-[0_8px_20px_rgba(30,38,33,.3)] animate-[toast-in_160ms_var(--ease-out)] ${tone.card}`}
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
          <Message text={toast.message} />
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
      {/* The lower edge never moves beside undo, so what is placed from it stays too. A message
      without undo that needs more room grows down, and the button keeps the same spot. */}
      <button
        type="button"
        aria-label={t("common.closeToast")}
        onClick={act(onEnd)}
        className="pressable absolute top-[min(100%-94px,30px)] right-1.5 flex size-11 items-center justify-center rounded-full"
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

/**
 * Shows one toast at a time, in one place for every page and sheet: at the top of the screen, above
 * everything. The place never changes, and the toast stands on its lower edge and grows upwards. So
 * its undo button stays where it is, whatever the server answers and whatever opens underneath.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const [toast, setToast] = useState<Toast | null>(null);
  const waiting = useRef<Toast | null>(null);
  const onTheirWay = useRef(new Set<Sent>());
  const nextId = useRef(0);
  /** Says how a change ended that was not saved, together with what the toast on the screen already
   * tells. The words are those of now, not of when the change left. */
  const tell = useRef((_: Ended) => {});
  const send = useCallback(async ({ what, save }: Change) => {
    const sent: Sent = {
      what,
      ended: save(),
      tell: (outcome) => {
        if (outcome.kind !== "saved") tell.current({ what, outcome });
      },
    };
    onTheirWay.current.add(sent);
    const outcome = await sent.ended;
    onTheirWay.current.delete(sent);
    sent.tell(outcome);
    return outcome;
  }, []);
  const settle = useCallback(() => {
    const change = waiting.current?.change;
    waiting.current = null;
    if (change) void send(change);
  }, [send]);
  const show = useCallback(
    (next: NewToast) => {
      settle();
      nextId.current += 1;
      const shown = { ...next, id: nextId.current, round: 0 };
      waiting.current = shown;
      setToast(shown);
    },
    [settle],
  );
  useEffect(() => {
    tell.current = (last) => {
      const ended = [...(waiting.current?.ended ?? []), last];
      const offline = ended.some(({ outcome }) => outcome.kind === "not_sent");
      const words = endedWords(ended, t, language);
      const message = offline ? `${words} ${t("household.errors.offline")}` : words;
      show({ tone: "error", message, ended });
    };
  }, [show, t, language]);
  const dismiss = useCallback(() => {
    settle();
    setToast(null);
  }, [settle]);
  const end = useCallback(
    async (gaveUp: AbortSignal) => {
      dismiss();
      const open = [...onTheirWay.current];
      const ended = open.map(async (sent) => {
        const { what } = sent;
        sent.tell = () => {};
        const late = new Promise<Outcome>((resolve) => {
          const giveUp = () => {
            // That it is not known was said. Only a no is news then: the screen shows the rest.
            sent.tell = (outcome) => {
              if (outcome.kind === "refused") tell.current({ what, outcome });
            };
            resolve({ kind: "unknown" });
          };
          gaveUp.addEventListener("abort", giveUp);
        });
        return { what, outcome: await Promise.race([sent.ended, late]) };
      });
      return (await Promise.all(ended)).filter(({ outcome }) => outcome.kind !== "saved");
    },
    [dismiss],
  );
  const dismissCommand = useCallback((commandId: string) => {
    if (waiting.current?.commandId === commandId) {
      waiting.current = null;
    }
    setToast((current) => (current?.commandId === commandId ? null : current));
  }, []);

  // The app may not come back, so what a toast deferred happens now. Then there is nothing to undo.
  useEffect(() => {
    const leave = () => {
      if (waiting.current?.change) dismiss();
    };
    const hidden = () => document.visibilityState === "hidden" && leave();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leave);
    };
  }, [dismiss]);

  const { data, sync } = useSpeis();
  // A session can also end by itself. Nobody can undo anything in it then.
  const { data: signedOut } = useQuery({
    ...meQuery(data),
    enabled: false,
    select: (me) => me === null,
  });
  useEffect(() => {
    if (signedOut) dismiss();
  }, [signedOut, dismiss]);

  useEffect(
    () =>
      sync.onResult((result) => {
        if (result.status === "rejected") {
          const { reason } = result;
          // Every line of a receipt someone else took is rejected at once: say it once.
          if (reason === "receipt_gone" && waiting.current?.rejected === reason) return;
          show({
            tone: "error",
            rejected: reason,
            message: t(
              reason === "stock_changed"
                ? "sync.changed"
                : reason === "receipt_gone"
                  ? "sync.receiptGone"
                  : "sync.rejected",
            ),
          });
          return;
        }
        // It stays the same toast with the same undo button: a finger may be down on it right now.
        const update = (answer: Pick<Toast, "message" | "stop" | "tone">) => {
          const current = waiting.current;
          if (!current) return;
          waiting.current = { ...current, ...answer, round: current.round + 1 };
          setToast(waiting.current);
        };
        const current = waiting.current;
        const added = current?.restock?.find((row) => row.commandId === result.id);
        if (added && result.listed) {
          update({
            message: t("shopping.restocked", { name: nameIn(added.name) }),
            stop: added.stop,
          });
        }
        if (result.saving && current?.commandId === result.id && current.onSaving) {
          update({ tone: "success", message: current.onSaving(result.saving) });
        }
      }),
    [show, sync, t],
  );

  const toasts = useMemo(
    () => ({ show, dismissCommand, send, end }),
    [show, dismissCommand, send, end],
  );
  return (
    <ToastContext.Provider value={toasts}>
      {children}
      <div
        data-toasts=""
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-0 z-[70] mx-auto flex min-h-(--toast-place) max-w-md items-end px-4 pt-[calc(6px+env(safe-area-inset-top))]"
      >
        {toast && (
          <ToastCard
            toast={toast}
            onEnd={dismiss}
            onUndo={() => {
              // The time can run out just before the page shows it. The change is sent then.
              if (waiting.current?.id !== toast.id) return;
              waiting.current = null;
              toast.undo?.();
              setToast(null);
            }}
          />
        )}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext).show;
}

export function useDismissToast() {
  return useContext(ToastContext).dismissCommand;
}

/** Sends a change that nobody can undo, and says how it ended unless it was saved. */
export function useSaveNow() {
  return useContext(ToastContext).send;
}

/** Ends the toast now, as its time would, and answers with the changes that were not saved. It
 * waits for those on their way until `gaveUp`. The caller says how these ended. */
export function useEndToast() {
  return useContext(ToastContext).end;
}

function useStopRestock(householdId: string) {
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const { t } = useTranslation();
  return useCallback(
    (foodId: string, name: string) => {
      const command = {
        ...setMinQuantityCommand(foodId, 0),
        remove_auto: true,
      };
      send(command);
      toast({
        message: t("shopping.off", { name: nameIn(name) }),
        undo: () => undo(command.id),
      });
    },
    [send, undo, toast, t],
  );
}

function restockFoodId(command: Command) {
  switch (command.type) {
    case "use_up":
      return command.lot.food_id;
    case "check_stock":
      return command.purchase ? null : command.food_id;
    case "set_min_quantity":
      return command.min_quantity > 0 ? command.food_id : null;
    default:
      return null;
  }
}

/** Only the server knows whether a command created a new entry across household devices. */
export function useRestockActions(householdId: string) {
  const stop = useStopRestock(householdId);
  const foods = useFoodMap(householdId);
  const nameOf = useName();
  return (list: readonly Command[]) =>
    list.flatMap((cmd) => {
      const id = restockFoodId(cmd);
      const food = id && foods?.get(id);
      if (!food) return [];
      const name = nameOf(food.names);
      return [{ commandId: cmd.id, name, stop: () => stop(food.id, name) }];
    });
}

/** Sends one or more stock commands, after any they need first, and offers to undo them for five seconds. */
export function useUndoable(householdId: string) {
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const restock = useRestockActions(householdId);
  return useCallback(
    (
      next: Command | readonly Command[],
      message: string | Pick<Toast, "message" | "onSaving">,
      before: readonly Command[] = [],
    ) => {
      const list: readonly Command[] = Array.isArray(next) ? next : [next];
      if (list.length === 0) return;
      send(...before, ...list);
      toast({
        ...(typeof message === "string" ? { message } : { ...message, commandId: list[0]?.id }),
        restock: restock(list),
        undo: () => {
          for (const cmd of [...list].reverse()) undo(cmd.id);
        },
      });
    },
    [send, undo, toast, restock],
  );
}

/**
 * "Speis learned: Milch keeps ~ 9 days in the fridge" when the date a command saves teaches its
 * food's estimate, else null. `lot` is a set_expiry's lot before it.
 */
export function useLearnedMessage(householdId: string) {
  const { t } = useTranslation();
  const foods = useFoodMap(householdId);
  const locations = useHousehold(householdId).data?.locations;
  const lotName = useLotName();
  return (command: Command | undefined, lot?: Pick<StockItem, "addedOn" | "openedOn">) => {
    if (command?.type !== "add" && command?.type !== "set_expiry") return null;
    const days = learnedShelfLife(command, lot);
    const key = command.type === "add" ? command : command.lot;
    const food = foods?.get(key.food_id);
    const place = locations?.find((location) => location.id === key.location_id);
    if (days === null || !food || !place) return null;
    return t("flows.setDate.learned", {
      name: nameIn(lotName(food, key.variant)),
      duration: durationLabel(days, t),
      place: nameIn(place.name),
    });
  };
}
