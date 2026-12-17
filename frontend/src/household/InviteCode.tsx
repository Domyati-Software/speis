import { useTranslation } from "react-i18next";
import type { components } from "../api/schema";
import { Icon } from "../ui/Icon";
import { relativeDay, todayIso, toIsoDate } from "../ui/model";
import { useLanguage } from "../ui/parts";
import { SMALL_BUTTON, useCopy } from "./parts";

type Invite = components["schemas"]["InviteOut"];

/** A created invite: its code, until when anyone can join with it, and its link to copy or share. */
export function InviteCode({ invite }: { invite: Invite }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const copyText = useCopy();
  const copy = (text: string) => copyText(text, t("household.copied"));
  // The link closes at midnight, so the day it still works through is the one before.
  const lastDay = toIsoDate(new Date(Date.parse(invite.expires_at) - 60_000));
  const day = relativeDay(lastDay, todayIso(), t, language);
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
      <span className="min-w-[140px] flex-1">
        <span className="block text-[13px] font-bold text-ink-2">{t("household.inviteCode")}</span>
        <span className="block text-xl font-extrabold tracking-[0.08em]">{invite.code}</span>
        <span className="block text-xs font-semibold text-ink-2">
          {t("household.inviteValid", { day })}
        </span>
      </span>
      <button type="button" onClick={() => void copy(invite.url)} className={SMALL_BUTTON}>
        <Icon name="copy" size={16} />
        {t("household.copyLink")}
      </button>
      <button type="button" onClick={() => void share()} className={SMALL_BUTTON}>
        <Icon name="share" size={16} />
        {t("household.share")}
      </button>
    </div>
  );
}
