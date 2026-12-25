import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { keys, useData } from "../data/queries";
import { receive } from "../data/receive";
import type { ImportedEbon } from "../data/speis";
import { Icon } from "../ui/Icon";
import { useLanguage, useToday } from "../ui/parts";
import { useOnline } from "../ui/useOnline";
import { hostedImportIds, rememberImports } from "./afterShop";
import { useAfterShopView } from "./useAfterShop";
import { visibleTime } from "./visibleTime";

const EbonReview = lazy(() => import("./EbonReview"));

const action =
  "pressable min-h-11 min-w-11 rounded-xl text-sm font-extrabold text-brand-ink disabled:opacity-60";

const EMPTY_IDS: ReadonlySet<string> = new Set();

export function useEbonImports(
  householdId: string,
  options: { enabled?: boolean; refetchOnMount?: boolean | "always" } = {},
) {
  const api = useData();
  const { enabled = true, refetchOnMount = "always" } = options;
  return useQuery({
    queryKey: keys.imports(householdId),
    queryFn: () => api.imports(householdId),
    enabled,
    refetchOnMount,
    refetchInterval: enabled ? 30000 : false,
  });
}

type Props = { householdId: string; history?: boolean };

export function EbonImports({ householdId, history = false }: Props) {
  const client = useQueryClient();
  const today = useToday();
  const { data } = useEbonImports(householdId);
  const { activeShop, view } = useAfterShopView(householdId, today);
  const hosted = history ? EMPTY_IDS : hostedImportIds(activeShop, view, data);

  useEffect(() => {
    if (!data?.length) return;
    if (!history) {
      // The card after a shop asks about the older lots these receipts replaced.
      rememberImports(
        householdId,
        data.filter((row) => !row.seen && !row.undone),
        today,
      );
    }
    void client.invalidateQueries({ queryKey: keys.stock(householdId) });
  }, [client, data, householdId, history, today]);

  const candidates = (data ?? []).filter((row) => history || !hosted.has(row.id));

  return (
    <EbonImportList
      householdId={householdId}
      candidates={candidates}
      history={history}
      variant="banner"
    />
  );
}

type ListProps = {
  householdId: string;
  candidates: readonly ImportedEbon[];
  history?: boolean;
  variant?: "banner" | "inline";
};

export function EbonImportList({
  householdId,
  candidates,
  history = false,
  variant = "banner",
}: ListProps) {
  const { t } = useTranslation();
  const [review, setReview] = useState<ImportedEbon | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(10);
  const [retained, setRetained] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const list = useId();
  const root = useRef<HTMLDivElement>(null);

  const rows = candidates.filter(
    (row) =>
      history ||
      (!hidden.includes(row.id) && (retained.includes(row.id) || (!row.seen && !row.undone))),
  );
  const multiple = rows.length > 1;
  const first = rows[0];
  const summary = multiple
    ? t("ebon.multiple", { count: rows.length })
    : first
      ? t("ebon.added", { store: first.store, count: first.count })
      : "";
  const announced = useRef(new Set<string>());
  const announce = useEffectEvent(() => {
    if (rows.some((row) => !announced.current.has(row.id))) {
      setStatus(summary);
      for (const row of rows) announced.current.add(row.id);
    }
  });
  useEffect(() => {
    if (!rows.length || history) return;
    announce();
  }, [rows.length, history]);

  const dismiss = (id: string) => {
    setHidden((old) => [...old, id]);
    requestAnimationFrame(() => {
      const target =
        root.current?.querySelector<HTMLElement>("button:not(:disabled)") ??
        document.querySelector<HTMLElement>(".tab-page h1");
      if (target) {
        if (target.tagName === "H1") target.tabIndex = -1;
        target.focus();
      }
    });
  };

  const containerClass =
    variant === "inline"
      ? "flex flex-col gap-1.5 rounded-2xl bg-brand-soft/75 px-3 py-2.5 text-ink tabular-nums"
      : "flex flex-col gap-2 rounded-2xl bg-brand-soft p-3.5 text-ink tabular-nums";

  const content = first && (
    <>
      {history && <h3 className="section-title">{t("ebon.recent")}</h3>}
      {multiple && (
        <button
          type="button"
          className={`${action} flex items-center gap-2 text-left`}
          aria-controls={list}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <Icon name="receipt" size={18} />
          {summary} <span aria-hidden="true">{expanded ? "−" : "+"}</span>
        </button>
      )}
      <div id={list} hidden={multiple && !expanded}>
        {rows.slice(0, limit).map((row) => (
          <Entry
            key={row.id}
            householdId={householdId}
            history={history}
            variant={variant}
            row={row}
            reviewing={!!review}
            open={() => setReview(row)}
            retain={() => setRetained((old) => (old.includes(row.id) ? old : [...old, row.id]))}
            dismiss={() => dismiss(row.id)}
            announce={setStatus}
          />
        ))}
        {rows.length > limit && (
          <button type="button" className={action} onClick={() => setLimit(limit + 10)}>
            {t("ebon.more")}
          </button>
        )}
      </div>
    </>
  );

  return (
    <div ref={root} className="contents">
      <span role="status" aria-atomic="true" className="sr-only">
        {status}
      </span>
      {review && (
        <Suspense fallback={null}>
          <EbonReview householdId={householdId} batch={review} onClose={() => setReview(null)} />
        </Suspense>
      )}
      {first &&
        (variant === "inline" ? (
          <div data-motion className={containerClass}>
            {content}
          </div>
        ) : (
          <section data-motion className={containerClass}>
            {content}
          </section>
        ))}
    </div>
  );
}

