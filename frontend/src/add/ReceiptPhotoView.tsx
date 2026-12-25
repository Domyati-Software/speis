import { type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { useReceiptPhoto } from "../data/queries";
import { Icon } from "../ui/Icon";
import type { PhotoBox, ReceiptPhotos } from "../ui/model";
import { Checkbox, Choice, Spinner, useLotName } from "../ui/parts";
import { FoodSummary, LinePrice, useFoodLabel } from "./ReceiptRows";
import type { ReceiptRow } from "./receipt";

type Placed = { index: number; row: ReceiptRow };
/** A line of the receipt with the words of it that are on one page. */
type Mark = Placed & { corners: PhotoBox["corners"][] };

function marksOn(rows: readonly ReceiptRow[], page: number): Mark[] {
  return rows.flatMap((row, index) => {
    const corners = (row.boxes ?? []).filter((box) => box.page === page).map((box) => box.corners);
    return corners.length > 0 ? [{ index, row, corners }] : [];
  });
}

function points(corners: PhotoBox["corners"], scale: number): string {
  return corners.map((point) => point.map((value) => value * scale).join(",")).join(" ");
}

/** An outline says what the review knows of its line: a food to add, one left out, no food yet, or
 * no food at all. The left-out one is dashed, so it does not rest on colour alone. */
function outline({ line }: ReceiptRow): string {
  if (line.kind === "needs_food") return "fill-amber-fill/50 stroke-amber-line/70";
  if (line.kind === "not_food") return "fill-black/20 stroke-black/40";
  if (!line.checked) return "fill-white/25 stroke-white [stroke-dasharray:4_3]";
  return "fill-brand/25 stroke-brand/60";
}

/**
 * The receipt as its photo, with an outline over every line that Speis read, so the lines without
 * one stand out. Tapping an outline shows what it became and changes it. "Blur read" fades what
 * was read.
 */
export function ReceiptPhotoView({
  householdId,
  photos,
  rows,
  selected,
  onSelect,
  onToggle,
  onEdit,
  onPickFood,
  onNotFood,
  onIsFood,
}: {
  householdId: string;
  photos: ReceiptPhotos;
  rows: readonly ReceiptRow[];
  selected: number | null;
  onSelect: (index: number | null) => void;
  onToggle: (index: number) => void;
  onEdit: (index: number) => void;
  onPickFood: (index: number) => void;
  onNotFood: (index: number) => void;
  onIsFood: (index: number) => void;
}) {
  const { t } = useTranslation();
  const [blurred, setBlurred] = useState(false);
  const [shown, setShown] = useState(false);
  const page = (number: number) => ({
    number,
    marks: marksOn(rows, number),
    blurred,
    selected,
    onSelect,
    onShown: () => setShown(true),
  });
  const row = selected === null ? undefined : rows[selected];
  return (
    <>
      <div
        className={`relative min-h-44 flex-[1_0_0] overflow-hidden rounded-t-2xl bg-chip ${row ? "" : "rounded-b-2xl"}`}
      >
        {/* The room at the end lets the last printed line scroll clear of the button. */}
        <div className="absolute inset-0 flex scroll-pt-3 scroll-pb-16 flex-col gap-2 overflow-y-auto overscroll-contain pb-16">
          {photos.kind === "local"
            ? photos.files.map((file, number) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a page is its place in the upload
                <Page key={number} photo={file} {...page(number)} />
              ))
            : photos.ids.map((id, number) => (
                <SavedPage
                  key={id}
                  householdId={householdId}
                  receiptId={photos.receiptId}
                  photoId={id}
                  {...page(number)}
                />
              ))}
        </div>
        <div className={`absolute right-2 bottom-2.5 ${shown ? "" : "invisible"}`}>
          <Choice on={blurred} onClick={() => setBlurred(!blurred)}>
            <Icon name="eye" size={16} />
            {t("add.receipt.blurRead")}
          </Choice>
        </div>
      </div>
      {row && selected !== null && (
        <LineDetail
          row={row}
          onClose={() => onSelect(null)}
          onToggle={() => onToggle(selected)}
          onEdit={() => onEdit(selected)}
          onPickFood={() => onPickFood(selected)}
          onNotFood={() => onNotFood(selected)}
          onIsFood={() => onIsFood(selected)}
        />
      )}
    </>
  );
}

type PageProps = {
  number: number;
  marks: readonly Mark[];
  blurred: boolean;
  selected: number | null;
  onSelect: (index: number | null) => void;
  onShown: () => void;
};

