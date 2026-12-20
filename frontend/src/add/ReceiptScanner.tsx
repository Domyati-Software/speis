import {
  type PointerEvent,
  type RefObject,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { convex, type Point, type Quad } from "../scanner/quad";
import { Icon, type IconName } from "../ui/Icon";
import { useOverlay } from "../ui/overlay";
import { Spinner } from "../ui/parts";
import { CameraBlocked } from "./CameraBlocked";
import { flatPhoto, frameLooker, look, openPhoto, preview, takeStill } from "./scan";
import { useCameraStream } from "./useCamera";

/** How often the live view looks for the receipt. */
const LOOK_MS = 125;
/** A receipt not seen for this many looks in a row loses its outline. */
const LOST_LOOKS = 6;
/** A receipt line in a 1280 x 720 frame is a few pixels tall, so the scanner asks for 4K. */
const IDEAL = { width: 3840, height: 2160 };

type Source = { kind: "camera" } | { kind: "gallery"; file: File };

type Phase =
  | { kind: "live" }
  | { kind: "taking"; source: Source }
  | {
      kind: "check";
      source: Source;
      still: ImageBitmap;
      quad: Quad;
      shown: Blob;
      url: string;
      busy: null | "use" | "park";
    };

const SOURCES = {
  camera: {
    insetWhenNotFound: 0.08,
    opening: "add.scan.taking",
    again: "add.scan.retake",
    icon: "camera",
  },
  gallery: {
    insetWhenNotFound: 0,
    opening: "add.scan.opening",
    again: "add.scan.otherPhoto",
    icon: "image",
  },
} as const satisfies Record<
  Source["kind"],
  { insetWhenNotFound: number; opening: string; again: string; icon: IconName }
>;

/**
 * A receipt scanner over the add screen. The camera shows the receipt it sees outlined, the
 * shutter takes a still, and the user checks its corners before the flat receipt goes to be
 * read. **Aus der Galerie** takes one photo to the same check, and several screenshots of a
 * receipt as they are.
 */
export function ReceiptScanner({
  initialFile,
  onPhoto,
  onPark,
  onFiles,
  onClose,
}: {
  initialFile?: File;
  onPhoto: (photo: Blob) => void;
  onPark: (photo: Blob) => void;
  onFiles: (files: File[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const closed = useRef(false);
  const dismiss = () => {
    closed.current = true;
    dialog.current?.close();
    onClose();
  };
  useOverlay(dismiss);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    closed.current = false;
    element.showModal();
    return () => {
      closed.current = true;
      element.close();
    };
  }, []);
  const video = useRef<HTMLVideoElement>(null);
  const [phase, setPhase] = useState<Phase>(() =>
    initialFile
      ? { kind: "taking", source: { kind: "gallery", file: initialFile } }
      : { kind: "live" },
  );
  const source = phase.kind === "taking" ? phase.source : null;
  const camera = useCameraStream(video, phase.kind === "live" || source?.kind === "camera", IDEAL);
  const sendAsIs = useEffectEvent((file: File) => onFiles([file]));
  const outline = useOutline(video, camera.status === "live" && phase.kind === "live");

  // The still and its picture are freed when the scanner closes or takes another.
  const still = phase.kind === "check" ? phase.still : null;
  const url = phase.kind === "check" ? phase.url : null;
  useEffect(() => () => still?.close(), [still]);
  useEffect(() => () => (url ? URL.revokeObjectURL(url) : undefined), [url]);

  useEffect(() => {
    const element = video.current;
    if (!source || (source.kind === "camera" && !element)) return;
    let cancelled = false;
    void (async () => {
      const taken = await (source.kind === "gallery"
        ? openPhoto(source.file)
        : takeStill(element as HTMLVideoElement)
      ).catch(() => null);
      if (!taken) {
        if (cancelled) return;
        if (source.kind === "gallery") sendAsIs(source.file);
        else setPhase({ kind: "live" });
        return;
      }
      try {
        const showing = preview(taken);
        const found = look(taken);
        const shown = await showing;
        if (cancelled) {
          taken.close();
          return;
        }
        setPhase({
          kind: "check",
          source,
          still: taken,
          quad:
            found?.quad ?? inset(taken.width, taken.height, SOURCES[source.kind].insetWhenNotFound),
          shown,
          url: URL.createObjectURL(shown),
          busy: null,
        });
      } catch {
        taken.close();
        if (!cancelled) setPhase({ kind: "live" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [source]);

  const finish = async (action: "use" | "park") => {
    if (phase.kind !== "check" || phase.busy !== null) return;
    setPhase({ ...phase, busy: action });
    const blob = await flatPhoto(phase.still, phase.quad).catch(() => phase.shown);
    if (closed.current) return;
    if (action === "park") onPark(blob);
    else onPhoto(blob);
  };

  return (
    <dialog
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      aria-label={t("add.scan.title")}
      className="unpack-page h-auto max-h-none w-full overflow-hidden bg-cam text-white animate-[fade-in_150ms_ease-out]"
    >
      {phase.kind === "check" ? (
        <Check
          url={phase.url}
          width={phase.still.width}
          height={phase.still.height}
          quad={phase.quad}
          busy={phase.busy}
          source={phase.source.kind}
          onChange={(quad) => setPhase({ ...phase, quad })}
          onRetake={() => setPhase({ kind: "live" })}
          onGallery={(files) => {
            if (files.length === 1 && files[0]) {
              setPhase({ kind: "taking", source: { kind: "gallery", file: files[0] } });
            } else {
              onFiles(files);
            }
          }}
          onClose={dismiss}
          onUse={() => void finish("use")}
          onPark={() => void finish("park")}
        />
      ) : (
        <>
          <div className="relative min-h-0 flex-1 overflow-hidden bg-cam-2">
            <video
              ref={video}
              muted
              playsInline
              className={`absolute inset-0 size-full object-cover transition-opacity duration-200 ${camera.status === "live" ? "opacity-100" : "opacity-0"}`}
            />
            {outline && camera.size && (
              <svg
                aria-hidden="true"
                viewBox={`0 0 ${camera.size.width} ${camera.size.height}`}
                preserveAspectRatio="xMidYMid slice"
                className="pointer-events-none absolute inset-0 size-full"
              >
                <polygon
                  points={outline.map((p) => `${p.x},${p.y}`).join(" ")}
                  fill="rgba(127,224,166,.16)"
                  stroke="#7fe0a6"
                  strokeWidth={3}
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
            )}
            <div className="absolute inset-x-4 top-[max(16px,env(safe-area-inset-top))] flex items-center gap-2">
              <button
                ref={focusClose}
                type="button"
                onClick={dismiss}
                aria-label={t("add.scan.close")}
                className="pressable flex size-11 items-center justify-center rounded-full bg-black/40"
              >
                <Icon name="close" size={22} />
              </button>
            </div>
            <p
              role="status"
              className="absolute inset-x-4 bottom-4 m-0 text-center text-sm font-semibold text-[#e8ece8]"
            >
              {phase.kind === "taking" ? (
                <span className="rounded-full bg-black/45 px-3 py-1.5">
                  {t(SOURCES[phase.source.kind].opening)}
                </span>
              ) : camera.status === "live" ? (
                <span className="rounded-full bg-black/45 px-3 py-1.5">
                  {outline ? t("add.scan.found") : t("add.scan.aim")}
                </span>
              ) : camera.status === "starting" ? (
                t("add.camera.starting")
              ) : null}
            </p>
            {(camera.status === "denied" ||
              camera.status === "unavailable" ||
              camera.status === "failed") && (
              <CameraBlocked
                status={camera.status}
                body={t("add.scan.noCamera")}
                onRetry={camera.retry}
                className="top-[calc(env(safe-area-inset-top)+76px)]"
              />
            )}
          </div>
          <div className="flex shrink-0 items-center justify-between gap-3 px-5 pt-4 pb-[max(20px,env(safe-area-inset-bottom))]">
            <GalleryInput
              onFiles={(files) =>
                files.length === 1
                  ? setPhase({
                      kind: "taking",
                      source: { kind: "gallery", file: files[0] as File },
                    })
                  : onFiles(files)
              }
            />
            <button
              type="button"
              aria-label={t("add.scan.shutter")}
              disabled={camera.status !== "live" || phase.kind !== "live"}
              onClick={() => setPhase({ kind: "taking", source: { kind: "camera" } })}
              className="pressable flex size-[72px] shrink-0 items-center justify-center rounded-full border-4 border-white disabled:opacity-40"
            >
              <span className="size-[56px] rounded-full bg-white" />
            </button>
            <span aria-hidden="true" className="w-[104px] shrink" />
          </div>
        </>
      )}
    </dialog>
  );
}

// Each switch between the live view and the corner check replaces the focused controls.
function focusClose(button: HTMLButtonElement | null) {
  button?.focus();
}

function inset(width: number, height: number, by: number): Quad {
  const dx = width * by;
  const dy = height * by;
  return [
    { x: dx, y: dy },
    { x: width - dx, y: dy },
    { x: width - dx, y: height - dy },
    { x: dx, y: height - dy },
  ];
}

function GalleryInput({ onFiles }: { onFiles: (files: File[]) => void }) {
  const { t } = useTranslation();
  const hint = useId();
  return (
    <label className="pressable flex w-[104px] shrink cursor-pointer flex-col items-center gap-1 rounded-xl py-1 text-center text-xs font-extrabold has-[:focus-visible]:outline-2">
      <Icon name="image" size={24} />
      {t("add.scan.gallery")}
      <span id={hint} className="sr-only">
        {t("add.scan.galleryHint")}
      </span>
      <input
        type="file"
        accept="image/*"
        multiple
        aria-describedby={hint}
        className="sr-only"
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </label>
  );
}

const CORNERS = ["topLeft", "topRight", "bottomRight", "bottomLeft"] as const;

/** The still with the receipt's four corners to drag where the receipt's corners are. */
function Check({
  url,
  width,
  height,
  quad,
  busy,
  source,
  onChange,
  onRetake,
  onGallery,
  onClose,
  onUse,
  onPark,
}: {
  url: string;
  width: number;
  height: number;
  quad: Quad;
  busy: null | "use" | "park";
  source: Source["kind"];
  onChange: (quad: Quad) => void;
  onRetake: () => void;
  onGallery: (files: File[]) => void;
  onClose: () => void;
  onUse: () => void;
  onPark: () => void;
}) {
  const { t } = useTranslation();
  const svg = useRef<SVGSVGElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const keysHint = useId();
  const laterHint = useId();
  const long = Math.max(width, height);
  const reach = long * 0.06;
  const valid = convex(quad);
  const edge = valid ? "#7fe0a6" : "#f0c27a";

  const move = (corner: number, to: Point) => {
    const next = [...quad] as Quad;
    next[corner] = {
      x: Math.min(width, Math.max(0, to.x)),
      y: Math.min(height, Math.max(0, to.y)),
    };
    onChange(next);
  };
  const toImage = (event: PointerEvent): Point | null => {
    const matrix = svg.current?.getScreenCTM()?.inverse();
    if (!matrix) return null;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix);
    return { x: p.x, y: p.y };
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-3 px-4 pt-[max(16px,env(safe-area-inset-top))] pb-3">
        <button
          type="button"
          ref={focusClose}
          onClick={onClose}
          aria-label={t("add.scan.close")}
          className="pressable flex size-11 shrink-0 items-center justify-center rounded-full bg-white/15 text-white"
        >
          <Icon name="close" size={22} />
        </button>
        <div className="min-w-0">
          <h1 className="m-0 text-[22px] font-extrabold leading-tight">{t("add.scan.check")}</h1>
          <p className="m-0 text-[13px] font-semibold text-[#dfe5df]">{t("add.scan.checkHint")}</p>
        </div>
      </div>
      <div className="relative min-h-0 flex-1 px-3">
        <svg
          ref={svg}
          viewBox={`${-reach} ${-reach} ${width + 2 * reach} ${height + 2 * reach}`}
          preserveAspectRatio="xMidYMid meet"
          className="size-full touch-none select-none"
          onPointerMove={(event) => {
            if (dragging === null) return;
            const p = toImage(event);
            if (p) move(dragging, p);
          }}
          onPointerUp={() => setDragging(null)}
          onPointerCancel={() => setDragging(null)}
        >
          <title>{t("add.scan.photo")}</title>
          <image href={url} width={width} height={height} />
          <path
            d={`M0 0H${width}V${height}H0Z M${quad.map((p) => `${p.x} ${p.y}`).join(" L")}Z`}
            fill="rgba(0,0,0,.45)"
            fillRule="evenodd"
          />
          <polygon
            points={quad.map((p) => `${p.x},${p.y}`).join(" ")}
            fill="none"
            stroke={edge}
            strokeWidth={3}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          {CORNERS.map((corner, i) => {
            const p = quad[i] as Point;
            return (
              // biome-ignore lint/a11y/useSemanticElements: an SVG handle cannot be a <button>
              <g
                key={corner}
                role="button"
                tabIndex={0}
                aria-label={t(`add.scan.corner.${corner}`)}
                aria-describedby={keysHint}
                className="cursor-grab outline-none focus-visible:[&>circle:last-child]:stroke-white"
                onPointerDown={(event) => {
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                  setDragging(i);
                }}
                onKeyDown={(event) => {
                  const step = long * (event.shiftKey ? 0.05 : 0.01);
                  const by: Record<string, Point> = {
                    ArrowLeft: { x: -step, y: 0 },
                    ArrowRight: { x: step, y: 0 },
                    ArrowUp: { x: 0, y: -step },
                    ArrowDown: { x: 0, y: step },
                  };
                  const d = by[event.key];
                  if (!d) return;
                  event.preventDefault();
                  move(i, { x: p.x + d.x, y: p.y + d.y });
                }}
              >
                <circle cx={p.x} cy={p.y} r={reach} fill="transparent" />
                <circle
                  cx={p.x}
                  cy={p.y}
                  r={long * 0.022}
                  fill={dragging === i ? "#7fe0a6" : "rgba(255,255,255,.25)"}
                  stroke={edge}
                  strokeWidth={3}
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            );
          })}
        </svg>
        <p id={keysHint} className="sr-only">
          {t("add.scan.keys")}
        </p>
      </div>
      <div className="flex shrink-0 flex-col gap-2 px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))]">
        {source === "gallery" && (
          <input
            ref={picker}
            type="file"
            accept="image/*"
            multiple
            className="sr-only"
            onChange={(event) => {
              const files = [...(event.currentTarget.files ?? [])];
              event.currentTarget.value = "";
              if (files.length > 0) onGallery(files);
            }}
          />
        )}
        <p id={laterHint} className="m-0 text-center text-xs font-semibold text-[#dfe5df]">
          {t("add.scan.laterHint")}
        </p>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => (source === "gallery" ? picker.current?.click() : onRetake())}
            disabled={busy !== null}
            className="pressable flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-[16px] bg-white/15 px-3 text-sm font-extrabold disabled:opacity-50"
          >
            <Icon name={SOURCES[source].icon} size={18} />
            {t(SOURCES[source].again)}
          </button>
          <button
            type="button"
            onClick={onPark}
            disabled={busy !== null || !valid}
            aria-describedby={laterHint}
            className="pressable flex min-h-[48px] flex-1 items-center justify-center gap-1.5 rounded-[16px] border border-white/25 bg-white/15 px-3 text-sm font-extrabold text-white disabled:opacity-50"
          >
            {busy === "park" ? <Spinner /> : <Icon name="clock" size={18} />}
            {t("add.scan.later")}
          </button>
        </div>
        <button
          type="button"
          onClick={onUse}
          disabled={busy !== null || !valid}
          className="pressable flex min-h-[58px] w-full items-center justify-center gap-2 rounded-[18px] bg-white text-base font-extrabold text-[#1f4d36] disabled:opacity-50"
        >
          {busy === "use" ? <Spinner /> : <Icon name="check" size={20} />}
          {t("add.scan.use")}
        </button>
      </div>
    </>
  );
}

/** The receipt's outline in the video, in video pixels, while `running`: looked for a few
 * times a second, and eased so it glides. */
function useOutline(video: RefObject<HTMLVideoElement | null>, running: boolean): Quad | null {
  const [outline, setOutline] = useState<Quad | null>(null);
  useEffect(() => {
    const element = video.current;
    if (!element || !running) {
      setOutline(null);
      return;
    }
    const looker = frameLooker();
    let stopped = false;
    let timer = 0;
    let missed = 0;
    let current: Quad | null = null;
    // One frame at a time: a slow phone looks less often instead of falling behind.
    const step = async () => {
      const started = performance.now();
      if (element.readyState >= 2 && element.videoWidth > 0) {
        const found = await looker.look(element).catch(() => null);
        if (stopped) return;
        // Print alone is no receipt: a bottle's label or a keyboard has print too. The live view
        // only claims a receipt whose paper edge it sees.
        if (found?.by === "paper") {
          missed = 0;
          current = current ? halfway(current, found.quad) : found.quad;
        } else if (++missed >= LOST_LOOKS) current = null;
        setOutline(current);
      }
      timer = window.setTimeout(step, Math.max(0, LOOK_MS - (performance.now() - started)));
    };
    timer = window.setTimeout(step, LOOK_MS);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      looker.stop();
    };
  }, [video, running]);
  return outline;
}

/** The quad halfway from `from` to `to`, so the outline glides instead of jumping. */
function halfway(from: Quad, to: Quad): Quad {
  return from.map((p, i) => {
    const q = to[i] as Point;
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
  }) as Quad;
}
