import { skipToken, useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { meQuery, useData, useMe } from "../data/queries";
import { Icon } from "../ui/Icon";

type AuthorizeSearch = {
  client_id?: string;
  redirect_uri?: string;
  response_type?: string;
  code_challenge?: string;
  code_challenge_method?: string;
  state?: string;
  scope?: string;
};

type AuthorizeParams = {
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  scope: string;
};

function strParam(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function parseAuthorizeParams(search: AuthorizeSearch): AuthorizeParams | null {
  if (
    search.response_type !== "code" ||
    search.code_challenge_method !== "S256" ||
    !search.client_id ||
    !search.redirect_uri ||
    !search.code_challenge
  ) {
    return null;
  }
  return {
    clientId: search.client_id,
    redirectUri: search.redirect_uri,
    codeChallenge: search.code_challenge,
    state: search.state ?? null,
    scope: search.scope ?? "mcp",
  };
}

function redirectOrigin(uri: string): string {
  try {
    return new URL(uri).origin;
  } catch {
    return uri;
  }
}

export const Route = createFileRoute("/oauth/authorize")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): AuthorizeSearch => ({
    client_id: strParam(search.client_id),
    redirect_uri: strParam(search.redirect_uri),
    response_type: strParam(search.response_type),
    code_challenge: strParam(search.code_challenge),
    code_challenge_method: strParam(search.code_challenge_method),
    state: strParam(search.state),
    scope: strParam(search.scope),
  }),
  beforeLoad: async ({ context, location }) => {
    const me = await context.queryClient.ensureQueryData(meQuery(context.speis.data));
    if (!me) {
      throw redirect({
        to: "/login",
        search: { redirect: `${location.pathname}${location.searchStr}` },
      });
    }
  },
  component: OAuthAuthorize,
});

