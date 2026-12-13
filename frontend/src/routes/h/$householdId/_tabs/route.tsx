import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { SettingsLink } from "../../../../ui/HomeLinks";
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

function TabLink({ tab, householdId }: { tab: Tab; householdId: string }) {
  const { t } = useTranslation();
  return (
    <Link
      to={tab.to}
      params={{ householdId }}
      activeOptions={{ exact: tab.exact ?? false }}
      className="group flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-xs font-bold text-ink-2 transition-colors hover:text-brand-ink data-[status=active]:text-brand-ink lg:min-h-11 lg:flex-none lg:flex-row lg:gap-2 lg:px-3 lg:text-[15px] lg:hover:bg-chip lg:data-[status=active]:bg-brand-soft"
    >
      <span className="flex h-8 w-13 items-center justify-center rounded-full transition-colors group-data-[status=active]:bg-brand-soft lg:size-auto">
        <Icon name={tab.icon} className="size-6 lg:size-[21px]" />
      </span>
      <span className="text-center [overflow-wrap:anywhere]">{t(tab.label)}</span>
    </Link>
  );
}

function TabsLayout() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  return (
    <>
      <header className="border-line border-b bg-card pt-[env(safe-area-inset-top)] lg:sticky lg:top-0 lg:z-40">
        <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-3 px-5 sm:px-8 lg:min-h-20">
          <span className="flex items-center gap-2 text-brand-ink">
            <img src="/logo.svg" width={34} height={34} alt="" />
            <span className="app-display text-[28px]">Speis</span>
          </span>
          <nav
            aria-label={t("tabs.label")}
            className="fixed inset-x-0 bottom-0 z-40 flex items-center border-line border-t bg-card px-1 pt-1.5 pb-[max(8px,env(safe-area-inset-bottom))] lg:static lg:gap-1 lg:border-0 lg:p-0 lg:[reading-flow:flex-visual]"
          >
            {LEFT.map((tab) => (
              <TabLink key={tab.to} tab={tab} householdId={householdId} />
            ))}
            <Link
              to="/h/$householdId/add"
              params={{ householdId }}
              aria-label={t("tabs.add")}
              className="pressable mx-1 flex size-13 shrink-0 items-center justify-center gap-2 rounded-2xl bg-brand font-extrabold text-white lg:order-last lg:ml-4 lg:h-11 lg:w-auto lg:rounded-xl lg:px-4"
            >
              <Icon name="plus" className="size-7 lg:size-5" />
              <span className="hidden text-[15px] lg:inline">{t("tabs.unpack")}</span>
            </Link>
            {RIGHT.map((tab) => (
              <TabLink key={tab.to} tab={tab} householdId={householdId} />
            ))}
          </nav>
          <SettingsLink householdId={householdId} />
        </div>
      </header>
      <main className="mx-auto max-w-6xl pb-[calc(96px+env(safe-area-inset-bottom))] sm:px-4 lg:pb-12">
        <Outlet />
      </main>
    </>
  );
}
