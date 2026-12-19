import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFoodMap, useRemembered } from "../../../../data/queries";
import { LinkRow, LinkSheet } from "../../../../household/Remembered";
import { ShelfLifeRow, ShelfLifeSheet } from "../../../../household/ShelfLife";
import { Icon } from "../../../../ui/Icon";
import { matchesQuery, type Remembered } from "../../../../ui/model";
import { Choice, SectionTitle, SkeletonList, useName } from "../../../../ui/parts";

type Kind = "all" | Remembered["kind"];

const KIND_LABEL = {
  all: "remembers.all",
  receipt_line: "remembers.lines",
  barcode: "remembers.codes",
  shelf_life: "remembers.shelfLives",
} as const;

export const Route = createFileRoute("/h/$householdId/_tabs/remembers")({
  validateSearch: (search: Record<string, unknown>): { food?: string } =>
    typeof search.food === "string" && search.food !== "" ? { food: search.food } : {},
  component: Remembers,
});

/**
 * A row matches what is typed by the food's names, a link also by its line or code, and a shelf
 * life by its place.
 */
function finds(item: Remembered, query: string): boolean {
  if (query.trim() === "") return true;
  const own =
    item.kind === "shelf_life"
      ? [item.shelfLife.location.name]
      : [item.link.name ?? "", item.link.key];
  const texts = [...own, ...(item.food ? Object.values(item.food.names) : [])];
  return texts.some((text) => matchesQuery(text, query));
}

/** A link Speis guessed and nobody checked. */
const guessed = (item: Remembered) => item.kind !== "shelf_life" && !item.link.picked;

/**
 * "What Speis remembers": every code and line the household linked, and every shelf life it
 * fixed or Speis learned from their dates. Guesses nobody checked come first, since those are the
 * ones most likely wrong.
 */
function Remembers() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const { food: foodId } = Route.useSearch();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const name = useName();
  const items = useRemembered(householdId);
  const food = useFoodMap(householdId)?.get(foodId ?? "");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [open, setOpen] = useState<string | null>(null);

  const forFood = (items ?? []).filter((item) => !foodId || item.food?.id === foodId);
  const count = (k: Kind) => forFood.filter((item) => k === "all" || item.kind === k).length;
  const shown = forFood.filter(
    (item) => (kind === "all" || item.kind === kind) && finds(item, query),
  );
  // The sheet shows the row as it is now, so a fix made elsewhere does not show stale.
  const current = items?.find((item) => item.key === open);

  return (
    <div className="tab-page mx-auto max-w-2xl">
      <Link
        to="/h/$householdId/intelligence"
        params={{ householdId }}
        className="inline-flex min-h-11 items-center gap-1 self-start text-sm font-bold text-brand-ink hover:underline"
      >
        <Icon name="chevronRight" size={14} className="rotate-180" />
        {t("intelligence.title")}
      </Link>
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          aria-label={t("common.back")}
          onClick={() =>
            canGoBack
              ? router.history.back()
              : void router.navigate({ to: "/h/$householdId/settings", params: { householdId } })
          }
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="back" size={22} />
        </button>
        <h1 className="m-0 flex-1 text-2xl font-extrabold leading-tight">{t("remembers.title")}</h1>
      </div>
      <p className="mx-1 my-0 text-[15px] font-semibold text-ink-2">{t("remembers.lead")}</p>

      <label className="flex h-12 min-w-0 shrink-0 items-center gap-2.5 rounded-[14px] border border-line bg-card px-3.5 text-ink-2 focus-within:border-brand">
        <Icon name="search" />
        <span className="sr-only">{t("remembers.search")}</span>
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("remembers.search")}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-base font-semibold text-ink outline-none placeholder:text-ink-2"
        />
      </label>

      <fieldset
        aria-label={t("remembers.filter")}
        className="m-0 flex flex-wrap gap-1.5 border-0 p-0"
      >
        {(["all", "receipt_line", "barcode", "shelf_life"] as const).map((k) => (
          <Choice key={k} on={kind === k} onClick={() => setKind(k)}>
            {t(KIND_LABEL[k])}
            <span className="text-xs font-extrabold opacity-70">{count(k)}</span>
          </Choice>
        ))}
      </fieldset>

      {foodId && food && (
        <Link
          to="/h/$householdId/remembers"
          params={{ householdId }}
          search={{}}
          replace
          className="pressable inline-flex min-h-11 items-center gap-1.5 self-start rounded-full bg-brand-soft px-3.5 text-sm font-extrabold text-brand-ink no-underline"
        >
          {t("remembers.forFood", { food: name(food.names) })}
          <Icon name="close" size={16} />
          <span className="sr-only">{t("remembers.everything")}</span>
        </Link>
      )}

      {!items ? (
        <SkeletonList count={4} />
      ) : items.length === 0 ? (
        <p className="mx-1 my-2 text-[15px] font-semibold text-ink-2">{t("remembers.empty")}</p>
      ) : shown.length === 0 ? (
        <p className="mx-1 my-2 text-[15px] font-semibold text-ink-2">{t("remembers.noMatch")}</p>
      ) : (
        [
          { key: "guessed", title: t("remembers.guessed"), rows: shown.filter(guessed) },
          {
            key: "chosen",
            title: t("remembers.chosen"),
            rows: shown.filter((item) => item.kind !== "shelf_life" && !guessed(item)),
          },
          {
            key: "shelf_life",
            title: t("remembers.shelfLives"),
            rows: shown.filter((item) => item.kind === "shelf_life"),
          },
        ].map(
          (section) =>
            section.rows.length > 0 && (
              <section key={section.key} aria-label={section.title} className="flex flex-col gap-2">
                <SectionTitle aside={section.rows.length}>{section.title}</SectionTitle>
                <ul className="m-0 list-none overflow-hidden rounded-2xl bg-card p-0">
                  {section.rows.map((item) =>
                    item.kind === "shelf_life" ? (
                      <ShelfLifeRow
                        key={item.key}
                        householdId={householdId}
                        shelfLife={item.shelfLife}
                        onOpen={() => setOpen(item.key)}
                      />
                    ) : (
                      <LinkRow key={item.key} link={item.link} onOpen={() => setOpen(item.key)} />
                    ),
                  )}
                </ul>
              </section>
            ),
        )
      )}

      {current?.kind === "shelf_life" ? (
        <ShelfLifeSheet
          householdId={householdId}
          shelfLife={current.shelfLife}
          onClose={() => setOpen(null)}
        />
      ) : (
        current && (
          <LinkSheet householdId={householdId} link={current.link} onClose={() => setOpen(null)} />
        )
      )}
    </div>
  );
}
