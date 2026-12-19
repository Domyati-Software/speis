import { useMutation, useQuery } from "@tanstack/react-query";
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

function strParam(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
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
  const { t } = useTranslation();
  const search = Route.useSearch();
  const data = useData();
  const me = useMe().data;
  const [householdId, setHouseholdId] = useState<string>("");

  useEffect(() => {
    if (!householdId && me?.mainHouseholdId) {
      setHouseholdId(me.mainHouseholdId);
    }
  }, [householdId, me?.mainHouseholdId]);

  const validParams =
    search.response_type === "code" &&
    Boolean(search.client_id) &&
    Boolean(search.redirect_uri) &&
    Boolean(search.code_challenge) &&
    search.code_challenge_method === "S256";

  const preview = useQuery({
    queryKey: ["oauth-client", search.client_id, search.redirect_uri],
    queryFn: () => data.previewOAuthClient(search.client_id ?? "", search.redirect_uri ?? ""),
    enabled: validParams,
    retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 2,
  });

  const approve = useMutation({
    mutationFn: () =>
      data.approveOAuth({
        client_id: search.client_id ?? "",
        redirect_uri: search.redirect_uri ?? "",
        household_id: householdId,
        code_challenge: search.code_challenge ?? "",
        code_challenge_method: "S256",
        state: search.state ?? null,
        scope: search.scope ?? "mcp",
      }),
    onSuccess: ({ redirect_to }) => {
      window.location.assign(redirect_to);
    },
  });

  const deny = () => {
    if (!preview.data) return;
    const url = new URL(preview.data.redirect_uri);
    url.searchParams.set("error", "access_denied");
    if (search.state) url.searchParams.set("state", search.state);
    window.location.assign(url.toString());
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 bg-canvas p-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <span className="flex size-20 items-center justify-center rounded-full bg-brand-soft text-brand">
          <Icon name="sparkle" size={38} />
        </span>
        <p className="m-0 text-sm font-bold text-ink-2">{t("oauth.eyebrow")}</p>
      </div>

      {!validParams || preview.isError ? (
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
      ) : preview.data && me ? (
        <div className="flex flex-col gap-4 rounded-2xl bg-card p-5">
          <div className="flex flex-col gap-1 text-center">
            <h1 className="m-0 text-2xl font-extrabold leading-tight">
              {t("oauth.title", { client: preview.data.client_name })}
            </h1>
            <p className="m-0 text-sm font-semibold text-ink-2">{t("oauth.subtitle")}</p>
          </div>

          <ul className="m-0 flex list-none flex-col gap-2 rounded-xl bg-canvas p-3.5 text-sm font-semibold text-ink">
            <li className="flex items-center gap-2">
              <Icon name="check" size={16} className="text-brand" />
              <span>{t("oauth.permStock")}</span>
            </li>
            <li className="flex items-center gap-2">
              <Icon name="check" size={16} className="text-brand" />
              <span>{t("oauth.permAdd")}</span>
            </li>
            <li className="flex items-center gap-2">
              <Icon name="check" size={16} className="text-brand" />
              <span>{t("oauth.permShopping")}</span>
            </li>
            <li className="flex items-center gap-2">
              <Icon name="check" size={16} className="text-brand" />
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
                    ? "border-brand bg-brand-soft/40 text-ink"
                    : "border-line bg-canvas text-ink-2"
                }`}
              >
                <input
                  type="radio"
                  name="household"
                  value={h.id}
                  checked={householdId === h.id}
                  onChange={() => setHouseholdId(h.id)}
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
