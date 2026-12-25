import { createFileRoute, redirect } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { meQuery } from "../data/queries";
import type { Language } from "../i18n";
import type { OpenTarget } from "../pwa/shortcuts";
import { FoodIcon, useLanguage } from "../ui/parts";
import { localizedPath } from "../welcome/publicPaths";
import "./-login.css";

/** Opens the household or the welcome steps. "/" gets there too, but only once the whole public
 * homepage has loaded, which leaves someone who just signed in looking at it on a slow phone. */
const SIGNED_IN: `/open/${OpenTarget}` = "/open/home";

type LoginSearch = { error?: "sign_in_failed"; redirect?: string };

/** Only a path on this site, so a crafted link cannot send someone elsewhere after sign-in. */
export function localPath(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) {
    return undefined;
  }
  if (value.includes("\\")) return undefined;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return undefined;
  }
  try {
    const base = "https://speis.invalid";
    return new URL(value, base).origin === base ? value : undefined;
  } catch {
    return undefined;
  }
}

export const Route = createFileRoute("/login")({
  ssr: false,
  validateSearch: (search: Record<string, unknown>): LoginSearch => ({
    ...(search.error === "sign_in_failed" ? { error: "sign_in_failed" } : {}),
    ...(localPath(search.redirect) ? { redirect: localPath(search.redirect) } : {}),
  }),
  beforeLoad: async ({ context, search }) => {
    const me = await context.queryClient.ensureQueryData(meQuery(context.speis.data));
    if (me) throw redirect({ href: search.redirect ?? SIGNED_IN });
  },
  component: Login,
});

function Login() {
  const { t } = useTranslation();
  const lang = useLanguage();
  const { error, redirect: next = SIGNED_IN } = Route.useSearch();
  const params = new URLSearchParams({ next, locale: lang });
  const invited = next.startsWith("/invite/");
  return (
    <main className="flex min-h-dvh items-center justify-center bg-linear-to-b from-brand-soft via-canvas to-canvas px-4 py-4 text-center">
      <div className="w-full max-w-[418px] lg:max-w-4xl">
        <div className="grid items-center overflow-hidden rounded-3xl border border-line bg-card shadow-[0_12px_42px_rgba(30,65,41,.08)] lg:grid-cols-2">
          <div className="flex h-full flex-col items-center justify-center gap-2 bg-brand-soft px-4 pt-4 pb-5 lg:gap-6 lg:p-10">
            <div
              className="relative mx-auto w-[clamp(80px,calc(35dvh_-_151px),155px)] max-w-[70%] lg:w-full"
              aria-hidden="true"
            >
              <div className="absolute inset-2 rounded-full bg-amber-fill/40" />
              <svg
                aria-hidden="true"
                className="absolute -left-[20%] top-0 w-[140%] text-brand-ink"
                viewBox="0 0 350 220"
                fill="none"
              >
                <path
                  d="M37 67Q36 89 19 90Q36 92 37 113Q39 92 55 90Q39 89 37 67M288 145Q287 162 275 163Q287 164 288 181Q290 164 302 163Q290 162 288 145"
                  fill="currentColor"
                />
                <path
                  d="M294 65l15-19m-4 35 23-5M33 147l-15-6m17 23-16 5"
                  stroke="currentColor"
                  strokeWidth="4"
                  strokeLinecap="round"
                />
              </svg>
              <img
                className="relative w-full"
                src="/landing/market-bag-640.webp"
                width="640"
                height="640"
                alt=""
                fetchPriority="high"
              />
            </div>
            <div>
              <h1 className="app-display m-0 text-display-xl leading-none lg:text-6xl text-brand-ink">
                Speis
              </h1>
              <p className="mx-auto mt-2 mb-0 max-w-[30ch] text-balance font-semibold text-ink-2">
                {t("login.tagline")}
              </p>
            </div>
          </div>
          <div className="flex min-w-0 flex-col gap-3 px-4 py-5 sm:px-7 lg:gap-5 lg:py-9">
            {invited && (
              <p className="m-0 rounded-xl bg-brand-soft p-3 font-bold text-brand-ink">
                {t("login.invited")}
              </p>
            )}
            {error && (
              <p
                role="alert"
                className="m-0 rounded-xl bg-danger/10 p-3 font-semibold text-danger-ink"
              >
                {t("login.signInFailed")}
              </p>
            )}
            <a href={`/api/auth/google/start?${params}`} className="pressable action-primary">
              {t("login.signIn")}
            </a>
            {!invited && (
              <p className="m-0 text-balance text-sm font-semibold text-ink-2">
                {t("login.benefit")}
              </p>
            )}
            <IntelligencePreview />
            {import.meta.env.DEV && <DevLogin next={next} locale={lang} />}
          </div>
        </div>
        <nav
          aria-label="Legal"
          className="flex justify-center gap-5 pt-6 text-xs font-bold text-ink-2"
        >
          <a href={localizedPath("/impressum", lang)} className="hover:text-ink hover:underline">
            {t("landing.footer.impressum")}
          </a>
          <a href={localizedPath("/datenschutz", lang)} className="hover:text-ink hover:underline">
            {t("landing.footer.privacy")}
          </a>
        </nav>
      </div>
    </main>
  );
}

