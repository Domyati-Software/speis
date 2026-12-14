import { useTranslation } from "react-i18next";
import { PHOTO_STORES, RECEIPT_STORES, ReceiptStores, type Store } from "../add/ReceiptStores";
import type { TourStep } from "../data/device";
import { Icon, type IconName } from "../ui/Icon";
import { PrimaryButton } from "../ui/parts";
import { Heading, Page, type Progress, Quiet, Tip } from "./WelcomePage";

type Benefit = {
  icon: IconName;
  key: `pdf.b${1 | 2}` | `${"scan" | "shopping"}.b${1 | 2 | 3}`;
};

type TourPage = {
  icon: IconName;
  stores: readonly Store[];
  benefits: readonly Benefit[];
  tip?: "photo" | "pdf";
};

const TOUR: Record<TourStep, TourPage> = {
  photo: { icon: "camera", stores: PHOTO_STORES, benefits: [], tip: "photo" },
  pdf: {
    icon: "receipt",
    stores: RECEIPT_STORES,
    benefits: [
      { icon: "receipt", key: "pdf.b1" },
      { icon: "mail", key: "pdf.b2" },
    ],
    tip: "pdf",
  },
  scan: {
    icon: "scan",
    stores: [],
    benefits: [
      { icon: "calendar", key: "scan.b1" },
      { icon: "scan", key: "scan.b2" },
      { icon: "plus", key: "scan.b3" },
    ],
  },
  shopping: {
    icon: "basket",
    stores: [],
    benefits: [
      { icon: "check", key: "shopping.b1" },
      { icon: "fridgeCheck", key: "shopping.b2" },
      { icon: "basket", key: "shopping.b3" },
    ],
  },
};

