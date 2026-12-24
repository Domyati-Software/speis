import { useRouter } from "@tanstack/react-router";
import { useEffect, useId } from "react";
import { useTranslation } from "react-i18next";
import { hideFirstReceiptRecap, useFirstReceiptRecap } from "../add/firstReceipt";
import { Icon } from "./Icon";
import { relativeDay } from "./model";
import { useLanguage, useLotName, useToday } from "./parts";

/**
 * Says once what a household's first receipt did: how much went where, and what goes first. It
 * is a card on Eat soon and asks for nothing. It is gone after the visit that showed it.
 */
export function FirstReceiptRecap({ householdId }: { householdId: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const today = useToday();
  const lotName = useLotName();
  const titleId = useId();
  const recap = useFirstReceiptRecap(householdId);
  const router = useRouter();
  // The card belongs to this visit. Going to another screen drops it.
  useEffect(() => {
    if (!recap) return;
    return router.subscribe("onBeforeNavigate", ({ pathChanged }) => {
      if (pathChanged) hideFirstReceiptRecap();
    });
  }, [recap, router]);

  if (!recap) return null;
  const { first } = recap;
  return (
    <section
      aria-labelledby={titleId}
      className="relative mb-4 flex flex-col gap-2.5 rounded-3xl border border-green-line/25 bg-brand-soft px-4 pt-4 pb-3.5"
    >
      <button
        type="button"
        onClick={hideFirstReceiptRecap}
        aria-label={t("firstReceipt.dismiss")}
        className="pressable absolute top-1.5 right-1.5 flex size-11 items-center justify-center rounded-full text-brand-ink"
      >
        <Icon name="close" size={16} />
      </button>
      <h2
        id={titleId}
        className="m-0 flex items-center gap-2 pr-9 text-[19px] font-extrabold leading-tight text-brand-ink"
      >
        <Icon name="check" size={20} strokeWidth={2.6} className="shrink-0" />
        {t("firstReceipt.title")}
      </h2>
      <p className="m-0 text-[15px] text-ink-2">
        {t("firstReceipt.count", { count: recap.count })}
      </p>
      <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0">
        {recap.places.map((place) => (
          <li
            key={place.id}
            className="inline-flex items-center gap-1.5 rounded-full bg-card px-3 py-1 text-sm font-bold text-ink"
          >
            {place.name}
            <span className="tabular-nums text-ink-2">{place.count}</span>
          </li>
        ))}
      </ul>
      {first && (
        <p className="m-0 text-[15px] font-bold text-ink">
          {t("firstReceipt.first", {
            name: lotName(first.entry.food, first.entry.variant),
            when: relativeDay(first.expiresOn, today, t, language),
          })}
        </p>
      )}
      <p className="m-0 text-sm leading-relaxed text-ink-2">{t("firstReceipt.body")}</p>
    </section>
  );
}
