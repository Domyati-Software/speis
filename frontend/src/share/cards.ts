import type { TFunction } from "i18next";
import type { ItemMilestone } from "../ui/MilestoneCelebration";
import { formatDate, type IsoDate, type Language } from "../ui/model";

/** What a card shows. A screen describes its card and `drawCard` draws it, so everything on the
 * picture that leaves the household is a field here. */
export type ShareCard =
  | { kind: "milestone"; milestone: ItemMilestone }
  | { kind: "invite"; url: string; code: string; lastDay: IsoDate };

export type CardWords = { t: TFunction; language: Language };

/** Portrait 4:5, the tallest shape chats and feeds show without cropping it. */
export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

export function cardFileName(card: ShareCard): string {
  switch (card.kind) {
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
