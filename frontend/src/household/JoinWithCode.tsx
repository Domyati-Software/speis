import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { parseInviteCode } from "../ui/model";
import { SectionTitle } from "../ui/parts";

/** Joining another household by typing the code someone sent, instead of opening their link. */
export function JoinWithCode() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = parseInviteCode(code);
    if (parsed) void navigate({ to: "/invite/$code", params: { code: parsed } });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-1.5">
      <SectionTitle>{t("invite.enterCode")}</SectionTitle>
      <div className="flex gap-2">
        <label className="flex h-[50px] min-w-0 flex-1 items-center rounded-[14px] border border-line bg-card px-3.5 focus-within:border-brand">
          <span className="sr-only">{t("invite.enterCode")}</span>
          <input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder={t("invite.codePlaceholder")}
            autoCapitalize="characters"
            autoComplete="off"
            className="min-w-0 flex-1 bg-transparent text-base font-semibold uppercase tracking-[0.06em] text-ink outline-none placeholder:normal-case placeholder:tracking-normal placeholder:text-ink-2"
          />
        </label>
        <button
          type="submit"
          className="pressable min-h-[50px] shrink-0 rounded-[14px] bg-brand-soft px-4 font-extrabold text-brand-ink"
        >
          {t("invite.go")}
        </button>
      </div>
    </form>
  );
}
