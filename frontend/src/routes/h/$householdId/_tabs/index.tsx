import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { EbonImports } from "../../../../add/EbonImports";
import { WaitingReceipts } from "../../../../add/WaitingReceipts";
import {
  useFigures,
  useHousehold,
  useShopping,
  useStock,
  useTrips,
} from "../../../../data/queries";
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
import { FridgeCheckNotice, useCheckCount } from "../../../../ui/FridgeCheckLink";
import { TabPage } from "../../../../ui/Page";
import { SkeletonList, useToday } from "../../../../ui/parts";

export const Route = createFileRoute("/h/$householdId/_tabs/")({
  component: Home,
});

/**
 * The household's page. Under its name come three answers: what wants eating, what is at home
 * and how the month is going. The statistics follow, and from a tablet up they stand beside the
 * food as a dashboard.
 *
 * What came in or went stale leads the page, above the food: receipts first, then a fridge check
 * that is due. Both change what the answers under them say.
 */
function Home() {
  const { householdId } = Route.useParams();
  const navigate = useNavigate();
  const today = useToday();
  const household = useHousehold(householdId).data;
  const { figures, waiting } = useFigures(householdId);
  const items = useStock(householdId).data;
  const { trips } = useTrips(householdId);
  const shopping = useShopping(householdId).data;
  const checkDue = useCheckCount(householdId);
  // With nothing at home, only the figures tell a new household from one that ate everything.
  if (!items || !household || (!items.length && waiting))
    return (
      <TabPage key={householdId} width="wide">
        <SkeletonList count={5} />
      </TabPage>
    );

  const view = overview(items, household, figures, shopping ?? [], trips, today);
  const basket = waitingInBasket(shopping ?? [], trips);
  const firstRun = !items.length && !figures?.totalAdded && !view.month;
  const notices = (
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
      {checkDue > 0 && <FridgeCheckNotice householdId={householdId} count={checkDue} />}
      <FirstReceiptRecap householdId={householdId} />
      {basket > 0 && <BasketCard householdId={householdId} count={basket} />}
    </>
  );
  const offers = <Offers household={household} figures={figures} stock={items} />;
  return (
    <TabPage key={householdId} width="wide">
      <Masthead household={household} figures={figures} named={!firstRun} />
      {firstRun ? (
        <div className="flex min-w-0 flex-col gap-4">
          {notices}
          <FirstRun householdId={householdId} />
          {offers}
        </div>
      ) : (
        <div className="grid items-start gap-x-6 gap-y-4 md:grid-cols-2 md:grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-x-8">
          <div className="flex min-w-0 flex-col gap-4">
            {notices}
            <EatSoon
              householdId={householdId}
              schedule={view.eatSoon}
              stocked={items.length > 0}
              basket={basket > 0}
              checkDue={checkDue}
            />
          </div>
          <div className="@container flex min-w-0 flex-col gap-5 md:col-start-2 md:row-span-2 md:row-start-1">
            <div className="grid grid-cols-2 gap-3 @min-[30rem]:grid-cols-3">
              {view.stock && <StockTile householdId={householdId} stock={view.stock} />}
              <MonthTile
                householdId={householdId}
                month={view.month}
                waiting={waiting}
                wide={!view.stock}
              />
              <ShoppingTile householdId={householdId} shopping={view.shopping} />
            </div>
            <Statistics householdId={householdId} view={view} />
          </div>
          <div className="min-w-0 empty:hidden md:col-start-1">{offers}</div>
        </div>
      )}
      <ExpiredPrompt householdId={householdId} items={items} />
    </TabPage>
  );
}
