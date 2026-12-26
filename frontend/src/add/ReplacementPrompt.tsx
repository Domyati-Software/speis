import type { Ref } from "react";
import { useTranslation } from "react-i18next";
import { answerToastMessage } from "../ui/CheckParts";
import { answerCommand } from "../ui/checkSession";
import { nameIn } from "../ui/messageName";
import { formatDayMonth, type StockItem } from "../ui/model";
import { Tile, useLanguage, useLotName } from "../ui/parts";
import { useUndoable } from "../ui/toast";

const ANSWER = "pressable action-inline grow px-2.5 @lg:grow-0";

/**
 * "Still have the open Milch from 3 Dec?" under a food that was just bought again. Each answer is
 * one stock command with undo. No answer leaves the lot as it is, for the fridge check to ask.
 */
export function ReplacementPrompt({
  householdId,
  item,
  illustrated = false,
  onAnswer,
  className = "",
  ref,
}: {
  ref?: Ref<HTMLFieldSetElement>;
  householdId: string;
  /** The older lot the purchase probably replaced. */
  item: StockItem;
  /** Leads with the food's tile, where no row above shows the food already. */
  illustrated?: boolean;
  /** Gets the id of the command an answer sends. */
  onAnswer?: (commandId: string) => void;
  className?: string;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const lotName = useLotName();
  const undoable = useUndoable(householdId);
  const name = lotName(item, item.variant);
  const question = t(item.openedOn !== null ? "add.replaced.askOpen" : "add.replaced.ask", {
    name,
    date: formatDayMonth(item.addedOn, language),
  });

  const answer = (kind: "still" | "eaten" | "discarded") => {
    const { command, effect } = answerCommand(item, kind);
    onAnswer?.(command.id);
    undoable(
      command,
      effect.kind === "still"
        ? t("add.replaced.kept", { name: nameIn(name) })
        : answerToastMessage(t, name, item, effect),
    );
  };

  return (
    <fieldset
      ref={ref}
      data-motion
      className={`@container m-0 flex min-w-0 flex-col gap-2 border-0 p-0 ${className}`}
    >
      <legend
        className={`float-left w-full p-0 text-ink ${illustrated ? "mb-1 flex items-center gap-3 text-base font-extrabold leading-snug" : "mb-2 text-sm font-bold"}`}
      >
        {illustrated && (
          <span aria-hidden="true">
            <Tile
              short={item.short}
              icon={item.icon}
              variant={item.variant}
              tile={item.tile}
              homemade={item.homemade}
              size="xl"
            />
          </span>
        )}
        <span className="min-w-0 wrap-anywhere">{question}</span>
      </legend>
      {/* Three in one row, or "still there" above the two ways it can be gone. */}
      <div className="grid grid-cols-2 gap-2 @xs:flex">
        <button
          type="button"
          onClick={() => answer("still")}
          className={`${ANSWER} action-secondary col-span-2`}
        >
          {t("add.replaced.still")}
        </button>
        <button
          type="button"
          onClick={() => answer("eaten")}
          className={`${ANSWER} action-outline`}
        >
          {t("add.replaced.usedUp")}
        </button>
        <button
          type="button"
          onClick={() => answer("discarded")}
          data-tone="danger"
          className={`${ANSWER} action-outline`}
        >
          {t("add.replaced.thrown")}
        </button>
      </div>
    </fieldset>
  );
}
