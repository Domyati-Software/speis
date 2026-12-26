import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useHouseholdAdmin, useStock } from "../data/queries";
import { mayBeSaved } from "../ui/changes";
import { Icon } from "../ui/Icon";
import { nameIn } from "../ui/messageName";
import type { Household, Location } from "../ui/model";
import { NameForm } from "../ui/NameForm";
import { useToasts } from "../ui/toast";
import { IconButton, ROW, SMALL_BUTTON, useServerChange } from "./parts";

const kindIcons = { fridge: "box", freezer: "snow", pantry: "pack", other: "home" } as const;

export function Locations({ household }: { household: Household }) {
  const { t } = useTranslation();
  const admin = useHouseholdAdmin(household.id);
  const stock = useStock(household.id).data;
  const { show: toast, send } = useToasts();
  const change = useServerChange();
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const locations = household.locations;

  const lotsIn = (location: Location) =>
    (stock ?? []).filter((item) => item.location.id === location.id).length;

  const move = (index: number, by: -1 | 1) => {
    const ids = locations.map((l) => l.id);
    const [moved] = ids.splice(index, 1);
    if (!moved) return;
    ids.splice(index + by, 0, moved);
    void send({ what: (t) => t("ended.change.order"), ...admin.orderLocations(ids) });
  };

  const remove = (location: Location) => {
    const count = lotsIn(location);
    const name = nameIn(location.name);
    if (count > 0) {
      toast({
        message: t("household.locations.notEmpty", { name, count }),
        tone: "error",
      });
      return;
    }
    if (locations.length === 1) {
      toast({ message: t("household.errors.last_location"), tone: "error" });
      return;
    }
    toast({
      message: t("household.locations.deleted", { name }),
      change: {
        what: (t) => t("ended.change.place", { name }),
        ...admin.deleteLocation(location.id),
      },
    });
  };

  return (
    <section className="flex flex-col gap-1.5">
      <div className="overflow-hidden rounded-3xl border border-line bg-card">
        {locations.map((location, index) =>
          renaming === location.id ? (
            <div key={location.id} className="border-divider border-t px-3.5 first:border-t-0">
              <NameForm
                maxLength={40}
                label={t("household.locations.nameLabel")}
                initial={location.name}
                submitLabel={t("common.save")}
                onCancel={() => setRenaming(null)}
                onSubmit={async (name) => {
                  if (name === location.name) return setRenaming(null);
                  const state = await change(
                    (t) => t("ended.change.rename", { name: nameIn(location.name) }),
                    () => admin.renameLocation(location.id, name),
                  );
                  if (state.kind === "saved") setRenaming(null);
                }}
              />
            </div>
          ) : (
            <div
              key={location.id}
              className={`${ROW} py-2 max-[20rem]:flex-wrap max-[20rem]:justify-end ${editing ? "max-[360px]:gap-1 max-[360px]:px-2" : ""}`}
            >
              {!editing && (
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-ink">
                  <Icon name={kindIcons[location.kind]} size={21} />
                </span>
              )}
              {editing ? (
                <button
                  type="button"
                  onClick={() => setRenaming(location.id)}
                  aria-label={t("household.locations.rename", { name: location.name })}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left font-extrabold max-[360px]:gap-1 max-[20rem]:basis-full"
                >
                  <span className="min-w-0 break-words hyphens-auto">{location.name}</span>
                  <Icon name="pencil" size={15} className="shrink-0 text-ink-2" />
                </button>
              ) : (
                <span className="min-w-0 flex-1 break-words hyphens-auto font-extrabold max-[20rem]:basis-40">
                  {location.name}
                </span>
              )}
              {editing ? (
                <span className="flex shrink-0 items-center">
                  <IconButton
                    icon="chevronUp"
                    label={t("household.locations.up", { name: location.name })}
                    disabled={index === 0}
                    onClick={() => move(index, -1)}
                  />
                  <IconButton
                    icon="chevronDown"
                    label={t("household.locations.down", { name: location.name })}
                    disabled={index === locations.length - 1}
                    onClick={() => move(index, 1)}
                  />
                  <IconButton
                    icon="bin"
                    label={t("household.locations.delete", { name: location.name })}
                    onClick={() => remove(location)}
                  />
                </span>
              ) : (
                <span className="shrink-0 rounded-full bg-chip px-2.5 py-1 text-note font-bold text-ink-3 tabular-nums">
                  {stock
                    ? lotsIn(location) > 0
                      ? t("household.locations.count", { count: lotsIn(location) })
                      : t("household.locations.empty")
                    : null}
                </span>
              )}
            </div>
          ),
        )}
        {adding ? (
          <div className="border-divider border-t px-3.5">
            <NewLocation
              onCancel={() => setAdding(false)}
              onSubmit={async (name, kind) => {
                if (
                  mayBeSaved(
                    await change(
                      (t) => t("ended.change.add", { name: nameIn(name) }),
                      () => admin.addLocation(name, kind),
                    ),
                  )
                )
                  setAdding(false);
              }}
            />
          </div>
        ) : (
          <div className="flex flex-wrap gap-2 border-divider border-t px-3.5 py-3">
            <button type="button" onClick={() => setAdding(true)} className={SMALL_BUTTON}>
              <Icon name="plus" size={16} />
              {t("household.locations.add")}
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(!editing);
                setRenaming(null);
              }}
              className={SMALL_BUTTON}
            >
              <Icon name={editing ? "check" : "pencil"} size={16} />
              {editing ? t("common.done") : t("household.locations.edit")}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

// Existing places can be "other". New places use the three storage types with shelf-life defaults.
const STORAGE_OPTIONS = ["fridge", "freezer", "pantry"] as const;
type StorageOption = (typeof STORAGE_OPTIONS)[number];

function NewLocation({
  onSubmit,
  onCancel,
}: {
  onSubmit: (name: string, kind: StorageOption) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<StorageOption>("pantry");
  return (
    <NameForm
      maxLength={40}
      label={t("household.locations.nameLabel")}
      placeholder={t("household.locations.nameLabel")}
      submitLabel={t("household.locations.addButton")}
      onCancel={onCancel}
      onSubmit={(name) => onSubmit(name, kind)}
    >
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm font-extrabold">
          {t("household.locations.kindLabel")}
        </legend>
        <div className="overflow-hidden rounded-2xl border border-line">
          {STORAGE_OPTIONS.map((k) => (
            <label
              key={k}
              className="flex min-h-11 cursor-pointer items-center gap-3 border-divider border-t px-3 py-2 first:border-t-0 has-checked:bg-brand-soft"
            >
              <Icon name={kindIcons[k]} size={20} className="shrink-0 text-brand-ink" />
              <span className="flex-1 text-sm font-bold">
                {t(`household.locations.storageOption.${k}`)}
              </span>
              <input
                type="radio"
                name="kind"
                value={k}
                checked={kind === k}
                onChange={() => setKind(k)}
                className="size-4 accent-brand"
              />
            </label>
          ))}
        </div>
      </fieldset>
    </NameForm>
  );
}
