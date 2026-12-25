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
export function periodName({ rescued }: MonthlyCard, language: Language): string {
  const last = new Date(`${rescued.month}T00:00:00Z`);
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
  const { rescued } = card;
  const figures: { value: string; label: string }[] = [];
  const add = (what: "rescued" | "avoided" | "combined", count: number) => {
    if (count > 0)
      figures.push({
        value: new Intl.NumberFormat(language).format(count),
        label: t(`shareCard.monthly.${what}`, { count }),
      });
  };
  if (rescued.kind === "total") {
    add("combined", rescued.items);
  } else {
    add("rescued", rescued.eaten + rescued.frozen);
    add("avoided", rescued.avoided);
  }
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
      return `speis-${card.rescued.month.slice(0, 7)}.png`;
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
