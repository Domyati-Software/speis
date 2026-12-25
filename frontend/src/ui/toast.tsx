import { useQuery } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { learnedShelfLife } from "../data/apply";
import { setMinQuantityCommand } from "../data/commands";
import { meQuery, useCommands, useFoodMap, useHousehold, useSpeis } from "../data/queries";
import type { Command, CommandResult } from "../data/speis";
import { Icon } from "./Icon";
import { durationLabel, type StockItem } from "./model";
import { useLotName, useName } from "./parts";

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
  /** Sends a change that waits until nobody can undo it any more. Only the toast calls it, and
   * goes in the same step, so there is never an undo for a change that is on its way. */
  commit?: () => Promise<unknown>;
};

type NewToast = Omit<Toast, "id" | "round">;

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

const ToastContext = createContext<(toast: NewToast) => void>(() => undefined);

const ToastDismissContext = createContext<(commandId: string) => void>(() => undefined);

const ToastEndContext = createContext<() => Promise<unknown>>(() => Promise.resolve());

/**
 * A button of the toast. The server can change the toast while a finger is down, and the click then
 * goes to whatever is under the finger when it lifts. So a button acts only on a press that began
 * on it. The keyboard and assistive tools click without a press.
 */
function ToastAction({
  onPress,
  className,
  children,
}: {
  onPress: () => void;
  className: string;
  children: ReactNode;
}) {
  const press = useRef<number>(undefined);
  return (
    <button
      type="button"
      className={`pressable inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 font-extrabold ${className}`}
      onPointerDown={(e) => {
        press.current = e.pointerId;
      }}
      onPointerCancel={() => {
        press.current = undefined;
      }}
      onClick={(e) => {
        // In an older Safari a click does not say which pointer it came from.
        const { pointerId = press.current } = e.nativeEvent as Partial<PointerEvent>;
        const began = pointerId !== undefined && pointerId === press.current;
        press.current = undefined;
        if (began || e.detail === 0) onPress();
      }}
    >
      {children}
    </button>
  );
}

