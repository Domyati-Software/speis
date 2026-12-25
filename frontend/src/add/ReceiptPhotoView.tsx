import { type ReactNode, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError } from "../data/api";
import { useReceiptPhoto } from "../data/queries";
import { Icon } from "../ui/Icon";
import type { PhotoBox, ReceiptPhotos } from "../ui/model";
import { Choice, Spinner, useLotName } from "../ui/parts";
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
 * one stand out. "Blur read" fades what was read.
 */
export function ReceiptPhotoView({
  householdId,
  photos,
  rows,
  selected,
  onSelect,
}: {
  householdId: string;
  photos: ReceiptPhotos;
  rows: readonly ReceiptRow[];
  /** The line whose detail follows below the photo. */
  selected: number | null;
  /** Without it the outlines cannot be tapped. */
  onSelect?: (index: number | null) => void;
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
  return (
    <div
      className={`relative min-h-44 flex-[1_0_0] overflow-hidden rounded-t-2xl bg-chip ${selected === null ? "rounded-b-2xl" : ""}`}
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
  );
}

type PageProps = {
  number: number;
  marks: readonly Mark[];
  blurred: boolean;
  selected: number | null;
  onSelect?: (index: number | null) => void;
  onShown: () => void;
};

/** A page that waits with the receipt on the server. */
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
      <div inert={!onSelect} className="absolute inset-0">
        {/* biome-ignore lint/a11y/useSemanticElements: only an SVG shape follows tilted print */}
        <svg
          role="group"
          viewBox="0 0 1000 1000"
          preserveAspectRatio="none"
          aria-label={alt}
          className="size-full"
        >
          {marks.map(({ index, row, corners }) => {
            const on = selected === index;
            const toggle = () => onSelect?.(on ? null : index);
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
    </div>
  );
}
