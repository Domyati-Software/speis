import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { NewProduct, type NewProductAdd } from "../add/NewProduct";
import { storeName } from "../add/ReceiptStores";
import { creationCommands, forgetLinkCommand, relinkCommand } from "../data/commands";
import { codeTail, localDate } from "../data/map";
import { useHousehold } from "../data/queries";
import type { Command } from "../data/speis";
import { FixSearchSheet, GuessMark, useLinkWords } from "../ui/FixSheet";
import { Icon } from "../ui/Icon";
import { type FoodChoice, type RememberedLink, relativeDay } from "../ui/model";
import { Tile, useLanguage, useLotName, useName, useToday, useVariantLabel } from "../ui/parts";
import { SheetToast, useUndoable } from "../ui/toast";
import { VariantForm } from "../ui/VariantSheet";

/** "REWE" for a line, "…1621" for a code. */
function whereFrom(link: RememberedLink): string | null {
  if (link.source === "barcode") return codeTail(link.key);
  return link.store ? storeName(link.store) : null;
}

function useWhen(): (link: RememberedLink) => string {
  const { t } = useTranslation();
  const today = useToday();
  const language = useLanguage();
  return (link) => relativeDay(localDate(link.linkedAt), today, t, language);
}

function LinkTile({ link }: { link: RememberedLink }) {
  if (link.food)
    return (
      <Tile
        short={link.food.short}
        icon={link.food.icon}
        variant={link.variant}
        tile={link.food.tile}
        homemade={link.food.homemade}
      />
    );
  return (
    <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-chip text-ink-3">
      <Icon name="ban" />
    </span>
  );
}

/** "Salz · REWE · Anna, heute": what it becomes, where it is from, and who linked it when. */
export function LinkRow({ link, onOpen }: { link: RememberedLink; onOpen: () => void }) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const when = useWhen();
  const { label } = useLinkWords(link.name, link.store);
  const food = link.food
    ? lotName(link.food, link.variant !== label ? link.variant : null)
    : t("remembers.notFood");
  const where = whereFrom(link);
  const who = `${link.linkedBy?.name ?? t("remembers.formerMember")}, ${when(link)}`;
  const summary = [food, where, who].filter(Boolean).join(" · ");
  return (
    <li className="border-divider border-t first:border-t-0">
      <button
        type="button"
        onClick={onOpen}
        className="pressable hover-row flex min-h-16 w-full items-center gap-3 px-3.5 py-2.5 text-left"
      >
        <LinkTile link={link} />
        <span className="min-w-0 flex-1">
          <span title={label} className="block truncate text-base font-extrabold">
            {label}
          </span>
          <span className="flex min-w-0 items-start gap-1 text-[13px] font-semibold leading-snug text-ink-2">
            {link.source === "barcode" && (
              <Icon name="barcode" size={14} className="mt-[2px] shrink-0" />
            )}
            <span title={summary} className="min-w-0 line-clamp-2 [overflow-wrap:anywhere]">
              <b className="font-extrabold text-ink-3">{food}</b>
              {where && ` · ${where}`} · {who}
            </span>
          </span>
        </span>
        {!link.picked && <GuessMark />}
        <Icon name="chevronRight" className="shrink-0 text-ink-2" />
      </button>
    </li>
  );
}

export function SheetButton({
  icon,
  tone = "text-ink-3",
  onClick,
  children,
  hint,
  chevron = false,
}: {
  icon: Parameters<typeof Icon>[0]["name"];
  tone?: string;
  onClick: () => void;
  children: ReactNode;
  hint?: string;
  chevron?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="pressable hover-row flex min-h-14 items-center gap-3 rounded-2xl bg-card px-3.5 py-2.5 text-left text-base font-extrabold"
    >
      <Icon name={icon} className={`shrink-0 ${tone}`} />
      <span className={`min-w-0 flex-1 ${tone === "text-danger-ink" ? tone : ""}`}>
        <span className="block leading-snug [overflow-wrap:anywhere]">{children}</span>
        {hint && (
          <span className="mt-0.5 block text-[13px] font-semibold leading-snug text-ink-2 [overflow-wrap:anywhere]">
            {hint}
          </span>
        )}
      </span>
      {chevron && <Icon name="chevronRight" className="shrink-0 text-ink-2" />}
    </button>
  );
}

type SheetMode =
  | { kind: "menu" }
  | { kind: "search" }
  | { kind: "variant" }
  | { kind: "create"; name: string };

/**
 * A tap on a remembered code or line: what it becomes now, then the fixes. Each one changes the
 * link for the next scan or receipt, never stock already added, and offers undo.
 */
