import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { parseInviteCode } from "../ui/model";

/** Joining another household by typing the code someone sent, instead of opening their link. */
export function JoinWithCode({
  duringSetup = false,
  disabled = false,
}: {
  duringSetup?: boolean;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const id = useId();
  const [code, setCode] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void navigate({
      to: "/invite/$code",
      params: { code: parseInviteCode(code) },
      state: duringSetup ? { fromHouseholdSetup: true } : {},
    });
  };
  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-2 rounded-3xl border border-line bg-card p-4"
    >
      <label htmlFor={id} className="section-label">
        {t("invite.enterCode")}
      </label>
      <div className="flex gap-2 max-[15rem]:flex-wrap">
        <div className="field min-w-0 flex-1 max-[15rem]:basis-full">
          <input
            id={id}
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder={t("household.inviteCode")}
            autoCapitalize="characters"
            autoComplete="off"
            className="uppercase tracking-[0.06em] placeholder:normal-case placeholder:tracking-normal"
          />
        </div>
        <button
          type="submit"
          disabled={disabled || !code.trim()}
          className="pressable action-secondary action-compact min-h-(--field-size) shrink-0"
        >
          {t("invite.join")}
        </button>
      </div>
      <span className="text-note font-semibold text-ink-2">{t("invite.codeHint")}</span>
    </form>
  );
}
