import { createFileRoute, Link, Outlet } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AfterShopCard } from "../../../../add/AfterShopCard";
import { HomeBubble } from "../../../../household/HomeSwitcher";
import { SettingsLink } from "../../../../ui/HomeLinks";
import { Icon, type IconName } from "../../../../ui/Icon";
import { UpdateBanner } from "../../../../ui/UpdateBanner";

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
      className="group flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-xs font-bold text-ink-2 transition-colors hover:text-brand-ink data-[status=active]:text-brand-ink @max-xs:min-h-[44px] @max-xs:data-[status=active]:bg-brand-soft lg:min-h-11 lg:flex-none lg:flex-row lg:gap-1.5 lg:px-2.5 lg:text-[14px] lg:hover:bg-chip lg:data-[status=active]:bg-brand-soft xl:gap-2 xl:px-3 xl:text-[15px]"
    >
      <span className="flex h-8 w-13 items-center justify-center rounded-full transition-colors group-data-[status=active]:bg-brand-soft @max-xs:hidden lg:size-auto">
        <Icon name={tab.icon} className="size-6 lg:size-[21px]" />
      </span>
      <span className="text-center [overflow-wrap:anywhere] lg:whitespace-nowrap">
        {t(tab.label)}
      </span>
    </Link>
  );
}

function useScrollingHeader() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const header = ref.current;
    if (!header) return;

    let hidden = false;
    let anchor = window.scrollY;
    const onScroll = () => {
      // Ignore overscroll bounce and small reversals, but count slow swipes.
      const bottom = document.documentElement.scrollHeight - window.innerHeight;
      const y = Math.max(0, Math.min(window.scrollY, bottom));
      anchor = hidden ? Math.max(anchor, y) : Math.min(anchor, y);
      if (y > 0 && Math.abs(y - anchor) < 12) return;

      const hide = y > anchor && y >= header.offsetHeight;
      if (hide === hidden) return;
      hidden = hide;
      anchor = y;
      header.toggleAttribute("data-collapsed", hide);
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return ref;
}

function TabsLayout() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const header = useScrollingHeader();
  return (
    <>
      <UpdateBanner />
      <header
        ref={header}
        className="@container sticky top-0 z-40 max-lg:pointer-events-none lg:border-line lg:border-b lg:bg-card lg:pt-[env(safe-area-inset-top)]"
      >
        <div className="mx-auto max-w-6xl lg:flex lg:min-h-20 lg:items-center lg:justify-between lg:gap-3 lg:px-8">
          <nav
            aria-label={t("tabs.label")}
            className="pointer-events-auto fixed inset-x-0 bottom-0 z-40 flex items-center border-line border-t bg-card px-1 pt-1.5 pb-[max(8px,env(safe-area-inset-bottom))] @max-xs:grid @max-xs:grid-flow-col @max-xs:grid-cols-[1fr_auto_1fr] @max-xs:grid-rows-2 lg:static lg:gap-1 lg:border-0 lg:p-0 lg:[reading-flow:flex-visual]"
          >
            {LEFT.map((tab) => (
              <TabLink key={tab.to} tab={tab} householdId={householdId} />
            ))}
            <Link
              to="/h/$householdId/add"
              params={{ householdId }}
              aria-label={t("tabs.add")}
              className="pressable mx-1 flex size-13 shrink-0 items-center justify-center gap-2 rounded-2xl bg-brand font-extrabold text-white @max-xs:row-span-2 @max-xs:size-[52px] lg:order-last lg:ml-2 lg:h-11 lg:w-auto lg:rounded-xl lg:px-3 xl:ml-4 xl:px-4"
            >
              <Icon name="plus" className="size-7 @max-xs:size-[28px] lg:size-5" />
              <span className="hidden whitespace-nowrap text-[15px] lg:inline">
                {t("tabs.unpack")}
              </span>
            </Link>
            {RIGHT.map((tab) => (
              <TabLink key={tab.to} tab={tab} householdId={householdId} />
            ))}
          </nav>
          <div className="household-bar">
            <span className="flex shrink-0 items-center gap-2 text-brand-ink @max-xs:hidden lg:order-first">
              <img src="/logo.svg" width={28} height={28} alt="" className="shrink-0" />
              <span className="app-display whitespace-nowrap text-[24px]">Speis</span>
            </span>
            <div className="flex min-w-0 items-center gap-1.5 @max-xs:w-full @max-xs:justify-evenly">
              <Link
                to="/h/$householdId/intelligence"
                params={{ householdId }}
                aria-label={t("intelligence.title")}
                className="pressable inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl bg-brand-soft px-3 text-[13px] font-extrabold text-brand-ink no-underline ring-brand-ink/25 hover:ring-2 data-[status=active]:ring-2"
              >
                <Icon name="sparkle" size={18} className="shrink-0" />
                <span className="hidden whitespace-nowrap sm:inline lg:hidden xl:inline">
                  {t("intelligence.shortTitle")}
                </span>
              </Link>
              <HomeBubble householdId={householdId} />
              <SettingsLink householdId={householdId} />
            </div>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-4 lg:pb-12">
        <AfterShopCard householdId={householdId} />
        <Outlet />
      </main>
    </>
  );
}
