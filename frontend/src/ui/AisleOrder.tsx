import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Sheet } from "../add/FoodSearch";
import { PrimaryButton } from "./parts";

export function AisleOrder({
  order,
  names,
  save,
}: {
  order: string[];
  names: Map<string, string>;
  save: (keys: string[]) => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string[]>();
  return (
    <>
      <button
        type="button"
        className="pressable min-h-11 rounded-xl px-2 text-sm font-bold text-brand-ink"
        onClick={() => setDraft(order)}
      >
        {t("shopping.order")}
      </button>
      {draft && (
        <Sheet label={t("shopping.order")} onClose={() => setDraft(undefined)}>
          <h2 className="text-xl font-extrabold">{t("shopping.order")}</h2>
          <div className="overflow-y-auto overscroll-contain">
            {draft.map((key, index) => (
              <div key={key} className="flex items-center gap-1 border-b border-line p-1">
                <span className="min-w-0 flex-1 break-words font-bold">{names.get(key)}</span>
                {[-1, 1].map((delta) => {
                  const target = index + delta;
                  const name = names.get(key) ?? key;
                  return (
                    <button
                      type="button"
                      key={delta}
                      className="pressable size-11 rounded-xl bg-chip text-xl disabled:opacity-40"
                      aria-label={
                        delta < 0 ? t("shopping.up", { name }) : t("shopping.down", { name })
                      }
                      disabled={!draft[target]}
                      onClick={() => {
                        const next = [...draft];
                        next.splice(index, 1);
                        next.splice(target, 0, key);
                        setDraft(next);
                      }}
                    >
                      {delta < 0 ? "↑" : "↓"}
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
          <PrimaryButton
            icon="check"
            onClick={() => {
              save(draft);
              setDraft(undefined);
            }}
          >
            {t("shopping.trip.done")}
          </PrimaryButton>
        </Sheet>
      )}
    </>
  );
}