/** The card and its five seconds. They stand still under a finger, and begin again when it lifts. */
function ToastCard({
  toast,
  onUndo,
  onTimeUp,
}: {
  toast: Toast;
  onUndo: () => void;
  onTimeUp: () => void;
}) {
  const { t } = useTranslation();
  const [pointer, setPointer] = useState<number>();
  const [touched, setTouched] = useState<{ id: number; height: number }>();
  const [hover, setHover] = useState<number>();
  const [focus, setFocus] = useState<number>();
  const paused =
    pointer !== undefined || (hover === toast.id && !!toast.stop) || focus === toast.id;
  const run = paused ? null : `${toast.id}.${toast.round}`;

  useEffect(() => {
    if (!run) return;
    const timer = setTimeout(onTimeUp, TOAST_MS);
    return () => clearTimeout(timer);
  }, [run, onTimeUp]);

  // The window hears the end of a press even where its button is gone. A hidden page ends it too.
  useEffect(() => {
    if (pointer === undefined) return;
    const end = (event: Event) => {
      if (!(event instanceof PointerEvent) || event.pointerId === pointer) setPointer(undefined);
    };
    const ends = ["pointerup", "pointercancel", "visibilitychange"];
    for (const type of ends) window.addEventListener(type, end, true);
    return () => {
      for (const type of ends) window.removeEventListener(type, end, true);
    };
  }, [pointer]);

  const tone = TOAST_TONE[toast.tone ?? "plain"];
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Touch, hover and focus only stop the time.
    <div
      key={toast.id}
      onPointerDown={(e) => {
        setPointer(e.pointerId);
        setTouched({ id: toast.id, height: e.currentTarget.offsetHeight });
      }}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse") setHover(toast.id);
      }}
      onPointerLeave={() => setHover(undefined)}
      onFocus={(e) => {
        // A touch or click leaves its focus behind, which would stop the time for good.
        if (touched?.id !== toast.id || e.target.matches(":focus-visible")) setFocus(toast.id);
      }}
      onBlur={() => setFocus(undefined)}
      role={toast.tone === "error" ? "alert" : "status"}
      // A toast that got shorter under a finger would let its click through to the page.
      style={{ minHeight: touched?.height }}
      className={`pointer-events-auto relative flex min-h-14 w-full flex-wrap content-end items-center gap-x-2.5 overflow-hidden rounded-2xl py-1.5 pr-1.5 pl-4 text-control font-bold leading-snug shadow-[0_8px_20px_rgba(30,38,33,.3)] animate-[toast-in_160ms_var(--ease-out)] ${tone.card}`}
    >
      <div
        className={`flex max-w-full flex-1 basis-auto items-center gap-2.5 ${toast.undo ? "py-1 pr-2.5" : "min-h-11"}`}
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
        <span className="line-clamp-3 min-w-0 hyphens-auto [overflow-wrap:anywhere]">
          {toast.message}
        </span>
      </div>
      {toast.undo && (
        <div className={`flex flex-wrap justify-end ${toast.stop ? "w-full" : "ml-auto"}`}>
          {toast.stop && (
            <ToastAction key="stop" onPress={toast.stop} className={`-ml-3 mr-auto ${tone.action}`}>
              {t("shopping.stop")}
            </ToastAction>
          )}
          <ToastAction key="undo" onPress={onUndo} className={tone.action}>
            <Icon name="undo" size={18} className="shrink-0" />
            {t("common.undo")}
          </ToastAction>
        </div>
      )}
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
  const [toast, setToast] = useState<Toast | null>(null);
  const waiting = useRef<Toast | null>(null);
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const nextId = useRef(0);
  const settle = useCallback(() => {
    const commit = waiting.current?.commit;
    waiting.current = null;
    if (commit) saving.current = Promise.allSettled([saving.current, commit()]);
  }, []);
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
  const dismiss = useCallback(() => {
    settle();
    setToast(null);
  }, [settle]);
  const end = useCallback(() => {
    dismiss();
    return saving.current;
  }, [dismiss]);
  const dismissCommand = useCallback((commandId: string) => {
    if (waiting.current?.commandId === commandId) {
      waiting.current = null;
    }
    setToast((current) => (current?.commandId === commandId ? null : current));
  }, []);

  // The app may not come back, so what a toast deferred happens now. Then there is nothing to undo.
  useEffect(() => {
    const leave = () => {
      if (waiting.current?.commit) dismiss();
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
        const change = (answer: Pick<Toast, "message" | "stop" | "tone">) => {
          const current = waiting.current;
          if (!current) return;
          waiting.current = { ...current, ...answer, round: current.round + 1 };
          setToast(waiting.current);
        };
        const current = waiting.current;
        const added = current?.restock?.find((row) => row.commandId === result.id);
        if (added && result.listed) {
          change({ message: t("shopping.restocked", { name: added.name }), stop: added.stop });
        }
        if (result.saving && current?.commandId === result.id && current.onSaving) {
          change({ tone: "success", message: current.onSaving(result.saving) });
        }
      }),
    [show, sync, t],
  );

  return (
    <ToastContext.Provider value={show}>
      <ToastDismissContext.Provider value={dismissCommand}>
        <ToastEndContext.Provider value={end}>
          {children}
          <div
            data-toasts=""
            aria-live="polite"
            className="pointer-events-none fixed inset-x-0 top-0 z-[70] mx-auto flex h-(--toast-place) max-w-md items-end px-4"
          >
            {toast && (
              <ToastCard
                toast={toast}
                onTimeUp={dismiss}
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
        </ToastEndContext.Provider>
      </ToastDismissContext.Provider>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

export function useDismissToast() {
  return useContext(ToastDismissContext);
}

/** Ends the toast now, as its time would. The promise waits for the changes that are on their way. */
export function useEndToast() {
  return useContext(ToastEndContext);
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
      toast({ message: t("shopping.off", { name }), undo: () => undo(command.id) });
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
    const name = lotName(food, key.variant);
    return t("flows.setDate.learned", {
      name,
      duration: durationLabel(days, t),
      place: place.name,
    });
  };
}
