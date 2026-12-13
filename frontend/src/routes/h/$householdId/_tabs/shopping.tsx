import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { VariantField, VariantMissing } from "../../../../add/DraftForm";
import { useVariantChips } from "../../../../add/variants";
import { MAX_UNITS, normalizeVariant } from "../../../../data/apply";
import {
  shoppingCheckCommand,
  shoppingClaimCommand,
  shoppingQuantityCommand,
  shoppingRemoveCommand,
  shoppingVariantCommand,
} from "../../../../data/commands";
import { useFoodMap, useHousehold, useShopping, useTrips } from "../../../../data/queries";
import { asksAboutTrip, declineTrip, tripDeclinedAt } from "../../../../data/trip";
import { useServerChange } from "../../../../household/parts";
import { BottomSheet } from "../../../../ui/BottomSheet";
import { FridgeCheckLink } from "../../../../ui/FridgeCheckLink";
import { Icon } from "../../../../ui/Icon";
import { type FoodChoice, type ShoppingItem, shortNames } from "../../../../ui/model";
import { useOnline } from "../../../../ui/OfflineBanner";
import {
  Avatar,
  AvatarStack,
  Checkbox,
  PageTitle,
  PrimaryButton,
  SectionTitle,
  SkeletonList,
  Stepper,
  Tile,
  useLanguage,
  useLotName,
  useName,
} from "../../../../ui/parts";
import { ShoppingAdd } from "../../../../ui/ShoppingAdd";
import { useUndoable } from "../../../../ui/toast";

export const Route = createFileRoute("/h/$householdId/_tabs/shopping")({
  component: Shopping,
});