/** A page that waits with the receipt on the server, loaded once the photo view is open. */
function SavedPage({
  householdId,
  receiptId,
  photoId,
  ...page
}: PageProps & { householdId: string; receiptId: string; photoId: string }) {
  const { t } = useTranslation();
  const { data, error, isFetching, refetch } = useReceiptPhoto(householdId, receiptId, photoId);
  if (data) return <Page photo={data} {...page} />;
  if (isFetching)
    return (
      <PageNotice>
        <Spinner className="size-6" />
        <p role="status" className="m-0">
          {t("add.receipt.photoLoading")}
        </p>
      </PageNotice>
    );
  const gone = error instanceof ApiError && error.status === 404;
  return (
    <PageNotice>
      <Icon name="warn" size={24} />
      <p role="alert" className="m-0">
        {t(gone ? "add.receipt.photoGone" : "add.receipt.photoFailed")}
      </p>
      {!gone && (
        <button
          type="button"
          onClick={() => void refetch()}
          className="pressable action-outline action-inline"
        >
          {t("add.receipt.shared.retry")}
        </button>
      )}
    </PageNotice>
  );
}

function PageNotice({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 pt-16 text-center text-sm font-bold text-ink-2">
      {children}
    </div>
  );
}

const picture = "size-full rounded-xl bg-chip object-cover object-top";

function Picture({ photo }: { photo: Blob }) {
  return <img src={useObjectUrl(photo)} alt="" className={picture} />;
}

/** Without the photo yet, or when it does not load, the frame stays empty. The photo view says why. */
function SavedPicture(page: { householdId: string; receiptId: string; photoId: string }) {
  const { data } = useReceiptPhoto(page.householdId, page.receiptId, page.photoId);
  return data ? <Picture photo={data} /> : <span className={`block ${picture}`} />;
}

