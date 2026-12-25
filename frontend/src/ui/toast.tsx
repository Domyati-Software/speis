import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { learnedShelfLife } from "../data/apply";
import { setMinQuantityCommand } from "../data/commands";
import { useCommands, useFoodMap, useHousehold, useSpeis } from "../data/queries";
import type { Command, CommandResult } from "../data/speis";
import { Icon } from "./Icon";
import { durationLabel, type StockItem } from "./model";
import { useLotName, useName } from "./parts";

type Toast = {
  id: number;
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
  /** Runs when the toast goes away without an undo: the deferred half of a destructive action. */
  commit?: () => void;
};

const TOAST_CARD =
  "pointer-events-auto relative flex min-h-14 w-full items-center gap-2.5 overflow-hidden rounded-2xl bg-ink py-2.5 pr-1.5 pl-4 text-control font-bold leading-snug text-canvas shadow-[0_8px_20px_rgba(30,38,33,.3)] animate-[toast-in_160ms_var(--ease-out)]";
const TOAST_ICON = "shrink-0 text-chart-eaten dark:text-brand";
const TOAST_ACTION =
  "pressable inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-3 font-extrabold text-chart-eaten dark:text-forest-card";

const ToastContext = createContext<(toast: Omit<Toast, "id">) => void>(() => undefined);

const ToastDismissContext = createContext<(commandId: string) => void>(() => undefined);

const ToastTarget = createContext<(node: HTMLDivElement | null) => void>(() => undefined);

