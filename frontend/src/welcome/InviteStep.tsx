import { useTranslation } from "react-i18next";
import { useCreateInvite } from "../data/queries";
import { InviteCode } from "../household/InviteCode";
import { PrimaryButton } from "../ui/parts";
import { Heading, Page, type Progress, Quiet } from "./WelcomePage";

/**
 * Invite the others at home, or go on alone. The code is made only on the tap, since it works
 * only through the next day in the household.
 */
export function InviteStep({
  householdId,
  progress,
  onDone,
  onBack,
}: {
  householdId: string;
  progress: Progress;
  onDone: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const create = useCreateInvite(householdId);
  const invite = create.data;
  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={
        invite ? (
          <PrimaryButton onClick={onDone}>{t("flows.welcome.invite.next")}</PrimaryButton>
        ) : (
          <>
            <PrimaryButton icon="plus" disabled={create.isPending} onClick={() => create.mutate()}>
              {t("household.invite")}
            </PrimaryButton>
            <Quiet onClick={onDone}>
              {t(create.isError ? "flows.welcome.invite.later" : "flows.welcome.invite.alone")}
            </Quiet>
          </>
        )
      }
    >
      <Heading title={t("flows.welcome.invite.title")} body={t("flows.welcome.invite.body")} />
      {invite && (
        <div className="overflow-hidden rounded-2xl bg-card">
          <InviteCode invite={invite} />
        </div>
      )}
      {create.isError && (
        <p role="alert" className="m-0 text-[13px] font-semibold text-danger-ink">
          {t("household.inviteFailed")}
        </p>
      )}
    </Page>
  );
}
