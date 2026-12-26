import { Link } from "@tanstack/react-router";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { HOLDABLE, rightClick } from "../ui/longPress";
import { agoLabel, type FoodGroup, frozenSince, relativeDay, type StockItem } from "../ui/model";
import {
  Avatar,
  ExpiryText,
  LevelBars,
  Tile,
  useLanguage,
  useLotKind,
  useLotName,
  useToday,
} from "../ui/parts";
import { Sheet } from "../ui/Sheet";
import { countLabel, type StockView, showsTimes } from "../ui/StockCard";

type OnAct = (lot: StockItem, view: StockView) => void;

function LotActions({ lot, onAct }: { lot: StockItem; onAct: OnAct }) {
  const { t } = useTranslation();
  const lotName = useLotName();
  return (
    <button
      type="button"
      aria-label={t("actions.more", { name: lotName(lot, lot.variant) })}
      aria-haspopup="dialog"
      onClick={() => onAct(lot, "menu")}
      className="pressable icon-button"
    >
      <Icon name="more" size={22} strokeWidth={3} />
    </button>
  );
}

/** "Frozen 4 months ago": in a freezer the age comes first, the estimated date second. */
function FrozenSince({ day }: { day: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  return (
    <span className="inline-flex items-center gap-1 font-bold text-ink">
      <Icon name="snow" size={13} />
      {t("stock.frozenWhen", { when: agoLabel(day, today, t, language) })}
    </span>
  );
}

type FoodProps = {
  group: FoodGroup;
  householdId: string;
  unsureIds: ReadonlySet<string>;
  onAct: OnAct;
};

/** Under the name: how long the food keeps, or that nobody is sure it is still there. */
function FoodCaption({
  group,
  unsure,
  dated = true,
}: {
  group: FoodGroup;
  unsure: boolean;
  /** False while the batches are listed under the row, each with its own date. */
  dated?: boolean;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const lotKind = useLotKind();
  const today = useToday();
  const first = group.lots[0];
  if (!first) return null;
  if (unsure)
    return (
      <>
        <span className="inline-flex items-center gap-1 text-sm font-extrabold text-amber-ink">
          <Icon name="question" size={14} />
          {t("inventory.unsure")}
        </span>
        {t("flows.unsure.lastConfirmed", {
          when: agoLabel(first.confirmedOn, today, t, language),
        })}
      </>
    );
  const frozen = frozenSince(group.lots);
  const batches = group.lots.length;
  return (
    <>
      {dated && <ExpiryText item={first} />}
      {frozen && <FrozenSince day={frozen} />}
      {[lotKind(first, first.variant), batches > 1 && t("inventory.batches", { count: batches })]
        .filter(Boolean)
        .join(" · ")}
    </>
  );
}

/** How much of the food there is. Batches that are not counted each have their own level. */
function FoodAmount({ group: { lots } }: { group: FoodGroup }) {
  const { t } = useTranslation();
  const first = lots[0];
  if (!first) return null;
  const units = lots.reduce((sum, lot) => sum + lot.units, 0);
  if (first.counted) return countLabel(t, { ...first, units });
  return lots.length === 1 ? <LevelBars level={first.level} /> : null;
}

/** The food's tile, with how many there are where the amount does not say it. */
function FoodTile({
  group: { lots },
  size,
}: {
  group: FoodGroup;
  size: "category" | "fill" | "sheet";
}) {
  const first = lots[0];
  if (!first) return null;
  const units = lots.reduce((sum, lot) => sum + lot.units, 0);
  return (
    <Tile
      short={first.short}
      icon={first.icon}
      variant={first.variant}
      tile={first.tile}
      size={size}
      homemade={first.homemade}
      count={(lots.length === 1 ? showsTimes(first) : !first.counted) ? units : undefined}
    />
  );
}

export const FoodRow = memo(function FoodRow({ group, householdId, unsureIds, onAct }: FoodProps) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const [opened, setOpened] = useState(false);
  const first = group.lots[0];
  const single = group.lots.length === 1;
  // An open row can shrink to one batch, which has nothing to list and shows its own date again.
  const expanded = opened && !single;

  if (!first) return null;
  const label = lotName(first, first.variant);

  return (
    <div data-motion>
      <div className={`flex items-center ${single ? HOLDABLE : ""}`}>
        <Link
          to="/h/$householdId/food/$foodId"
          params={{ householdId, foodId: group.foodId }}
          onContextMenu={single ? rightClick(() => onAct(first, "move")) : undefined}
          className="inventory-link pressable"
        >
          <FoodTile group={group} size="category" />
          {/* With large text the words move under the tile, and the amount under the words. */}
          <span className="flex min-w-0 flex-1 basis-28 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 flex-1 basis-24">
              <span className="block text-base font-extrabold leading-tight hyphens-auto [overflow-wrap:anywhere] sm:text-lead">
                {label}
              </span>
              <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-note font-semibold leading-tight text-ink-2">
                <FoodCaption
                  group={group}
                  unsure={single && unsureIds.has(first.id)}
                  dated={!expanded}
                />
              </span>
            </span>
            <span className="flex max-w-full items-center text-note font-bold text-ink-2 tabular-nums empty:hidden">
              <FoodAmount group={group} />
            </span>
          </span>
        </Link>
        {single ? (
          <LotActions lot={first} onAct={onAct} />
        ) : (
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={t(expanded ? "inventory.collapse" : "inventory.expand", { name: label })}
            onClick={() => setOpened(!expanded)}
            className="pressable icon-button"
          >
            <Icon name={expanded ? "chevronUp" : "chevronDown"} size={18} />
          </button>
        )}
      </div>
      {expanded && (
        <div className="flex flex-col gap-0.5 pr-1 pb-2.5 pl-4 min-[400px]:pl-[72px] animate-[fade-in_150ms_ease-out]">
          {group.lots.map((lot) => (
            <BatchRow key={lot.id} lot={lot} householdId={householdId} onAct={onAct} />
          ))}
        </div>
      )}
    </div>
  );
});

/** The same food as a picture. There is no room under it for several batches, so a sheet lists them. */
export const FoodPicture = memo(function FoodPicture({
  group,
  householdId,
  unsureIds,
  onAct,
}: FoodProps) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const [listing, setListing] = useState(false);
  const first = group.lots[0];
  const single = group.lots.length === 1;
  if (!first) return null;
  const label = lotName(first, first.variant);
  return (
    <div data-motion className={`flex flex-col ${single ? HOLDABLE : ""}`}>
      <Link
        to="/h/$householdId/food/$foodId"
        params={{ householdId, foodId: group.foodId }}
        onContextMenu={single ? rightClick(() => onAct(first, "move")) : undefined}
        className="pressable flex flex-1 flex-col gap-2 rounded-2xl text-ink no-underline"
      >
        <span className="relative block aspect-square w-full [&>span]:rounded-2xl">
          <FoodTile group={group} size="fill" />
        </span>
        <span className="flex flex-col gap-0.5">
          <span className="text-control font-extrabold leading-tight hyphens-auto [overflow-wrap:anywhere]">
            {label}
          </span>
          <span className="flex flex-wrap items-center gap-x-1.5 text-xs font-semibold leading-tight text-ink-2 hyphens-auto [overflow-wrap:anywhere]">
            <FoodCaption group={group} unsure={single && unsureIds.has(first.id)} />
          </span>
        </span>
      </Link>
      {/* Side by side while there is room, so the amount never lies under the menu's button. */}
      <span className="flex flex-wrap items-center text-note font-bold text-ink-2 tabular-nums">
        <FoodAmount group={group} />
        <span className="-mr-2 ml-auto">
          {single ? (
            <LotActions lot={first} onAct={onAct} />
          ) : (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={t("inventory.expand", { name: label })}
              onClick={() => setListing(true)}
              className="pressable icon-button"
            >
              <Icon name="chevronDown" size={18} />
            </button>
          )}
        </span>
      </span>
      {listing && (
        <Sheet
          title={label}
          subtitle={t("inventory.batches", { count: group.lots.length })}
          lead={<FoodTile group={group} size="sheet" />}
          onClose={() => setListing(false)}
        >
          <div className="surface-group min-h-0 overflow-y-auto pr-1 pl-3.5 [&>:first-child]:border-t-0 [&_:focus-visible]:-outline-offset-3">
            {group.lots.map((lot) => (
              <BatchRow
                key={lot.id}
                lot={lot}
                householdId={householdId}
                onAct={(lot, view) => {
                  setListing(false);
                  onAct(lot, view);
                }}
              />
            ))}
          </div>
        </Sheet>
      )}
    </div>
  );
});