/** The first page in small, which opens the photo view. */
export function PhotoButton({
  householdId,
  photos,
  onOpen,
}: {
  householdId: string;
  photos: ReceiptPhotos;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const file = photos.kind === "local" ? photos.files[0] : undefined;
  const id = photos.kind === "saved" ? photos.ids[0] : undefined;
  return (
    <button
      type="button"
      aria-label={t("add.receipt.inspectPhoto")}
      onClick={onOpen}
      className="pressable relative h-27 w-21 shrink-0 rounded-xl"
    >
      {file && <Picture photo={file} />}
      {photos.kind === "saved" && id && (
        <SavedPicture householdId={householdId} receiptId={photos.receiptId} photoId={id} />
      )}
      <span className="absolute right-1 bottom-1 flex size-7 items-center justify-center rounded-full bg-card text-brand-ink">
        <Icon name="search" size={14} />
      </span>
    </button>
  );
}

/** The browser's address for an image in memory, given back once the image is no longer shown. */
function useObjectUrl(blob: Blob): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

/** Keeps the tapped line in view when its detail takes room below the photo. */
function reveal(mark: SVGGElement | null) {
  mark?.scrollIntoView({ block: "nearest" });
}

function Page({
  photo,
  number,
  marks,
  blurred,
  selected,
  onSelect,
  onShown,
}: PageProps & { photo: Blob }) {
  const { t } = useTranslation();
  const lotName = useLotName();
  const clip = useId();
  const url = useObjectUrl(photo);
  const alt = t("add.receipt.pageAlt", { number: number + 1 });
  return (
    <div className="relative shrink-0 overflow-hidden bg-cam">
      <img src={url} alt={alt} onLoad={onShown} className="block w-full select-none" />
      {blurred && (
        <>
          <svg aria-hidden="true" className="absolute size-0">
            <clipPath id={clip} clipPathUnits="objectBoundingBox">
              {marks.flatMap(({ index, corners }) =>
                corners.map((word) => (
                  <polygon key={`${index} ${points(word, 1)}`} points={points(word, 1)} />
                )),
              )}
            </clipPath>
          </svg>
          <img
            src={url}
            alt=""
            style={{ clipPath: `url("#${clip}")` }}
            className="pointer-events-none absolute inset-0 size-full select-none blur-[4px]"
          />
        </>
      )}
      {/* biome-ignore lint/a11y/useSemanticElements: only an SVG shape follows tilted print */}
      <svg
        role="group"
        viewBox="0 0 1000 1000"
        preserveAspectRatio="none"
        aria-label={alt}
        className="absolute inset-0 size-full"
      >
        {marks.map(({ index, row, corners }) => {
          const on = selected === index;
          const toggle = () => onSelect(on ? null : index);
          return (
            // biome-ignore lint/a11y/useSemanticElements: only an SVG shape follows tilted print
            <g
              key={index}
              ref={on ? reveal : undefined}
              role="button"
              tabIndex={0}
              aria-pressed={on}
              aria-label={
                row.line.kind === "food"
                  ? `${row.name}, ${lotName(row.line.draft.food, row.line.draft.variant)}`
                  : row.name
              }
              onClick={toggle}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                toggle();
              }}
              className="group cursor-pointer outline-none"
            >
              {corners.map((word) => (
                <polygon
                  key={points(word, 1)}
                  points={points(word, 1000)}
                  strokeWidth={1.5}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                  className={`transition-colors motion-reduce:transition-none ${blurred && !on ? "fill-white/30 stroke-white/25" : outline(row)}`}
                />
              ))}
              {/* The frame is a shape of its own, as its shadow would darken the print in the tint. */}
              {corners.map((word) => (
                <polygon
                  key={points(word, 1)}
                  points={points(word, 1000)}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                  className={`fill-none stroke-white [filter:drop-shadow(0_0_2px_black)] group-focus-visible:[stroke-width:4] ${on ? "[stroke-width:3]" : "[stroke-width:0]"}`}
                />
              ))}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** What the tapped line became, and the answers to it, joined to the lower edge of the photo. */
function LineDetail({
  row,
  onClose,
  onToggle,
  onEdit,
  onPickFood,
  onNotFood,
  onIsFood,
}: {
  row: ReceiptRow;
  onClose: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onPickFood: () => void;
  onNotFood: () => void;
  onIsFood: () => void;
}) {
  const { t } = useTranslation();
  const foodLabel = useFoodLabel();
  const { line } = row;
  const label = line.kind === "food" ? foodLabel(row, line) : row.name;
  // Three answers fit one row of a phone, without their icons on a small one. Where even that is
  // too wide, they wrap.
  const answer = "pressable action-inline grow gap-1 whitespace-nowrap px-1.5 text-note";
  const answerIcon = "shrink-0 max-[389px]:hidden";
  return (
    <section
      aria-label={row.name}
      className="shrink-0 rounded-b-2xl border border-line border-t-0 bg-card px-3 pt-1.5 pb-3"
    >
      <div className="-mx-1 flex items-start">
        {line.kind === "food" ? (
          <>
            <Checkbox
              checked={line.checked}
              onChange={onToggle}
              label={label}
              className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-xl has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand"
            />
            <div
              className={`flex min-w-0 flex-1 items-start gap-3 py-1 pl-1 ${line.checked ? "" : "opacity-55"}`}
            >
              <FoodSummary row={row} line={line} />
            </div>
          </>
        ) : (
          <div className="min-w-0 flex-1 py-1 pl-1">
            <p className="m-0 break-words font-bold leading-snug">
              {row.name}
              {row.units > 1 && ` ×${row.units}`}
            </p>
            <p className="m-0 text-xs font-semibold text-ink-2">
              {t(line.kind === "needs_food" ? "add.receipt.needsFood" : "add.receipt.notFood")}
            </p>
          </div>
        )}
        <div className="flex shrink-0 flex-col-reverse items-end pl-2 min-[360px]:flex-row min-[360px]:items-start">
          <span className="pt-1 pr-1 min-[360px]:pr-0">
            <LinePrice row={row} />
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.close")}
            className="pressable icon-button -mt-1.5 -mr-1"
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {line.kind === "food" && (
          <button type="button" onClick={onEdit} className={`action-secondary ${answer}`}>
            <Icon name="pencil" size={15} className={answerIcon} />
            {t("add.receipt.editItem")}
          </button>
        )}
        {line.kind === "not_food" ? (
          <button type="button" onClick={onIsFood} className={`action-secondary ${answer}`}>
            <Icon name="plus" size={15} className={answerIcon} />
            {t("add.receipt.isFood")}
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={onPickFood}
              aria-label={
                line.kind === "food" ? t("add.receipt.changeLabel", { name: label }) : undefined
              }
              className={`${line.kind === "food" ? "action-outline" : "action-secondary"} ${answer}`}
            >
              <Icon name="search" size={15} className={answerIcon} />
              {t(line.kind === "food" ? "add.receipt.change" : "add.receipt.pickFood")}
            </button>
            <button
              type="button"
              onClick={onNotFood}
              data-tone="quiet"
              className={`action-outline ${answer}`}
            >
              {t("add.receipt.notFood")}
            </button>
          </>
        )}
      </div>
    </section>
  );
}
