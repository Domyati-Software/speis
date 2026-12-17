import { useState } from "react";
import { useTranslation } from "react-i18next";
import { localDate } from "../data/map";
import { useCreateInvite, useHouseholdAdmin } from "../data/queries";
import { Icon } from "../ui/Icon";
import { formatDayMonth, type Household, type Member } from "../ui/model";
import { Avatar, useLanguage } from "../ui/parts";
import { useToast } from "../ui/toast";
import { ROW, SMALL_BUTTON, useCopy, useServerChange } from "./parts";

export function Members({ household }: { household: Household }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  const owner = household.role === "owner";
  return (
    <section className="flex flex-col gap-1.5">
      <div className="overflow-hidden rounded-2xl bg-card">
        {household.members.map((member) => (
          <div key={member.id} className="border-divider border-t first:border-t-0">
            <div className={`${ROW} border-t-0`}>
              <Avatar member={member} size={36} />
              <span className="min-w-0 flex-1">
                <span className="block break-words font-extrabold">
                  {member.name}
                  {member.isYou && (
                    <span className="font-semibold text-ink-2"> ({t("household.you")})</span>
                  )}
                </span>
                <span className="block text-[13px] font-semibold text-ink-2">
                  {t(`household.role.${member.role}`)}
                </span>
              </span>
              {owner && !member.isYou && (
                <button
                  type="button"
                  aria-expanded={open === member.id}
                  aria-label={t("household.memberActions", { name: member.name })}
                  onClick={() => setOpen(open === member.id ? null : member.id)}
                  className="pressable flex size-11 items-center justify-center rounded-xl text-ink-3"
                >
                  <Icon name="more" size={20} />
                </button>
              )}
            </div>
            {open === member.id && (
              <MemberActions household={household} member={member} onDone={() => setOpen(null)} />
            )}
          </div>
        ))}
        {owner && <InviteRow householdId={household.id} />}
      </div>
    </section>
  );
}

function MemberActions({
  household,
  member,
  onDone,
}: {
  household: Household;
  member: Member;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const admin = useHouseholdAdmin(household.id);
  const change = useServerChange();
  const toast = useToast();

  const toggleRole = async () => {
    const role = member.role === "owner" ? "member" : "owner";
    if (await change(() => admin.setRole(member.id, role))) onDone();
  };
  const remove = () => {
    const restore = admin.preview((h) => ({
      ...h,
      members: h.members.filter((m) => m.id !== member.id),
    }));
    onDone();
    toast({
      message: t("household.removed", { name: member.name }),
      undo: restore,
      commit: () => void change(() => admin.removeMember(member.id), restore),
    });
  };

  return (
    <div className="flex flex-wrap gap-2 px-3.5 pb-3 pl-[62px]">
      <button type="button" onClick={() => void toggleRole()} className={SMALL_BUTTON}>
        {member.role === "owner" ? t("household.makeMember") : t("household.makeOwner")}
      </button>
      <button
        type="button"
        onClick={remove}
        className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-xl border-[1.5px] border-line px-3.5 text-sm font-extrabold text-danger-ink"
      >
        {t("household.remove")}
      </button>
    </div>
  );
}

function InviteRow({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const create = useCreateInvite(householdId);
  const invite = create.data;
  const copyText = useCopy();
  const copy = (text: string) => copyText(text, t("household.copied"));
  const share = async () => {
    if (!invite) return;
    const payload = { title: "Speis", text: t("household.shareText"), url: invite.url };
    if (navigator.share && navigator.canShare?.(payload) !== false) {
      await navigator.share(payload).catch(() => undefined);
    } else {
      await copy(invite.url);
    }
  };

  if (!invite) {
    return (
      <div className="flex flex-col gap-1.5 border-divider border-t px-3.5 py-3">
        <button
          type="button"
          disabled={create.isPending}
          onClick={() => create.mutate()}
          className={`${SMALL_BUTTON} self-start`}
        >
          <Icon name="plus" size={16} />
          {t("household.invite")}
        </button>
        {create.isError && (
          <span className="text-[13px] font-semibold text-danger-ink">
            {t("household.inviteFailed")}
          </span>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2.5 border-divider border-t px-3.5 py-3">
      <span className="min-w-[140px] flex-1">
        <span className="block text-[13px] font-bold text-ink-2">{t("household.inviteCode")}</span>
        <span className="block text-xl font-extrabold tracking-[0.08em]">{invite.code}</span>
        <span className="block text-xs font-semibold text-ink-2">
          {t("household.inviteValid", {
            date: formatDayMonth(localDate(invite.expires_at), language),
          })}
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