function IntelligencePreview() {
  const { t } = useTranslation();
  const [scan, setScan] = useState(0);
  const [corrected, setCorrected] = useState(false);
  const line = "BI0-ESL LEICHTM.";
  return (
    <section className="rounded-2xl border border-line bg-canvas p-3 text-sm text-brand-ink">
      <div className="-mt-2 mb-1 flex items-center justify-between gap-1">
        <h2 className="m-0 text-left text-xs font-extrabold min-[360px]:text-sm">
          <span aria-hidden="true">✦ </span>
          {t("login.intelligence")}
        </h2>
        <button
          type="button"
          className="pressable min-h-11 rounded-lg whitespace-nowrap text-right text-xs font-bold underline underline-offset-2"
          onClick={() => {
            setScan((current) => current + 1);
            setCorrected(false);
          }}
        >
          {t("login.replayScan")} <span aria-hidden="true">↻</span>
        </button>
      </div>
      <div className="rounded-xl bg-card text-left" aria-live="polite" aria-atomic="true">
        <div key={scan} className="overflow-hidden rounded-xl">
          <div className="border-b border-dashed border-line px-2 py-1.5 text-xs text-ink-2">
            <div className="font-bold">{t("login.scan")}</div>
            <div className="relative w-fit font-mono tracking-tight">
              <div className="login-scan-line relative overflow-hidden">{line}</div>
              <span aria-hidden="true" className="login-scan-copy absolute inset-0 text-brand-ink">
                {line}
              </span>
            </div>
          </div>
          <div className="login-scan-product flex items-center gap-2 p-2">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-amber-fill/40">
              <FoodIcon name="milk" />
            </span>
            <div>
              <div className="font-extrabold">{t("login.milk")}</div>
              <div
                className={
                  !corrected
                    ? "text-xs font-bold text-ink-2"
                    : "rounded-sm bg-amber-fill/50 px-1 text-xs font-extrabold text-ink"
                }
              >
                {!corrected ? t("login.typical") : t("login.nextScan")}
              </div>
            </div>
          </div>
        </div>
      </div>
      <p
        className="my-2 grid min-h-10 place-items-center text-balance font-bold"
        aria-live="polite"
      >
        {!corrected ? t("login.question") : t("login.learned")}
      </p>
      <button
        type="button"
        className="pressable min-h-11 w-full rounded-xl border border-brand/20 bg-card px-2 font-extrabold text-brand-ink hover:border-brand"
        onClick={() => setCorrected(!corrected)}
      >
        {corrected ? t("login.undo") : t("login.correctDate")}
      </button>
    </section>
  );
}

function DevLogin({ next, locale }: { next: string; locale: Language }) {
  const { t } = useTranslation();
  const [name, setName] = useState("Dev");
  const [failed, setFailed] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const response = await fetch("/api/auth/dev-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, locale }),
    });
    if (response.ok) window.location.assign(next);
    else setFailed(true);
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-wrap gap-2 border-t border-dashed border-line pt-6"
    >
      <input
        value={name}
        onChange={(event) => setName(event.target.value)}
        aria-label={t("login.devName")}
        className="min-w-0 flex-1 rounded-xl border border-line bg-card px-3 py-2"
      />
      <button type="submit" className="rounded-xl border border-line bg-card px-4 py-2 font-bold">
        {t("login.devSignIn")}
      </button>
      {failed && <p className="w-full text-danger-ink">{t("login.signInFailed")}</p>}
    </form>
  );
}
