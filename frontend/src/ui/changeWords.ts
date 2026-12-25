import type { TFunction } from "i18next";
import type { Language } from "../i18n";
import type { Line, State } from "./changes";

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
  "receipt_changed",
] as const;

export function knownError(t: TFunction, detail: string | null): string | null {
  const known = KNOWN_ERRORS.find((code) => code === detail);
  return known ? t(`household.errors.${known}`) : null;
}

/** How changes stand that were not saved, each by its name: "Nicht gespeichert: Ben entfernen." */
export function changeWords(lines: readonly Line[], t: TFunction, language: Language): string {
  const together = (kind: Exclude<State["kind"], "saved" | "refused">) => {
    const names = lines
      .filter(({ state }) => state.kind === kind)
      .map(({ change }) => change.what(t));
    const what = new Intl.ListFormat(language).format(new Set(names));
    return names.length > 0 ? [t(`ended.${kind}`, { what })] : [];
  };
  const words = {
    saved: [],
    refused: [
      ...new Set(
        lines.flatMap(({ change: { what }, state }) =>
          state.kind === "refused"
            ? [
                t("ended.refused", {
                  what: what(t),
                  why: knownError(t, state.detail) ?? t("ended.tryAgain"),
                }),
              ]
            : [],
        ),
      ),
    ],
    unknown: [
      ...together("unknown"),
      ...new Set(
        lines.flatMap(({ change: { lost }, state }) =>
          state.kind === "unknown" && lost ? [lost(t)] : [],
        ),
      ),
    ],
    running: together("running"),
    not_sent: together("not_sent"),
    too_late: together("too_late"),
    stays: together("stays"),
    not_undone: together("not_undone"),
  } satisfies Record<State["kind"], string[]>;
  return Object.values(words).flat().join(" ");
}

/** All that a toast says. A message that is only about changes also says what one needs that was not
 * sent. */
export function toastWords(
  { message, lines = [] }: { message?: string; lines?: readonly Line[] },
  t: TFunction,
  language: Language,
): string {
  const words = changeWords(lines, t, language);
  const offline = lines.some(({ state }) => state.kind === "not_sent");
  const needs = message === undefined && offline ? t("household.errors.offline") : "";
  return [message, words, needs].filter(Boolean).join(" ");
}
