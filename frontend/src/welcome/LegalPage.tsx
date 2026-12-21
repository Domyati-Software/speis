import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { PublicLayout } from "./PublicLayout";
import { localizedPath, type PublicPath } from "./publicPaths";

export function LegalContact({ heading, email }: { heading: string; email: string }) {
  const { t } = useTranslation();
  return (
    <section>
      <h2>{heading}</h2>
      <p>{t("legal.developmentNotice")}</p>
      <p>
        <a className="underline underline-offset-4" href={`mailto:${email}`}>
          {email}
        </a>
      </p>
    </section>
  );
}

export function LegalPage({
  path,
  title,
  children,
}: {
  path: PublicPath;
  title: string;
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language.startsWith("de") ? "de" : "en";
  return (
    <PublicLayout path={path}>
      <main className="site-width legal-reading">
        <a
          className="inline-flex min-h-11 items-center gap-2 font-extrabold"
          href={localizedPath("/", lang)}
        >
          <Icon name="back" size={16} />
          {t("legal.backHome")}
        </a>
        <h1>{title}</h1>
        <p>{t("legal.lastUpdated")}</p>
        <article>{children}</article>
      </main>
    </PublicLayout>
  );
}
