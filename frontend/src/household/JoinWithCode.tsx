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
        <label className="field flex-1">
          <span className="sr-only">{t("invite.enterCode")}</span>
          <input
            value={code}
            onChange={(event) => setCode(event.target.value)}
            placeholder={t("invite.codePlaceholder")}
            autoCapitalize="characters"
            autoComplete="off"
            className="uppercase tracking-[0.06em] placeholder:normal-case placeholder:tracking-normal"
          />
        </label>
        <button
          type="submit"
          className="pressable action-secondary action-compact min-h-(--field-size) shrink-0"
        >
          {t("invite.go")}
        </button>
      </div>
    </form>
  );
}
