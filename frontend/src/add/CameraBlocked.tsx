import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";

/** Why the camera does not show, over the camera area, with a retry where retrying can help. */
export function CameraBlocked({
  status,
  body,
  onRetry,
  className = "top-[calc(env(safe-area-inset-top)+68px)]",
}: {
  status: "denied" | "unavailable" | "failed";
  /** What still works without the camera, in place of how to get it back. */
  body?: string;
  onRetry: () => void;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={`absolute inset-x-5 flex gap-3 rounded-2xl bg-black/35 p-3.5 ${className}`}>
      <Icon name="cameraOff" size={26} className="mt-0.5 text-[#f0c27a]" />
      <div className="flex min-w-0 flex-col gap-1.5">
        <p className="m-0 text-[15px] font-extrabold">{t(`add.camera.${status}.title`)}</p>
        <p className="m-0 text-[13px] font-semibold leading-snug text-[#dfe5df]">
          {body ?? t(`add.camera.${status}.body`)}
        </p>
        {status !== "unavailable" && (
          <button
            type="button"
            onClick={onRetry}
            className="pressable mt-0.5 min-h-9 self-start rounded-full bg-white/90 px-3.5 text-sm font-extrabold text-[#1f4d36]"
          >
            {t("add.camera.retry")}
          </button>
        )}
      </div>
    </div>
  );
}
