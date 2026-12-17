import { createFileRoute, Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFoodMap, useLearnedShelfLives, useRememberedLinks } from "../../../../data/queries";
import { LinkRow, LinkSheet, ShelfLifeRow, ShelfLifeSheet } from "../../../../household/Remembered";
import { Icon } from "../../../../ui/Icon";
import { type LearnedShelfLife, matchesQuery, type RememberedLink } from "../../../../ui/model";
import { Choice, SectionTitle, SkeletonList, useName } from "../../../../ui/parts";

type Kind = "all" | RememberedLink["source"] | "shelf_life";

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

/** A row matches what is typed by its printed name, its code, or the food's names. */
function finds(link: RememberedLink, query: string): boolean {
  if (query.trim() === "") return true;
  const texts = [link.name ?? "", link.key, ...(link.food ? Object.values(link.food.names) : [])];
  return texts.some((text) => matchesQuery(text, query));
}

/** A learned shelf life matches by the food's names or the place's name. */
function findsShelfLife(shelfLife: LearnedShelfLife, query: string): boolean {
  if (query.trim() === "") return true;
  const texts = [...Object.values(shelfLife.food.names), shelfLife.location.name];
  return texts.some((text) => matchesQuery(text, query));
}

const sameShelfLife = (a: LearnedShelfLife, b: LearnedShelfLife) =>
  a.food.id === b.food.id && a.location.id === b.location.id;

/**
 * "What Speis remembers": every code and line the household linked, and every shelf life it
 * learned from their dates. Guesses nobody checked come first, since those are the ones most
 * likely wrong.
 */
function Remembers() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const { food: foodId } = Route.useSearch();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const name = useName();
  const links = useRememberedLinks(householdId);
  const shelfLives = useLearnedShelfLives(householdId);
  const food = useFoodMap(householdId)?.get(foodId ?? "");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<Kind>("all");
  const [open, setOpen] = useState<RememberedLink | null>(null);
  const [openShelfLife, setOpenShelfLife] = useState<LearnedShelfLife | null>(null);

  const forFood = (links ?? []).filter((link) => !foodId || link.food?.id === foodId);
  const learnedForFood = (shelfLives ?? []).filter((s) => !foodId || s.food.id === foodId);
  const count = (k: Kind) =>
    (k === "shelf_life" ? 0 : forFood.filter((link) => k === "all" || link.source === k).length) +
    (k === "all" || k === "shelf_life" ? learnedForFood.length : 0);
  const shown = forFood.filter(
    (link) => (kind === "all" || link.source === kind) && finds(link, query),
  );
  const learned = learnedForFood.filter(
    (s) => (kind === "all" || kind === "shelf_life") && findsShelfLife(s, query),
  );
  const guessed = shown.filter((link) => !link.picked);
  const chosen = shown.filter((link) => link.picked);
  // The sheet shows the link as it is now, so a fix made elsewhere does not show stale.
  const current =
    open && links?.find((link) => link.source === open.source && link.key === open.key);
  const currentShelfLife =
    openShelfLife && shelfLives?.find((s) => sameShelfLife(s, openShelfLife));

  return (
    <div className="tab-page mx-auto max-w-2xl">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          aria-label={t("remembers.back")}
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

      {!links || !shelfLives ? (
        <SkeletonList count={4} />
      ) : links.length === 0 && shelfLives.length === 0 ? (
        <p className="mx-1 my-2 text-[15px] font-semibold text-ink-2">{t("remembers.empty")}</p>
      ) : shown.length === 0 && learned.length === 0 ? (
        <p className="mx-1 my-2 text-[15px] font-semibold text-ink-2">{t("remembers.noMatch")}</p>
      ) : (
        [
          { key: "guessed", title: t("remembers.guessed"), rows: guessed },
          { key: "chosen", title: t("remembers.chosen"), rows: chosen },
        ].map(
          (section) =>
            section.rows.length > 0 && (
              <section key={section.key} aria-label={section.title} className="flex flex-col gap-2">
                <SectionTitle aside={section.rows.length}>{section.title}</SectionTitle>
                <ul className="m-0 list-none overflow-hidden rounded-2xl bg-card p-0">
                  {section.rows.map((link) => (
                    <LinkRow
                      key={`${link.source}:${link.key}`}
                      link={link}
                      onOpen={() => setOpen(link)}
                    />
                  ))}
                </ul>
              </section>
            ),
        )
      )}

      {learned.length > 0 && (
        <section aria-label={t("remembers.shelfLives")} className="flex flex-col gap-2">
          <SectionTitle aside={learned.length}>{t("remembers.shelfLives")}</SectionTitle>
          <ul className="m-0 list-none overflow-hidden rounded-2xl bg-card p-0">
            {learned.map((shelfLife) => (
              <ShelfLifeRow
                key={`${shelfLife.food.id}:${shelfLife.location.id}`}
                householdId={householdId}
                shelfLife={shelfLife}
                onOpen={() => setOpenShelfLife(shelfLife)}
              />
            ))}
          </ul>
        </section>
      )}

      {current && (
        <LinkSheet householdId={householdId} link={current} onClose={() => setOpen(null)} />
      )}
      {currentShelfLife && (
        <ShelfLifeSheet
          householdId={householdId}
          shelfLife={currentShelfLife}
          onClose={() => setOpenShelfLife(null)}
        />
      )}
    </div>
  );
}
