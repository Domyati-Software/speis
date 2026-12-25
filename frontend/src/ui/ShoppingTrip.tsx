import { useTranslation } from "react-i18next";
import { Icon } from "./Icon";
import type { ShoppingTrip } from "./model";
import { AvatarStack, PrimaryButton, useLanguage } from "./parts";
import { Sheet } from "./Sheet";

/** Who is at the store and since when, in words. Null while nobody is. */
export function useTripLine(trips: ShoppingTrip[]): string | null {
  const { t } = useTranslation();
  const language = useLanguage();
  const first = trips[0];
  if (!first) return null;
  const others = trips.filter((trip) => !trip.member.isYou);
  const time = new Date(first.startedAt).toLocaleTimeString(language, {
    hour: "2-digit",
    minute: "2-digit",
  });
  if (others.length === 0) return t("shopping.trip.you", { time });
  const names = new Intl.ListFormat(language, { type: "conjunction" }).format(
    others.map((other) => other.member.name),
  );
  return others.length < trips.length
    ? t("shopping.trip.othersWithYou", { names, time })
    : t("shopping.trip.others", { names, time, count: others.length });
}

/** "Anna ist einkaufen, seit 17:40" for everyone, with Fertig for the shopper. Without a trip
 * of your own, starting one. */
export function TripBar({
  trips,
  online,
  alone,
  busy,
  onStart,
  onEnd,
}: {
  trips: ShoppingTrip[];
  online: boolean;
  alone: boolean;
  busy: boolean;
  onStart: () => void;
  onEnd: () => void;
}) {
  const { t } = useTranslation();
  const line = useTripLine(trips);
  const startButton = (
    <button
      type="button"
      disabled={!online || busy}
      onClick={onStart}
      className="pressable action-outline action-compact w-full disabled:border-line disabled:text-ink-2"
    >
      <Icon name="basket" size={20} />
      {online ? t("shopping.trip.start") : t("shopping.trip.offline")}
    </button>
  );
  if (!line) {
    return (
      <div className="flex flex-col gap-1.5">
        {startButton}
        <span className="mx-1 text-note font-semibold text-ink-2">
          {t(alone ? "shopping.trip.aloneHint" : "shopping.trip.startHint")}
        </span>
      </div>
    );
  }
  const mine = trips.some((trip) => trip.member.isYou);
  return (
    <section
      aria-label={line}
      className="flex flex-col gap-2.5 rounded-2xl bg-basket p-3 animate-[fade-in_150ms_ease-out]"
    >
      <div className="flex items-center gap-2.5">
        <AvatarStack members={trips.map((shopper) => shopper.member)} />
        <div className="min-w-0 flex-1 text-control font-extrabold leading-tight text-brand-ink">
          {line}
          <span className="mt-0.5 block text-xs font-semibold text-ink-2">
            {t("shopping.trip.joinHint")}
          </span>
        </div>
        {mine && (
          <button
            type="button"
            disabled={busy}
            onClick={onEnd}
            className="pressable action-primary action-inline shrink-0"
          >
            <Icon name="check" size={18} />
            {t("shopping.trip.done")}
          </button>
        )}
      </div>
      {!mine && startButton}
    </section>
  );
}

/** Asked once when an entry goes in the basket and you have no trip running. */
export function TripQuestion({ onYes, onNo }: { onYes: () => void; onNo: () => void }) {
  const { t } = useTranslation();
  return (
    <Sheet
      title={t("shopping.trip.ask")}
      subtitle={t("shopping.trip.askBody")}
      lead={
        <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-basket text-brand-ink">
          <Icon name="basket" size={24} />
        </span>
      }
      onClose={onNo}
    >
      <PrimaryButton icon="check" onClick={onYes}>
        {t("shopping.trip.yes")}
      </PrimaryButton>
      <button
        type="button"
        onClick={onNo}
        data-tone="quiet"
        className="pressable action-text text-base -mx-2"
      >
        {t("shopping.trip.no")}
      </button>
    </Sheet>
  );
}
