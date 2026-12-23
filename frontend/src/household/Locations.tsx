import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useHouseholdAdmin, useStock } from "../data/queries";
import { Icon } from "../ui/Icon";
import type { Household, Location } from "../ui/model";
import { NameForm } from "../ui/NameForm";
import { useToast } from "../ui/toast";
import { IconButton, ROW, SMALL_BUTTON, useServerChange } from "./parts";

const kindIcons = { fridge: "box", freezer: "snow", pantry: "pack", other: "home" } as const;

export function Locations({ household }: { household: Household }) {
  const { t } = useTranslation();
  const admin = useHouseholdAdmin(household.id);
  const stock = useStock(household.id).data;
  const toast = useToast();
  const change = useServerChange();
  const [editing, setEditing] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const locations = household.locations;

  const unitsIn = (location: Location) =>
    (stock ?? [])
      .filter((item) => item.location.id === location.id)
      .reduce((sum, item) => sum + item.units, 0);

  const move = (index: number, by: -1 | 1) => {
    const ids = locations.map((l) => l.id);
    const [moved] = ids.splice(index, 1);
    if (!moved) return;
    ids.splice(index + by, 0, moved);
    const restore = admin.preview((h) => ({
      ...h,
      locations: ids.flatMap((id) => h.locations.filter((l) => l.id === id)),
    }));
    void change(() => admin.orderLocations(ids), restore);
  };

  const remove = (location: Location) => {
    const units = unitsIn(location);
    if (units > 0) {
      toast({
        message: t("household.locations.notEmpty", { name: location.name, count: units }),
        tone: "error",
      });
      return;
    }
    if (locations.length === 1) {
      toast({ message: t("household.errors.last_location"), tone: "error" });
      return;
    }
    const restore = admin.preview((h) => ({
      ...h,
      locations: h.locations.filter((l) => l.id !== location.id),
    }));
    toast({
      message: t("household.locations.deleted", { name: location.name }),
      undo: restore,
      commit: () => void change(() => admin.deleteLocation(location.id), restore),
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
                  if (
                    name === location.name ||
                    (await change(() => admin.renameLocation(location.id, name)))
                  ) {
                    setRenaming(null);
                  }
                }}
              />
            </div>
          ) : (
            <div key={location.id} className={`${ROW} py-2`}>
              {!editing && (
                <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-chip text-brand-ink">
                  <Icon name={kindIcons[location.kind]} size={21} />
                </span>
              )}
              {editing ? (
                <button
                  type="button"
                  onClick={() => setRenaming(location.id)}
                  aria-label={t("household.locations.rename", { name: location.name })}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left font-extrabold"
                >
                  <span className="min-w-0 break-words">{location.name}</span>
                  <Icon name="pencil" size={15} className="shrink-0 text-ink-2" />
                </button>
              ) : (
                <span className="min-w-0 flex-1 break-words font-extrabold">{location.name}</span>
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
                <span className="shrink-0 rounded-full bg-chip px-2.5 py-1 text-[13px] font-bold text-ink-3 tabular-nums">
                  {stock
                    ? unitsIn(location) > 0
                      ? t("household.locations.count", { count: unitsIn(location) })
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
                if (await change(() => admin.addLocation(name, kind))) setAdding(false);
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
