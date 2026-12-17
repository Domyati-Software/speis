import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ReceiptList } from "../add/ReceiptList";
import { type ReceiptReview, receipt, receiptReview } from "../add/receipt";
import type { UnpackContext } from "../add/unpack";
import { newId, nowIso } from "../data/commands";
import { Icon } from "../ui/Icon";
import type { Location, Receipt } from "../ui/model";
import { PrimaryButton, Tile, useLanguage, useLotName, useToday } from "../ui/parts";
import {
  CATALOG,
  NEW_FOOD,
  nextLesson,
  type Sample,
  type Taught,
  taughtLines,
} from "./demoReceipt";
import { ScanRecap, SpongeIcon } from "./ScanRecap";
import { Heading, Page, type Progress, Quiet } from "./WelcomePage";

const SCAN_MS = 1200;

/** Where the demo is. Nothing it holds ever leaves this screen. */
type Phase =
  | { kind: "intro" }
  | { kind: "scanning"; read: Sample }
  | { kind: "review"; read: Sample; review: ReceiptReview }
  | { kind: "learned" | "formats"; taught: readonly Taught[] };

/**
 * A sample shop the newcomer fixes in the real receipt review: Speis read one line wrong and left
 * three unmatched. The review runs on the same reducer as a real receipt, but nothing is ever
 * committed, so no command is sent and the stock stays as it was.
 */
export function Demo({
  householdId,
  sample,
  locations,
  progress,
  onDone,
  onBack,
}: {
  householdId: string;
  /** Undefined while the foods load. */
  sample: Sample | undefined;
  locations: readonly Location[];
  progress: Progress;
  onDone: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const today = useToday();
  const language = useLanguage();
  const context = useMemo<UnpackContext>(
    () => ({ locations, today, newId, now: nowIso }),
    [locations, today],
  );
  const [phase, setPhase] = useState<Phase>({ kind: "intro" });

  useEffect(() => {
    if (phase.kind !== "scanning") return;
    const { read } = phase;
    const timer = window.setTimeout(
      () => {
        setPhase({
          kind: "review",
          read,
          review: receiptReview(read, context),
        });
      },
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : SCAN_MS,
    );
    return () => window.clearTimeout(timer);
  }, [phase, context]);

  if (phase.kind === "review") {
    const lesson = nextLesson(phase.read, phase.review);
    const instructions = {
      feta: {
        kind: "pick",
        title: t("flows.welcome.demo.unknownTitle"),
        tapHere: t("flows.welcome.demo.unknownTap"),
        action: t("flows.welcome.demo.unknown"),
        foodId: CATALOG.feta,
        retry: t("flows.welcome.demo.unknownRetry"),
      },
      grapes: {
        kind: "create",
        ...NEW_FOOD[language],
        title: t("flows.welcome.demo.createTitle"),
        action: t("flows.welcome.demo.createAction"),
        tapHere: t("flows.welcome.demo.createTap"),
        retry: t("flows.welcome.demo.createRetry"),
        hint: t("flows.welcome.demo.varietyHint"),
      },
      sponge: {
        kind: "exclude",
        title: t("flows.welcome.demo.nonFoodTitle"),
        action: t("flows.welcome.demo.nonFoodAction"),
      },
      ham: {
        kind: "pick",
        title: t("flows.welcome.demo.guessedTitle"),
        tapHere: t("flows.welcome.demo.guessedTap"),
        action: t("flows.welcome.demo.guessed"),
        foodId: CATALOG.ham,
        retry: t("flows.welcome.demo.guessedRetry"),
      },
    } as const;

    return (
      <ReceiptList
        rows={phase.review.rows}
        pendingCreates={phase.review.pendingCreates}
        missing={null}
        householdId={householdId}
        locations={locations}
        guide={{
          title: t("flows.welcome.demo.reviewTitle"),
          body: t("flows.welcome.demo.reviewBody"),
          start: t("flows.welcome.demo.reviewStart"),
          skip: t("flows.welcome.demo.skipGuide"),
          current: lesson && { index: lesson.index, ...instructions[lesson.key] },
        }}
        finish={{
          label: t("flows.welcome.demo.finish"),
          anyway: t("flows.welcome.demo.finish"),
          icon: "check",
        }}
        onChange={(event) => {
          const edit =
            event.type === "pick" &&
            phase.read.items[event.index]?.key === "grapes" &&
            event.create?.name === NEW_FOOD[language].name
              ? { ...event, food: { ...event.food, icon: "grape" as const } }
              : event;
          setPhase((now) =>
            now.kind === "review" ? { ...now, review: receipt(now.review, edit, context) } : now,
          );
        }}
        onAdd={() =>
          setPhase({
            kind: "learned",
            taught: taughtLines(phase.read, phase.review),
          })
        }
        onClose={() => setPhase({ kind: "intro" })}
      />
    );
  }

  if (phase.kind === "learned") {
    return (
      <Learned
        taught={phase.taught}
        progress={progress}
        onDone={() => setPhase({ kind: "formats", taught: phase.taught })}
      />
    );
  }

  if (phase.kind === "formats") {
    return (
      <ReceiptFormats
        progress={progress}
        onBack={() => setPhase({ kind: "learned", taught: phase.taught })}
        onDone={onDone}
      />
    );
  }

  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={
        <>
          <PrimaryButton
            size="lg"
            icon="scan"
            disabled={!sample || phase.kind === "scanning"}
            onClick={() => sample && setPhase({ kind: "scanning", read: sample })}
          >
            {phase.kind === "scanning"
              ? t("flows.welcome.demo.scanning")
              : t("flows.welcome.demo.scan")}
          </PrimaryButton>
          <Quiet onClick={onDone}>{t("flows.welcome.demo.skip")}</Quiet>
        </>
      }
    >
      <Heading title={t("flows.welcome.demo.title")} body={t("flows.welcome.demo.body")} />
      <div className="relative my-auto overflow-hidden rounded-3xl bg-brand-soft p-5">
        {sample && <PaperReceipt sample={sample} />}
        {phase.kind === "scanning" && (
          <div
            aria-hidden="true"
            className="receipt-beam pointer-events-none absolute inset-x-3 inset-y-4"
            style={{ animationDuration: `${SCAN_MS}ms` }}
          />
        )}
      </div>
    </Page>
  );
}

