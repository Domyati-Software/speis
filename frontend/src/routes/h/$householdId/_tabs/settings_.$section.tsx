import {
  createFileRoute,
  redirect,
  useCanGoBack,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useHousehold } from "../../../../data/queries";
import { isPageSection, PAGES, SectionIcon } from "../../../../household/sections";
import { Icon } from "../../../../ui/Icon";
import { SkeletonList } from "../../../../ui/parts";

declare module "@tanstack/react-router" {
  interface HistoryState {
    fromUnpack?: boolean;
  }
}

export const Route = createFileRoute("/h/$householdId/_tabs/settings_/$section")({
  params: {
    parse: (raw) => {
      if (isPageSection(raw.section)) return { section: raw.section };
      // The router hands parse the parent's params as well, though its type names only ours.
      if ("householdId" in raw && typeof raw.householdId === "string") {
        throw redirect({
          to: raw.section === "mcp" ? "/h/$householdId/assistant" : "/h/$householdId/settings",
          params: { householdId: raw.householdId },
          replace: true,
        });
      }
      throw redirect({ to: "/", replace: true });
    },
    stringify: ({ section }) => ({ section }),
  },
  component: SettingsSection,
});

/** One section of the household screen on a page of its own. */
function SettingsSection() {
  const { t } = useTranslation();
  const { householdId, section } = Route.useParams();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const fromUnpack = useLocation({ select: (location) => location.state.fromUnpack });
  const household = useHousehold(householdId).data;
  const { title, icon, Page } = PAGES[section];

  return (
    <div className="tab-page mx-auto max-w-2xl">
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-label={t(canGoBack && fromUnpack ? "common.back" : "household.hub.back")}
          onClick={() =>
            canGoBack
              ? router.history.back()
              : void router.navigate({ to: "/h/$householdId/settings", params: { householdId } })
          }
          className="pressable nav-button"
        >
          <Icon name="back" size={20} />
        </button>
        <h1 className="detail-title flex-1">{t(title)}</h1>
        <SectionIcon name={icon} />
      </div>
      {household ? <Page household={household} /> : <SkeletonList />}
    </div>
  );
}
