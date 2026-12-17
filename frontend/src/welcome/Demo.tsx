import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ReceiptList } from "../add/ReceiptList";
import { type ReceiptReview, receipt, receiptReview } from "../add/receipt";
import type { UnpackContext } from "../add/unpack";
import { newId, nowIso } from "../data/commands";
import { useFoods, useHousehold } from "../data/queries";
import { Icon } from "../ui/Icon";
import type { Receipt } from "../ui/model";
import { PrimaryButton, SectionTitle, Tile, useLanguage, useName, useToday } from "../ui/parts";
import { demoReceipt, type Taught, taughtLines } from "./demoReceipt";
import { Heading, Page, type Progress, Quiet } from "./WelcomePage";

/** Where the demo is. Nothing it holds ever leaves this screen. */
type Phase =
  | { kind: "intro" }
  | { kind: "review"; review: ReceiptReview }
  | { kind: "learned"; taught: readonly Taught[] };

/**
 * A sample shop the newcomer fixes in the real receipt review: Speis read one line wrong and did
 * not know another. The review runs on the same reducer as a real receipt, but nothing is ever
 * committed, so no command is sent and the stock stays as it was.
 */
export function Demo({
  householdId,
  progress,
  onDone,
  onBack,
}: {
  householdId: string;
  progress: Progress;
  onDone: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const foods = useFoods(householdId).data;
  const household = useHousehold(householdId).data;
  const today = useToday();
  const sample = useMemo(
    () => (foods ? demoReceipt(foods, language) : undefined),
    [foods, language],
  );
  const context = useMemo<UnpackContext | undefined>(
    () => household && { locations: household.locations, today, newId, now: nowIso },
    [household, today],
  );
  const [phase, setPhase] = useState<Phase>({ kind: "intro" });
  const skip = useEffectEvent(onDone);
  useEffect(() => {
    if (sample === null) skip();
  }, [sample]);

  if (phase.kind === "review" && sample && context && household) {
    return (
      <ReceiptList
        rows={phase.review.rows}
        pendingCreates={phase.review.pendingCreates}
        missing={null}
        householdId={householdId}
        locations={household.locations}
        notice={t("flows.welcome.demo.notice")}
        finishLabel={t("flows.welcome.demo.finish")}
        onChange={(event) =>
          setPhase((now) =>
            now.kind === "review" ? { ...now, review: receipt(now.review, event, context) } : now,
          )
        }
        onAdd={() => setPhase({ kind: "learned", taught: taughtLines(sample, phase.review) })}
        onClose={() => setPhase({ kind: "intro" })}
      />
    );
  }

  if (phase.kind === "learned") {
    return <Learned taught={phase.taught} progress={progress} onDone={onDone} />;
  }

  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={
        <>
          <PrimaryButton
            size="lg"
            icon="receipt"
            disabled={!sample || !context}
            onClick={() =>
              sample &&
              context &&
              setPhase({ kind: "review", review: receiptReview(sample, context) })
            }
          >
            {t("flows.welcome.demo.read")}
          </PrimaryButton>
          <Quiet onClick={onDone}>{t("flows.welcome.demo.skip")}</Quiet>
        </>
      }
    >
      <Heading title={t("flows.welcome.demo.title")} body={t("flows.welcome.demo.body")} />
      {sample && <PaperReceipt sample={sample} />}
    </Page>
  );
}

/** What the person changed on the sample, and what Speis does with such a fix on a real receipt. */
export function Learned({
  taught,
  progress,
  onDone,
}: {
  taught: readonly Taught[];
  progress: Progress;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const name = useName();
  return (
    <Page
      progress={progress}
      footer={<PrimaryButton onClick={onDone}>{t("flows.welcome.demo.next")}</PrimaryButton>}
    >
      <Heading
        title={t("flows.welcome.demo.learnedTitle")}
        body={t("flows.welcome.demo.learnedBody")}
      />
      {taught.length > 0 && (
        <div className="flex flex-col gap-2">
          <SectionTitle>{t("flows.welcome.demo.taught")}</SectionTitle>
          <ul className="m-0 flex list-none flex-col rounded-2xl bg-card p-0 [&>li+li]:border-divider [&>li+li]:border-t">
            {taught.map(({ printed, food }) => (
              <li key={printed} className="flex flex-col gap-1.5 px-3.5 py-3">
                <span className="break-words font-mono text-[13px] text-ink-2">{printed}</span>
                <span className="flex items-center gap-2.5">
                  <Icon name="down" size={16} className="shrink-0 text-ink-3" />
                  {food ? (
                    <>
                      <Tile
                        short={food.short}
                        icon={food.icon}
                        tile={food.tile}
                        size="md"
                        homemade={food.homemade}
                      />
                      <span className="font-extrabold">{name(food.names)}</span>
                    </>
                  ) : (
                    <span className="font-extrabold text-ink-2">{t("add.receipt.notFood")}</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="m-0 text-[13px] font-semibold text-ink-3">{t("flows.welcome.demo.practice")}</p>
    </Page>
  );
}

function ReceiptEdge({ flip = false }: { flip?: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 240 8"
      preserveAspectRatio="none"
      className={`block h-2 w-full text-[#f8f4ea] ${flip ? "rotate-180" : ""}`}
    >
      <path
        fill="currentColor"
        d="M0 8 L6 1 L12 8 L18 1 L24 8 L30 1 L36 8 L42 1 L48 8 L54 1 L60 8 L66 1 L72 8 L78 1 L84 8 L90 1 L96 8 L102 1 L108 8 L114 1 L120 8 L126 1 L132 8 L138 1 L144 8 L150 1 L156 8 L162 1 L168 8 L174 1 L180 8 L186 1 L192 8 L198 1 L204 8 L210 1 L216 8 L222 1 L228 8 L234 1 L240 8 Z"
      />
    </svg>
  );
}

/** The sample as a slip of paper, its lines as printed. */
function PaperReceipt({ sample }: { sample: Receipt }) {
  const { t } = useTranslation();
  const language = useLanguage();
  const amount = new Intl.NumberFormat(language, { minimumFractionDigits: 2 });
  const price = (cents: number) => amount.format(cents / 100);
  const total = sample.items.reduce((sum, item) => sum + (item.unitPriceCents ?? 0), 0);
  return (
    <div
      role="img"
      aria-label={t("flows.welcome.demo.receiptLabel")}
      className="mx-auto w-full max-w-[290px] drop-shadow-[0_6px_14px_rgba(0,0,0,.22)]"
    >
      <ReceiptEdge />
      <div className="bg-[#f8f4ea] px-4 py-2.5 font-mono text-[#1f2421]">
        <div className="text-center text-[11px] font-bold uppercase tracking-[0.14em] text-[#4c544f]">
          {t("flows.welcome.demo.receiptHeader")}
        </div>
        <div className="my-1.5 border-t border-dashed border-[#c7c0b0]" />
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[11.5px] leading-snug">
          {sample.items.map((item) => (
            <li key={item.name} className="flex items-center justify-between gap-2">
              <span className="truncate">{item.name}</span>
              <span className="shrink-0 tabular-nums">{price(item.unitPriceCents ?? 0)}</span>
            </li>
          ))}
        </ul>
        <div className="my-1.5 border-t border-dashed border-[#c7c0b0]" />
        <div className="flex items-center justify-between text-[11.5px] font-bold">
          <span>{t("flows.welcome.demo.receiptTotal")}</span>
          <span className="tabular-nums">{price(total)}</span>
        </div>
      </div>
      <ReceiptEdge flip />
    </div>
  );
}
