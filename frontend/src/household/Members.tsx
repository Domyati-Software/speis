import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useCreateInvite, useHouseholdAdmin } from "../data/queries";
import { mayBeSaved } from "../ui/changes";
import { Icon } from "../ui/Icon";
import { nameIn } from "../ui/messageName";
import type { Household, Member } from "../ui/model";
import { Avatar } from "../ui/parts";
import { useToast } from "../ui/toast";
import { InviteCode } from "./InviteCode";
import { ROW, SMALL_BUTTON, useServerChange } from "./parts";

export function Members({ household }: { household: Household }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<string | null>(null);
  const owner = household.role === "owner";
  return (
    <section className="flex flex-col gap-1.5">
      <div className="overflow-hidden rounded-3xl border border-line bg-card">
        {household.members.map((member) => (
          <div key={member.id} className="border-divider border-t first:border-t-0">
            <div className={`${ROW} border-t-0 py-3`}>
              <Avatar member={member} size={44} />
              <span className="min-w-0 flex-1">
                <span className="block break-words font-extrabold">
                  {member.name}
                  {member.isYou && (
                    <span className="font-semibold text-ink-2"> ({t("household.you")})</span>
                  )}
                </span>
                <span className="block text-note font-semibold text-ink-2">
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
    if (
      mayBeSaved(
        await change(
          (t) => t("ended.change.role", { name: nameIn(member.name) }),
          () => admin.setRole(member.id, role),
        ),
      )
    )
      onDone();
  };
  const remove = () => {
    const name = nameIn(member.name);
    onDone();
    toast({
      message: t("household.removed", { name }),
      change: { what: (t) => t("ended.change.person", { name }), ...admin.removeMember(member.id) },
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
        data-tone="danger"
        className="pressable action-outline action-inline"
      >
        {t("household.remove")}
      </button>
    </div>
  );
}

function InviteRow({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const create = useCreateInvite(householdId);
  const invite = create.data;

  if (invite) {
    return (
      <div className="border-divider border-t">
        <InviteCode householdId={householdId} invite={invite} />
      </div>
    );
  }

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
        <span className="text-note font-semibold text-danger-ink">
          {t("household.inviteFailed")}
        </span>
      )}
    </div>
  );
}
