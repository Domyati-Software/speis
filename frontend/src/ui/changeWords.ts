import type { TFunction } from "i18next";
import type { Outcome } from "../data/outcome";
import type { Language } from "../i18n";

/** The reasons for a no that Speis has its own words for. */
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
] as const;

export function knownError(t: TFunction, detail: string | null): string | null {
  const known = KNOWN_ERRORS.find((code) => code === detail);
  return known ? t(`household.errors.${known}`) : null;
}

/** `what` names a change in a sentence about how it ended: "„Vorratskammer“ löschen". */
export type Ended = { what: string; outcome: Outcome };

/** How changes ended that were not saved, each by its name: "Nicht gespeichert: Ben entfernen." */
export function endedWords(ended: readonly Ended[], t: TFunction, language: Language): string {
  const together = (kind: Outcome["kind"], key: "unknown" | "notSent") => {
    const names = ended.filter(({ outcome }) => outcome.kind === kind).map(({ what }) => what);
    const what = new Intl.ListFormat(language).format(new Set(names));
    return names.length > 0 ? [t(`ended.${key}`, { what })] : [];
  };
  const words = {
    saved: [],
    refused: ended.flatMap(({ what, outcome }) =>
      outcome.kind === "refused"
        ? [t("ended.refused", { what, why: knownError(t, outcome.detail) ?? t("ended.tryAgain") })]
        : [],
    ),
    unknown: together("unknown", "unknown"),
    not_sent: together("not_sent", "notSent"),
  } satisfies Record<Outcome["kind"], string[]>;
  return Object.values(words).flat().join(" ");
}
