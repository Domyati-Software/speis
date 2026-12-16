import { createFileRoute, redirect } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { meQuery } from "../data/queries";
import { localizedPath } from "../welcome/publicPaths";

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
    if (me) throw redirect({ href: search.redirect ?? "/" });
  },
  component: Login,
});

function Login() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("de") ? "de" : "en";
  const { error, redirect: next = "/" } = Route.useSearch();
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-6 bg-canvas p-6 text-center">
      <img src="/logo.svg" alt="" className="mx-auto size-24" />
      <div>
        <h1 className="text-3xl font-bold">Speis</h1>
        <p className="text-ink-2">{t("login.tagline")}</p>
      </div>
      {next.startsWith("/invite/") && (
        <p className="m-0 rounded-xl bg-brand-soft p-3 font-bold text-brand-ink">
          {t("login.invited")}
        </p>
      )}
      {error && (
        <p className="rounded-xl bg-card p-3 font-semibold text-danger-ink">
          {t("login.signInFailed")}
        </p>
      )}
      <a
        href={`/api/auth/google/start?next=${encodeURIComponent(next)}`}
        className="pressable rounded-2xl bg-brand px-4 py-3.5 text-lg font-extrabold text-white"
      >
        {t("login.signIn")}
      </a>
      {import.meta.env.DEV && <DevLogin next={next} />}
      <nav
        aria-label="Legal"
        className="flex justify-center gap-5 pt-2 text-xs font-bold text-ink-2"
      >
        <a href={localizedPath("/impressum", lang)} className="hover:text-ink hover:underline">
          {t("landing.footer.impressum")}
        </a>
        <a href={localizedPath("/datenschutz", lang)} className="hover:text-ink hover:underline">
          {t("landing.footer.privacy")}
        </a>
      </nav>
    </main>
  );
}

function DevLogin({ next }: { next: string }) {
  const { t } = useTranslation();
  const [name, setName] = useState("Dev");
  const [failed, setFailed] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const response = await fetch("/api/auth/dev-login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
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
