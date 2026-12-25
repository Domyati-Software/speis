import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { VariantField, VariantMissing } from "../../../../add/DraftForm";
import { useVariantChips } from "../../../../add/variants";
import { normalizeVariant } from "../../../../data/apply";
import {
  shoppingCheckCommand,
  shoppingQuantityCommand,
  shoppingRemoveCommand,
  shoppingVariantCommand,
} from "../../../../data/commands";
import {
  useCategories,
  useCommands,
  useFoodMap,
  useHousehold,
  useMe,
  usePending,
  useShopping,
  useTrips,
} from "../../../../data/queries";
import { asksAboutTrip, declineTrip, tripDeclinedAt } from "../../../../data/trip";
import { useServerChange } from "../../../../household/parts";
import { AisleOrder } from "../../../../ui/AisleOrder";
import { AssistantPromo } from "../../../../ui/AssistantPromo";
import { aisles, orderedKeys, readOrder, saveOrder } from "../../../../ui/aisles";
import { FridgeCheckLink } from "../../../../ui/FridgeCheckLink";
import { haptic } from "../../../../ui/haptics";
import { Icon } from "../../../../ui/Icon";
import { AnchoredShopping, useLiveChanges, useStableList } from "../../../../ui/LiveShopping";
import type { FoodChoice, ShoppingItem } from "../../../../ui/model";
import {
  Avatar,
  AvatarStack,
  Checkbox,
  EmptyState,
  PageTitle,
  PrimaryButton,
  SectionTitle,
  SkeletonList,
  SwitchMark,
  Tile,
  useLanguage,
  useLotName,
  useName,
} from "../../../../ui/parts";
import { Sheet } from "../../../../ui/Sheet";
import { ShoppingAdd } from "../../../../ui/ShoppingAdd";
import { ClaimButton, ClaimedBy, ShoppingMode } from "../../../../ui/ShoppingMode";
import { Stepper } from "../../../../ui/Stepper";
import { useUndoable } from "../../../../ui/toast";
import { useOnline } from "../../../../ui/useOnline";

export const Route = createFileRoute("/h/$householdId/_tabs/shopping")({
  component: Shopping,
});

