import { Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useMe, useMyHouseholds } from "../data/queries";
import { Icon } from "../ui/Icon";
import { nameIn } from "../ui/messageName";
import type { Household } from "../ui/model";
import { useToast } from "../ui/toast";
import { EditableHomeIcon } from "./EditableHomeIcon";
import { NewHouseholdForm } from "./NewHouseholdForm";
import { ROW, SMALL_BUTTON, useServerChange } from "./parts";

/** Your households: switch, choose the main one, start a new one. */
export function Households({ current }: { current: Household }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const mine = useMyHouseholds();
  const change = useServerChange();
  const [creating, setCreating] = useState(false);
  if (!me) return null;
  const currentRef = me.households.find((h) => h.id === current.id);

  return (
    <section className="flex flex-col gap-1.5">
      <div className="overflow-hidden rounded-3xl border border-line bg-card">
        {me.households.map((h) => {
          const here = h.id === current.id;
          return (
            <div key={h.id} className={`${ROW} gap-3 py-2.5 ${here ? "bg-panel" : ""}`}>
              <EditableHomeIcon
                householdId={h.id}
                icon={h.icon}
                homeName={h.name}
                ariaLabel={`${t("household.changeIcon")}: ${h.name}`}
                active={here}
              />
              <Link
                to="/h/$householdId"
                params={{ householdId: h.id }}
                aria-current={here ? "page" : undefined}
                className="flex min-w-0 flex-1 items-center gap-3 font-extrabold text-ink no-underline"
              >
                <span className="min-w-0 flex-1">
                  <span className="block break-words">{h.name}</span>
                  <span className="block text-note font-semibold text-ink-2">
                    {[
                      h.isMain ? t("household.main") : null,
                      t("household.people", { count: h.members }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                {here ? (
                  <Icon name="check" className="text-brand-ink" />
                ) : (
                  <Icon name="chevronRight" className="text-ink-2" />
                )}
              </Link>
            </div>
          );
        })}
        {currentRef && !currentRef.isMain && (
          <div className="flex flex-col gap-1.5 border-divider border-t px-3.5 py-3">
            <button
              type="button"
              onClick={() =>
                void change(
                  (t) => t("ended.change.main", { name: nameIn(current.name) }),
                  () => mine.setMain(current.id),
                )
              }
              className={`${SMALL_BUTTON} self-start`}
            >
              <Icon name="home" size={16} />
              {t("household.makeMain", { name: current.name })}
            </button>
            <span className="text-note font-semibold text-ink-2">{t("household.mainHint")}</span>
          </div>
        )}
        {creating ? (
          <div className="border-divider border-t px-3.5 py-3">
            <NewHouseholdForm
              usedIcons={me.households.map((h) => h.icon)}
              onCancel={() => setCreating(false)}
              onCreated={() => setCreating(false)}
            />
          </div>
        ) : (
          <div className="border-divider border-t px-3.5 py-3">
            <button type="button" onClick={() => setCreating(true)} className={SMALL_BUTTON}>
              <Icon name="plus" size={16} />
              {t("household.new")}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

/** Leaving, with the server's rules said up front instead of after a failed try. */
export function Leave({ household }: { household: Household }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const mine = useMyHouseholds();
  const toast = useToast();
  const router = useRouter();
  if (!me) return null;

  const owners = household.members.filter((m) => m.role === "owner").length;
  const others = household.members.length - 1;
  const onlyHousehold = me.households.length === 1;
  const lastOwner = household.role === "owner" && owners === 1 && others > 0;
  const blocked = onlyHousehold || lastOwner;
  const hint = onlyHousehold
    ? t("household.leave.only")
    : lastOwner
      ? t("household.leave.lastOwner")
      : others === 0
        ? t("household.leave.alone")
        : t("household.leave.others");

  const leave = async () => {
    const next =
      me.mainHouseholdId !== household.id
        ? me.mainHouseholdId
        : me.households.find((h) => h.id !== household.id)?.id;
    if (!next) return;
    const left = mine.leave(household.id, me.id);
    const name = nameIn(household.name);
    await router.navigate({ to: "/h/$householdId", params: { householdId: next } });
    toast({
      message: t("household.leave.done", { name }),
      undo: () => {
        left.undo();
        void router.navigate({
          to: "/h/$householdId/settings",
          params: { householdId: household.id },
        });
      },
      change: { what: (t) => t("ended.change.household", { name }), ...left },
    });
  };

  return (
    <section className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={blocked}
        onClick={() => void leave()}
        className="pressable flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border-[1.5px] border-line bg-card px-3.5 text-base [overflow-wrap:anywhere] font-extrabold text-danger-ink disabled:text-ink-2"
      >
        <Icon name="logout" />
        {t("household.leave.button", { name: household.name })}
      </button>
      <p className="m-0 mx-1 text-note font-semibold text-ink-2">{hint}</p>
    </section>
  );
}