export function SheetToast() {
  const target = useContext(ToastTarget);
  return <div ref={target} className="relative w-full max-w-md shrink-0 px-4 pb-2 empty:hidden" />;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [toast, setToast] = useState<Toast | null>(null);
  const waiting = useRef<Toast | null>(null);
  const nextId = useRef(0);
  const settle = useCallback(() => {
    const pending = waiting.current;
    waiting.current = null;
    pending?.commit?.();
  }, []);
  const show = useCallback(
    (next: Omit<Toast, "id">) => {
      settle();
      nextId.current += 1;
      const shown = { ...next, id: nextId.current };
      waiting.current = shown;
      setToast(shown);
    },
    [settle],
  );
  const dismiss = useCallback(() => {
    settle();
    setToast(null);
  }, [settle]);
  const dismissCommand = useCallback((commandId: string) => {
    if (waiting.current?.commandId === commandId) {
      waiting.current = null;
    }
    setToast((current) => (current?.commandId === commandId ? null : current));
  }, []);

  const toastId = toast?.id;
  const [hover, setHover] = useState<number>();
  const [focus, setFocus] = useState<number>();
  const paused = hover === toastId || focus === toastId;
  const remaining = useRef(5000);
  useEffect(() => {
    if (toastId) remaining.current = 5000;
  }, [toastId]);
  useEffect(() => {
    if (!toastId || paused) return;
    const started = performance.now();
    const timer = setTimeout(dismiss, remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current -= performance.now() - started;
    };
  }, [toastId, dismiss, paused]);

  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden" && settle();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", settle);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", settle);
    };
  }, [settle]);

  const { sync } = useSpeis();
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
        const current = waiting.current;
        const added = current?.restock?.find((row) => row.commandId === result.id);
        if (current && added && result.listed) {
          const updated = {
            ...current,
            id: ++nextId.current,
            message: t("shopping.restocked", { name: added.name }),
            stop: added.stop,
          };
          waiting.current = updated;
          setToast(updated);
        }
        if (result.saving && current?.commandId === result.id && current.onSaving) {
          setToast({ ...current, tone: "success", message: current.onSaving(result.saving) });
        }
      }),
    [show, sync, t],
  );

  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const success = toast?.tone === "success";
  const error = toast?.tone === "error";
  const card = toast && (
    // biome-ignore lint/a11y/noStaticElementInteractions: Hover and focus only pause the status timer.
    <div
      key={toast.id}
      onPointerEnter={(e) => {
        if (toast.stop && e.pointerType === "mouse") setHover(toast.id);
      }}
      onPointerLeave={() => setHover(undefined)}
      onFocus={() => setFocus(toast.id)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocus(undefined);
      }}
      role={error ? "alert" : "status"}
      className={
        success
          ? "pointer-events-auto relative flex w-full items-center gap-2 overflow-hidden rounded-2xl bg-brand px-3.5 py-2 text-xs font-bold leading-snug text-white shadow-lg animate-[toast-in_160ms_var(--ease-out)]"
          : error
            ? "pointer-events-auto relative flex min-h-14 w-full items-center gap-2.5 overflow-hidden rounded-2xl bg-danger py-2.5 pr-1.5 pl-4 text-control font-bold leading-snug text-white shadow-[0_8px_20px_rgba(30,38,33,.3)] animate-[toast-in_160ms_var(--ease-out)]"
            : toast.stop
              ? `${TOAST_CARD} flex-wrap`
              : TOAST_CARD
      }
    >
      {success ? (
        <span aria-hidden="true" className="shrink-0">
          ★
        </span>
      ) : (
        <Icon
          name={error ? "warn" : "check"}
          size={20}
          className={error ? "shrink-0 text-white" : TOAST_ICON}
        />
      )}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{toast.message}</span>
      {toast.undo && (
        <div className={toast.stop ? "flex w-full flex-wrap justify-end gap-x-2" : "contents"}>
          {toast.stop && (
            <button type="button" className={TOAST_ACTION} onClick={toast.stop}>
              {t("shopping.stop")}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              waiting.current = null;
              toast.undo?.();
              setToast(null);
            }}
            className={
              success
                ? "pressable min-h-11 shrink-0 whitespace-nowrap font-extrabold"
                : TOAST_ACTION
            }
          >
            {!success && !toast.stop && <Icon name="undo" size={18} className="shrink-0" />}
            {t("common.undo")}
          </button>
        </div>
      )}
      <span
        aria-hidden="true"
        style={{ animationPlayState: paused ? "paused" : "running" }}
        className={`absolute inset-x-0 bottom-0 h-[3px] origin-left animate-[toast-progress_5s_linear_forwards] ${
          error ? "bg-white/60" : "bg-chart-eaten dark:bg-brand"
        }`}
      />
    </div>
  );
  return (
    <ToastContext.Provider value={show}>
      <ToastDismissContext.Provider value={dismissCommand}>
        <ToastTarget.Provider value={setTarget}>{children}</ToastTarget.Provider>
        {target ? (
          card && createPortal(card, target)
        ) : (
          <div
            aria-live="polite"
            className="pointer-events-none fixed inset-x-0 z-[70] mx-auto flex max-w-md justify-center px-4"
            style={
              success
                ? { top: "calc(48px + env(safe-area-inset-top))" }
                : { bottom: "calc(var(--toast-offset, 104px) + env(safe-area-inset-bottom))" }
            }
          >
            {card}
          </div>
        )}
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

/**
 * Sends one or more stock commands, after any they need first, and offers to undo them for five
 * seconds. `undone` runs once the stock shows the undo.
 */
export function useUndoable(householdId: string) {
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  const restock = useRestockActions(householdId);
  return useCallback(
    (
      next: Command | readonly Command[],
      message: string | Pick<Toast, "message" | "onSaving">,
      before: readonly Command[] = [],
      undone?: () => void,
    ) => {
      const list: readonly Command[] = Array.isArray(next) ? next : [next];
      if (list.length === 0) return;
      send(...before, ...list);
      toast({
        ...(typeof message === "string" ? { message } : { ...message, commandId: list[0]?.id }),
        restock: restock(list),
        undo: () => {
          void Promise.all([...list].reverse().map((cmd) => undo(cmd.id))).then(undone);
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
