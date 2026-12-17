import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { keys, useData, useUpdateMe } from "../data/queries";
import { type Me, parseInviteCode } from "../ui/model";
import { FoodIcon, PrimaryButton } from "../ui/parts";
import { House } from "./House";
import { Heading, Page, type Progress } from "./WelcomePage";

import "./HouseholdScene.css";

function HouseholdScene({ name }: { name: string }) {
  return (
    <div
      aria-hidden="true"
      className="household-scene flex flex-col items-center overflow-hidden rounded-3xl bg-brand-soft px-3 text-brand-ink"
    >
      <div className="relative aspect-[13/5] h-[70%]">
        <House />
        {(["apple", "bread-loaf", "milk"] as const).map((icon) => (
          <span
            key={icon}
            className="household-grocery absolute flex aspect-square w-[17%] items-center justify-center rounded-full bg-[#fff9e9] shadow-sm"
          >
            <FoodIcon name={icon} />
          </span>
        ))}
      </div>
      <span className="max-w-full truncate rounded-full bg-card px-4 py-1 text-sm font-extrabold leading-tight">
        {name}
      </span>
    </div>
  );
}

const fieldClass =
  "h-[52px] w-full min-w-0 rounded-[14px] border-[1.5px] border-line bg-card px-3.5 text-[17px] font-bold text-ink outline-none placeholder:font-semibold placeholder:text-ink-2 focus:border-brand";

/** Name the household that came with the account, or join someone else's with a code. */
export function CreateOrJoin({
  me,
  progress,
  onDone,
  onBack,
}: {
  me: Me;
  progress: Progress;
  onDone: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const data = useData();
  const queryClient = useQueryClient();
  const updateMe = useUpdateMe();
  const navigate = useNavigate();
  const [name, setName] = useState(() => t("flows.welcome.defaultName"));
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"badCode" | "failed" | null>(null);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onDone();
    } catch (cause) {
      setError(cause instanceof ApiError && cause.status === 404 ? "badCode" : "failed");
    } finally {
      setBusy(false);
    }
  };

  const create = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    void run(async () => {
      await data.renameHousehold(me.mainHouseholdId, trimmed);
      await queryClient.invalidateQueries({ queryKey: keys.household(me.mainHouseholdId) });
      await updateMe({ onboarded: true });
    });
  };

  const join = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseInviteCode(code);
    if (!parsed) return;
    void navigate({
      to: "/invite/$code",
      params: { code: parsed },
      state: { fromHouseholdSetup: true },
    });
  };

  return (
    <Page progress={progress} onBack={onBack}>
      <HouseholdScene name={name.trim() || t("flows.welcome.defaultName")} />
      <Heading title={t("flows.welcome.householdTitle")} body={t("flows.welcome.householdBody")} />
      <form onSubmit={create} className="flex flex-col gap-2 rounded-[20px] bg-card p-3">
        <label
          htmlFor="welcome-household"
          className="text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3"
        >
          {t("flows.welcome.start")}
        </label>
        <input
          id="welcome-household"
          value={name}
          maxLength={60}
          onChange={(event) => setName(event.target.value)}
          className={fieldClass}
        />
        <PrimaryButton type="submit" disabled={busy || !name.trim()}>
          {t("flows.welcome.create")}
        </PrimaryButton>
      </form>
      <div
        aria-hidden="true"
        className="flex items-center gap-3 text-[13px] font-extrabold text-ink-2"
      >
        <span className="h-px flex-1 bg-line" />
        {t("flows.welcome.or")}
        <span className="h-px flex-1 bg-line" />
      </div>
      <form onSubmit={join} className="flex flex-col gap-2 rounded-[20px] bg-card p-3">
        <label
          htmlFor="welcome-code"
          className="text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3"
        >
          {t("flows.welcome.joinLabel")}
        </label>
        <div className="flex gap-2">
          <input
            id="welcome-code"
            placeholder={t("household.inviteCode")}
            value={code}
            autoCapitalize="characters"
            autoComplete="off"
            onChange={(event) => setCode(event.target.value)}
            className={`${fieldClass} flex-1 px-3 text-[15px] uppercase tracking-[0.04em] placeholder:normal-case placeholder:tracking-normal max-[340px]:px-2`}
          />
          <button
            type="submit"
            disabled={busy || !code.trim()}
            className="pressable min-h-[52px] shrink-0 rounded-2xl border-[1.5px] border-line bg-card px-4 text-base font-extrabold text-brand-ink disabled:opacity-50"
          >
            {t("flows.welcome.join")}
          </button>
        </div>
        <span className="text-[13px] font-semibold text-ink-2">{t("flows.welcome.joinHint")}</span>
      </form>
      {error && (
        <p role="alert" className="m-0 rounded-xl bg-card p-3 font-semibold text-danger-ink">
          {t(`flows.welcome.${error}`)}
        </p>
      )}
    </Page>
  );
}