function OAuthAuthorize() {
  const { t, i18n } = useTranslation();
  const search = Route.useSearch();
  const data = useData();
  const me = useMe().data;
  const language = me?.language;
  useEffect(() => {
    if (language) void i18n.changeLanguage(language);
  }, [language, i18n]);

  const [selected, setSelected] = useState<string | null>(null);
  const householdId = selected ?? me?.mainHouseholdId ?? me?.households[0]?.id ?? "";

  const params = parseAuthorizeParams(search);

  const preview = useQuery({
    queryKey: ["oauth-client", params?.clientId, params?.redirectUri],
    queryFn: params
      ? () => data.previewOAuthClient(params.clientId, params.redirectUri)
      : skipToken,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });

  const approve = useMutation({
    mutationFn: () => {
      if (!params) throw new Error("Missing OAuth authorization parameters");
      return data.approveOAuth({
        client_id: params.clientId,
        redirect_uri: params.redirectUri,
        household_id: householdId,
        code_challenge: params.codeChallenge,
        code_challenge_method: "S256",
        state: params.state,
        scope: params.scope,
      });
    },
    onSuccess: ({ redirect_to }) => {
      window.location.assign(redirect_to);
    },
  });

  const deny = () => {
    if (!preview.data) return;
    try {
      const url = new URL(preview.data.redirect_uri);
      url.searchParams.set("error", "access_denied");
      if (params?.state) url.searchParams.set("state", params.state);
      window.location.assign(url.toString());
    } catch {
      // Malformed redirect URI cannot be navigated to.
    }
  };

  const invalidRequest =
    !params || (preview.error instanceof ApiError && preview.error.status < 500);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 bg-canvas p-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="flex size-20 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
          <Icon name="sparkle" size={38} />
        </span>
        <p className="m-0 text-sm font-bold text-ink-2">{t("oauth.eyebrow")}</p>
      </div>

      {invalidRequest ? (
        <div className="flex flex-col gap-3 rounded-2xl bg-card p-5 text-center">
          <h1 className="m-0 text-xl font-extrabold">{t("oauth.invalidTitle")}</h1>
          <p className="m-0 text-sm font-semibold text-ink-2">{t("oauth.invalidBody")}</p>
          <Link
            to="/"
            className="pressable mx-auto mt-1 inline-flex min-h-11 items-center rounded-xl bg-brand-soft px-4 text-sm font-extrabold text-brand-ink no-underline"
          >
            {t("oauth.backHome")}
          </Link>
        </div>
      ) : preview.isError ? (
        <div className="flex flex-col gap-3 rounded-2xl bg-card p-5 text-center">
          <h1 className="m-0 text-xl font-extrabold">{t("oauth.offlineTitle")}</h1>
          <p className="m-0 text-sm font-semibold text-ink-2">{t("oauth.offlineBody")}</p>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={() => void preview.refetch()}
              className="pressable inline-flex min-h-11 items-center rounded-xl bg-brand px-4 text-sm font-extrabold text-white"
            >
              {t("oauth.retry")}
            </button>
            <Link
              to="/"
              className="pressable inline-flex min-h-11 items-center rounded-xl bg-brand-soft px-4 text-sm font-extrabold text-brand-ink no-underline"
            >
              {t("oauth.backHome")}
            </Link>
          </div>
        </div>
      ) : preview.data && me ? (
        <div className="flex flex-col gap-4 rounded-2xl bg-card p-5">
          <div className="flex flex-col items-center gap-1.5 text-center">
            <h1 className="m-0 text-2xl font-extrabold leading-tight">
              {t("oauth.title", { client: preview.data.client_name })}
            </h1>
            <p className="m-0 max-w-full break-all rounded-lg border border-line bg-canvas px-2.5 py-1 font-mono text-xs font-bold text-ink">
              {t("oauth.redirectsTo", { origin: redirectOrigin(preview.data.redirect_uri) })}
            </p>
            <p className="m-0 text-sm font-semibold text-ink-2">{t("oauth.subtitle")}</p>
          </div>

          <ul className="m-0 flex list-none flex-col gap-2 rounded-xl bg-canvas p-3.5 text-sm font-semibold text-ink">
            <li className="flex items-center gap-2">
              <Icon name="check" size={16} className="text-brand-ink" />
              <span>{t("oauth.permStock")}</span>
            </li>
            <li className="flex items-center gap-2">
              <Icon name="check" size={16} className="text-brand-ink" />
              <span>{t("oauth.permAdd")}</span>
            </li>
            <li className="flex items-center gap-2">
              <Icon name="check" size={16} className="text-brand-ink" />
              <span>{t("oauth.permShopping")}</span>
            </li>
            <li className="flex items-center gap-2">
              <Icon name="check" size={16} className="text-brand-ink" />
              <span>{t("oauth.permConsume")}</span>
            </li>
          </ul>

          <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
            <legend className="mb-1 text-xs font-extrabold text-ink-2">
              {t("oauth.chooseHousehold")}
            </legend>
            {me.households.map((h) => (
              <label
                key={h.id}
                className={`flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-2 text-sm font-bold ${
                  householdId === h.id
                    ? "border-green-line bg-brand-soft/40 text-ink"
                    : "border-line bg-canvas text-ink-2"
                }`}
              >
                <input
                  type="radio"
                  name="household"
                  value={h.id}
                  checked={householdId === h.id}
                  onChange={() => setSelected(h.id)}
                  className="accent-brand"
                />
                <span className="min-w-0 flex-1 truncate">{h.name}</span>
              </label>
            ))}
          </fieldset>

          {approve.isError && (
            <p className="m-0 text-center text-sm font-semibold text-danger-ink">
              {t("oauth.failed")}
            </p>
          )}

          <div className="flex flex-col gap-2">
            <button
              type="button"
              disabled={!householdId || approve.isPending}
              onClick={() => approve.mutate()}
              className="pressable min-h-[50px] rounded-2xl bg-brand px-4 text-base font-extrabold text-white disabled:opacity-60"
            >
              {approve.isPending ? t("oauth.connecting") : t("oauth.allow")}
            </button>
            <button
              type="button"
              disabled={approve.isPending}
              onClick={deny}
              className="pressable min-h-11 rounded-xl bg-transparent px-4 text-sm font-extrabold text-ink-2"
            >
              {t("oauth.deny")}
            </button>
          </div>
          <p className="m-0 text-center text-xs font-semibold text-ink-2">
            {t("oauth.revokeHint")}
          </p>
        </div>
      ) : (
        <p className="m-0 text-center text-sm font-semibold text-ink-2">{t("oauth.loading")}</p>
      )}
    </main>
  );
}
