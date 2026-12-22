import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useCommands, useData, useFoodMap, useSpeis, useStock } from "../../../data/queries";
import { answerCommand } from "../../../ui/checkSession";
import { type Answer, answersFor, lotOf } from "../../../ui/firstCheckState";
import { Icon } from "../../../ui/Icon";
import type { StockItem } from "../../../ui/model";
import { LevelBars, Tile, useLotName } from "../../../ui/parts";
import { countLabel, showsTimes } from "../../../ui/StockCard";

type CheckOneSearch = { nudge?: string };

/** Where the booked check's push opens: that one lot, with one tap to say how it is. */
export const Route = createFileRoute("/h/$householdId/check-one")({
  validateSearch: (search: Record<string, unknown>): CheckOneSearch =>
    typeof search.nudge === "string" ? { nudge: search.nudge } : {},
  component: CheckOne,
});

type Answered = { answer: Answer; item: StockItem; commandId: string };

function CheckOne() {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  const { nudge } = Route.useSearch();
  const data = useData();
  // Opening it records when the check landed. The server keeps the first time.
  const landing = useQuery({
    queryKey: ["firstCheckLanding", householdId, nudge],
    queryFn: () => data.landFirstCheck(householdId, nudge ?? ""),
    enabled: nudge !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    retry: 1,
  });
  const stock = useStock(householdId).data;
  const { sync } = useSpeis();
  // Commands the server answered by putting their food on the shopping list. Undoing one takes
  // it off again, so only these may say the food went on the list.
  const [listing, setListing] = useState<ReadonlySet<string>>(new Set());
  useEffect(
    () =>
      sync.onResult((result) => {
        if (result.listed) setListing((ids) => new Set(ids).add(result.id));
      }),
    [sync],
  );
  const { send, undo } = useCommands(householdId);
  const lotName = useLotName();
  const foods = useFoodMap(householdId);
  const navigate = useNavigate();
  const [answered, setAnswered] = useState<Answered | null>(null);

  const home = () =>
    void navigate({ to: "/h/$householdId", params: { householdId }, replace: true });
  const lot = landing.data;
  const item = answered?.item ?? (lot && stock ? lotOf(stock, lot) : undefined);
  const name = item ? lotName(item, item.variant) : "";

  const answer = (kind: Answer) => {
    if (!item) return;
    const { command } = answerCommand(item, kind);
    send(command);
    setAnswered({ answer: kind, item, commandId: command.id });
  };
  const takeBack = () => {
    if (!answered) return;
    undo(answered.commandId);
    setAnswered(null);
  };

  let content: React.ReactNode;
  if (nudge === undefined || landing.isError) {
    content = <Message text={t("firstCheck.expired")} />;
  } else if (!lot || !stock) {
    content = <div className="h-[360px] animate-skeleton rounded-[28px] bg-card" />;
  } else if (!item) {
    const food = foods?.get(lot.food_id);
    const gone = food ? lotName(food, lot.variant) : "";
    content = <Message text={t("firstCheck.missing", { name: gone })} />;
  } else if (!answered) {
    content = <Ask item={item} name={name} onAnswer={answer} onSkip={home} />;
  } else {
    // "Less" can restock the food too, but only "gone" comes with an undo that takes it off.
    const listed = answered.answer === "gone" && listing.has(answered.commandId);
    content = (
      <Answered
        text={
          listed ? t("firstCheck.listed", { name }) : t(`firstCheck.${answered.answer}`, { name })
        }
        onUndo={answered.answer === "gone" ? takeBack : undefined}
      />
    );
  }

  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col gap-4 bg-canvas px-4 pt-[max(16px,env(safe-area-inset-top))] pb-[max(24px,env(safe-area-inset-bottom))]">
      <div className="flex items-center">
        <button
          type="button"
          aria-label={t("common.back")}
          onClick={home}
          className="pressable flex size-11 items-center justify-center rounded-full bg-track text-ink-3"
        >
          <Icon name="close" size={22} />
        </button>
      </div>
      {content}
      {answered && (
        <Link
          to="/h/$householdId"
          params={{ householdId }}
          replace
          className="pressable mt-auto flex min-h-14 items-center justify-center rounded-[18px] bg-brand text-[17px] font-extrabold text-white no-underline"
        >
          {t("flows.check.back")}
        </Link>
      )}
    </div>
  );
}

function Message({ text }: { text: string }) {
  const { t } = useTranslation();
  const { householdId } = Route.useParams();
  return (
    <div className="flex flex-col items-center gap-4 rounded-[28px] bg-card p-6 text-center">
      <p className="m-0 text-[17px] font-bold">{text}</p>
      <Link
        to="/h/$householdId"
        params={{ householdId }}
        replace
        className="pressable flex min-h-12 items-center px-4 font-extrabold text-brand-ink no-underline"
      >
        {t("flows.check.back")}
      </Link>
    </div>
  );
}

function Ask({
  item,
  name,
  onAnswer,
  onSkip,
}: {
  item: StockItem;
  name: string;
  onAnswer: (answer: Answer) => void;
  onSkip: () => void;
}) {
  const { t } = useTranslation();
  const looks = {
    still: { label: "check.still", icon: "check", className: "bg-brand text-white" },
    less: { label: "check.less", icon: "down", className: "bg-[#fcebcc] text-[#6b4100]" },
    gone: {
      label: "firstCheck.goneAnswer",
      icon: "close",
      className: "border-bar-off bg-card text-ink-3",
    },
  } as const;
  const answers = answersFor(item).map((answer) => ({ answer, ...looks[answer] }));
  return (
    <>
      <article className="flex flex-col items-center gap-3 rounded-[28px] bg-card p-6 text-center shadow-[0_8px_24px_rgba(30,38,33,.10)]">
        <Tile
          short={item.short}
          icon={item.icon}
          variant={item.variant}
          tile={item.tile}
          size="card"
          homemade={item.homemade}
          count={showsTimes(item) ? item.units : undefined}
        />
        <h1 className="m-0 text-[26px] font-extrabold">{t("firstCheck.title", { name })}</h1>
        <p className="m-0 text-[15px] font-semibold text-ink-2">{t("firstCheck.hint")}</p>
        <span className="inline-flex items-center gap-2 text-sm font-bold text-ink-3">
          {item.counted ? countLabel(t, item) : <LevelBars level={item.level} large />}
          {item.location.name}
        </span>
      </article>
      <div className="flex gap-2.5">
        {answers.map(({ answer, label, icon, className }) => (
          <button
            key={answer}
            type="button"
            onClick={() => onAnswer(answer)}
            className={`pressable flex min-h-[88px] flex-1 flex-col items-center justify-center gap-1.5 rounded-[20px] border-2 border-transparent text-base font-extrabold ${className}`}
          >
            <Icon name={icon} size={26} />
            {t(label)}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={onSkip}
        className="pressable min-h-12 self-center px-3 text-[15px] font-extrabold text-ink-2"
      >
        {t("firstCheck.skip")}
      </button>
    </>
  );
}

function Answered({ text, onUndo }: { text: string; onUndo?: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-3 rounded-[20px] bg-card p-4">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
        <Icon name="check" />
      </span>
      <p role="status" className="m-0 min-w-0 flex-1 font-extrabold">
        {text}
      </p>
      {onUndo && (
        <button
          type="button"
          onClick={onUndo}
          className="pressable min-h-11 px-1 text-sm font-extrabold text-brand-ink"
        >
          {t("common.undo")}
        </button>
      )}
    </div>
  );
}
