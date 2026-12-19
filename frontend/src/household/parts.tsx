import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { useSetLanguage } from "../data/queries";
import type { Language } from "../i18n";
import { Icon } from "../ui/Icon";
import { Segmented, useLanguage } from "../ui/parts";
import { useToast } from "../ui/toast";

export const ROW =
  "flex min-h-14 items-center gap-3 border-divider border-t px-3.5 first:border-t-0";
export const SMALL_BUTTON =
  "pressable inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-brand-soft px-3.5 text-sm font-extrabold text-brand-ink disabled:opacity-50";

const KNOWN_ERRORS = [
  "last_owner",
  "only_household",
  "location_not_empty",
  "last_location",
  "too_many_mailboxes",
] as const;
type KnownError = (typeof KNOWN_ERRORS)[number];

function isKnown(detail: string | null): detail is KnownError {
  return KNOWN_ERRORS.some((code) => code === detail);
}

/** Copies text and says in a toast that it did, or that it could not. */
export function useCopy() {
  const { t } = useTranslation();
  const toast = useToast();
  return async (text: string, copied: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast({ message: copied });
    } catch {
      toast({ message: t("household.copyFailed"), tone: "error" });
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
    <div className="w-44 shrink-0">
      <Segmented
        label={t("household.language")}
        value={language}
        onChange={choose}
        options={[
          { value: "de", label: "Deutsch" },
          { value: "en", label: "English" },
        ]}
      />
    </div>
  );
}
