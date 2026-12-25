import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../api/schema";
import type { ShareCard } from "../share/cards";
import { ShareCardSheet } from "../share/ShareCardSheet";
import { Icon } from "../ui/Icon";
import { type IsoDate, relativeDay, todayIso } from "../ui/model";
import { useLanguage } from "../ui/parts";
import { SMALL_BUTTON, useCopy } from "./parts";

type Invite = components["schemas"]["InviteOut"];

/** A created invite: its code, until when anyone can join with it, its link to copy or share, and a
 * card with its QR code for someone in the same room. */
export function InviteCode({ invite }: { invite: Invite }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const copyText = useCopy();
  const copy = (text: string) => copyText(text, t("household.copied"));
  const [showCard, setShowCard] = useState(false);
  const card = useMemo<ShareCard>(
    () => ({
      kind: "invite",
      url: invite.url,
      code: invite.code,
      lastDay: invite.last_day as IsoDate,
    }),
    [invite],
  );
  const day = relativeDay(invite.last_day, todayIso(), t, language);
  const share = async () => {
    const payload = { title: "Speis", text: t("household.shareText"), url: invite.url };
    if (navigator.share && navigator.canShare?.(payload) !== false) {
      await navigator.share(payload).catch(() => undefined);
    } else {
      await copy(invite.url);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2.5 px-3.5 py-3">
      <span className="basis-full">
        <span className="block text-note font-bold text-ink-2">{t("household.inviteCode")}</span>
        <span className="block text-xl font-extrabold tracking-[0.08em]">{invite.code}</span>
        <span className="block text-xs font-semibold text-ink-2">
          {t("household.inviteValid", { day })}
        </span>
      </span>
      <button
        type="button"
        onClick={() => setShowCard(true)}
        className={`${SMALL_BUTTON} basis-full`}
      >
        <Icon name="qr" size={16} />
        {t("shareCard.invite.open")}
      </button>
      <button
        type="button"
        onClick={() => void copy(invite.url)}
        className={`${SMALL_BUTTON} grow`}
      >
        <Icon name="copy" size={16} />
        {t("household.copyLink")}
      </button>
      <button type="button" onClick={() => void share()} className={`${SMALL_BUTTON} grow`}>
        <Icon name="share" size={16} />
        {t("household.share")}
      </button>
      {showCard && (
        <ShareCardSheet
          card={card}
          title={t("shareCard.invite.title")}
          subtitle={t("shareCard.invite.subtitle")}
          onClose={() => setShowCard(false)}
        />
      )}
    </div>
  );
}