function BenefitList({ rows }: { rows: readonly Benefit[] }) {
  const { t } = useTranslation();
  return (
    <ul className="m-0 flex list-none flex-col overflow-hidden rounded-[18px] bg-card p-0">
      {rows.map((row) => (
        <li
          key={row.key}
          className="flex items-start gap-3 border-divider border-t px-3.5 py-3 first:border-t-0"
        >
          <span
            aria-hidden="true"
            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand-ink"
          >
            <Icon name={row.icon} size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-extrabold leading-tight">
              {t(`flows.welcome.tour.${row.key}Title`)}
            </span>
            <span className="mt-1 block text-[13px] font-semibold text-ink-2">
              {t(`flows.welcome.tour.${row.key}Body`)}
            </span>
          </span>
        </li>
      ))}
    </ul>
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

function PhotoReceiptPreview() {
  const { t, i18n } = useTranslation();
  const sep = i18n.language === "en" ? "." : ",";
  const price = (euros: string) => euros.replace(",", sep);
  const receiptLines = [
    { label: t("flows.welcome.tour.photo.sample1Raw"), price: price("1,49") },
    { label: t("flows.welcome.tour.photo.sample2Raw"), price: price("2,29") },
    { label: t("flows.welcome.tour.photo.sample3Raw"), price: price("1,19") },
  ];
  const parsedItems = [
    {
      name: t("flows.welcome.tour.photo.sample1Name"),
      meta: t("flows.welcome.tour.photo.sample1Meta"),
    },
    {
      name: t("flows.welcome.tour.photo.sample2Name"),
      meta: t("flows.welcome.tour.photo.sample2Meta"),
    },
    {
      name: t("flows.welcome.tour.photo.sample3Name"),
      meta: t("flows.welcome.tour.photo.sample3Meta"),
    },
  ];
  return (
    <div
      role="img"
      aria-label={t("flows.welcome.tour.photo.previewLabel")}
      className="flex flex-col items-stretch"
    >
      <div className="relative rounded-[18px] bg-track px-5 pt-4 pb-6">
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2.5 left-3 size-4 rounded-tl-[5px] border-t-2 border-l-2 border-brand"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-2.5 right-3 size-4 rounded-tr-[5px] border-t-2 border-r-2 border-brand"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-4 left-3 size-4 rounded-bl-[5px] border-b-2 border-l-2 border-brand"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute right-3 bottom-4 size-4 rounded-br-[5px] border-r-2 border-b-2 border-brand"
        />
        <div className="mx-auto max-w-[270px] drop-shadow-[0_6px_14px_rgba(0,0,0,.22)]">
          <ReceiptEdge />
          <div className="bg-[#f8f4ea] px-4 py-2.5 font-mono text-[#1f2421]">
            <div className="text-center text-[11px] font-bold uppercase tracking-[0.14em] text-[#4c544f]">
              {t("flows.welcome.tour.photo.receiptHeader")}
            </div>
            <div className="my-1.5 border-t border-dashed border-[#c7c0b0]" />
            <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[11.5px] leading-snug">
              {receiptLines.map((line) => (
                <li key={line.label} className="flex items-center justify-between gap-2">
                  <span className="truncate">{line.label}</span>
                  <span className="shrink-0 tabular-nums">{line.price}</span>
                </li>
              ))}
            </ul>
            <div className="my-1.5 border-t border-dashed border-[#c7c0b0]" />
            <div className="flex items-center justify-between text-[11.5px] font-bold">
              <span>{t("flows.welcome.tour.photo.receiptTotal")}</span>
              <span className="tabular-nums">{price("4,97")}</span>
            </div>
          </div>
          <ReceiptEdge flip />
        </div>
      </div>
      <div className="-my-3.5 z-10 flex justify-center">
        <span className="inline-flex items-center gap-1 rounded-full bg-brand px-3 py-1 text-xs font-extrabold text-white shadow-[0_4px_12px_rgba(31,77,54,.32)]">
          <Icon name="down" size={14} />
          {t("flows.welcome.tour.photo.magicBadge")}
        </span>
      </div>
      <ul className="m-0 flex list-none flex-col overflow-hidden rounded-[18px] bg-card pt-3.5 p-0">
        {parsedItems.map((item) => (
          <li
            key={item.name}
            className="flex items-center justify-between gap-2 border-divider border-t px-3.5 py-2.5 first:border-t-0"
          >
            <span className="flex items-center gap-2 text-[15px] font-extrabold">
              <span className="flex size-5 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
                <Icon name="check" size={12} />
              </span>
              {item.name}
            </span>
            <span className="rounded-full bg-brand-soft px-2.5 py-0.5 text-xs font-extrabold text-brand-ink">
              {item.meta}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Tour({
  step,
  progress,
  onDone,
  onSkip,
  onBack,
}: {
  step: TourStep;
  progress: Progress;
  onDone: () => void;
  onSkip: () => void;
  onBack?: () => void;
}) {
  const { t } = useTranslation();
  const { icon, stores, benefits, tip } = TOUR[step];
  const title = t(`flows.welcome.tour.${step}.title` as const);
  const body = t(`flows.welcome.tour.${step}.body` as const);
  return (
    <Page
      progress={progress}
      onBack={onBack}
      footer={
        <>
          <PrimaryButton onClick={onDone}>{t("flows.welcome.tour.next")}</PrimaryButton>
          <Quiet onClick={onSkip}>{t("flows.welcome.tour.skip")}</Quiet>
        </>
      }
    >
      <Heading
        title={title}
        body={body}
        icon={
          <span
            aria-hidden="true"
            className="flex size-14 shrink-0 items-center justify-center rounded-[18px] bg-brand-soft text-brand-ink"
          >
            <Icon name={icon} size={28} />
          </span>
        }
      />
      {stores.length > 0 && (
        <div className="flex flex-wrap items-center gap-2.5">
          <span aria-hidden="true" className="text-[13px] font-extrabold text-ink-2">
            {t("flows.welcome.tour.worksWith")}
          </span>
          <ReceiptStores stores={stores} label={t("flows.welcome.tour.worksWith")} />
        </div>
      )}
      {step === "photo" ? <PhotoReceiptPreview /> : <BenefitList rows={benefits} />}
      {tip && <Tip>{t(`flows.welcome.tour.${tip}.tip`)}</Tip>}
    </Page>
  );
}