function Entry({
  householdId,
  history,
  variant,
  row,
  reviewing,
  open,
  retain,
  dismiss,
  announce,
}: Props & {
  variant: "banner" | "inline";
  row: ImportedEbon;
  reviewing: boolean;
  open: () => void;
  retain: () => void;
  dismiss: () => void;
  announce: (s: string) => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const online = useOnline();
  const api = useData();
  const client = useQueryClient();
  const ref = useRef<HTMLElement>(null);
  const change = useMutation({
    mutationFn: (kind: "undo" | "dismiss" | "seen") =>
      api.changeImport(householdId, row.id, kind === "undo" ? "undo" : "dismiss"),
    retry: false,
    onSuccess: (_, kind) => {
      if (kind !== "undo") {
        receive<ImportedEbon[]>(client, keys.imports(householdId), (old) =>
          old?.map((item) => (item.id === row.id ? { ...item, seen: true } : item)),
        );
      }
      if (kind === "dismiss") dismiss();
      else {
        retain();
        if (kind === "undo") announce(t("ebon.undone"));
      }
    },
    onSettled: async (_, error, kind) => {
      if (!error && kind !== "undo") return;
      await Promise.all(
        [keys.imports(householdId), keys.stock(householdId), ["history", householdId]].map(
          (queryKey) => client.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
  const mark = useEffectEvent(() => change.mutate("seen"));
  const [clock] = useState(() => visibleTime(() => mark()));
  const paused =
    history ||
    row.seen ||
    row.undone ||
    !row.can_undo ||
    !online ||
    reviewing ||
    change.isPending ||
    change.isError;
  useEffect(() => {
    const node = ref.current;
    if (paused || !node || typeof IntersectionObserver === "undefined") return;
    let visible = false;
    const update = () =>
      clock(
        visible &&
          !document.hidden &&
          !node.matches(":focus-within") &&
          !(matchMedia("(hover: hover) and (pointer: fine)").matches && node.matches(":hover")),
      );
    const observer = new IntersectionObserver(
      ([entry]) => {
        visible = !!entry && entry.intersectionRatio >= 0.5;
        update();
      },
      { threshold: 0.5 },
    );
    observer.observe(node);
    document.addEventListener("visibilitychange", update);
    const events = ["mouseenter", "mouseleave", "focusin", "focusout"];
    for (const event of events) node.addEventListener(event, update);
    return () => {
      visible = false;
      clock(false);
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
      for (const event of events) node.removeEventListener(event, update);
    };
  }, [paused, clock]);
  const stale = !row.can_undo || (change.error instanceof ApiError && change.error.status === 409);
  const disabled = change.isPending || !online;
  const undone = row.undone || (change.isSuccess && change.variables === "undo");
  const isInline = variant === "inline";
  return (
    <article
      ref={ref}
      data-motion
      className={`flex flex-col ${isInline ? "gap-1" : "gap-2"} border-divider border-t py-2 first:border-0 first:pt-0 last:pb-0`}
    >
      <div
        className={`flex items-start gap-2 ${isInline ? "text-sm" : "text-control"} font-extrabold wrap-anywhere`}
      >
        <Icon name="receipt" size={18} className="mt-0.5 shrink-0 text-brand-ink" />
        {undone
          ? `${row.store} · ${t("ebon.undone")}`
          : t("ebon.added", { store: row.store, count: row.count })}
      </div>
      {!undone && (
        <>
          {stale ? (
            <p className="text-sm font-bold">{t("ebon.changed")}</p>
          ) : (
            history && (
              <p className="text-note font-semibold text-ink-2">
                {t("ebon.until", {
                  deadline: new Date(row.deadline).toLocaleString(language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                })}
              </p>
            )
          )}
          <div className="flex flex-wrap gap-x-3 gap-y-1">
            {isInline ? (
              <>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  className={action}
                  disabled={change.isPending}
                  onClick={open}
                >
                  {t("ebon.view")}
                </button>
                {!stale && (
                  <button
                    type="button"
                    disabled={disabled}
                    className={action}
                    onClick={() => change.mutate("undo")}
                  >
                    {change.isPending && change.variables === "undo"
                      ? t("ebon.undoing")
                      : t("common.undo")}
                  </button>
                )}
              </>
            ) : (
              <>
                {!stale && (
                  <button
                    type="button"
                    disabled={disabled}
                    className={action}
                    onClick={() => change.mutate("undo")}
                  >
                    {change.isPending && change.variables === "undo"
                      ? t("ebon.undoing")
                      : t("common.undo")}
                  </button>
                )}
                <button
                  type="button"
                  aria-haspopup="dialog"
                  className={action}
                  disabled={change.isPending}
                  onClick={open}
                >
                  {t("ebon.view")}
                </button>
                {!history && (
                  <button
                    type="button"
                    className={action}
                    disabled={disabled}
                    onClick={() => change.mutate("dismiss")}
                  >
                    {t("ebon.dismiss")}
                  </button>
                )}
              </>
            )}
          </div>
          {change.isError && !stale && (
            <p role="alert" className="text-sm text-danger-ink">
              {t("ebon.retry")}
            </p>
          )}
        </>
      )}
    </article>
  );
}
