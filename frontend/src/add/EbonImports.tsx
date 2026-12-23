import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { keys, useData } from "../data/queries";
import type { ImportedEbon } from "../data/speis";
import { Icon } from "../ui/Icon";
import { useLanguage } from "../ui/parts";
import { useOnline } from "../ui/useOnline";
import { visibleTime } from "./visibleTime";

const action =
  "min-h-11 min-w-11 cursor-pointer touch-manipulation rounded-lg text-sm font-extrabold text-brand-ink focus-visible:outline-3 focus-visible:outline-offset-2 motion-safe:transition-transform motion-safe:duration-100 motion-safe:active:scale-[.97] disabled:opacity-60";

type Props = { householdId: string; history?: boolean };

export function EbonImports({ householdId, history = false }: Props) {
  const { t } = useTranslation();
  const api = useData();
  const client = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(10);
  const [retained, setRetained] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [status, setStatus] = useState("");
  const list = useId();
  const root = useRef<HTMLDivElement>(null);
  const { data } = useQuery({
    queryKey: keys.imports(householdId),
    queryFn: () => api.imports(householdId),
    refetchOnMount: "always",
    refetchInterval: 30000,
  });
  const rows = (data ?? []).filter(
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
    if (!data?.length) return;
    if (!history) announce();
    void client.invalidateQueries({ queryKey: keys.stock(householdId) });
  }, [client, data, householdId, history]);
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
  return (
    <div ref={root} className="contents">
      <span role="status" aria-atomic="true" className="sr-only">
        {status}
      </span>
      {first && (
        <section className="flex flex-col gap-2 rounded-2xl bg-brand-soft p-3.5 text-ink tabular-nums">
          {history && <h3 className="text-base font-extrabold">{t("ebon.recent")}</h3>}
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
                row={row}
                retain={() => setRetained((old) => [...old, row.id])}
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
        </section>
      )}
    </div>
  );
}

function Entry({
  householdId,
  history,
  row,
  retain,
  dismiss,
  announce,
}: Props & {
  row: ImportedEbon;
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
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [limit, setLimit] = useState(0);
  const change = useMutation({
    mutationFn: (kind: "undo" | "dismiss" | "seen") =>
      api.changeImport(householdId, row.id, kind === "undo" ? "undo" : "dismiss"),
    retry: false,
    onSuccess: (_, kind) => {
      if (kind !== "undo") {
        client.setQueryData<ImportedEbon[]>(keys.imports(householdId), (old) =>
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
    limit > 0 ||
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
  return (
    <article
      ref={ref}
      className="flex flex-col gap-2 border-divider border-t py-2 first:border-0 first:pt-0 last:pb-0"
      onKeyDown={(event) => {
        if (event.key === "Escape" && limit) {
          setLimit(0);
          trigger.current?.focus();
        }
      }}
    >
      <div className="flex items-start gap-2 text-[15px] font-extrabold wrap-anywhere">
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
              <p className="text-[13px] font-semibold text-ink-2">
                {t("ebon.until", {
                  deadline: new Date(row.deadline).toLocaleString(language, {
                    dateStyle: "medium",
                    timeStyle: "short",
                  }),
                })}
              </p>
            )
          )}
          <div className="flex flex-wrap gap-2">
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
              ref={trigger}
              aria-expanded={limit > 0}
              aria-controls={id}
              className={action}
              onClick={() => setLimit(limit ? 0 : 10)}
            >
              {limit ? t("ebon.less") : t("ebon.view")}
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
          </div>
          {change.isError && !stale && (
            <p role="alert" className="text-sm text-danger-ink">
              {t("ebon.retry")}
            </p>
          )}
          <div id={id} hidden={!limit}>
            <ul className="flex flex-col gap-2 text-sm font-semibold">
              {row.items.slice(0, limit).map((item) => (
                <li className="flex flex-wrap justify-between gap-2" key={item.event_id}>
                  <span className="wrap-anywhere">
                    {item.units} × {item.name}
                  </span>
                  <span className="text-ink-2">
                    {item.expires_on
                      ? new Date(item.expires_on).toLocaleDateString(language, { timeZone: "UTC" })
                      : t("ebon.noDate")}
                  </span>
                </li>
              ))}
            </ul>
            {limit < row.items.length && (
              <button type="button" className={action} onClick={() => setLimit(limit + 10)}>
                {t("ebon.more")}
              </button>
            )}
          </div>
        </>
      )}
    </article>
  );
}
