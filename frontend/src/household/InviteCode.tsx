import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { components } from "../api/schema";
import { useCreateInvite } from "../data/queries";
import type { ShareCard } from "../share/cards";
import { ShareCardSheet } from "../share/ShareCardSheet";
import { Icon } from "../ui/Icon";
import { type IsoDate, relativeDay, todayIso } from "../ui/model";
import { PrimaryButton, useLanguage } from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import { SMALL_BUTTON, useCopy } from "./parts";

type Invite = components["schemas"]["InviteOut"];

/** A created invite. Once it has expired, nothing sends it any more and a new one takes its place. */
export function InviteCode({
  householdId,
  invite: created,
}: {
  householdId: string;
  invite: Invite;
}) {
  // Stays when the invite expires or is replaced while its card is open.
  const [showCard, setShowCard] = useState(false);
  const renewal = useCreateInvite(householdId);
  const invite = renewal.data ?? created;
  return useExpired(invite.expires_at) ? (
    <ExpiredInvite renewal={renewal} showCard={showCard} setShowCard={setShowCard} />
  ) : (
    <OpenInvite invite={invite} showCard={showCard} setShowCard={setShowCard} />
  );
}

type CardToggle = { showCard: boolean; setShowCard: (show: boolean) => void };

/** Its code, until when anyone can join with it, its link to copy or share, and a card with its QR
 * code for someone in the same room. */
function OpenInvite({ invite, showCard, setShowCard }: { invite: Invite } & CardToggle) {
  const { t } = useTranslation();
  const language = useLanguage();
  const copyText = useCopy();
  const copy = (text: string) => copyText(text, t("household.copied"));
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

function ExpiredInvite({
  renewal,
  showCard,
  setShowCard,
}: { renewal: ReturnType<typeof useCreateInvite> } & CardToggle) {
  const { t } = useTranslation();
  const failed = renewal.isError && (
    <p role="alert" className="m-0 text-note font-semibold text-danger-ink">
      {t("household.inviteFailed")}
    </p>
  );

  return (
    <div className="flex flex-col gap-2.5 px-3.5 py-3">
      <p className="m-0 text-control font-semibold text-ink-2">{t("household.inviteExpired")}</p>
      <button
        type="button"
        disabled={renewal.isPending}
        onClick={() => renewal.mutate()}
        className={SMALL_BUTTON}
      >
        <Icon name="plus" size={16} />
        {t("household.inviteAgain")}
      </button>
      {!showCard && failed}
      {showCard && (
        <Sheet
          title={t("shareCard.invite.title")}
          subtitle={t("household.inviteExpired")}
          surface="card"
          onClose={() => setShowCard(false)}
        >
          <PrimaryButton icon="plus" disabled={renewal.isPending} onClick={() => renewal.mutate()}>
            {t("household.inviteAgain")}
          </PrimaryButton>
          {failed}
        </Sheet>
      )}
    </div>
  );
}

/** Turns true at the moment `at`, also when the phone slept through it. */
function useExpired(at: string): boolean {
  const [ended, setEnded] = useState<string | null>(null);
  useEffect(() => {
    const left = () => Date.parse(at) - Date.now();
    const look = () => left() <= 0 && setEnded(at);
    look();
    const timer = setTimeout(() => setEnded(at), Math.max(0, left()));
    document.addEventListener("visibilitychange", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [at]);
  return ended === at;
}
