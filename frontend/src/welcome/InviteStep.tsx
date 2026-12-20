import { useTranslation } from "react-i18next";
import { useCreateInvite } from "../data/queries";
import { InviteCode } from "../household/InviteCode";
import { PrimaryButton } from "../ui/parts";
import { House } from "./House";
import { Heading, Page, type Progress, Quiet } from "./WelcomePage";

import "./HouseholdScene.css";

function InviteScene({ ready }: { ready: boolean }) {
  return (
    <div
      aria-hidden="true"
      className="invite-scene grid place-items-center overflow-hidden rounded-3xl bg-brand-soft text-brand-ink"
    >
      <svg aria-hidden="true" className="size-full" viewBox="0 0 320 165" fill="none">
        <path
          d="M75 41Q113 9 151 60M169 60Q207 9 245 41"
          stroke="currentColor"
          opacity=".6"
          strokeWidth="2"
          strokeDasharray="3 6"
          strokeLinecap="round"
        />
        <svg aria-hidden="true" x="30" y="41" width="260" height="100">
          <House />
        </svg>
        <g transform="translate(57 62)">
          <g className="invite-portrait">
            <circle r="33" fill="#ffe1a3" stroke="#fff5df" strokeWidth="3" />
            <g className="invite-head">
              <path fill="#62362a" d="M-21 17Q-28-25-3-24Q19-26 20 2Q19 15 24 17Q4 32-21 17" />
            </g>
            <path fill="#de765b" d="M-20 24Q0 3 20 24Q0 40-20 24" />
            <rect x="-5" y="10" width="11" height="11" rx="5" fill="#e69a72" />
            <g className="invite-head">
              <path d="M-15-6Q-3-7 3-16Q7-6 16-6V2C16 20-15 20-15 2Z" fill="#ffc59a" />
              <g className="invite-eyes" fill="#50271d">
                <ellipse cx="-5" cy="-2" rx="1.7" ry="2.3" />
                <ellipse cx="8" cy="-2" rx="1.7" ry="2.3" />
              </g>
              <path d="M-3 5Q1 10 6 5" stroke="#733930" strokeWidth="2" strokeLinecap="round" />
              <path d="M-11 3h3m18 0h2" stroke="#ef8972" strokeWidth="3" strokeLinecap="round" />
            </g>
          </g>
        </g>
        <g transform="translate(263 62)">
          <g className="invite-portrait invite-portrait-right">
            <circle r="33" fill="#bddeed" stroke="#fff5df" strokeWidth="3" />
            <path d="M-21 24Q0 2 21 24Q0 40-21 24" fill="#358475" />
            <rect x="-5" y="8" width="10" height="13" rx="5" fill="#975136" />
            <g className="invite-head">
              <rect x="-16" y="-19" width="32" height="34" rx="15" fill="#c77c52" />
              <path
                d="M-16 0Q-25-5-19-13Q-19-21-11-21Q-6-30 2-25Q11-29 15-21Q27-18 20-9Q22-3 16 1L12-11Q4-8 0-13Q-7-8-13-11Z"
                fill="#382524"
              />
              <g stroke="#342123" strokeWidth="1.7">
                <circle cx="-8" cy="-1" r="6" />
                <circle cx="6" cy="-1" r="6" />
                <path d="M-2-1H0" />
                <path d="M-5 7Q-1 11 3 7" strokeLinecap="round" />
              </g>
              <g className="invite-eyes" fill="#342123">
                <circle cx="-8" cy="-1" r="1.8" />
                <circle cx="6" cy="-1" r="1.8" />
              </g>
            </g>
          </g>
        </g>
        {ready && (
          <g transform="translate(160 130)">
            <g className="invite-envelope" stroke="#77482d" strokeWidth="2" strokeLinejoin="round">
              <rect x="-23" y="-14" width="46" height="31" rx="5" fill="#ffd579" />
              <path d="M-21 14L0-2L21 14" stroke="#d49752" />
              <path d="M-22-11Q-21-14-18-14H18Q21-14 22-11L3 3Q0 5-3 3Z" fill="#ffefbf" />
              <path d="M0 9L-6 3C-11-3-3-7 0-3C3-7 11-3 6 3Z" fill="#f07759" strokeWidth="1.4" />
            </g>
          </g>
        )}
      </svg>
    </div>
  );
}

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
          <div className="invite-next">
            <PrimaryButton onClick={onDone}>{t("flows.welcome.invite.next")}</PrimaryButton>
          </div>
        ) : (
          <>
            <PrimaryButton icon="plus" disabled={create.isPending} onClick={() => create.mutate()}>
              {t("household.invite")}
            </PrimaryButton>
            <Quiet onClick={onDone}>
              {t(create.isError ? "flows.welcome.invite.later" : "flows.welcome.invite.skip")}
            </Quiet>
          </>
        )
      }
    >
      <InviteScene ready={!!invite} />
      <Heading title={t("flows.welcome.invite.title")} body={t("flows.welcome.invite.body")} />
      {invite && (
        <div className="invite-reveal">
          <div className="overflow-hidden rounded-2xl bg-card">
            <InviteCode invite={invite} />
          </div>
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
