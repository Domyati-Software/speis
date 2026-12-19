import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { localDate } from "../data/map";
import { useDismissRecall, useFoods, useRecalls } from "../data/queries";
import type { ApiRecallAlert } from "../data/speis";
import { useServerChange } from "../household/parts";
import { Icon } from "./Icon";
import { formatDayMonth } from "./model";
import { useLanguage, useName } from "./parts";
import { useToast } from "./toast";

/** Filters recall alerts to those matching `foodId` (or returns all when `foodId` is omitted). */
export function filterRecalls(
  recalls: readonly ApiRecallAlert[],
  options: { foodId?: string; hidden?: ReadonlySet<string> } = {},
): ApiRecallAlert[] {
  return recalls.filter((recall) => {
    if (options.hidden?.has(recall.id)) return false;
    if (!options.foodId) return true;
    return recall.matched_foods.some((match) => match.food_id === options.foodId);
  });
}

/** Accepts only http(s) URLs before rendering an external notice link. */
export function safeNoticeUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Calm, dismissible official food recall notices matching the household's current stock.
 * Shown on Eat soon (all matched recalls) and on an affected food's detail page (filtered to
 * that food). Dismissing hides the notice immediately with a 5-second undo toast.
 */
export function RecallNotices({ householdId, foodId }: { householdId: string; foodId?: string }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const name = useName();
  const toast = useToast();
  const change = useServerChange();
  const recalls = useRecalls(householdId).data ?? [];
  const foods = useFoods(householdId).data ?? [];
  const dismissRecall = useDismissRecall(householdId);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());

  const visible = filterRecalls(recalls, { foodId, hidden });
  if (visible.length === 0) return null;

  const foodById = new Map(foods.map((food) => [food.id, food]));

  const dismiss = (id: string) => {
    setHidden((current) => new Set(current).add(id));
    toast({
      message: t("recalls.dismissed"),
      undo: () =>
        setHidden((current) => {
          const next = new Set(current);
          next.delete(id);
          return next;
        }),
      commit: () => {
        void change(() => dismissRecall(id)).then((ok) => {
          if (!ok) {
            setHidden((current) => {
              const next = new Set(current);
              next.delete(id);
              return next;
            });
          }
        });
      },
    });
  };

  return (
    <section aria-label={t("recalls.sectionLabel")} className="flex flex-col gap-2.5">
      {visible.map((recall) => {
        const noticeUrl = safeNoticeUrl(recall.link);
        const published = formatDayMonth(localDate(recall.published_at), language);
        const showProductDescription =
          recall.product_description.trim().toLowerCase() !== recall.title.trim().toLowerCase();

        return (
          <article
            key={recall.id}
            aria-label={recall.title}
            className="flex flex-col gap-2.5 rounded-[20px] border border-amber-line/40 bg-card p-3.5 text-ink"
          >
            <div className="flex items-start gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-amber-fill/30 text-amber-ink">
                <Icon name="warn" size={20} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-extrabold uppercase tracking-[0.03em] text-amber-ink">
                  <span>{t("recalls.kicker")}</span>
                  <span aria-hidden="true">·</span>
                  <span>{published}</span>
                </div>
                <h2 className="mt-0.5 text-base font-extrabold leading-snug text-ink">
                  {recall.title}
                </h2>
                {showProductDescription && (
                  <p className="mt-0.5 text-[13px] font-semibold text-ink-2">
                    {recall.product_description}
                  </p>
                )}
              </div>
            </div>

            <p className="text-[13px] font-semibold text-ink-2">{t("recalls.checkPackage")}</p>

            {!foodId && recall.matched_foods.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
                <span className="font-bold text-ink-2">{t("recalls.matchedStock")}</span>
                {recall.matched_foods.map((match) => {
                  const food = foodById.get(match.food_id);
                  if (!food) return null;
                  const label =
                    match.variants.length > 0
                      ? `${name(food.names)} · ${match.variants.join(", ")}`
                      : name(food.names);
                  return (
                    <Link
                      key={match.food_id}
                      to="/h/$householdId/food/$foodId"
                      params={{ householdId, foodId: match.food_id }}
                      className="pressable inline-flex min-h-8 items-center rounded-full bg-chip px-2.5 py-0.5 text-[13px] font-extrabold text-ink no-underline"
                    >
                      {label}
                    </Link>
                  );
                })}
              </div>
            )}

            {(recall.reason || recall.manufacturer || recall.best_before || recall.lot_number) && (
              <dl className="flex flex-col gap-1 rounded-xl bg-track/60 px-3 py-2 text-[13px]">
                {recall.reason && (
                  <div className="flex flex-wrap gap-x-1.5">
                    <dt className="font-extrabold text-ink-2">{t("recalls.reason")}:</dt>
                    <dd className="m-0 font-semibold text-ink">{recall.reason}</dd>
                  </div>
                )}
                {recall.manufacturer && (
                  <div className="flex flex-wrap gap-x-1.5">
                    <dt className="font-extrabold text-ink-2">{t("recalls.manufacturer")}:</dt>
                    <dd className="m-0 font-semibold text-ink">{recall.manufacturer}</dd>
                  </div>
                )}
                {recall.best_before && (
                  <div className="flex flex-wrap gap-x-1.5">
                    <dt className="font-extrabold text-ink-2">{t("recalls.bestBefore")}:</dt>
                    <dd className="m-0 whitespace-pre-line font-semibold text-ink">
                      {recall.best_before}
                    </dd>
                  </div>
                )}
                {recall.lot_number && (
                  <div className="flex flex-wrap gap-x-1.5">
                    <dt className="font-extrabold text-ink-2">{t("recalls.lotNumber")}:</dt>
                    <dd className="m-0 font-semibold text-ink">{recall.lot_number}</dd>
                  </div>
                )}
              </dl>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              {noticeUrl && (
                <a
                  href={noticeUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pressable inline-flex min-h-11 items-center gap-1.5 rounded-full bg-brand-soft px-3.5 text-sm font-extrabold text-brand-ink no-underline"
                >
                  <Icon name="globe" size={16} />
                  {t("recalls.officialNotice")}
                </a>
              )}
              <button
                type="button"
                onClick={() => dismiss(recall.id)}
                className="pressable ml-auto inline-flex min-h-11 items-center gap-1 rounded-xl px-2.5 text-sm font-extrabold text-ink-2"
              >
                <Icon name="close" size={16} />
                {t("recalls.dismiss")}
              </button>
            </div>
          </article>
        );
      })}
    </section>
  );
}
