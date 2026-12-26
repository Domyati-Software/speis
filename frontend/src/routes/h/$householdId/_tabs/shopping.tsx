import { createFileRoute, Link } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { VariantField, VariantMissing } from "../../../../add/DraftForm";
import { useVariantChips } from "../../../../add/variants";
import { normalizeVariant } from "../../../../data/apply";
import {
  shoppingQuantityCommand,
  shoppingRemoveCommand,
  shoppingVariantCommand,
} from "../../../../data/commands";
import {
  useCommands,
  useHousehold,
  useMe,
  usePending,
  useShopping,
  useTrips,
} from "../../../../data/queries";
import {
  asksAboutTrip,
  declineTrip,
  openTripQuestions,
  tripDeclinedAt,
} from "../../../../data/trip";
import { useServerChange } from "../../../../household/parts";
import { AisleOrder } from "../../../../ui/AisleOrder";
import { AssistantPromo } from "../../../../ui/AssistantPromo";
import { FridgeCheckLink } from "../../../../ui/FridgeCheckLink";
import { Icon } from "../../../../ui/Icon";
import {
  AnchoredShopping,
  LiveNotice,
  useLiveChanges,
  useStableList,
} from "../../../../ui/LiveShopping";
import { nameIn } from "../../../../ui/messageName";
import type { FoodChoice, ShoppingItem, ShoppingTrip } from "../../../../ui/model";
import {
  Avatar,
  Checkbox,
  EmptyState,
  PageTitle,
  PrimaryButton,
  SectionTitle,
  SkeletonList,
  SwitchMark,
  Tile,
  useLotName,
} from "../../../../ui/parts";
import { Sheet } from "../../../../ui/Sheet";
import { ShoppingAdd } from "../../../../ui/ShoppingAdd";
import { ClaimButton, ClaimedBy, useShoppingEntry } from "../../../../ui/ShoppingEntry";
import { ShoppingMode } from "../../../../ui/ShoppingMode";
import { TripBar, TripQuestion } from "../../../../ui/ShoppingTrip";
import { Stepper } from "../../../../ui/Stepper";
import { useOpensItself, useUndoable } from "../../../../ui/toast";
import { useAisles } from "../../../../ui/useAisles";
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

/** Picks the screen: the large list while your own trip runs, the one to plan with otherwise. */
function ShoppingList({ householdId, preference }: { householdId: string; preference: string }) {
  const local = usePending(householdId).length > 0;
  const stable = useStableList(useShopping(householdId).data, local);
  const { notice, highlight } = useLiveChanges(stable, local);
  const loading = !stable;
  const items = stable ?? [];
  const layout = useAisles(householdId, preference);
  const { trips, mine, start, end } = useTrips(householdId, { live: true });
  const together = (useHousehold(householdId).data?.members.length ?? 0) > 1;
  const change = useServerChange();
  const [busy, setBusy] = useState(false);
  const [leftTrip, setLeftTrip] = useState<string | null>(null);
  const startTrip = async () => {
    setBusy(true);
    await change((t) => t("ended.change.tripStart"), start);
    setBusy(false);
  };
  const endTrip = async () => {
    setBusy(true);
    await change((t) => t("ended.change.tripEnd"), end);
    setBusy(false);
  };

  const live = together && trips.length > 0 && <LiveNotice notice={notice} items={items} />;
  if (mine && mine.startedAt !== leftTrip) {
    return (
      <AnchoredShopping key="mode" local={local}>
        <ShoppingMode
          householdId={householdId}
          items={items}
          loading={loading}
          split={layout.split}
          trips={trips}
          live={live}
          busy={busy}
          onDone={() => {
            // Without a connection the trip runs on, but the list must not be a trap.
            void endTrip().then(() => {
              setLeftTrip(mine.startedAt);
              window.scrollTo({ top: 0, behavior: "instant" });
            });
          }}
          onUnpack={() => void endTrip()}
        />
      </AnchoredShopping>
    );
  }
  return (
    <AnchoredShopping key="plan" local={local}>
      <ShoppingPlan
        householdId={householdId}
        items={items}
        loading={loading}
        layout={layout}
        highlight={highlight}
        trips={trips}
        together={together}
        live={live}
        busy={busy}
        onStart={() => void startTrip()}
        onEnd={() => void endTrip()}
      />
    </AnchoredShopping>
  );
}

