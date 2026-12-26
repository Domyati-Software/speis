import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { outcomeOf } from "../data/outcome";
import { useSetLanguage } from "../data/queries";
import type { Language } from "../i18n";
import type { Name, State } from "../ui/changes";
import { Icon } from "../ui/Icon";
import { Segmented, useLanguage } from "../ui/parts";
import { useToast, useToasts } from "../ui/toast";

export const ROW =
  "flex min-h-14 items-center gap-3 border-divider border-t px-3.5 first:border-t-0";
export const SMALL_BUTTON = "pressable action-secondary action-inline";
export const HINT_TEXT = "m-0 text-note font-semibold text-ink-2";

/** A numbered setup step inside a rounded settings card. */
export function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3 border-divider border-t px-4 py-3.5 first:border-t-0">
      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-brand text-note font-extrabold text-white">
        {n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <p className="m-0 pt-0.5 text-base font-extrabold">{title}</p>
        {children}
      </div>
    </li>
  );
}

/** Copies text and says in a toast that it did, or that it could not. */
export function useCopy() {
  const { t } = useTranslation();
  const toast = useToast();
  return async (text: string, copied: string): Promise<boolean> => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ message: copied });
      return true;
    } catch {
      toast({ message: t("household.copyFailed"), tone: "error" });
      return false;
    }
  };
}

/**
 * Sends a change that nobody can undo, named by `what`. It answers how the change ended, and a toast
 * says so unless it was saved. Signing out waits for it. `undo` takes back what the page showed
 * before the server's yes. `lost` is what the toast adds when the answer is lost.
 */
export function useServerChange() {
  const { send } = useToasts();
  const client = useQueryClient();
  return (
    what: Name,
    request: () => Promise<unknown>,
    undo = () => {},
    lost?: Name,
  ): Promise<State> => {
    const save = async () => {
      const outcome = await outcomeOf(request);
      if (outcome.kind !== "saved") undo();
      // The toast says that the app will show what holds.
      if (outcome.kind === "unknown") void client.invalidateQueries();
      return outcome;
    };
    return send({ what, save, undo, lost });
  };
}

/** A square button that shows only an icon, such as a bin to remove a row. */
export function IconButton({
  icon,
  label,
  disabled = false,
  onClick,
}: {
  icon: "chevronUp" | "chevronDown" | "bin";
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="pressable flex size-11 items-center justify-center rounded-xl text-ink-3 disabled:opacity-30"
    >
      <Icon name={icon} size={20} />
    </button>
  );
}

export function LanguagePicker() {
  const { t, i18n } = useTranslation();
  const language = useLanguage();
  const setLanguage = useSetLanguage();
  const change = useServerChange();
  const choose = (next: Language) => {
    if (language === next || setLanguage.isPending) return;
    void i18n.changeLanguage(next);
    void change(
      (t) => t("ended.change.language"),
      () => setLanguage.mutateAsync(next),
      () => void i18n.changeLanguage(language),
    );
  };
  return (
    <Segmented
      label={t("household.language")}
      value={language}
      onChange={choose}
      options={[
        { value: "de", label: "Deutsch" },
        { value: "en", label: "English" },
      ]}
    />
  );
}
