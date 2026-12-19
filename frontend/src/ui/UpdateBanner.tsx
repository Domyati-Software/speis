import { useTranslation } from "react-i18next";
import { loadNewVersion, useNewVersion } from "../pwa/update";
import { Icon } from "./Icon";
import { TOAST_ACTION, TOAST_CARD, TOAST_ICON } from "./toast";

export function UpdateBanner() {
  const { t } = useTranslation();
  if (!useNewVersion()) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[max(12px,env(safe-area-inset-top))] z-[80] mx-auto flex max-w-md justify-center px-4">
      <output className={TOAST_CARD}>
        <Icon name="undo" size={20} className={TOAST_ICON} />
        <span className="min-w-0 flex-1">{t("flows.update.ready")}</span>
        <button type="button" onClick={() => void loadNewVersion()} className={TOAST_ACTION}>
          {t("flows.update.refresh")}
        </button>
      </output>
    </div>
  );
}
