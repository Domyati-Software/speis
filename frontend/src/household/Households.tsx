import { Link, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { useMe, useMyHouseholds } from "../data/queries";
import { firstUnusedHomeIcon, HomeIconBadge, HomeIconPicker } from "../ui/HomeBubble";
import { Icon } from "../ui/Icon";
import type { HomeIcon, Household, HouseholdRef } from "../ui/model";
import { NameForm } from "../ui/NameForm";
import { useToast } from "../ui/toast";
import { ROW, SMALL_BUTTON, useServerChange } from "./parts";

/** Your households: switch, choose the main one, start a new one. */
export function Households({ current }: { current: Household }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const mine = useMyHouseholds();
  const change = useServerChange();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const [newIcon, setNewIcon] = useState<HomeIcon>("cottage");
  const [pickingFor, setPickingFor] = useState<HouseholdRef | null>(null);
  if (!me) return null;
  const currentRef = me.households.find((h) => h.id === current.id);

  return (
    <section className="flex flex-col gap-1.5">
      <div className="overflow-hidden rounded-2xl bg-card">
        {me.households.map((h) => {
          const here = h.id === current.id;
          return (
            <div key={h.id} className={`${ROW} gap-3`}>
              <button
                type="button"
                onClick={() => setPickingFor(h)}
                aria-label={`${t("household.changeIcon")}: ${h.name}`}
                className="pressable relative shrink-0 rounded-full"
              >
                <HomeIconBadge icon={h.icon} size="md" active={here} />
                <span
                  aria-hidden="true"
                  className="absolute -right-0.5 -bottom-0.5 flex size-5 items-center justify-center rounded-full bg-card text-ink-2 ring-1 ring-line"
                >
                  <Icon name="pencil" size={11} />
                </span>
              </button>
              <Link
                to="/h/$householdId"
                params={{ householdId: h.id }}
                aria-current={here ? "page" : undefined}
                className="flex min-w-0 flex-1 items-center gap-3 font-extrabold text-ink no-underline"
              >
                <span className="min-w-0 flex-1">
                  <span className="block break-words">{h.name}</span>
                  <span className="block text-[13px] font-semibold text-ink-2">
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
              onClick={() => void change(() => mine.setMain(current.id))}
              className={`${SMALL_BUTTON} self-start`}
            >
              <Icon name="home" size={16} />
              {t("household.makeMain", { name: current.name })}
            </button>
            <span className="text-[13px] font-semibold text-ink-2">{t("household.mainHint")}</span>
          </div>
        )}
        {creating ? (
          <div className="flex flex-col gap-3 border-divider border-t px-3.5 py-3">
            <HomeIconPicker value={newIcon} onChange={setNewIcon} compact />
            <NameForm
              label={t("household.newName")}
              placeholder={t("household.newPlaceholder")}
              submitLabel={t("household.create")}
              onCancel={() => setCreating(false)}
              onSubmit={async (name) => {
                let id = "";
                const created = await change(async () => {
                  id = await mine.create(name, newIcon);
                });
                if (!created) return;
                setCreating(false);
                await router.navigate({ to: "/h/$householdId", params: { householdId: id } });
              }}
            />
          </div>
        ) : (
          <div className="border-divider border-t px-3.5 py-3">
            <button
              type="button"
              onClick={() => {
                setNewIcon(firstUnusedHomeIcon(me.households.map((h) => h.icon)));
                setCreating(true);
              }}
              className={SMALL_BUTTON}
            >
              <Icon name="plus" size={16} />
              {t("household.new")}
            </button>
          </div>
        )}
      </div>
      {pickingFor && (
        <Sheet label={t("household.pickIcon")} onClose={() => setPickingFor(null)}>
          <h2 className="m-0 px-1 text-lg font-extrabold text-ink">{pickingFor.name}</h2>
          <HomeIconPicker
            value={pickingFor.icon}
            onChange={(icon) => {
              const targetId = pickingFor.id;
              void change(async () => {
                await mine.setIcon(targetId, icon);
                setPickingFor(null);
              });
            }}
          />
        </Sheet>
      )}
    </section>
  );
}

/** Leaving, with the server's rules said up front instead of after a failed try. */
export function Leave({ household }: { household: Household }) {
  const { t } = useTranslation();
  const me = useMe().data;
  const mine = useMyHouseholds();
  const change = useServerChange();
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
    const restore = mine.hide(household.id);
    await router.navigate({ to: "/h/$householdId", params: { householdId: next } });
    toast({
      message: t("household.leave.done", { name: household.name }),
      undo: () => {
        restore();
        void router.navigate({
          to: "/h/$householdId/settings",
          params: { householdId: household.id },
        });
      },
      commit: () => void change(() => mine.leave(household.id, me.id), restore),
    });
  };

  return (
    <section className="flex flex-col gap-1.5">
      <button
        type="button"
        disabled={blocked}
        onClick={() => void leave()}
        className="pressable flex min-h-[52px] items-center justify-center gap-2 rounded-2xl border-[1.5px] border-line bg-card text-base font-extrabold text-danger-ink disabled:text-ink-2"
      >
        <Icon name="logout" />
        {t("household.leave.button", { name: household.name })}
      </button>
      <p className="m-0 mx-1 text-[13px] font-semibold text-ink-2">{hint}</p>
    </section>
  );
}