export function LinkSheet({
  householdId,
  link,
  onClose,
}: {
  householdId: string;
  link: RememberedLink;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  const lotName = useLotName();
  const variantLabel = useVariantLabel();
  const when = useWhen();
  const undoable = useUndoable(householdId);
  const locations = useHousehold(householdId).data?.locations ?? [];
  const [mode, setMode] = useState<SheetMode>({ kind: "menu" });
  const kind = t(`remembers.kind.${link.source}`);
  const { label: what, title } = useLinkWords(link.name, link.store);

  const act = (command: Command, message: string, before: Command[] = []) => {
    onClose();
    undoable(command, message, before);
  };
  const relinkTo = (food: FoodChoice) =>
    act(
      relinkCommand(link, food.id),
      t("remembers.relinked", { name: what, food: name(food.names) }),
    );
  const addNew = (product: NewProductAdd) =>
    act(
      relinkCommand(link, product.create.id),
      t("remembers.relinked", { name: what, food: product.create.name }),
      creationCommands(product),
    );

  if (mode.kind === "create") {
    return (
      <NewProduct
        householdId={householdId}
        barcode={null}
        initialName={mode.name}
        locations={locations}
        backLabel={t("common.back")}
        submitLabel={t("flows.manual.createAndUse")}
        showDate={false}
        onBack={() => setMode({ kind: "search" })}
        onPickExisting={relinkTo}
        onAdd={addNew}
      />
    );
  }

  if (mode.kind === "variant" && link.food) {
    const food = link.food;
    return (
      <VariantForm
        householdId={householdId}
        foodId={food.id}
        names={food.names}
        current={link.variant}
        onSave={(variant) =>
          act(
            relinkCommand(link, food.id, variant),
            t("remembers.relinked", { name: what, food: lotName(food, variant) }),
          )
        }
        onClose={() => setMode({ kind: "menu" })}
      />
    );
  }

  if (mode.kind === "search") {
    return (
      <FixSearchSheet
        householdId={householdId}
        title={title}
        hint={t(link.source === "barcode" ? "fix.hintCode" : "fix.hintLine")}
        onPick={relinkTo}
        onCreate={(initialName) => setMode({ kind: "create", name: initialName })}
        onClose={() => setMode({ kind: "menu" })}
      />
    );
  }

  const who = link.linkedBy?.name;
  const story = t(`remembers.${link.picked ? "picked" : "kept"}${who ? "" : "Nobody"}`, {
    name: who,
    when: when(link),
  });

  return (
    <Sheet label={what} onClose={onClose} above={<SheetToast />}>
      <div className="flex flex-col gap-3 overflow-y-auto">
        <div className="mx-1">
          <span className="text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
            {[kind, whereFrom(link)].filter(Boolean).join(" · ")}
          </span>
          <h2 className="m-0 mt-0.5 text-[21px] font-extrabold leading-tight [overflow-wrap:anywhere]">
            {what}
          </h2>
        </div>
        <div className="flex items-center gap-3 rounded-2xl bg-card p-3.5">
          <LinkTile link={link} />
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-extrabold uppercase tracking-[0.04em] text-ink-3">
              {t("remembers.becomes")}
            </span>
            <span className="mt-0.5 block text-xl font-extrabold leading-tight [overflow-wrap:anywhere]">
              {link.food ? lotName(link.food, link.variant) : t("remembers.notFood")}
            </span>
          </span>
          {!link.picked && <GuessMark />}
        </div>
        <p className="mx-1 my-0 text-sm font-semibold text-ink-2">{story}</p>
        <div className="flex flex-col gap-1.5">
          {!link.picked && link.food && (
            <SheetButton
              icon="check"
              tone="text-brand-ink"
              onClick={() =>
                act(
                  relinkCommand(link, link.food?.id ?? null),
                  t("remembers.confirmed", { name: what }),
                )
              }
            >
              {t("remembers.right")}
            </SheetButton>
          )}
          {link.food && (
            <SheetButton
              icon="pencil"
              tone="text-brand-ink"
              hint={variantLabel(link.food, link.variant)}
              chevron
              onClick={() => setMode({ kind: "variant" })}
            >
              {t("variant.change")}
            </SheetButton>
          )}
          <SheetButton
            icon="search"
            tone="text-brand-ink"
            chevron
            onClick={() => setMode({ kind: "search" })}
          >
            {link.food ? t("remembers.other") : t("remembers.isFood")}
          </SheetButton>
          {link.source === "receipt_line" && link.food && (
            <SheetButton
              icon="ban"
              onClick={() =>
                act(relinkCommand(link, null), t("remembers.notFoodNow", { name: what }))
              }
            >
              {t("remembers.notFood")}
            </SheetButton>
          )}
          <SheetButton
            icon="bin"
            tone="text-danger-ink"
            hint={t("remembers.forgetHint")}
            onClick={() => act(forgetLinkCommand(link), t("remembers.forgotten", { name: what }))}
          >
            {t("remembers.forget")}
          </SheetButton>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="pressable -mt-1 -mb-1 min-h-11 self-center rounded-xl px-2 text-sm font-extrabold text-brand-ink"
        >
          {t("common.cancel")}
        </button>
      </div>
    </Sheet>
  );
}
