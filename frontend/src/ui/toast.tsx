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
import { loadNewVersion, useNewVersion } from "../pwa/update";
import { Icon } from "./Icon";

type Toast = {
  id: number;
  message: ReactNode;
  undo?: () => void;
  /** Runs when the toast goes away without an undo: the deferred half of a destructive action. */
  commit?: () => void;
};

const ToastContext = createContext<(toast: Omit<Toast, "id">) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const updateReady = useNewVersion();
  const [toast, setToast] = useState<Toast | null>(null);
  const undoStack = useRef<Toast[]>([]);
  const nextId = useRef(0);

  const show = useCallback((next: Omit<Toast, "id">) => {
    const shown = { ...next, id: ++nextId.current };
    if (shown.undo || shown.commit) undoStack.current.push(shown);
    setToast(shown);
  }, []);

  const settle = useCallback(() => {
    setToast(null);
    for (const entry of undoStack.current.splice(0)) entry.commit?.();
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => {
      const latest = undoStack.current.at(-1);
      if (latest && latest !== toast) setToast(latest);
      else settle();
    }, 5000);
    return () => clearTimeout(timer);
  }, [toast, settle]);

  useEffect(() => {
    const hidden = () => document.visibilityState === "hidden" && settle();
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", settle);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", settle);
    };
  }, [settle]);

  function undo() {
    const entry = undoStack.current.pop();
    setToast(undoStack.current.at(-1) ?? null);
    entry?.undo?.();
  }

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite">
        {toast ? (
          <FloatingToast
            key={toast.id}
            message={toast.message}
            action={toast.undo && { label: t("common.undo"), onClick: undo }}
          />
        ) : (
          updateReady && (
            <FloatingToast
              message={t("flows.update.ready")}
              icon="undo"
              action={{ label: t("flows.update.refresh"), onClick: () => void loadNewVersion() }}
            />
          )
        )}
      </div>
    </ToastContext.Provider>
  );
}

function FloatingToast({
  message,
  icon = "check",
  action,
}: {
  message: ReactNode;
  icon?: "check" | "undo";
  action?: { label: string; onClick: () => void };
}) {
  return (
    <div
      data-floating-toast
      role="status"
      className="fixed inset-x-4 z-50 mx-auto flex min-h-11 max-w-[416px] items-center justify-between gap-2 rounded-[22px] bg-brand px-4 text-sm font-medium text-white shadow-lg motion-safe:animate-[toast-in_160ms_ease-out]"
      style={{ bottom: "calc(var(--toast-offset, 16px) + env(safe-area-inset-bottom))" }}
    >
      <Icon name={icon} size={18} />
      <span className="min-w-0 flex-1 py-1 text-[13px] leading-4">{message}</span>
      {action && (
        <>
          <span aria-hidden="true">•</span>
          <button
            type="button"
            className="pressable min-h-11 min-w-11 font-semibold underline underline-offset-2"
            onClick={action.onClick}
          >
            {action.label}
          </button>
        </>
      )}
    </div>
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
    (next: Command | readonly Command[], message: ReactNode, before: readonly Command[] = []) => {
      const list = Array.isArray(next) ? next : [next];
      if (list.length === 0) return;
      send(...before, ...list);
      toast({
        message,
        undo: () => {
          for (const cmd of [...list].reverse()) undo(cmd.id);
        },
      });
    },
    [send, undo, toast],
  );
}
