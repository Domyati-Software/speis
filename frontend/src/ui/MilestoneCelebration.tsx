import { useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { celebratedMilestone, rememberCelebratedMilestone } from "../data/device";
import { useHousehold } from "../data/queries";
import type { ShareCard } from "../share/cards";
import { ShareCardSheet } from "../share/ShareCardSheet";
import { Icon } from "./Icon";
import { useOverlay } from "./overlay";
import { useLanguage } from "./parts";

export const ITEM_MILESTONES = [50, 100, 500, 1000] as const;
export type ItemMilestone = (typeof ITEM_MILESTONES)[number];

/** Highest milestone reached for `totalAdded`, or 0 when below the first milestone. */
export function highestMilestone(totalAdded: number): ItemMilestone | 0 {
  let reached: ItemMilestone | 0 = 0;
  for (const milestone of ITEM_MILESTONES) {
    if (totalAdded >= milestone) reached = milestone;
  }
  return reached;
}

const CONFETTI: readonly {
  dx: string;
  dy: string;
  rot: string;
  color: string;
  delay: string;
  size: string;
}[] = [
  { dx: "-92px", dy: "-74px", rot: "-38deg", color: "#3d8b63", delay: "0ms", size: "h-2.5 w-2.5" },
  { dx: "-54px", dy: "-96px", rot: "28deg", color: "#eab308", delay: "40ms", size: "h-2 w-3.5" },
  {
    dx: "-14px",
    dy: "-104px",
    rot: "-18deg",
    color: "#4f9a73",
    delay: "80ms",
    size: "h-2.5 w-2.5",
  },
  { dx: "28px", dy: "-100px", rot: "44deg", color: "#f59e0b", delay: "20ms", size: "h-2 w-3.5" },
  { dx: "68px", dy: "-86px", rot: "-52deg", color: "#e07a5f", delay: "60ms", size: "h-2.5 w-2.5" },
  { dx: "98px", dy: "-58px", rot: "36deg", color: "#3d8b63", delay: "100ms", size: "h-2 w-3" },
  { dx: "-102px", dy: "-26px", rot: "64deg", color: "#f59e0b", delay: "70ms", size: "h-2 w-3" },
  { dx: "104px", dy: "-12px", rot: "-24deg", color: "#eab308", delay: "30ms", size: "h-2.5 w-2.5" },
  { dx: "-84px", dy: "26px", rot: "-45deg", color: "#e07a5f", delay: "90ms", size: "h-2 w-3" },
  { dx: "84px", dy: "30px", rot: "52deg", color: "#4f9a73", delay: "50ms", size: "h-2 w-3" },
  { dx: "-44px", dy: "-60px", rot: "16deg", color: "#d9f0e2", delay: "110ms", size: "h-2 w-2" },
  { dx: "48px", dy: "-64px", rot: "-32deg", color: "#fef3c7", delay: "120ms", size: "h-2 w-2" },
];

/** Pops a one-time celebration when a household crosses 50, 100, 500, or 1,000 tracked items. */
export function MilestoneCelebration({ householdId }: { householdId: string }) {
  const totalAdded = useHousehold(householdId).data?.totalAdded;
  const onAddScreen = useRouterState({
    select: (state) => state.location.pathname.endsWith("/add"),
  });
  const [active, setActive] = useState<{ householdId: string; milestone: ItemMilestone } | null>(
    null,
  );

  useEffect(() => {
    if (active && active.householdId !== householdId) setActive(null);
  }, [active, householdId]);

  useEffect(() => {
    if (totalAdded === undefined || totalAdded === null || onAddScreen) return;
    const reached = highestMilestone(totalAdded);
    const seen = celebratedMilestone(householdId);
    if (seen === null) {
      rememberCelebratedMilestone(householdId, reached);
      return;
    }
    if (reached !== 0 && reached > seen) {
      setActive({ householdId, milestone: reached });
    }
  }, [householdId, totalAdded, onAddScreen]);

  const close = useCallback(() => {
    setActive((current) => {
      if (current) rememberCelebratedMilestone(current.householdId, current.milestone);
      return null;
    });
  }, []);

  if (!active || active.householdId !== householdId || onAddScreen) return null;

  return <Celebration milestone={active.milestone} onClose={close} />;
}

/** The celebration, or its share card in its place: the design system never stacks two. */
function Celebration({ milestone, onClose }: { milestone: ItemMilestone; onClose: () => void }) {
  const { t } = useTranslation();
  const [sharing, setSharing] = useState(false);
  const card = useMemo<ShareCard>(() => ({ kind: "milestone", milestone }), [milestone]);
  // The sheet replaces the button that opens it, so it cannot give focus back to the page itself.
  const [before] = useState(() => document.activeElement);
  const close = useCallback(() => {
    onClose();
    if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
  }, [before, onClose]);
  return sharing ? (
    <ShareCardSheet card={card} title={t("shareCard.milestone.title")} onClose={close} />
  ) : (
    <MilestoneDialog milestone={milestone} onShare={() => setSharing(true)} onClose={close} />
  );
}

function MilestoneDialog({
  milestone,
  onShare,
  onClose,
}: {
  milestone: ItemMilestone;
  onShare: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const language = useLanguage();
  const titleId = useId();
  useOverlay(onClose);

  const formatted = new Intl.NumberFormat(language === "de" ? "de-DE" : "en-US").format(milestone);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-5 backdrop-blur-[2px] animate-[fade-in_160ms_ease-out]">
      <button
        type="button"
        tabIndex={-1}
        aria-label={t("common.done")}
        onClick={onClose}
        className="fixed inset-0 cursor-default border-0 bg-transparent p-0"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="relative z-10 flex w-full max-w-[340px] flex-col items-center gap-4 overflow-hidden rounded-[28px] border border-brand/25 bg-card px-6 pt-8 pb-6 text-center shadow-[0_24px_60px_rgba(0,0,0,0.35)] animate-[toast-in_220ms_ease-out]"
      >
        <div className="relative flex items-center justify-center">
          {CONFETTI.map((piece, index) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: static confetti burst particles
              key={index}
              aria-hidden="true"
              className={`pointer-events-none absolute rounded-full ${piece.size}`}
              style={
                {
                  backgroundColor: piece.color,
                  animation: `confetti-pop 900ms cubic-bezier(0.16, 1, 0.3, 1) ${piece.delay} both`,
                  "--dx": piece.dx,
                  "--dy": piece.dy,
                  "--rot": piece.rot,
                } as React.CSSProperties
              }
            />
          ))}
          <div className="relative flex size-[104px] flex-col items-center justify-center rounded-full border-4 border-brand/30 bg-brand-soft text-brand-ink shadow-[0_0_0_8px_rgba(61,139,99,0.08)]">
            <span className="text-display font-black leading-none tracking-[-0.02em] tabular-nums">
              {formatted}
            </span>
            <span className="mt-1 inline-flex items-center gap-0.5 text-micro font-extrabold uppercase tracking-wider">
              <Icon name="leaf" size={12} strokeWidth={2.4} />
              {t("milestone.badge")}
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <h2
            id={titleId}
            className="m-0 text-balance text-2xl font-extrabold leading-[1.15] text-ink"
          >
            {t(`milestone.m${milestone}.title`)}
          </h2>
          <p className="m-0 text-control leading-relaxed text-ink-2">
            {t(`milestone.m${milestone}.body`)}
          </p>
        </div>

        <div className="mt-1 flex w-full flex-col gap-2">
          <button
            type="button"
            onClick={onClose}
            className="pressable action-primary action-compact w-full"
          >
            {t("milestone.cta")}
          </button>
          <button
            type="button"
            onClick={onShare}
            className="pressable action-outline action-compact w-full"
          >
            <Icon name="share" size={18} />
            {t("shareCard.share")}
          </button>
        </div>
      </div>
    </div>
  );
}
