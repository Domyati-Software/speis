import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { keys, useData, useUpdateMe } from "../data/queries";
import { Icon } from "../ui/Icon";
import { type Me, parseInviteCode } from "../ui/model";
import { PrimaryButton } from "../ui/parts";
import { Page, type Progress } from "./WelcomePage";

const fieldClass =
  "h-[52px] w-full min-w-0 rounded-[14px] border-[1.5px] border-line bg-card px-3.5 text-[17px] font-bold text-ink outline-none placeholder:font-semibold placeholder:text-ink-2 focus:border-brand";

/** Step 1: name the household that came with the account, or join someone else's with a code. */
export function CreateOrJoin({
  me,
  progress,
  onDone,
}: {
  me: Me;
  progress: Progress;
  onDone: () => void;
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
    void navigate({ to: "/invite/$code", params: { code: parsed } });
  };

  return (
    <Page progress={progress}>
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-14 items-center justify-center rounded-[18px] bg-brand text-white"
        >
          <Icon name="leaf" size={30} />
        </span>
        <span className="text-[26px] font-extrabold text-brand-ink">Speis</span>
      </div>
      <div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-3 py-1 text-[13px] font-extrabold text-brand-ink">
          {me.name
            ? t("flows.welcome.greetingNamed", { name: me.name })
            : t("flows.welcome.greeting")}
        </span>
        <h1 className="mt-3 mb-0 whitespace-pre-line text-balance text-[30px] font-extrabold leading-[1.12]">
          {t("flows.welcome.tagline")}
        </h1>
        {t("flows.welcome.sub")
          .split("\n")
          .map((line, i) => (
            <p
              // biome-ignore lint/suspicious/noArrayIndexKey: static translated paragraphs
              key={i}
              className={`${i === 0 ? "mt-2.5" : "mt-1.5"} mb-0 text-base leading-snug text-ink-2`}
            >
              {line}
            </p>
          ))}
      </div>
      <form onSubmit={create} className="flex flex-col gap-2.5 rounded-[20px] bg-card p-4">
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
      <form onSubmit={join} className="flex flex-col gap-2.5 rounded-[20px] bg-card p-4">
        <label
          htmlFor="welcome-code"
          className="text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3"
        >
          {t("flows.welcome.joinLabel")}
        </label>
        <div className="flex gap-2">
          <input
            id="welcome-code"
            value={code}
            placeholder="4KQ7-M2XD-9HBF-T3WC"
            autoCapitalize="characters"
            autoComplete="off"
            onChange={(event) => setCode(event.target.value)}
            className={`${fieldClass} flex-1 px-3 text-[15px] uppercase tracking-[0.04em]`}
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
