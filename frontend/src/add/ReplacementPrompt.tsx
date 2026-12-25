import { useTranslation } from "react-i18next";
import { answerToastMessage } from "../ui/CheckParts";
import { answerCommand } from "../ui/checkSession";
import { nameIn } from "../ui/messageName";
import { formatDayMonth, type StockItem } from "../ui/model";
import { useLanguage, useLotName } from "../ui/parts";
import { useUndoable } from "../ui/toast";

const ANSWER = "pressable action-inline px-2.5";

/**
 * "Still have the open Milch from 3 Dec?" under a food that was just bought again. Each answer is
 * one stock command with undo. No answer leaves the lot as it is, for the fridge check to ask.
 */
export function ReplacementPrompt({
  householdId,
  item,
  className = "",
}: {
  householdId: string;
  /** The older lot the purchase probably replaced. */
  item: StockItem;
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
    undoable(
      command,
      effect.kind === "still"
        ? t("add.replaced.kept", { name: nameIn(name) })
        : answerToastMessage(t, name, item, effect),
    );
  };

  return (
    <fieldset data-motion className={`m-0 flex min-w-0 flex-col gap-2 border-0 p-0 ${className}`}>
      <legend className="float-left mb-2 w-full p-0 text-sm font-bold text-ink">{question}</legend>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => answer("still")}
          className={`${ANSWER} action-secondary`}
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