/** The list at home: adding, amounts, the order of the aisles and starting a trip. */
function ShoppingPlan({
  householdId,
  items,
  loading,
  layout,
  highlight,
  trips,
  together,
  live,
  busy,
  onStart,
  onEnd,
}: {
  householdId: string;
  items: ShoppingItem[];
  loading: boolean;
  layout: ReturnType<typeof useAisles>;
  /** The entries the others just changed. */
  highlight: string[];
  trips: ShoppingTrip[];
  together: boolean;
  live: ReactNode;
  busy: boolean;
  onStart: () => void;
  onEnd: () => void;
}) {
  const { t } = useTranslation();
  const online = useOnline();
  const [asking, setAsking] = useState(() => openTripQuestions.has(householdId));
  const asks = useOpensItself(asking);
  const open = items.filter((item) => !item.checked);
  const basket = items.filter((item) => item.checked);
  const { grouped, names } = layout;
  const sections = layout.split(open);
  const active = grouped ? sections.map(({ key }) => key).filter(Boolean) : [];
  const onBasket = () => {
    const declinedAt = tripDeclinedAt(householdId);
    const hasTrip = trips.some((trip) => trip.member.isYou);
    if (together && asksAboutTrip({ hasTrip, online, declinedAt, now: Date.now() })) {
      openTripQuestions.add(householdId);
      setAsking(true);
    }
  };
  const answerTrip = () => {
    openTripQuestions.delete(householdId);
    setAsking(false);
  };
  const startTrip = () => {
    answerTrip();
    onStart();
  };
  const row = (item: ShoppingItem) => (
    <Row
      key={item.id}
      item={item}
      householdId={householdId}
      highlight={highlight.includes(item.id)}
      claims={trips.length > 0}
      onBasket={onBasket}
    />
  );

  return (
    <>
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
      {(together || open.length > 0) && (
        <TripBar
          trips={trips}
          online={online}
          alone={!together}
          busy={busy}
          onStart={startTrip}
          onEnd={onEnd}
        />
      )}
      <ShoppingAdd householdId={householdId} />

      {open.length > 0 && (
        <div className="-my-2 flex flex-wrap items-center justify-between gap-x-2">
          <button
            type="button"
            role="switch"
            aria-checked={grouped}
            className="pressable flex min-h-11 items-center gap-2 rounded-xl text-sm font-bold text-ink"
            onClick={layout.toggleGrouped}
          >
            <SwitchMark on={grouped} size="sm" />
            {t("shopping.group")}
          </button>
          {active.length > 1 && <AisleOrder names={names} order={active} save={layout.reorder} />}
        </div>
      )}
      {live && (
        <div
          data-live
          data-motion="still"
          className="sticky top-[calc(4rem+env(safe-area-inset-top))] z-10 h-11 bg-canvas lg:top-[calc(5rem+env(safe-area-inset-top))]"
        >
          {live}
        </div>
      )}
      {loading ? (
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
          {grouped && sections.length > 0 && (
            <div className="overflow-hidden surface-group">
              {sections.map(({ key, title, rows }) => (
                <section key={key} data-motion className="border-line border-t first:border-t-0">
                  <h2 className="m-0 px-3.5 pt-2.5 text-note font-extrabold text-ink-2">{title}</h2>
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
          data-toasts-above=""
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
      {asks && (
        <TripQuestion
          onYes={startTrip}
          onNo={() => {
            declineTrip(householdId);
            answerTrip();
          }}
        />
      )}
    </>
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
  const { food, label, toggle } = useShoppingEntry(householdId, item, onBasket);
  const claimer = claims && !item.checked ? item.claimedBy : null;
  const needsVariant = !item.checked && food?.needsVariant && !item.variant;
  const [editing, setEditing] = useState(false);
  const setUnits = (units: number) => send(shoppingQuantityCommand(item, units));
  return (
    <div
      data-shopping={item.id}
      data-motion
      className={`border-divider border-t first-of-type:border-t-0 ${highlight ? "bg-brand-soft" : "motion-safe:transition-colors motion-safe:duration-150 motion-safe:ease-out"}`}
    >
      <div className="grid min-h-16 scroll-mb-44 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-1 px-1 py-1 sm:px-2">
        <Checkbox
          checked={item.checked}
          onChange={toggle}
          label={label}
          className="flex min-h-14 shrink-0 cursor-pointer w-11 items-center justify-center has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-focus has-[:focus-visible]:-outline-offset-2"
        />
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="pressable flex min-h-14 min-w-0 items-center gap-2 py-2 text-left focus-visible:-outline-offset-2 max-[20rem]:col-span-2"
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
          <div className="max-[20rem]:col-span-full max-[20rem]:justify-self-end">
            <Stepper
              size="compact"
              label={t("shopping.quantity", { name: item.name })}
              value={item.units}
              max={999}
              onChange={setUnits}
              fewer={t("add.fewer")}
              more={t("add.more")}
            />
          </div>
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
      t("variant.changed", { name: nameIn(lotName(food, variant)) }),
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
            undoable(
              shoppingRemoveCommand(item),
              t("shopping.removed", { name: nameIn(item.name) }),
            );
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
