import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { learnedShelfLife } from "../data/apply";
import { setMinQuantityCommand } from "../data/commands";
import { meQuery, useCommands, useFoodMap, useHousehold, useSpeis } from "../data/queries";
import type { Command } from "../data/speis";
import { nameIn } from "./messageName";
import { durationLabel, type StockItem } from "./model";
import { useLotName, useName } from "./parts";
import { ToastCard } from "./ToastCard";
import { createToasts, type NewToast, type Toasts } from "./toasts";

/** Tells in the toast what the server answered to a command. */
function useServerAnswers(toasts: Toasts) {
  const { t } = useTranslation();
  const { sync } = useSpeis();
  useEffect(
    () =>
      sync.onResult((result) => {
        const current = toasts.current();
        if (result.status === "too_late") {
          // The toast that says what was done tells best what was not.
          const done = result.ids.some((id) => id === current?.commandId) && current?.message;
          toasts.turnDown((t) => done || t("ended.change.stock"));
          return;
        }
        if (result.status === "not_undone") {
          toasts.notUndone((t) => t("ended.change.stock"));
          return;
        }
        if (result.status === "rejected") {
          const { reason } = result;
          // Every line of a receipt someone else took is rejected at once: say it once.
          if (reason === "receipt_gone" && current?.rejected === reason) return;
          toasts.show({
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
        const added = current?.restock?.find((row) => row.commandId === result.id);
        if (added && result.listed) {
          const message = t("shopping.restocked", { name: nameIn(added.name) });
          toasts.update({ message, stop: added.stop });
        }
        if (result.saving && current?.commandId === result.id && current.onSaving) {
          toasts.update({ tone: "success", message: current.onSaving(result.saving) });
        }
      }),
    [toasts, sync, t],
  );
}

/** The app may not come back, and a session can end. Then nobody can undo anything any more, so what
 * a toast deferred happens now. A toast that only says something stays. */
function useLeaving(toasts: Toasts) {
  useEffect(() => {
    const leave = () => {
      if (toasts.current()?.change) toasts.dismiss();
    };
    const hidden = () => document.visibilityState === "hidden" && leave();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", leave);
    };
  }, [toasts]);
  const { data: signedOut } = useQuery({
    ...meQuery(useSpeis().data),
    enabled: false,
    select: (me) => me === null,
  });
  useEffect(() => {
    if (signedOut && toasts.current()?.undo) toasts.dismiss();
  }, [signedOut, toasts]);
}

const ToastContext = createContext<Toasts | null>(null);

/**
 * Shows one toast at a time, near the bottom of the screen and above everything else. It stands on
 * its lower edge and grows upwards, so its undo button stays put whatever the server answers.
 * `useToastPlace` finds that edge.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const { sync } = useSpeis();
  const router = useRouter();
  const [toasts] = useState(() =>
    createToasts(
      () => sync.entries().every(({ sent }) => sent),
      () =>
        new Promise((resolve) => {
          const stop = router.subscribe("onResolved", () => {
            stop();
            resolve();
          });
        }),
    ),
  );
  const toast = useSyncExternalStore(toasts.subscribe, toasts.current, toasts.current);
  const signingOut = useSyncExternalStore(toasts.subscribe, toasts.signingOut, toasts.signingOut);
  useServerAnswers(toasts);
  useLeaving(toasts);
  return (
    <ToastContext value={toasts}>
      {children}
      {/* The words here have their size in pixels, and with `--spacing` everything around them. If
       * only that grew with the text size of the browser, it would push the actions out of the card. */}
      <div
        data-toasts=""
        aria-live="polite"
        className="pointer-events-none fixed inset-0 z-[70] mx-auto flex max-w-[448px] flex-col px-4 pt-[calc(6px+env(safe-area-inset-top))] [--spacing:4px]"
      >
        {toast && !toast.forNextPage && (
          <ToastCard
            toast={toast}
            // Signing out can lead to another page, and its waiting change is saved before that.
            keep={signingOut !== null && !toast.change}
            onEnd={toasts.dismiss}
            onUndo={() => toasts.undo(toast.id)}
          />
        )}
      </div>
    </ToastContext>
  );
}

export function useToasts(): Toasts {
  const toasts = useContext(ToastContext);
  if (!toasts) throw new Error("useToasts needs a ToastProvider");
  return toasts;
}

export function useToast() {
  return useToasts().show;
}

/**
 * Whether a sheet that nobody opened with a tap may be open. It would push the toast up and bring
 * its own buttons to where undo was, so it waits until the toast is gone. Once open it stays, also
 * while its answers show toasts.
 */
export function useOpensItself(wanted: boolean) {
  const toasts = useToasts();
  const toast = useSyncExternalStore(toasts.subscribe, toasts.current, toasts.current);
  const [open, setOpen] = useState(false);
  const opens = wanted && (open || !toast);
  if (opens !== open) setOpen(opens);
  return opens;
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
      message: string | Pick<NewToast, "message" | "onSaving">,
      before: readonly Command[] = [],
    ) => {
      const list: readonly Command[] = Array.isArray(next) ? next : [next];
      if (list.length === 0) return;
      send(...before, ...list);
      toast({
        ...(typeof message === "string" ? { message } : message),
        commandId: list[0]?.id,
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
