import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { useDeleteAccount, useMe } from "../data/queries";
import { Icon } from "../ui/Icon";
import { Spinner } from "../ui/parts";
import { planAccountDeletion } from "./deleteAccount";
import { useServerChange } from "./parts";

export function DeleteAccount() {
  const { t } = useTranslation();
  const me = useMe().data;
  const navigate = useNavigate();
  const deleteAccount = useDeleteAccount(() => navigate({ to: "/login", replace: true }));
  const change = useServerChange();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);

  if (!me) return null;
  const plan = planAccountDeletion(me.households);

  const confirmDelete = async () => {
    if (pending) return;
    setPending(true);
    if (await change(deleteAccount)) return;
    setPending(false);
    setConfirming(false);
  };

  return (
    <>
      <section className="flex flex-col gap-3">
        <div className="overflow-hidden rounded-3xl border border-line bg-card px-4 py-3.5">
          <p className="m-0 text-[13px] font-semibold text-ink-2">
            {t("household.deleteAccount.signedInAs")}
          </p>
          <p className="m-0 mt-0.5 break-all text-base font-extrabold">{me.email}</p>
        </div>

        <div className="flex flex-col gap-2.5">
          <div className="flex flex-col gap-2 rounded-3xl border border-line bg-card px-4 py-3.5">
            <p className="m-0 text-base font-extrabold">
              {t("household.deleteAccount.willDeleteTitle")}
            </p>
            <p className="m-0 text-sm font-semibold text-ink-2">
              {t("household.deleteAccount.willDeleteAccount")}
            </p>
            {plan.deletedHouseholds.length > 0 && (
              <div className="mt-1 flex flex-col gap-1 border-divider border-t pt-2.5">
                <p className="m-0 text-sm font-extrabold">
                  {t("household.deleteAccount.deletedHouseholdsTitle", {
                    count: plan.deletedHouseholds.length,
                  })}
                </p>
                <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-sm font-semibold text-ink-2">
                  {plan.deletedHouseholds.map((h) => (
                    <li key={h.id} className="break-words">
                      {h.name}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          {plan.transferredHouseholds.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-3xl border border-line bg-card px-4 py-3.5">
              <p className="m-0 text-base font-extrabold">
                {t("household.deleteAccount.transferredHouseholdsTitle", {
                  count: plan.transferredHouseholds.length,
                })}
              </p>
              <p className="m-0 text-sm font-semibold text-ink-2">
                {t("household.deleteAccount.transferredHouseholdsBody")}
              </p>
              <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-sm font-semibold text-ink-2">
                {plan.transferredHouseholds.map((h) => (
                  <li key={h.id} className="break-words">
                    {h.name}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {plan.keptHouseholds.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-3xl border border-line bg-card px-4 py-3.5">
              <p className="m-0 text-base font-extrabold">
                {t("household.deleteAccount.keptHouseholdsTitle", {
                  count: plan.keptHouseholds.length,
                })}
              </p>
              <p className="m-0 text-sm font-semibold text-ink-2">
                {t("household.deleteAccount.keptHouseholdsBody")}
              </p>
              <ul className="m-0 flex list-disc flex-col gap-0.5 pl-5 text-sm font-semibold text-ink-2">
                {plan.keptHouseholds.map((h) => (
                  <li key={h.id} className="break-words">
                    {h.name}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => setConfirming(true)}
          className="pressable flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border-[1.5px] border-line bg-card text-base font-extrabold text-danger-ink"
        >
          <Icon name="bin" />
          {t("household.deleteAccount.button")}
        </button>
      </section>

      {confirming && (
        <Sheet
          label={t("household.deleteAccount.confirmTitle")}
          surface="card"
          onClose={() => {
            if (pending) return false;
            setConfirming(false);
          }}
        >
          <h2 className="m-0 font-display text-xl font-bold">
            {t("household.deleteAccount.confirmTitle")}
          </h2>
          <p className="m-0 text-sm font-semibold text-ink-2">
            {t("household.deleteAccount.confirmBody", { email: me.email })}
          </p>
          <div className="mt-2 flex flex-col gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() => void confirmDelete()}
              className="pressable flex min-h-[52px] w-full items-center justify-center gap-2 rounded-2xl bg-danger px-4 text-base font-extrabold text-white disabled:opacity-60"
            >
              {pending && <Spinner />}
              {t("household.deleteAccount.confirmButton")}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => setConfirming(false)}
              className="pressable flex min-h-12 w-full items-center justify-center rounded-2xl border-[1.5px] border-line bg-card px-4 text-base font-extrabold text-ink disabled:opacity-50"
            >
              {t("household.deleteAccount.cancel")}
            </button>
          </div>
        </Sheet>
      )}
    </>
  );
}
