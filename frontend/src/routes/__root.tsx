import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
  useHydrated,
  useMatches,
  useRouterState,
} from "@tanstack/react-router";
import { useMemo } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { useSignedInAnalytics } from "../analytics/posthog";
import { type Speis, SpeisContext } from "../data/queries";
import { browserLanguage, createI18n } from "../i18n";
import styles from "../index.css?url";
import { ThemeContext, useAppTheme } from "../ui/theme";
import { ToastProvider } from "../ui/toast";
import { UpdateBanner } from "../ui/UpdateBanner";
import { publicLanguage } from "../welcome/publicPaths";

export const Route = createRootRouteWithContext<{ queryClient: QueryClient; speis: Speis }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content:
          "width=device-width, initial-scale=1.0, maximum-scale=1, user-scalable=no, viewport-fit=cover",
      },
      { title: "Speis" },
    ],
    links: [
      { rel: "stylesheet", href: styles },
      { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
      { rel: "icon", href: "/logo.svg", type: "image/svg+xml" },
      { rel: "apple-touch-icon", href: "/apple-touch-icon-180x180.png" },
      { rel: "manifest", href: "/manifest.webmanifest" },
    ],
  }),
  component: Root,
});

function Root() {
  const { queryClient, speis } = Route.useRouteContext();
  const { isPublic, lang } = useRouterState({
    select: (state) => {
      const fromPath = publicLanguage(state.location.pathname);
      if (fromPath) return { isPublic: true, lang: fromPath };
      if (import.meta.env.DEV) {
        const param = new URLSearchParams(state.location.searchStr).get("lang");
        if (param === "de" || param === "en") {
          return { isPublic: false, lang: param as "de" | "en" };
        }
      }
      return { isPublic: false, lang: undefined };
    },
  });
  const i18n = useMemo(
    () => createI18n(lang ?? (import.meta.env.SSR ? "de" : browserLanguage(navigator.languages))),
    [lang],
  );
  return (
    <QueryClientProvider client={queryClient}>
      <SpeisContext.Provider value={speis}>
        <I18nextProvider i18n={i18n}>
          <Document isPublic={isPublic} />
        </I18nextProvider>
      </SpeisContext.Provider>
    </QueryClientProvider>
  );
}

function Document({ isPublic }: { isPublic: boolean }) {
  useSignedInAnalytics({ isPublic });
  const { i18n } = useTranslation();
  const hydrated = useHydrated();
  const theme = useAppTheme();
  const inGuide = useMatches({
    select: (matches) =>
      matches.some(({ routeId }) => routeId === "/welcome" || routeId === "/h/$householdId/guide"),
  });
  return (
    <html
      data-app-theme={isPublic ? undefined : theme.dark ? "dark" : "light"}
      lang={isPublic || hydrated ? i18n.language : "de"}
    >
      <head>
        <HeadContent />
        {!isPublic && (
          <>
            <meta name="theme-color" content={theme.dark ? "#151a17" : "#f5f2ea"} />
            <meta name="robots" content="noindex" />
          </>
        )}
      </head>
      <body>
        <ThemeContext value={theme}>
          <ToastProvider>
            {!inGuide && <UpdateBanner />}
            <Outlet />
          </ToastProvider>
        </ThemeContext>
        <Scripts />
      </body>
    </html>
  );
}
