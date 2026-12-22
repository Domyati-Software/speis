import {
  createFileRoute,
  redirect,
  useCanGoBack,
  useLocation,
  useRouter,
} from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { useHousehold } from "../../../../data/queries";
import { isPageSection, PAGES } from "../../../../household/sections";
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
  const { title, Page } = PAGES[section];

  return (
    <div className="tab-page mx-auto max-w-2xl">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          aria-label={t(canGoBack && fromUnpack ? "common.back" : "household.hub.back")}
          onClick={() =>
            canGoBack
              ? router.history.back()
              : void router.navigate({ to: "/h/$householdId/settings", params: { householdId } })
          }
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="back" size={22} />
        </button>
        <h1 className="m-0 min-w-0 flex-1 text-2xl font-extrabold leading-tight [overflow-wrap:anywhere]">
          {t(title)}
        </h1>
      </div>
      {household ? <Page household={household} /> : <SkeletonList />}
    </div>
  );
}