function ReceiptFormats({
  progress,
  onBack,
  onDone,
}: {
  progress: Progress;
  onBack: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const formats = [
    {
      icon: "camera",
      title: t("landing.ereceipts.ocrTitle"),
      body: t("flows.welcome.demo.photoBody"),
    },
    {
      icon: "receipt",
      title: t("landing.ereceipts.pdfTitle"),
      body: t("landing.ereceipts.pdfBody"),
    },
    {
      icon: "mail",
      title: t("landing.ereceipts.mailTitle"),
      body: t("landing.ereceipts.mailBody"),
    },
  ] as const;
  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={<PrimaryButton onClick={onDone}>{t("flows.welcome.demo.next")}</PrimaryButton>}
    >
      <Heading
        title={t("flows.welcome.demo.formatsTitle")}
        body={t("flows.welcome.demo.formatsBody")}
      />
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {formats.map(({ icon, title, body }) => (
          <li key={icon} className="flex items-start gap-3 rounded-2xl bg-card p-3.5">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink">
              <Icon name={icon} size={22} />
            </span>
            <div>
              <h2 className="m-0 text-base font-extrabold">{title}</h2>
              <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">{body}</p>
            </div>
          </li>
        ))}
      </ul>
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
  const lotName = useLotName();
  const steps = [
    {
      title: t("flows.welcome.demo.matchTitle"),
      body: t("flows.welcome.demo.matchBody"),
      fixes: taught.filter(
        (line) => line.original === "unknown" && line.food && line.key !== "grapes",
      ),
    },
    {
      title: t("flows.welcome.demo.checkTitle"),
      body: t("flows.welcome.demo.checkBody"),
      fixes: taught.filter((line) => line.food && line.original === "suggested"),
    },
    {
      title: t("flows.welcome.demo.newTitle"),
      body: t("flows.welcome.demo.newBody"),
      fixes: taught.filter((line) => line.food && line.key === "grapes"),
    },
    {
      title: t("flows.welcome.demo.nonFoodTitle"),
      body: t("flows.welcome.demo.nonFoodBody"),
      fixes: taught.filter((line) => !line.food),
    },
    {
      title: t("flows.welcome.demo.addTitle"),
      body: t("flows.welcome.demo.addBody"),
      fixes: taught.filter((line) => line.food && line.original === "known"),
    },
  ];
  return (
    <Page
      progress={progress}
      footer={<PrimaryButton onClick={onDone}>{t("flows.welcome.demo.next")}</PrimaryButton>}
    >
      <section className="rounded-3xl border border-line bg-[linear-gradient(var(--brand-soft),var(--card)_330px)] px-4 py-4 text-ink">
        <ScanRecap taught={taught} />
        <h2 className="mt-3 mb-4 text-lg font-extrabold text-brand-ink">
          {t("flows.welcome.demo.checklist")}
        </h2>
        <ol className="m-0 list-none p-0">
          {steps.map(({ title, body, fixes }, index) => (
            <li
              key={title}
              className="relative flex items-start gap-3 pb-5 before:absolute before:inset-y-0 before:left-4 before:w-px before:bg-brand-ink/25 last:pb-0 last:before:hidden"
            >
              <span
                aria-hidden="true"
                className="relative flex size-8 shrink-0 items-center justify-center rounded-full bg-brand-soft font-extrabold text-brand-ink"
              >
                {index + 1}
              </span>
              <div className="min-w-0 flex-1">
                <h3 className="mt-1 mb-0 text-base font-extrabold">{title}</h3>
                <p className="mt-1 mb-0 text-sm font-semibold text-ink-2">{body}</p>
                {fixes.map(({ key, printed, food, variant }) => (
                  <div key={key} className="mt-2 flex items-center gap-2.5">
                    {!food && key === "sponge" && (
                      <span
                        data-tile="grey"
                        className="flex size-[38px] shrink-0 items-center justify-center rounded-[11px] bg-[var(--tb)]"
                      >
                        <SpongeIcon />
                      </span>
                    )}
                    {food && (
                      <Tile
                        short={food.short}
                        icon={food.icon}
                        variant={variant}
                        tile={food.tile}
                        size="md"
                        homemade={food.homemade}
                      />
                    )}
                    <div className="min-w-0 break-words">
                      <div className="font-mono text-xs text-ink-2">{printed}</div>
                      <div className="font-extrabold">
                        {food ? lotName(food, variant) : t("add.receipt.notFood")}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </li>
          ))}
        </ol>
      </section>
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
