import {
  Component,
  createRef,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { ShoppingItem } from "./model";
import { TabPage } from "./Page";
import { useOnline } from "./useOnline";

export function duringInteraction(before: ShoppingItem[], latest: ShoppingItem[]) {
  const byId = new Map(latest.map((item) => [item.id, item]));
  return before.map((item) => {
    const update = byId.get(item.id);
    return update ? { ...item, units: update.units, claimedBy: update.claimedBy } : item;
  });
}

export function useStableList(items: ShoppingItem[] | undefined, local: boolean) {
  const [busy, setBusy] = useState(false);
  const stable = useRef<ShoppingItem[]>([]);
  useEffect(() => {
    let touching = false;
    let timer: number;
    function editing() {
      // ShoppingAdd keeps focus after submission. An empty field must not
      // block incoming items until the shopper dismisses the keyboard.
      return (
        document.querySelector("[role=dialog]") ||
        document.activeElement?.matches("[role=combobox]:not(:placeholder-shown)")
      );
    }
    function settle() {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!touching && !editing()) setBusy(false);
      }, 180);
    }
    function start() {
      touching = true;
      setBusy(true);
    }
    function end() {
      touching = false;
      settle();
    }
    function scroll() {
      setBusy(true);
      settle();
    }
    function edit() {
      if (editing()) setBusy(true);
      settle();
    }
    document.addEventListener("input", edit);
    document.addEventListener("submit", settle);
    window.addEventListener("pointerdown", start);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("scroll", scroll);
    document.addEventListener("focusin", edit);
    document.addEventListener("focusout", settle);
    return () => {
      document.removeEventListener("input", edit);
      document.removeEventListener("submit", settle);
      window.removeEventListener("pointerdown", start);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("scroll", scroll);
      document.removeEventListener("focusin", edit);
      document.removeEventListener("focusout", settle);
      clearTimeout(timer);
    };
  }, []);
  const defer = busy && !local && stable.current.length > 0;
  useLayoutEffect(() => {
    if (!defer && items) stable.current = items;
  }, [items, defer]);
  return defer && items ? duringInteraction(stable.current, items) : items;
}

export function changes(before: ShoppingItem[], after: ShoppingItem[]) {
  const old = new Map(before.map((item) => [item.id, item]));
  const result = [];
  for (const item of after) {
    const prev = old.get(item.id);
    old.delete(item.id);
    if (
      !prev ||
      prev.units !== item.units ||
      prev.checked !== item.checked ||
      prev.claimedBy?.id !== item.claimedBy?.id
    )
      result.push({ item, added: !prev });
  }
  for (const item of old.values()) result.push({ item, added: false });
  return result;
}

export function useLiveChanges(items: ShoppingItem[] | undefined, local: boolean) {
  const previous = useRef(items);
  const batch = useRef(new Map<string, ReturnType<typeof changes>[number]>());
  const timer = useRef<number>(undefined);
  const [notice, setNotice] = useState<ReturnType<typeof changes>>([]);
  const [highlight, setHighlight] = useState<string[]>([]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  useEffect(() => {
    const before = previous.current;
    previous.current = items;
    if (!before || !items || local) return;
    const delta = changes(before, items);
    if (!delta.length) return;
    for (const entry of delta) batch.current.set(entry.item.id, entry);
    setHighlight([...batch.current.keys()]);
    if (timer.current === undefined)
      timer.current = window.setTimeout(() => {
        setNotice([...batch.current.values()]);
        batch.current.clear();
        timer.current = undefined;
      }, 500);
  }, [items, local]);
  useEffect(() => {
    if (!highlight.length) return;
    const timer = window.setTimeout(() => setHighlight([]), 2000);
    return () => clearTimeout(timer);
  }, [highlight]);
  return { notice, highlight };
}

/** What the others just changed. A tap goes to the entry. */
export function LiveNotice({
  notice,
  items,
}: {
  notice: ReturnType<typeof changes>;
  items: ShoppingItem[];
}) {
  const { t } = useTranslation();
  const online = useOnline();
  const first = notice[0];
  const message = !online
    ? t("shopping.disconnected")
    : first && notice.length === 1 && first.added
      ? t("shopping.liveAdded", { name: first.item.name })
      : first
        ? t("shopping.changes", { count: notice.length })
        : "";
  const target = notice.find(({ item }) => items.some((row) => row.id === item.id));
  const show = () => {
    const row = Array.from(document.querySelectorAll<HTMLElement>("[data-shopping]")).find(
      (row) => row.dataset.shopping === target?.item.id,
    );
    row?.querySelector<HTMLInputElement>("input[type=checkbox]")?.focus({ preventScroll: true });
  };
  return (
    <>
      <button
        type="button"
        disabled={!target || !online}
        className="pressable h-11 w-full truncate empty:hidden rounded-xl px-2 text-sm font-bold text-brand-ink enabled:bg-brand-soft"
        onClick={show}
      >
        {message}
      </button>
      <span className="sr-only" role="status" aria-atomic="true">
        {message}
      </span>
    </>
  );
}

type Position = { id: string; top: number };
export function anchorDelta(before: Position[], after: Position[]) {
  const positions = new Map(after.map((row) => [row.id, row.top]));
  for (const row of before) {
    const top = positions.get(row.id);
    if (top !== undefined) return top - row.top;
  }
  return 0;
}

// React calls getSnapshotBeforeUpdate before any child moves, even on a grouped reorder.
export class AnchoredShopping extends Component<{ children: ReactNode; local: boolean }> {
  root = createRef<HTMLDivElement>();
  rows() {
    return Array.from(this.root.current?.querySelectorAll<HTMLElement>("[data-shopping]") ?? []);
  }
  getSnapshotBeforeUpdate() {
    const rows = this.rows();
    const focus = rows.findIndex((row) => row.contains(document.activeElement));
    const top =
      this.root.current?.querySelector("[data-live]")?.getBoundingClientRect().bottom ?? 0;
    const visible =
      window.scrollY > 0 && !this.props.local
        ? rows.flatMap((row) => {
            const rect = row.getBoundingClientRect();
            return rect.bottom > top && rect.top < window.innerHeight
              ? [{ id: row.dataset.shopping ?? "", top: rect.top }]
              : [];
          })
        : [];
    return { visible, focus, id: rows[focus]?.dataset.shopping };
  }
  componentDidUpdate(
    _: unknown,
    __: unknown,
    snapshot: ReturnType<AnchoredShopping["getSnapshotBeforeUpdate"]>,
  ) {
    const { visible, focus, id } = snapshot;
    if (!visible.length && focus < 0) return;
    const rows = this.rows();
    if (visible.length) {
      const delta = anchorDelta(
        visible,
        rows.map((row) => ({
          id: row.dataset.shopping ?? "",
          top: row.getBoundingClientRect().top,
        })),
      );
      if (delta) window.scrollBy({ top: delta, behavior: "instant" });
    }
    if (focus >= 0 && document.activeElement === document.body) {
      const row = rows.find((row) => row.dataset.shopping === id) ?? rows[focus];
      (
        row?.querySelector<HTMLInputElement>("input[type=checkbox]") ??
        this.root.current?.querySelector<HTMLInputElement>("[role=combobox]")
      )?.focus({ preventScroll: true });
    }
  }
  render() {
    return (
      <TabPage
        width="narrow"
        ref={this.root}
        className="min-h-[calc(100dvh-10rem-env(safe-area-inset-bottom)-env(safe-area-inset-top))] [overflow-anchor:none]"
      >
        {this.props.children}
      </TabPage>
    );
  }
}
