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
import { useCommands } from "../data/queries";
import type { Command } from "../data/speis";
import { Icon } from "./Icon";

type Toast = {
  id: number;
  message: ReactNode;
  tone?: "success";
  undo?: () => void;
  /** Runs when the toast goes away without an undo: the deferred half of a destructive action. */
  commit?: () => void;
};

/** The dark card a toast sits on, its icon and its action button: also the update banner's. */
export const TOAST_CARD =
  "pointer-events-auto relative flex min-h-14 w-full items-center gap-2.5 overflow-hidden rounded-2xl bg-[#1e2621] py-1.5 pr-1.5 pl-4 text-[15px] font-bold text-white shadow-[0_8px_20px_rgba(30,38,33,.3)] motion-safe:animate-[toast-in_160ms_ease-out] dark:bg-[#edeae2] dark:text-[#1e2621]";
export const TOAST_ICON = "shrink-0 text-[#9fd3b4] dark:text-[#2e6a4c]";
export const TOAST_ACTION =
  "pressable inline-flex min-h-11 items-center gap-1.5 rounded-xl px-3 font-extrabold text-[#9fd3b4] dark:text-[#1f4d36]";

const ToastContext = createContext<(toast: Omit<Toast, "id">) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [toast, setToast] = useState<Toast | null>(null);
  const waiting = useRef<Toast | null>(null);
  const settle = useCallback(() => {
    const pending = waiting.current;
    waiting.current = null;
    pending?.commit?.();
  }, []);
  const show = useCallback(
    (next: Omit<Toast, "id">) => {
      settle();
      const shown = { ...next, id: Date.now() };
      waiting.current = shown;
      setToast(shown);
    },
    [settle],
  );
  const dismiss = useCallback(() => {
    settle();
    setToast(null);
  }, [settle]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(dismiss, 5000);
    return () => clearTimeout(timer);
  }, [toast, dismiss]);

  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden" && settle();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", settle);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", settle);
    };
  }, [settle]);

  const success = toast?.tone === "success";
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 z-[70] mx-auto flex max-w-md justify-center px-4"
        style={
          success
            ? { top: "calc(48px + env(safe-area-inset-top))" }
            : { bottom: "calc(var(--toast-offset, 104px) + env(safe-area-inset-bottom))" }
        }
      >
        {toast && (
          <div
            key={toast.id}
            role="status"
            className={
              success
                ? "pointer-events-auto relative flex w-full items-center gap-2 overflow-hidden rounded-2xl bg-brand px-3.5 py-1 text-xs font-bold text-white shadow-lg motion-safe:animate-[toast-in_160ms_ease-out]"
                : TOAST_CARD
            }
          >
            {success ? (
              <span aria-hidden="true">★</span>
            ) : (
              <Icon name="check" size={20} className={TOAST_ICON} />
            )}
            <span className="min-w-0 flex-1">{toast.message}</span>
            {toast.undo && (
              <button
                type="button"
                onClick={() => {
                  waiting.current = null;
                  toast.undo?.();
                  setToast(null);
                }}
                className={success ? "pressable min-h-10 font-extrabold" : TOAST_ACTION}
              >
                {!success && <Icon name="undo" size={18} />}
                {t("common.undo")}
              </button>
            )}
            <span
              aria-hidden="true"
              className="absolute inset-x-0 bottom-0 h-[3px] origin-left bg-[#9fd3b4] animate-[toast-progress_5s_linear_forwards] dark:bg-[#2e6a4c]"
            />
          </div>
        )}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

/** Sends one or more stock commands, after any they need first, and offers to undo them for five seconds. */
export function useUndoable(householdId: string) {
  const { send, undo } = useCommands(householdId);
  const toast = useToast();
  return useCallback(
    (
      next: Command | readonly Command[],
      message: string | Pick<Toast, "message" | "tone">,
      before: readonly Command[] = [],
    ) => {
      const list = Array.isArray(next) ? next : [next];
      if (list.length === 0) return;
      send(...before, ...list);
      toast({
        ...(typeof message === "string" ? { message } : message),
        undo: () => {
          for (const cmd of [...list].reverse()) undo(cmd.id);
        },
      });
    },
    [send, undo, toast],
  );
}