function BatchRow({
  lot,
  householdId,
  onAct,
}: {
  lot: StockItem;
  householdId: string;
  onAct: OnAct;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const language = useLanguage();
  const today = useToday();
  // In a freezer, how long it has been in says more than whether it is open.
  const state = lot.frozenOn
    ? t("stock.frozenWhen", { when: agoLabel(lot.frozenOn, today, t, language) })
    : lot.openedOn
      ? t("stock.openedWhenCap", { when: relativeDay(lot.openedOn, today, t, language) })
      : t("stock.sealed");
  return (
    <div
      className={`${HOLDABLE} flex min-h-[38px] items-center gap-2 border-divider border-t text-note font-semibold text-ink-3`}
    >
      <Link
        onContextMenu={rightClick(() => onAct(lot, "move"))}
        to="/h/$householdId/food/$foodId"
        params={{ householdId, foodId: lot.foodId }}
        className="pressable flex min-h-11 min-w-0 flex-1 flex-wrap items-center gap-x-2 py-1 text-ink-3"
      >
        <span className="sr-only">{lotName(lot, lot.variant)}</span>
        {!lot.counted && <LevelBars level={lot.level} />}
        <span className="min-w-0 flex-1 basis-28 py-1 leading-snug tabular-nums [overflow-wrap:anywhere]">
          {lot.counted ? countLabel(t, lot) : lot.units > 1 ? `${lot.units} × ${state}` : state}
          {" · "}
          {lot.location.name}
        </span>
        {lot.addedBy && <Avatar member={lot.addedBy} />}
        <ExpiryText item={lot} />
      </Link>
      <LotActions lot={lot} onAct={onAct} />
    </div>
  );
}
