import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useShopping } from "../../../../data/queries";
import { Icon, type IconName } from "../../../../ui/Icon";

export const Route = createFileRoute("/h/$householdId/_tabs")({
  component: TabsLayout,
});

type Tab = {
  to:
    | "/h/$householdId"
    | "/h/$householdId/inventory"
    | "/h/$householdId/recipes"
    | "/h/$householdId/shopping";
  icon: IconName;
  label: "tabs.eatSoon" | "tabs.inventory" | "tabs.shopping" | "recipes.tab";
  exact?: boolean;
};

const LEFT: Tab[] = [
  { to: "/h/$householdId", icon: "leaf", label: "tabs.eatSoon", exact: true },
  { to: "/h/$householdId/inventory", icon: "box", label: "tabs.inventory" },
];
const RIGHT: Tab[] = [
  { to: "/h/$householdId/recipes", icon: "book", label: "recipes.tab" },
  { to: "/h/$householdId/shopping", icon: "basket", label: "tabs.shopping" },
];

function TabLink({ tab, householdId, count }: { tab: Tab; householdId: string; count?: number }) {
  const { t } = useTranslation();
  return (
    <Link
      to={tab.to}
      params={{ householdId }}
      activeOptions={{ exact: tab.exact ?? false }}
      className="group flex min-h-[52px] min-w-0 flex-1 flex-col items-center gap-[3px] rounded-xl text-[11px] font-bold text-ink-2 no-underline data-[status=active]:text-brand-ink"
    >
      <span className="relative flex h-[30px] w-[52px] items-center justify-center rounded-xl transition-colors duration-150 group-data-[status=active]:bg-brand-soft">
        <Icon name={tab.icon} size={24} />
        {!!count && (
          <span
            aria-hidden="true"
            className="absolute -top-1 right-0 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand px-1 text-[10px] font-semibold text-white"
          >
            {count}
          </span>
        )}
      </span>
      {t(tab.label)}
    </Link>
  );
}

function TabsLayout() {
  return (
    <div className="mx-auto min-h-dvh max-w-md bg-canvas pb-[calc(88px+env(safe-area-inset-bottom))]">
      <Outlet />
      <BottomNavBar />
    </div>
  );
}

function BottomNavBar() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const count = useShopping(householdId).data?.filter((item) => !item.checked).length;
  return (
    <nav
      data-bottom-nav
      aria-label={t("tabs.label")}
      className="fixed inset-x-0 bottom-0 z-40 mx-auto flex h-[calc(72px+env(safe-area-inset-bottom))] max-w-md items-start justify-around border-line border-t bg-card px-1.5 pt-2 pb-[env(safe-area-inset-bottom)]"
    >
      {LEFT.map((tab) => (
        <TabLink key={tab.to} tab={tab} householdId={householdId} />
      ))}
      <Link
        to="/h/$householdId/add"
        params={{ householdId }}
        aria-label={t("tabs.add")}
        className="pressable -mt-5 flex size-[60px] shrink-0 items-center justify-center rounded-full bg-brand text-white shadow-[0_6px_16px_rgba(31,77,54,.3)]"
      >
        <Icon name="scan" size={28} />
      </Link>
      {RIGHT.map((tab) => (
        <TabLink
          key={tab.to}
          tab={tab}
          householdId={householdId}
          count={tab.icon === "basket" ? count : undefined}
        />
      ))}
    </nav>
  );
}
