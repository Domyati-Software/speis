import type { TFunction } from "i18next";
import type { components } from "../api/schema";
import { formatMoney, usagePercent } from "../ui/impactFormat";
import type { ItemMilestone } from "../ui/MilestoneCelebration";
import { formatDate, type IsoDate, type Language } from "../ui/model";
import { type RescuedFood, type RescuedPeriod, rescuedPeriod } from "../ui/rescued";

type ImpactReport = components["schemas"]["ImpactReport"];

/** What a card shows. A screen describes its card and `drawCard` draws it, so everything on the
 * picture that leaves the household is a field here. */
export type ShareCard =
  | {
      kind: "monthly";
      /** The first day of the last month covered. */
      month: IsoDate;
      savedCents: number;
      currency: string;
      estimated: boolean;
      /** Null when nothing was eaten, frozen or thrown away. */
      usedPercent: number | null;
      rescued: RescuedPeriod;
    }
  | { kind: "milestone"; milestone: ItemMilestone }
  | { kind: "invite"; url: string; code: string; lastDay: IsoDate };

export type CardWords = { t: TFunction; language: Language };

/** Portrait 4:5, the tallest shape chats and feeds show without cropping it. */
export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

/** The card for what the Impact page shows of a period, or null when there is nothing to show off. */
export function monthlyCard(
  report: ImpactReport,
  foods: ReadonlyMap<string, RescuedFood["food"]>,
): ShareCard | null {
  if (report.rescued_items === 0) return null;
  return {
    kind: "monthly",
    month: report.month as IsoDate,
    savedCents: report.rescued_cents,
    currency: report.currency,
    estimated: report.estimated_count > 0,
    usedPercent: usagePercent(report.tally),
    rescued: rescuedPeriod(report, foods),
  };
}

type MonthlyCard = Extract<ShareCard, { kind: "monthly" }>;

const EARLIER_MONTHS = { month: 0, "3m": 2, year: 11 } as const;

/** "Dezember 2026" or "Oktober–Dezember 2026": a picture is still read when "this month" is over. */
export function periodName({ month, rescued }: MonthlyCard, language: Language): string {
  const last = new Date(`${month}T00:00:00Z`);
  const first = new Date(last);
  first.setUTCMonth(last.getUTCMonth() - EARLIER_MONTHS[rescued.range]);
  return new Intl.DateTimeFormat(language, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).formatRange(first, last);
}

export function savedMoney(card: MonthlyCard, language: Language): string {
  return formatMoney(card.savedCents, card.currency, language, card.estimated);
}

/** The figures under the mosaic. Purchases nobody made twice are in the euro total, so they stand
 * beside the rescued food and are not counted into it. */
export function monthlyFigures(card: MonthlyCard, { t, language }: CardWords) {
  const { eaten, frozen, avoided } = card.rescued;
  const count = (value: number) => new Intl.NumberFormat(language).format(value);
  const figures: { value: string; label: string }[] = [];
  if (eaten + frozen > 0)
    figures.push({
      value: count(eaten + frozen),
      label: t("shareCard.monthly.rescued", { count: eaten + frozen }),
    });
  if (avoided > 0)
    figures.push({
      value: count(avoided),
      label: t("shareCard.monthly.avoided", { count: avoided }),
    });
  if (card.usedPercent !== null)
    figures.push({
      value: new Intl.NumberFormat(language, { style: "percent" }).format(card.usedPercent / 100),
      label: t("shareCard.monthly.used"),
    });
  return figures;
}

export function cardFileName(card: ShareCard): string {
  switch (card.kind) {
    case "monthly":
      return `speis-${card.month.slice(0, 7)}.png`;
    case "milestone":
      return `speis-${card.milestone}.png`;
    case "invite":
      return "speis-qr.png";
  }
}

export function validUntil(lastDay: IsoDate, { t, language }: CardWords): string {
  return t("shareCard.invite.validUntil", { day: formatDate(lastDay, language, "long") });
}

/** The card in words: read out in place of the picture, and copied where a browser cannot copy
 * pictures. */
export function cardText(card: ShareCard, words: CardWords): string {
  const { t } = words;
  switch (card.kind) {
    case "monthly":
      return [
        `${periodName(card, words.language)}: ${savedMoney(card, words.language)} ${t("shareCard.monthly.saved")}`,
        ...monthlyFigures(card, words).map(({ value, label }) => `${value} ${label}`),
      ].join(", ");
    case "milestone":
      return [t(`milestone.m${card.milestone}.title`), t("shareCard.milestone.line")].join(" ");
    case "invite":
      return [
        t("shareCard.invite.heading"),
        card.url,
        `${t("household.inviteCode")}: ${card.code}`,
        validUntil(card.lastDay, words),
      ].join("\n");
  }
}

/** Words sent along with the picture. An invite needs its link as text: nobody can scan a code
 * that is on the screen of the phone in their hand. */
export function messageWith(card: ShareCard, { t }: CardWords): string | undefined {
  return card.kind === "invite" ? `${t("household.shareText")}\n${card.url}` : undefined;
}
