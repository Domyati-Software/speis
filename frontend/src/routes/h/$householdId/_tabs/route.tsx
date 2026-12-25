import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AfterShopCard } from "../../../../add/AfterShopCard";
import { AppHeader } from "../../../../ui/AppHeader";
import { UpdateBanner } from "../../../../ui/UpdateBanner";

export const Route = createFileRoute("/h/$householdId/_tabs")({
  component: TabsLayout,
});

function TabsLayout() {
  const { householdId } = Route.useParams();
  return (
    <>
      <UpdateBanner />
      <AppHeader householdId={householdId} />
      <main className="frame-wide pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-4 lg:pb-12">
        <AfterShopCard householdId={householdId} place="tab" />
        <Outlet />
      </main>
    </>
  );
}
