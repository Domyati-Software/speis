import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { MAX_UNITS } from "../data/apply";
import { setMinQuantityCommand, setPackSizeCommand } from "../data/commands";
import { isCounted } from "../data/map";
import { useCommands, useHistory, useHousehold, useRememberedLinks } from "../data/queries";
import { LinkRow, LinkSheet } from "../household/Remembered";
import { activeShelfLives, KeepsFor } from "../household/ShelfLife";
import { Icon, type IconName } from "../ui/Icon";
import {
  type FoodChoice,
  type HistoryKind,
  relativeDay,
  type StockItem,
  shelfLifeLabel,
} from "../ui/model";
import { Avatar, SwitchRow, useLanguage, useToday } from "../ui/parts";
import { Stepper } from "../ui/Stepper";
import { DisclosureCard } from "./Disclosure";

const HISTORY_ICON: Record<HistoryKind, IconName> = {
  added: "plus",
  opened: "opened",
  level_set: "down",
  used_up: "check",
  discarded: "bin",
  gone: "close",
  frozen: "snow",
  expiry_set: "calendar",
  confirmed: "fridgeCheck",
  moved: "box",
};

/** Collapsible group for secondary food settings: shelf life, minimum stock, counting mode, delete. */
export function ProductSettings({
  householdId,
  food,
  lots,
  onDelete,
}: {
  householdId: string;
  food: FoodChoice;
  lots: readonly StockItem[];
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const locations = useHousehold(householdId).data?.locations ?? [];
  const shelfLife = activeShelfLives(food, lots, locations)[0];
  const summaryParts: string[] = [];
  if (food.minQuantity > 0) {
    summaryParts.push(t("detail.stapleSummary", { count: food.minQuantity }));
  }
  if (shelfLife) {
    summaryParts.push(shelfLifeLabel(shelfLife.prediction.days, shelfLife.prediction, t));
  }
  if (!food.homemade && food.packSize !== null) {
    summaryParts.push(t("detail.counted"));
  }
  const summary = summaryParts.length > 0 ? summaryParts.join(" · ") : t("detail.settingsHint");

  return (
    <DisclosureCard icon="gear" title={t("detail.settings")} subtitle={summary} detached>
      <div className="flex flex-col gap-2.5 pt-2.5">
        <KeepsFor householdId={householdId} food={food} lots={lots} />
        <MinQuantity householdId={householdId} food={food} />
        {!food.homemade && <CountedSwitch householdId={householdId} food={food} />}
        {food.custom && (
          <button
            type="button"
            className="pressable min-h-11 font-extrabold text-danger-ink"
            onClick={onDelete}
          >
            {t("detail.deleteCustom")}
          </button>
        )}
      </div>
    </DisclosureCard>
  );
}

/** How many the household always wants at home, in pieces for a food counted by the piece. */
function MinQuantity({ householdId, food }: { householdId: string; food: FoodChoice }) {
  const { t } = useTranslation();
  const { send } = useCommands(householdId);
  const { minQuantity } = food;
  const counted = isCounted(food);
  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl bg-card px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-base leading-snug font-extrabold text-balance">
          {t(counted ? "detail.keepAtLeastPieces" : "detail.keepAtLeast")}
        </div>
        <div className="mt-0.5 text-[13px] leading-snug font-semibold text-ink-2">
          {minQuantity > 0
            ? t(counted ? "detail.stapleOnPieces" : "detail.stapleOn", { count: minQuantity })
            : t("detail.stapleOff")}
        </div>
      </div>
      <Stepper
        value={minQuantity}
        min={0}
        onChange={(next) => send(setMinQuantityCommand(food.id, next))}
        fewer={t("detail.keepFewer")}
        more={t("detail.keepMore")}
        max={MAX_UNITS}
      />
    </div>
  );
}

const PACK_PRESETS = [6, 12] as const;

