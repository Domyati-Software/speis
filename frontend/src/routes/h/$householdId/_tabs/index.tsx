import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { EbonImports } from "../../../../add/EbonImports";
import { WaitingReceipts } from "../../../../add/WaitingReceipts";
import { useHousehold, useShopping, useStock, useTrips } from "../../../../data/queries";
import { EatSoon } from "../../../../home/EatSoon";
import { Masthead } from "../../../../home/Masthead";
import { Offers } from "../../../../home/Offers";
import { overview } from "../../../../home/overview";
import { Statistics } from "../../../../home/Statistics";
import { MonthTile, ShoppingTile, StockTile } from "../../../../home/Tiles";
import { BasketCard, waitingInBasket } from "../../../../ui/BasketCard";
import { ExpiredPrompt } from "../../../../ui/ExpiredPrompt";
import { FirstReceiptRecap } from "../../../../ui/FirstReceiptRecap";
import { FirstRun } from "../../../../ui/FirstRun";
import { TabPage } from "../../../../ui/Page";
import { SkeletonList, useToday } from "../../../../ui/parts";
import { useMedia } from "../../../../ui/useMedia";

export const Route = createFileRoute("/h/$householdId/_tabs/")({
  component: Home,
});

/** From Tailwind's `md` up Home has two columns. */
const TWO_COLUMNS = "(min-width: 48rem)";

/**
 * The household's page. Under its name come three answers: what wants eating, what is at home
 * and how the month is going. The statistics follow, and from a tablet up they stand beside the
 * food as a dashboard.
 *
 * Receipts that wait are a list, so on a phone they come after the three answers and leave the
 * first screen to them. With two columns they stay under the food, where there is room.
 */
function Home() {
  const { householdId } = Route.useParams();
  const navigate = useNavigate();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const items = useStock(householdId).data;
  const { trips } = useTrips(householdId);
  const shopping = useShopping(householdId).data;
  const columns = useMedia(TWO_COLUMNS);
  if (!items || !household)
    return (
      <TabPage key={householdId} width="wide">
        <SkeletonList count={5} />
      </TabPage>
    );

  const view = overview(items, household, shopping ?? [], trips, today);
  const basket = waitingInBasket(shopping ?? [], trips);
  const firstRun = !items.length && !household.totalAdded && !view.month;
  const arrivals = (
    <>
      <FirstReceiptRecap householdId={householdId} />
      {basket > 0 && <BasketCard householdId={householdId} count={basket} />}
    </>
  );
  const receipts = (
    <>
      <WaitingReceipts
        householdId={householdId}
        onReview={(receipt) =>
          void navigate({
            to: "/h/$householdId/add",
            params: { householdId },
            search: { receipt: receipt.id },
          })
        }
      />
      <EbonImports householdId={householdId} />
    </>
  );
  const offers = <Offers household={household} stock={items} />;
  return (
    <TabPage key={householdId} width="wide">
      <Masthead household={household} named={!firstRun} />
      {firstRun ? (
        <div className="flex min-w-0 flex-col gap-4">
          {arrivals}
          <FirstRun householdId={householdId} />
          {receipts}
          {offers}
        </div>
      ) : (
        <div className="grid items-start gap-x-6 gap-y-4 md:grid-cols-2 md:grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-x-8">
          <div className="flex min-w-0 flex-col gap-4">
            {arrivals}
            <EatSoon
              householdId={householdId}
              schedule={view.eatSoon}
              stocked={items.length > 0}
              basket={basket > 0}
            />
            {columns && receipts}
          </div>
          <div className="@container flex min-w-0 flex-col gap-5 md:col-start-2 md:row-span-2 md:row-start-1">
            <div className="grid grid-cols-2 gap-3 @min-[30rem]:grid-cols-3">
              {view.stock && <StockTile householdId={householdId} stock={view.stock} />}
              <MonthTile householdId={householdId} month={view.month} wide={!view.stock} />
              <ShoppingTile householdId={householdId} shopping={view.shopping} />
            </div>
            {!columns && receipts}
            <Statistics householdId={householdId} view={view} />
          </div>
          <div className="min-w-0 empty:hidden md:col-start-1">{offers}</div>
        </div>
      )}
      <ExpiredPrompt householdId={householdId} items={items} />
    </TabPage>
  );
}