function Shopping() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const shopping = useShopping(householdId);
  const items = shopping.data ?? [];
  const open = items.filter((item) => !item.checked);
  const basket = items.filter((item) => item.checked);
  const trip = useTrips(householdId, { live: true });
  const together = (useHousehold(householdId).data?.members.length ?? 0) > 1;
  const online = useOnline();
  const change = useServerChange();
  const [asking, setAsking] = useState(false);
  const onBasket = () => {
    const declinedAt = tripDeclinedAt(householdId);
    const hasTrip = trip.mine !== undefined;
    if (together && asksAboutTrip({ hasTrip, online, declinedAt, now: Date.now() })) {
      setAsking(true);
    }
  };
  const row = (item: ShoppingItem) => (
    <Row
      key={item.id}
      item={item}
      householdId={householdId}
      mode={item.checked ? "basket" : trip.trips.length > 0 ? "trip" : "planning"}
      onBasket={onBasket}
    />
  );

  return (
    <div className="flex flex-col gap-3 px-4 pt-[max(24px,env(safe-area-inset-top))] [body:has([data-floating-toast])_&]:pb-14">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <PageTitle>{t("shopping.title")}</PageTitle>
          {!shopping.isPending && (
            <span className="mt-1 block text-sm text-ink-2">
              {t("shopping.openCount", { count: open.length })}
            </span>
          )}
        </div>
        <FridgeCheckLink householdId={householdId} />
      </header>
      <TripBar trip={trip} online={online} />
      <ShoppingAdd householdId={householdId} items={items} />

      {shopping.isPending ? (
        <SkeletonList count={5} />
      ) : items.length === 0 ? (
        <p className="m-0 px-6 py-10 text-center text-base font-semibold text-ink-2">
          {t("shopping.empty")}
        </p>
      ) : (
        <>
          {open.length > 0 && (
            <section className="flex flex-col gap-2">
              <SectionTitle>{t("shopping.toBuy", { count: open.length })}</SectionTitle>
              <div className="overflow-hidden rounded-2xl bg-card">{open.map(row)}</div>
            </section>
          )}
          {basket.length > 0 && (
            <section className="flex flex-col gap-2 pb-20">
              <SectionTitle>{t("shopping.basket", { count: basket.length })}</SectionTitle>
              <div className="overflow-hidden rounded-2xl bg-card">{basket.map(row)}</div>
              <div className="fixed inset-x-0 bottom-[calc(88px+env(safe-area-inset-bottom))] z-30 mx-auto max-w-md px-4 [body:has([data-floating-toast])_&]:bottom-[calc(140px+env(safe-area-inset-bottom))]">
                <div className="flex items-center justify-between gap-2 rounded-2xl bg-card p-3 pl-4 shadow-lg">
                  <span className="text-sm font-semibold">
                    {t("shopping.unpackCount", { count: basket.length })}
                    <span className="block text-xs font-normal text-ink-2">
                      {t("shopping.unpackHint")}
                    </span>
                  </span>
                  <Link
                    to="/h/$householdId/add"
                    params={{ householdId }}
                    search={{ basket: true }}
                    className="pressable inline-flex min-h-11 shrink-0 items-center rounded-full bg-sage px-3 text-sm font-semibold text-brand-ink no-underline"
                  >
                    {t("shopping.unpackNow")}
                  </Link>
                </div>
              </div>
            </section>
          )}
        </>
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
    </div>
  );
}

/** "Anna ist einkaufen, seit 17:40" for everyone, with Fertig for the shopper. Without a trip
 * of your own, starting one. */
function TripBar({ trip, online }: { trip: ReturnType<typeof useTrips>; online: boolean }) {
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
      className="pressable inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl border-[1.5px] border-brand bg-card px-4 text-sm font-semibold text-brand-ink disabled:border-line disabled:text-ink-2"
    >
      <Icon name="basket" size={20} />
      {online ? t("shopping.trip.start") : t("shopping.trip.offline")}
    </button>
  );
  if (!first) {
    return (
      <div className="flex flex-col gap-1.5">
        {startButton}
        <span className="mx-1 text-center text-xs text-ink-2">{t("shopping.trip.startHint")}</span>
      </div>
    );
  }
  const time = new Date(first.startedAt)
    .toLocaleTimeString(language, {
      hour: "2-digit",
      minute: "2-digit",
    })
    .replace(/\s/g, "\u00a0");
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
      className="flex flex-col gap-3 rounded-2xl bg-brand p-3 text-white motion-safe:animate-[fade-in_150ms_ease-out]"
    >
      <div className="flex items-center gap-2">
        <AvatarStack members={trips.slice(0, 3).map((shopper) => shopper.member)} />
        <output className="min-w-0 flex-1 break-words text-[13px] font-semibold">
          {line}
          <span className="mt-1 block text-xs font-normal text-white/90">
            {t("shopping.trip.joinHint")}
          </span>
        </output>
        {mine && (
          <button
            type="button"
            disabled={busy}
            onClick={() => act(trip.end)}
            className="pressable inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-white px-2.5 text-sm font-semibold disabled:opacity-50"
          >
            <Icon name="check" size={16} />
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
    <BottomSheet
      label={t("shopping.trip.ask")}
      onClose={onNo}
      footer={
        <>
          <PrimaryButton icon="check" onClick={onYes}>
            {t("shopping.trip.yes")}
          </PrimaryButton>
          <button
            type="button"
            onClick={onNo}
            className="pressable min-h-11 w-full text-sm font-semibold text-ink-2"
          >
            {t("shopping.trip.no")}
          </button>
        </>
      }
    >
      <div className="flex items-center gap-3">
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-basket text-brand-ink">
          <Icon name="basket" size={24} />
        </span>
        <div>
          <h2 className="m-0 text-xl font-semibold">{t("shopping.trip.ask")}</h2>
          <p className="mt-1 mb-0 text-sm text-ink-2">{t("shopping.trip.askBody")}</p>
        </div>
      </div>
    </BottomSheet>
  );
}

function Row({
  item,
  householdId,
  mode,
  onBasket,
}: {
  item: ShoppingItem;
  householdId: string;
  mode: "planning" | "trip" | "basket";
  onBasket: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const undoable = useUndoable(householdId);
  const food = useFoodMap(householdId)?.get(item.foodId ?? "");
  const title = food && !food.needsVariant ? name(food.names) : item.name;
  const claimer = mode === "trip" ? item.claimedBy : null;
  const [editing, setEditing] = useState(false);
  const toggleChecked = () => {
    undoable(
      shoppingCheckCommand(item, !item.checked),
      t(item.checked ? "shopping.unchecked" : "shopping.checked", { name: item.name }),
    );
    if (!item.checked) onBasket();
  };
  return (
    <div className="flex flex-wrap items-center border-divider border-t pr-2 first:border-t-0">
      <div className="flex max-w-full flex-[1_0_min-content] items-center min-[390px]:min-w-56">
        <Checkbox
          checked={item.checked}
          onChange={toggleChecked}
          label={item.name}
          className="flex min-h-14 w-10 shrink-0 cursor-pointer items-center justify-center has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-brand has-[:focus-visible]:-outline-offset-2"
        />
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="pressable flex min-h-14 min-w-0 flex-1 items-center gap-2 py-2 text-left"
        >
          <Tile
            short={food?.short ?? shortNames(item.name)}
            icon={food?.icon ?? null}
            tile={food?.tile ?? "grey"}
            size="badge"
            homemade={food?.homemade}
          />
          <span className="min-w-0 flex-1 break-words">
            <span
              className={`block text-sm font-semibold ${item.checked ? "text-ink-2 line-through" : ""}`}
            >
              {title}
            </span>
            {food && item.variant && !food.needsVariant && (
              <span className="block text-xs text-ink-2">{item.variant}</span>
            )}
            {!item.checked && food?.needsVariant && !item.variant && <VariantMissing />}
            {claimer && (
              <span className="mt-0.5 flex items-center gap-1 text-xs text-ink-2">
                <Avatar member={claimer} size={16} />
                <span className="min-w-0">
                  {claimer.isYou
                    ? t("shopping.claim.you")
                    : t("shopping.claim.other", { name: claimer.name })}
                </span>
              </span>
            )}
          </span>
        </button>
      </div>
      <div className="ml-auto flex items-center gap-1 py-1 pl-1">
        {mode === "planning" && (
          <fieldset
            aria-label={t("shopping.quantity", { name: item.name })}
            className="m-0 border-0 p-0"
          >
            <Stepper
              value={item.units}
              max={MAX_UNITS}
              fewer={t("add.fewer")}
              more={t("add.more")}
              onChange={(count) =>
                undoable(
                  shoppingQuantityCommand(item, count),
                  t("shopping.quantityChanged", { name: item.name, count }),
                )
              }
            />
          </fieldset>
        )}
        {mode === "trip" && (
          <>
            <button
              type="button"
              aria-label={t("shopping.editQuantity", { name: item.name, count: item.units })}
              onClick={() => setEditing(true)}
              className="pressable flex h-11 items-center"
            >
              <span className="min-w-8 rounded-full bg-track px-1 py-1 text-xs font-semibold tabular-nums">
                ×{item.units}
              </span>
            </button>
            {!claimer && (
              <button
                type="button"
                aria-label={t("shopping.claim.takeLabel", { name: item.name })}
                onClick={() =>
                  undoable(
                    shoppingClaimCommand(item, true),
                    t("shopping.claim.taken", { name: item.name }),
                  )
                }
                className="pressable inline-flex min-h-9 items-center whitespace-nowrap rounded-full bg-sage px-1.5 text-xs font-semibold text-brand-ink"
              >
                {t("shopping.claim.take")}
              </button>
            )}
            {claimer?.isYou && (
              <button
                type="button"
                aria-label={t("shopping.claim.releaseLabel", { name: item.name })}
                onClick={() =>
                  undoable(
                    shoppingClaimCommand(item, false),
                    t("shopping.claim.released", { name: item.name }),
                  )
                }
                className="pressable inline-flex min-h-11 items-center whitespace-nowrap px-1.5 text-xs font-semibold text-brand-ink"
              >
                {t("shopping.claim.release")}
              </button>
            )}
          </>
        )}
        {mode === "basket" && (
          <>
            {item.units > 1 && <span className="mr-1 text-xs text-ink-2">×{item.units}</span>}
            {item.checkedBy && <Avatar member={item.checkedBy} size={24} />}
          </>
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

const NO_VARIANTS: readonly string[] = [];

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
  const chips = useVariantChips(householdId, food?.id ?? "", food?.variants ?? NO_VARIANTS);
  const [text, setText] = useState(item.variant ?? "");
  const [quantity, setQuantity] = useState<number | null>(null);
  const variant = normalizeVariant(text);
  const variantChanged = Boolean(food) && variant !== item.variant;
  const quantityChanged = quantity !== null && quantity !== item.units;

  const save = () => {
    if (!quantityChanged && !variantChanged) return;
    const commands = [];
    if (quantityChanged) commands.push(shoppingQuantityCommand(item, quantity));
    if (variantChanged) commands.push(shoppingVariantCommand(item, variant));
    const name = food ? lotName(food, variant) : item.name;
    onClose();
    undoable(
      commands,
      quantityChanged
        ? t("shopping.quantityChanged", { name, count: quantity })
        : t("variant.changed", { name }),
    );
  };

  return (
    <BottomSheet
      label={item.name}
      onClose={onClose}
      footer={
        <>
          {(quantityChanged || variantChanged) && (
            <PrimaryButton icon="check" onClick={save}>
              {t(quantityChanged ? "common.save" : "variant.save")}
            </PrimaryButton>
          )}
          <button
            type="button"
            onClick={() => {
              onClose();
              undoable(shoppingRemoveCommand(item), t("shopping.removed", { name: item.name }));
            }}
            className="pressable inline-flex min-h-11 w-full items-center justify-center gap-2 text-sm font-semibold text-danger-ink"
          >
            <Icon name="bin" size={18} />
            {t("shopping.remove")}
          </button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3 overflow-y-auto"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div className="flex items-center gap-3">
          {food && (
            <Tile
              short={food.short}
              icon={food.icon}
              tile={food.tile}
              size="badge"
              homemade={food.homemade}
            />
          )}
          <h2 className="m-0 min-w-0 flex-1 break-words text-xl font-semibold">{item.name}</h2>
        </div>
        {!item.checked && (
          <fieldset className="m-0 flex items-center justify-between gap-2 rounded-2xl border-0 bg-card p-4">
            <legend className="sr-only">{t("shopping.quantity", { name: item.name })}</legend>
            <span className="text-sm font-semibold">{t("shopping.toBuyLabel")}</span>
            <Stepper
              value={quantity ?? item.units}
              max={MAX_UNITS}
              fewer={t("add.fewer")}
              more={t("add.more")}
              onChange={setQuantity}
            />
          </fieldset>
        )}
        {food && (
          <VariantField
            value={text}
            chips={chips}
            missing={Boolean(food.needsVariant && !variant)}
            onChange={setText}
          />
        )}
      </form>
    </BottomSheet>
  );
}
