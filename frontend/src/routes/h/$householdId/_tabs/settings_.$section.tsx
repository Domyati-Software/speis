import { createFileRoute, redirect, useCanGoBack, useLocation } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useHousehold } from "../../../../data/queries";
import { isPageSection, PAGES } from "../../../../household/sections";
import { Back, TabPage } from "../../../../ui/Page";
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
  const canGoBack = useCanGoBack();
  const fromUnpack = useLocation({ select: (location) => location.state.fromUnpack });
  const household = useHousehold(householdId).data;
  const { title, Page } = PAGES[section];

  return (
    <TabPage width="narrow">
      <div className="flex items-center gap-3">
        <Back
          householdId={householdId}
          to="/h/$householdId/settings"
          label={t(canGoBack && fromUnpack ? "common.back" : "household.hub.back")}
        />
        <h1 className="detail-title flex-1">{t(title)}</h1>
      </div>
      {household ? <Page household={household} /> : <SkeletonList />}
    </TabPage>
  );
}
