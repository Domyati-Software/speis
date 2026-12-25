import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { useSetLanguage } from "../data/queries";
import type { Language } from "../i18n";
import { Icon } from "../ui/Icon";
import { Segmented, useLanguage } from "../ui/parts";
import { useToast } from "../ui/toast";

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

const KNOWN_ERRORS = [
  "last_owner",
  "only_household",
  "location_not_empty",
  "last_location",
  "too_many_mailboxes",
  "too_many_mcp_tokens",
  "first_check_taken",
  "first_check_no_phone",
  "check_reminder_time",
  "check_reminder_no_phone",
  "check_reminder_muted",
  "check_reminder_paused",
  "receipt_changed",
] as const;
type KnownError = (typeof KNOWN_ERRORS)[number];

function isKnown(detail: string | null): detail is KnownError {
  return KNOWN_ERRORS.some((code) => code === detail);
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

/** Runs a server change and says in one line what went wrong, in kitchen words. */
export function useServerChange() {
  const { t } = useTranslation();
  const toast = useToast();
  return async (change: () => Promise<unknown>, onError?: () => void): Promise<boolean> => {
    try {
      await change();
      return true;
    } catch (error) {
      onError?.();
      const detail = error instanceof ApiError ? error.detail : null;
      toast({
        tone: "error",
        message: isKnown(detail)
          ? t(`household.errors.${detail}`)
          : error instanceof ApiError
            ? t("household.errors.failed")
            : t("household.errors.offline"),
      });
      return false;
    }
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