function Shopping() {
  const { householdId } = Route.useParams();
  const viewer = useMe().data?.id;
  const preference = `speis.grouped.${viewer}.${householdId}`;
  return <ShoppingList key={preference} preference={preference} householdId={householdId} />;
}
function ShoppingList({ householdId, preference }: { householdId: string; preference: string }) {
  const { t } = useTranslation();
  const shopping = useShopping(householdId);
  const local = usePending(householdId).length > 0;
  const stable = useStableList(shopping.data, local);
  const { notice, highlight } = useLiveChanges(stable, local);
  const items = stable ?? [];
  const foods = useFoodMap(householdId);
  const categories = useCategories(householdId) ?? [];
  const name = useName();
  const language = useLanguage();
  const names = new Map(categories.map((c) => [c.key, name(c.name)]));
  const [saved, setSaved] = useState(() => readOrder(householdId));
  const order = orderedKeys([...names.keys()], saved);
  const [grouped, setGrouped] = useState(() => {
    try {
      return localStorage.getItem(preference) !== "false";
    } catch {
      return true;
    }
  });
  const open = items.filter((item) => !item.checked);
  const groups = grouped ? aisles(open, foods, order) : [];
  const active = groups.map(([key]) => key).filter(Boolean);
  const basket = items.filter((item) => item.checked);
  const trip = useTrips(householdId, { live: true });
  const together = (useHousehold(householdId).data?.members.length ?? 0) > 1;
  const online = useOnline();
  const change = useServerChange();
  const [asking, setAsking] = useState(false);
  const tripRunning = trip.trips.length > 0;
  const first = notice[0];
  const others = trip.trips.filter((shopper) => !shopper.member.isYou);
  const company =
    others[0] && trip.trips[0]
      ? t("shopping.trip.othersWithYou", {
          names: new Intl.ListFormat(language, { type: "conjunction" }).format(
            others.map((other) => other.member.name),
          ),
          time: clock(trip.trips[0].startedAt, language),
        })
      : null;
  const message = !online
    ? t("shopping.disconnected")
    : first && notice.length === 1 && first.added
      ? t("shopping.liveAdded", { name: first.item.name })
      : first
        ? t("shopping.changes", { count: notice.length })
        : "";
  const target = notice.find(({ item }) => items.some((row) => row.id === item.id));
  const onBasket = () => {
    const declinedAt = tripDeclinedAt(householdId);
    const hasTrip = trip.mine !== undefined;
    if (together && asksAboutTrip({ hasTrip, online, declinedAt, now: Date.now() })) {
      setAsking(true);
    }
  };
  const [leftTrip, setLeftTrip] = useState<string | null>(null);
  const [ending, setEnding] = useState(false);
  const mine = trip.mine?.startedAt;
  const endTrip = () => {
    setEnding(true);
    return change(trip.end).finally(() => setEnding(false));
  };
  const showChange = () => {
    const row = Array.from(document.querySelectorAll<HTMLElement>("[data-shopping]")).find(
      (row) => row.dataset.shopping === target?.item.id,
    );
    row?.querySelector<HTMLInputElement>("input[type=checkbox]")?.focus({ preventScroll: true });
  };
  const liveNotice = (
    <>
      <button
        type="button"
        disabled={!target || !online}
        className="pressable h-11 w-full truncate empty:hidden rounded-xl px-2 text-sm font-bold text-brand-ink enabled:bg-brand-soft"
        onClick={showChange}
      >
        {message}
      </button>
      <span className="sr-only" role="status" aria-atomic="true">
        {message}
      </span>
    </>
  );
  if (mine && mine !== leftTrip) {
    return (
      <AnchoredShopping key="mode" local={local}>
        <ShoppingMode
          householdId={householdId}
          items={items}
          sections={(open) =>
            grouped
              ? aisles(open, foods, order).map(([key, rows]) => ({
                  key,
                  title: names.get(key) ?? t("shopping.other"),
                  rows,
                }))
              : [{ key: "all", title: null, rows: open }]
          }
          company={company}
          notice={together && liveNotice}
          busy={ending}
          onDone={() => {
            // Without a connection the trip runs on, but the list must not be a trap.
            void endTrip().then(() => {
              setLeftTrip(mine);
              window.scrollTo({ top: 0, behavior: "instant" });
            });
          }}
          onUnpack={() => void endTrip()}
        />
      </AnchoredShopping>
    );
  }
  const row = (item: ShoppingItem) => (
    <Row
      key={item.id}
      item={item}
      householdId={householdId}
      highlight={highlight.includes(item.id)}
      claims={tripRunning}
      onBasket={onBasket}
    />
  );

  return (
    <AnchoredShopping local={local}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <PageTitle>{t("shopping.title")}</PageTitle>
          {open.length > 0 && (
            <span className="text-note font-bold text-ink-2">
              {t("shopping.openCount", { count: open.length })}
            </span>
          )}
        </div>
        <FridgeCheckLink householdId={householdId} />
      </header>
      {(together || open.length > 0) && <TripBar trip={trip} online={online} alone={!together} />}
      <ShoppingAdd householdId={householdId} items={shopping.data ?? []} />

      {open.length > 0 && (
        <div className="-my-2 flex flex-wrap items-center justify-between gap-x-2">
          <button
            type="button"
            role="switch"
            aria-checked={grouped}
            className="pressable flex min-h-11 items-center gap-2 rounded-xl text-sm font-bold text-ink"
            onClick={() => {
              setGrouped(!grouped);
              try {
                localStorage.setItem(preference, String(!grouped));
              } catch {
                /* Keep the current view when storage is disabled. */
              }
            }}
          >
            <SwitchMark on={grouped} size="sm" />
            {t("shopping.group")}
          </button>
          {active.length > 1 && (
            <AisleOrder
              names={names}
              order={active}
              save={(draft) => {
                // Keep absent aisles in their previous slots.
                let index = 0;
                const keys = order.map((key) =>
                  draft.includes(key) ? (draft[index++] ?? key) : key,
                );
                setSaved(keys);
                saveOrder(householdId, keys);
              }}
            />
          )}
        </div>
      )}
      {together && tripRunning && (
        <div
          data-live
          data-motion="still"
          className="sticky top-[calc(4rem+env(safe-area-inset-top))] z-10 h-11 bg-canvas lg:top-[calc(5rem+env(safe-area-inset-top))]"
        >
          {liveNotice}
        </div>
      )}
      {shopping.isPending ? (
        <SkeletonList count={5} />
      ) : items.length === 0 ? (
        <EmptyState icon="basket" title={t("shopping.emptyTitle")} body={t("shopping.empty")} />
      ) : (
        <>
          {!grouped && open.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <SectionTitle count={open.length}>{t("shopping.toBuy")}</SectionTitle>
              <div className="overflow-hidden surface-group">{open.map(row)}</div>
            </section>
          )}
          {groups.length > 0 && (
            <div className="overflow-hidden surface-group">
              {groups.map(([key, rows]) => (
                <section key={key} data-motion className="border-line border-t first:border-t-0">
                  <h2 className="m-0 px-3.5 pt-2.5 text-note font-extrabold text-ink-2">
                    {names.get(key) ?? t("shopping.other")}
                  </h2>
                  {rows.map(row)}
                </section>
              ))}
            </div>
          )}
          {basket.length > 0 && (
            <section className="flex flex-col gap-1.5">
              <SectionTitle count={basket.length}>{t("shopping.basket")}</SectionTitle>
              <div className="overflow-hidden rounded-2xl border border-line bg-basket">
                {basket.map(row)}
                <p
                  data-motion
                  className="border-bar-off/40 border-t px-3.5 py-3 text-note font-bold text-brand-ink"
                >
                  {t("shopping.unpackHint")} {t("add.receipt.skip")}
                </p>
              </div>
            </section>
          )}
        </>
      )}
      <AssistantPromo householdId={householdId} placement="shopping" />
      {basket.length > 0 && (
        <div
          data-motion="still"
          className="sticky bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-20 mt-auto bg-canvas py-2 max-[320px]:bottom-[calc(6.5rem+env(safe-area-inset-bottom))] lg:bottom-0"
        >
          <Link
            to="/h/$householdId/add"
            params={{ householdId }}
            search={{ basket: true }}
            className="pressable flex min-h-13 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-2xl bg-brand px-3 py-2 text-white no-underline"
          >
            <span className="inline-flex items-center gap-2 text-sm font-bold tabular-nums">
              <Icon name="basket" size={19} className="max-[360px]:hidden" />
              {t("shopping.basketProgress", { count: basket.length, total: items.length })}
            </span>
            <span className="inline-flex items-center gap-1 text-control font-extrabold">
              {t("shopping.unpackNow")}
              <Icon name="chevronRight" size={16} className="max-[360px]:hidden" />
            </span>
          </Link>
        </div>
      )}
      {asking && (
        <TripQuestion
          onYes={() => {
            setAsking(false);
            void change(trip.start);
          }}
          onNo={() => {
            declineTrip(householdId);
            setAsking(false);
          }}
        />
      )}
    </AnchoredShopping>
  );
}

