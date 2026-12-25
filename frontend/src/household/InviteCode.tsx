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

/** A created invite: its code, until when anyone can join with it, and the ways to send it. Once it
 * has expired, nothing sends it any more and a new one takes its place. */
export function InviteCode({
  householdId,
  invite: created,
}: {
  householdId: string;
  invite: Invite;
}) {
  const { t } = useTranslation();
  const [showCard, setShowCard] = useState(false);
  const closeCard = () => setShowCard(false);
  const renewal = useCreateInvite(householdId);
  const invite = renewal.data ?? created;
  const expired = useExpired(invite.expires_at);
  const renew = {
    icon: "plus",
    disabled: renewal.isPending,
    onClick: () => renewal.mutate(),
    children: t("household.inviteAgain"),
  } as const;
  const failed = expired && renewal.isError && (
    <p role="alert" className="m-0 basis-full text-note font-semibold text-danger-ink">
      {t("household.inviteFailed")}
    </p>
  );

  return (
    <div className="flex flex-wrap items-center gap-2.5 px-3.5 py-3">
      {expired ? (
        <p className="m-0 basis-full text-control font-semibold text-ink-2">
          {t("household.inviteExpired")}
        </p>
      ) : (
        <InviteDetails invite={invite} />
      )}
      {/* One button for both states. The invite can expire or be renewed while its card is open, and
       * a sheet gives focus back only to a button that is still on the page. */}
      <button
        type="button"
        disabled={expired && renew.disabled}
        onClick={expired ? renew.onClick : () => setShowCard(true)}
        className={`${SMALL_BUTTON} basis-full`}
      >
        <Icon name={expired ? renew.icon : "qr"} size={16} />
        {expired ? renew.children : t("shareCard.invite.open")}
      </button>
      {expired ? !showCard && failed : <SendLink url={invite.url} />}
      {showCard && !expired && <InviteCard invite={invite} onClose={closeCard} />}
      {showCard && expired && (
        <Sheet
          title={t("shareCard.invite.title")}
          subtitle={t("household.inviteExpired")}
          surface="card"
          onClose={closeCard}
        >
          <PrimaryButton {...renew} />
          {failed}
        </Sheet>
      )}
    </div>
  );
}

function InviteDetails({ invite }: { invite: Invite }) {
  const { t } = useTranslation();
  const day = relativeDay(invite.last_day, todayIso(), t, useLanguage());
  return (
    <span className="basis-full">
      <span className="block text-note font-bold text-ink-2">{t("household.inviteCode")}</span>
      <span className="block text-xl font-extrabold tracking-[0.08em]">{invite.code}</span>
      <span className="block text-xs font-semibold text-ink-2">
        {t("household.inviteValid", { day })}
      </span>
    </span>
  );
}

/** Copies or shares the plain link. */
function SendLink({ url }: { url: string }) {
  const { t } = useTranslation();
  const copyText = useCopy();
  const copy = () => copyText(url, t("household.copied"));
  const share = async () => {
    const payload = { title: "Speis", text: t("household.shareText"), url };
    if (navigator.share && navigator.canShare?.(payload) !== false) {
      await navigator.share(payload).catch(() => undefined);
    } else {
      await copy();
    }
  };
  return (
    <>
      <button type="button" onClick={() => void copy()} className={`${SMALL_BUTTON} grow`}>
        <Icon name="copy" size={16} />
        {t("household.copyLink")}
      </button>
      <button type="button" onClick={() => void share()} className={`${SMALL_BUTTON} grow`}>
        <Icon name="share" size={16} />
        {t("household.share")}
      </button>
    </>
  );
}

/** The card with the QR code, for someone in the same room. */
function InviteCard({ invite, onClose }: { invite: Invite; onClose: () => void }) {
  const { t } = useTranslation();
  const card = useMemo<ShareCard>(
    () => ({
      kind: "invite",
      url: invite.url,
      code: invite.code,
      lastDay: invite.last_day as IsoDate,
    }),
    [invite],
  );
  return (
    <ShareCardSheet
      card={card}
      title={t("shareCard.invite.title")}
      subtitle={t("shareCard.invite.subtitle")}
      onClose={onClose}
    />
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
