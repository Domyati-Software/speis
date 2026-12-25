import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { CameraBlocked } from "./CameraBlocked";
import type { CameraStatus } from "./useCamera";

export function statusLine(status: CameraStatus, t: TFunction): string {
  if (status === "live") return t("add.camera.live");
  if (status === "starting") return t("add.camera.starting");
  return "";
}

/**
 * The grab bar on top of the sheet: dragged up it hides the camera, dragged down it shows it, and a
 * tap or Enter switches between the two.
 */
export function SheetHandle({
  scanning,
  onScanning,
}: {
  scanning: boolean;
  onScanning: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const from = useRef<number | null>(null);
  const dragged = useRef(false);
  return (
    <button
      type="button"
      aria-label={t(scanning ? "add.hideCamera" : "add.showCamera")}
      onPointerDown={(event) => {
        from.current = event.clientY;
        dragged.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerUp={(event) => {
        if (from.current === null) return;
        const dy = event.clientY - from.current;
        from.current = null;
        if (Math.abs(dy) < DRAG_PX) return;
        dragged.current = true;
        onScanning(dy > 0);
      }}
      onClick={() => {
        if (dragged.current) dragged.current = false;
        else onScanning(!scanning);
      }}
      className="relative flex h-6 w-full shrink-0 touch-none items-end justify-center before:absolute before:inset-x-0 before:-inset-y-2.5 lg:hidden"
    >
      <span className="h-[5px] w-10 rounded-[3px] bg-bar-off" />
    </button>
  );
}

// How far the grab bar has to move to count as a drag and not a tap.
const DRAG_PX = 24;

export function CameraView({
  videoRef,
  status,
  flash,
  compact,
  onWake,
}: {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  status: CameraStatus;
  flash: number;
  compact: boolean;
  onWake: () => void;
}) {
  const { t } = useTranslation();
  const [green, setGreen] = useState(false);
  useEffect(() => {
    if (flash === 0) return;
    setGreen(true);
    const timer = setTimeout(() => setGreen(false), 650);
    return () => clearTimeout(timer);
  }, [flash]);
  const live = status === "live";
  const blocked = status === "denied" || status === "unavailable" || status === "failed";
  const corner = `absolute size-7 border-4 transition-colors duration-150 ${green ? "border-cam-success" : "border-white"}`;

  return (
    <div className="absolute inset-0 overflow-hidden bg-cam-2">
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_35%,#3a403a_0%,#2a302b_70%)]"
      />
      <video
        ref={videoRef}
        muted
        playsInline
        className={`absolute inset-0 size-full object-cover transition-opacity duration-200 ${live ? "opacity-100" : "opacity-0"}`}
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[linear-gradient(to_bottom,rgba(0,0,0,.45),transparent_30%,transparent_55%,rgba(0,0,0,.6))]"
      />
      {blocked ? (
        <CameraBlocked status={status} onRetry={onWake} />
      ) : status === "asleep" ? (
        <div className="absolute inset-x-6 top-[72px] flex flex-col items-center gap-3 text-center">
          <Icon name="pause" size={28} />
          <p className="m-0 text-sm font-semibold">{t("add.camera.asleep")}</p>
          <button
            type="button"
            onClick={onWake}
            className="pressable min-h-11 rounded-full bg-white px-4 font-extrabold text-forest-card"
          >
            {t("add.camera.wake")}
          </button>
        </div>
      ) : (
        <div
          aria-hidden="true"
          className={`absolute top-[calc(env(safe-area-inset-top)+76px)] left-1/2 -translate-x-1/2 rounded-2xl transition-[height,width,box-shadow] duration-150 ${compact ? "h-[84px] w-[210px]" : "h-[118px] w-[240px]"} ${green ? "shadow-[0_0_0_9999px_rgba(46,106,76,.18),0_0_28px_rgba(127,224,166,.55)]" : ""}`}
        >
          <span className={`${corner} top-0 left-0 rounded-tl-[14px] border-r-0 border-b-0`} />
          <span className={`${corner} top-0 right-0 rounded-tr-[14px] border-b-0 border-l-0`} />
          <span className={`${corner} bottom-0 left-0 rounded-bl-[14px] border-t-0 border-r-0`} />
          <span className={`${corner} right-0 bottom-0 rounded-br-[14px] border-t-0 border-l-0`} />
          <span
            className={`absolute inset-x-[18px] top-1/2 h-0.5 -translate-y-1/2 rounded-sm transition-colors duration-150 ${green ? "bg-cam-success" : live ? "bg-chart-eaten" : "bg-white/30"}`}
          />
        </div>
      )}
    </div>
  );
}