/** A food counts single pieces/bottles (like eggs or water crates) or whole packs with a fill level. */
function CountedSwitch({ householdId, food }: { householdId: string; food: FoodChoice }) {
  const { t } = useTranslation();
  const { send } = useCommands(householdId);
  const { packSize } = food;
  const defaultPackSize = food.category === "drinks" || food.category === "alcohol" ? 6 : 1;
  return (
    <>
      <SwitchRow
        title={t("detail.counted")}
        line={
          packSize === null ? t("detail.countedOff") : t("detail.countedOn", { count: packSize })
        }
        checked={packSize !== null}
        onChange={(counted) => send(setPackSizeCommand(food.id, counted ? defaultPackSize : null))}
      />
      {packSize !== null && (
        <div className="-mt-2 flex flex-col gap-2 rounded-2xl bg-card px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <span className="text-base font-extrabold">{t("detail.packSize")}</span>
            <Stepper
              value={packSize}
              onChange={(next) => send(setPackSizeCommand(food.id, next))}
              fewer={t("detail.packFewer")}
              more={t("detail.packMore")}
            />
          </div>
          <div className="flex gap-1.5">
            {PACK_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                aria-pressed={packSize === preset}
                onClick={() => send(setPackSizeCommand(food.id, preset))}
                className={`pressable min-h-9 rounded-full border-[1.5px] px-3 text-sm font-extrabold tabular-nums ${
                  packSize === preset
                    ? "border-brand bg-brand/10 text-brand-ink"
                    : "border-line bg-card text-ink-2"
                }`}
              >
                {t("detail.packPreset", { count: preset })}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

/** The codes and lines that add this food, so someone can find why the salt jar holds ham. */
export function RecognizedBy({ householdId, foodId }: { householdId: string; foodId: string }) {
  const { t } = useTranslation();
  const links = useRememberedLinks(householdId)?.filter((link) => link.food?.id === foodId);
  const [open, setOpen] = useState<{ source: string; key: string } | null>(null);
  if (!links || links.length === 0) return null;
  const current = open && links.find((l) => l.source === open.source && l.key === open.key);
  return (
    <>
      <DisclosureCard
        icon="scan"
        title={t("remembers.byFood")}
        label={t("remembers.byFood")}
        count={links.length}
      >
        <div className="border-divider border-t">
          <ul className="m-0 list-none p-0">
            {links.slice(0, 3).map((link) => (
              <LinkRow
                key={`${link.source}:${link.key}`}
                link={link}
                onOpen={() => setOpen(link)}
              />
            ))}
          </ul>
          <Link
            to="/h/$householdId/remembers"
            params={{ householdId }}
            search={{ food: foodId }}
            className="pressable flex min-h-11 items-center justify-center border-divider border-t px-3.5 text-[13px] font-extrabold text-brand-ink no-underline"
          >
            {t("remembers.showAll")}
          </Link>
        </div>
      </DisclosureCard>
      {current && (
        <LinkSheet householdId={householdId} link={current} onClose={() => setOpen(null)} />
      )}
    </>
  );
}

export function History({ householdId, foodId }: { householdId: string; foodId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const history = useHistory(householdId, foodId);
  if (!history.data || history.data.length === 0) return null;
  return (
    <DisclosureCard icon="calendar" title={t("detail.history")} count={history.data.length}>
      <ol className="m-0 list-none border-divider border-t p-0">
        {history.data.slice(0, 12).map((entry) => (
          <li
            key={entry.id}
            className="flex min-h-12 items-center gap-3 border-divider border-t px-3.5 text-sm font-semibold first:border-t-0"
          >
            <span className="flex size-8 items-center justify-center rounded-[10px] bg-chip text-chip-ink">
              <Icon name={HISTORY_ICON[entry.kind]} size={16} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-bold">
                {t(`history.${entry.kind}`)}
                {entry.level && ` · ${t(`levelShort.${entry.level}`)}`}
              </span>
              <span className="block text-xs text-ink-2">{entry.location}</span>
            </span>
            <span className="text-xs text-ink-2">{relativeDay(entry.on, today, t, language)}</span>
            {entry.by && <Avatar member={entry.by} />}
          </li>
        ))}
      </ol>
    </DisclosureCard>
  );
}
