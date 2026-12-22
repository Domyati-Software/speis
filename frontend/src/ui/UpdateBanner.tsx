import { useTranslation } from "react-i18next";
import { dismissNewVersion, loadNewVersion, useNewVersion } from "../pwa/update";
import { Icon } from "./Icon";

export function UpdateBanner() {
  const { t } = useTranslation();
  if (!useNewVersion()) return null;
  return (
    <output className="flex flex-wrap items-center justify-center gap-x-2 bg-brand-soft pt-[env(safe-area-inset-top)] pr-2 pl-4 text-sm font-bold text-brand-ink">
      <span className="max-w-max grow basis-28 py-1">{t("flows.update.ready")}</span>
      <span className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void loadNewVersion()}
          className="pressable min-h-11 rounded-xl px-2 font-extrabold underline underline-offset-2"
        >
          {t("flows.update.refresh")}
        </button>
        <button
          type="button"
          aria-label={t("flows.update.dismiss")}
          onClick={dismissNewVersion}
          className="pressable flex size-11 items-center justify-center rounded-full"
        >
          <Icon name="close" size={18} />
        </button>
      </span>
    </output>
  );
}
