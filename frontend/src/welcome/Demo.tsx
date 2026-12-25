import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { type GuidePickerProps, ReceiptList } from "../add/ReceiptList";
import { type ReceiptReview, receipt, receiptReview } from "../add/receipt";
import type { UnpackContext } from "../add/unpack";
import { newId, nowIso } from "../data/commands";
import { Icon } from "../ui/Icon";
import type { Location } from "../ui/model";
import { PrimaryButton, Tile, useLotName, useToday } from "../ui/parts";
import { CreateLesson } from "./CreateLesson";
import { CATALOG, openLessons, type Sample, type Taught, taughtLines } from "./demoReceipt";
import { PaperReceipt } from "./PaperReceipt";
import { RecognizedCard } from "./RecognizedCard";
import { ScanRecap, SpongeIcon } from "./ScanRecap";
import { Heading, Page, type Progress, Quiet } from "./WelcomePage";

const SCAN_MS = 1200;

/** Whether someone went through the practice or left it before the end. */
export type PracticeOutcome = "finished" | "skipped";

/** Where the demo is. Nothing it holds ever leaves this screen. */
type Phase =
  | { kind: "intro" }
  | { kind: "scanning"; read: Sample }
  | { kind: "review"; read: Sample; review: ReceiptReview }
  | { kind: "learned"; taught: readonly Taught[] };

/**
 * A sample shop the newcomer fixes in the real receipt review: Speis read most lines right, one
 * wrong and left three unmatched. The person fixes lines on their own or has the guide lead
 * through them. The review runs on the same reducer as a real receipt, but nothing is ever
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
  sample: Sample;
  locations: readonly Location[];
  progress: Progress;
  onDone: (outcome: PracticeOutcome) => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const today = useToday();
  const context = useMemo<UnpackContext>(
    () => ({ locations, today, newId, now: nowIso }),
    [locations, today],
  );
  const [phase, setPhase] = useState<Phase>({ kind: "intro" });

  useEffect(() => {
    if (phase.kind !== "scanning") return;
    const { read } = phase;
    const timer = window.setTimeout(() => {
      setPhase({
        kind: "review",
        read,
        review: receiptReview(read, context),
      });
    }, SCAN_MS);
    return () => window.clearTimeout(timer);
  }, [phase, context]);

  if (phase.kind === "review") {
    const open = openLessons(phase.read, phase.review);
    const [lesson] = open;
    const instructions = {
      orangeJuice: {
        kind: "pick",
        title: t("flows.welcome.demo.unknownTitle"),
        tapHere: t("flows.welcome.demo.unknownTap"),
        action: t("flows.welcome.demo.unknown"),
        foodId: CATALOG.orangeJuice,
        prompt: t("flows.welcome.demo.unknownPrompt"),
        retry: t("flows.welcome.demo.unknownRetry"),
      },
      grapes: {
        kind: "create",
        title: t("flows.welcome.demo.createTitle"),
        action: t("flows.welcome.demo.createAction"),
        render: (props: GuidePickerProps) => (
          <CreateLesson {...props} householdId={householdId} example={phase.read.newFood} />
        ),
      },
      sponge: {
        kind: "exclude",
        title: t("flows.welcome.demo.nonFoodTitle"),
        action: t("flows.welcome.demo.nonFoodAction"),
      },
      cake: {
        kind: "pick",
        title: t("flows.welcome.demo.guessedTitle"),
        tapHere: t("flows.welcome.demo.guessedTap"),
        action: t("flows.welcome.demo.guessed"),
        foodId: CATALOG.cake,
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
          intro: <RecognizedCard sample={phase.read} canFix={lesson !== undefined} />,
          start: t("flows.welcome.demo.reviewStart", { count: open.length }),
          skip: t("flows.welcome.demo.skipGuide"),
          current: lesson && { index: lesson.index, ...instructions[lesson.key] },
        }}
        finish={{
          label: t("flows.welcome.demo.finish"),
          anyway: t("flows.welcome.demo.finish"),
          icon: "check",
        }}
        onChange={(event) => {
          setPhase((now) =>
            now.kind === "review" ? { ...now, review: receipt(now.review, event, context) } : now,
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
    return <Learned taught={phase.taught} progress={progress} onDone={() => onDone("finished")} />;
  }

  return (
    <Page
      progress={progress}
      onBack={onBack}
      headerAction={<Quiet onClick={() => onDone("skipped")}>{t("flows.welcome.demo.skip")}</Quiet>}
      footer={
        <div className="receipt-demo-action">
          <PrimaryButton
            size="lg"
            icon="receipt"
            disabled={phase.kind === "scanning"}
            onClick={() => setPhase({ kind: "scanning", read: sample })}
          >
            {phase.kind === "scanning"
              ? t("flows.welcome.demo.scanning")
              : t("flows.welcome.demo.scan")}
          </PrimaryButton>
        </div>
      }
    >
      <div className="[@media(max-height:700px)]:[&_h1]:text-xl">
        <Heading title={t("flows.welcome.demo.title")} />
      </div>
      <div className="relative my-auto overflow-hidden rounded-3xl bg-brand-soft px-4 py-5 [@media(max-height:790px)]:py-2">
        <PaperReceipt sample={sample} />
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
      title: t("add.receipt.steps.matchTitle"),
      body: t("flows.welcome.demo.matchBody"),
      fixes: taught.filter(
        (line) => line.original === "unknown" && line.food && line.key !== "grapes",
      ),
    },
    {
      title: t("add.receipt.steps.checkTitle"),
      body: t("add.receipt.steps.checkBody"),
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
      title: t("add.receipt.steps.addTitle"),
      body: t("add.receipt.steps.addBody"),
      fixes: taught.filter((line) => line.food && line.original === "known"),
    },
  ];
  return (
    <Page
      progress={progress}
      footer={<PrimaryButton onClick={onDone}>{t("flows.welcome.demo.next")}</PrimaryButton>}
    >
      <ScanRecap taught={steps.flatMap((step) => step.fixes)} />
      <details className="group">
        <summary className="pressable flex min-h-11 cursor-pointer list-none items-center justify-center gap-1.5 text-sm font-bold text-ink-2 [&::-webkit-details-marker]:hidden">
          {t("flows.welcome.demo.checklist")}
          <span className="group-open:rotate-180">
            <Icon name="chevronDown" size={16} />
          </span>
        </summary>
        <ol className="mt-4 mb-0 list-none p-0">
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
                <h2 className="mt-1 mb-0 text-base font-extrabold">{title}</h2>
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
      </details>
    </Page>
  );
}