function clock(at: string, language: string) {
  return new Date(at).toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });
}

/** "Anna ist einkaufen, seit 17:40" for everyone, with Fertig for the shopper. Without a trip
 * of your own, starting one. */
function TripBar({
  trip,
  online,
  alone,
}: {
  trip: ReturnType<typeof useTrips>;
  online: boolean;
  alone: boolean;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const change = useServerChange();
  const [busy, setBusy] = useState(false);
  const act = (action: () => Promise<unknown>) => {
    setBusy(true);
    void change(action).finally(() => setBusy(false));
  };
  const { trips, mine } = trip;
  const others = trips.filter((shopper) => !shopper.member.isYou);
  const first = trips[0];
  const startButton = (
    <button
      type="button"
      disabled={!online || busy}
      onClick={() => act(trip.start)}
      className="pressable action-outline action-compact w-full disabled:border-line disabled:text-ink-2"
    >
      <Icon name="basket" size={20} />
      {online ? t("shopping.trip.start") : t("shopping.trip.offline")}
    </button>
  );
  if (!first) {
    return (
      <div className="flex flex-col gap-1.5">
        {startButton}
        <span className="mx-1 text-note font-semibold text-ink-2">
          {t(alone ? "shopping.trip.aloneHint" : "shopping.trip.startHint")}
        </span>
      </div>
    );
  }
  const time = clock(first.startedAt, language);
  const names = new Intl.ListFormat(language, { type: "conjunction" }).format(
    others.map((other) => other.member.name),
  );
  const line =
    others.length === 0
      ? t("shopping.trip.you", { time })
      : mine
        ? t("shopping.trip.othersWithYou", { names, time })
        : t("shopping.trip.others", { names, time, count: others.length });
  return (
    <section
      aria-label={line}
      className="flex flex-col gap-2.5 rounded-2xl bg-basket p-3 animate-[fade-in_150ms_ease-out]"
    >
      <div className="flex items-center gap-2.5">
        <AvatarStack members={trips.map((shopper) => shopper.member)} />
        <div className="min-w-0 flex-1 text-control font-extrabold leading-tight text-brand-ink">
          {line}
          <span className="mt-0.5 block text-xs font-semibold text-ink-2">
            {t("shopping.trip.joinHint")}
          </span>
        </div>
        {mine && (
          <button
            type="button"
            disabled={busy}
            onClick={() => act(trip.end)}
            className="pressable action-primary action-inline shrink-0"
          >
            <Icon name="check" size={18} />
            {t("shopping.trip.done")}
          </button>
        )}
      </div>
      {!mine && startButton}
    </section>
  );
}

/** Asked once when an entry goes in the basket and you have no trip running. */
function TripQuestion({ onYes, onNo }: { onYes: () => void; onNo: () => void }) {
  const { t } = useTranslation();
  return (
    <Sheet
      title={t("shopping.trip.ask")}
      subtitle={t("shopping.trip.askBody")}
      lead={
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-basket text-brand-ink">
          <Icon name="basket" size={24} />
        </span>
      }
      onClose={onNo}
    >
      <PrimaryButton icon="check" onClick={onYes}>
        {t("shopping.trip.yes")}
      </PrimaryButton>
      <button
        type="button"
        onClick={onNo}
        data-tone="quiet"
        className="pressable action-text text-base -mx-2"
      >
        {t("shopping.trip.no")}
      </button>
    </Sheet>
  );
}

function Row({
  highlight,
  item,
  householdId,
  claims,
  onBasket,
}: {
  highlight: boolean;
  item: ShoppingItem;
  householdId: string;
  /** A trip runs, so members split the list. */
  claims: boolean;
  onBasket: () => void;
}) {
  const { t } = useTranslation();
  const { send } = useCommands(householdId);
  const food = useFoodMap(householdId)?.get(item.foodId ?? "");
  const claimer = claims && !item.checked ? item.claimedBy : null;
  const needsVariant = !item.checked && food?.needsVariant && !item.variant;
  const quantityLabel = item.units > 1 ? `${item.name}×${item.units}` : item.name;
  const [editing, setEditing] = useState(false);
  const setUnits = (units: number) => send(shoppingQuantityCommand(item, units));
  const toggleChecked = () => {
    send(shoppingCheckCommand(item, !item.checked));
    if (item.checked) return;
    haptic();
    onBasket();
  };
  return (
    <div
      data-shopping={item.id}
      data-motion
      className={`border-divider border-t first-of-type:border-t-0 ${highlight ? "bg-brand-soft" : "motion-safe:transition-colors motion-safe:duration-150 motion-safe:ease-out"}`}
    >
      <div className="grid min-h-16 scroll-mb-44 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1 px-1 py-1 sm:px-2">
        <Checkbox
          checked={item.checked}
          onChange={toggleChecked}
          label={
            item.source === "auto"
              ? t("shopping.autoEntry", { name: quantityLabel })
              : quantityLabel
          }
          className="flex min-h-14 shrink-0 cursor-pointer w-11 items-center justify-center has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-focus has-[:focus-visible]:-outline-offset-2"
        />
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="pressable flex min-h-14 min-w-0 items-center gap-2 py-2 text-left focus-visible:-outline-offset-2"
        >
          {food && (
            <span className="max-[360px]:hidden">
              <Tile
                short={food.short}
                icon={food.icon}
                variant={item.variant}
                tile={food.tile}
                size="sm"
                homemade={food.homemade}
              />
            </span>
          )}
          <span className="min-w-0 flex-1">
            <span className="block break-words hyphens-auto text-base font-bold leading-snug">
              <span className={item.checked ? "text-ink-2 line-through" : ""}>{item.name}</span>
              {/* The stepper says it for an open entry. */}
              {item.checked && item.units > 1 && (
                <span className="ml-1.5 text-note font-bold text-ink-2">×{item.units}</span>
              )}
            </span>
            {(needsVariant || item.addedBy) && (
              <span className="mt-1 flex flex-wrap items-center gap-1">
                {needsVariant && <VariantMissing />}
                {item.addedBy && <Avatar member={item.addedBy} size={18} />}
              </span>
            )}
            {claimer && <ClaimedBy member={claimer} />}
          </span>
        </button>
        {!item.checked && (
          <Stepper
            size="compact"
            label={t("shopping.quantity", { name: item.name })}
            value={item.units}
            max={999}
            onChange={setUnits}
            fewer={t("add.fewer")}
            more={t("add.more")}
          />
        )}
        {claims && (
          <ClaimButton
            item={item}
            householdId={householdId}
            className="col-start-2 col-end-4 justify-self-start shrink-0"
          />
        )}
      </div>
      {editing && (
        <ShoppingItemSheet
          householdId={householdId}
          item={item}
          food={food}
          onClose={() => setEditing(false)}
        />
      )}
    </div>
  );
}

function ShoppingItemSheet({
  householdId,
  item,
  food,
  onClose,
}: {
  householdId: string;
  item: ShoppingItem;
  food: FoodChoice | undefined;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const undoable = useUndoable(householdId);
  const chips = useVariantChips(householdId, food?.id ?? "", food);
  const [text, setText] = useState(item.variant ?? "");
  const variant = normalizeVariant(text);
  const variantChanged = Boolean(food) && variant !== item.variant;

  const save = () => {
    if (!food || variant === item.variant) return;
    onClose();
    undoable(
      shoppingVariantCommand(item, variant),
      t("variant.changed", { name: lotName(food, variant) }),
    );
  };

  return (
    <Sheet
      title={item.name}
      lead={
        food && (
          <span className="max-[360px]:hidden">
            <Tile
              short={food.short}
              icon={food.icon}
              variant={variant}
              tile={food.tile}
              size="md"
              homemade={food.homemade}
              count={item.units}
            />
          </span>
        )
      }
      onClose={onClose}
    >
      <form
        className="flex flex-col gap-3 overflow-y-auto"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        {food && (
          <VariantField
            value={text}
            chips={chips}
            missing={Boolean(food.needsVariant && !variant)}
            onChange={setText}
          />
        )}
        {variantChanged && (
          <PrimaryButton type="submit" icon="check">
            {t("variant.save")}
          </PrimaryButton>
        )}
        {food && (
          <Link
            to="/h/$householdId/food/$foodId"
            params={{ householdId, foodId: food.id }}
            onClick={onClose}
            className="pressable action-outline action-compact w-full justify-between"
          >
            <span>{t("detail.openFood")}</span>
            <Icon name="chevronRight" size={18} />
          </Link>
        )}
        <button
          type="button"
          onClick={() => {
            onClose();
            undoable(shoppingRemoveCommand(item), t("shopping.removed", { name: item.name }));
          }}
          data-tone="danger"
          className="pressable action-outline action-compact w-full"
        >
          <Icon name="bin" size={18} />
          {t("shopping.remove")}
        </button>
      </form>
    </Sheet>
  );
}
