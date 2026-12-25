import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";

/** A chore other apps leave to you, and what Speis does instead. */
function Swap({ name, icon }: { name: "mail" | "stores"; icon: "mail" | "receipt" }) {
  const { t } = useTranslation();
  return (
    <div className="swap" data-swap={name}>
      <span className="swap-icon">
        <Icon name={icon} size={24} />
      </span>
      <div>
        <p className="swap-old">
          <span className="swap-tag">{t("landing.swap.elsewhere")}</span>{" "}
          {t(`landing.swap.${name}Old`)}
        </p>
        <strong className="swap-new">{t(`landing.swap.${name}New`)}</strong>
        <p className="swap-body">{t(`landing.swap.${name}Body`)}</p>
      </div>
    </div>
  );
}

/** What fits no single step of the story, and when Speis is the wrong choice. */
export function MoreSwaps() {
  const { t } = useTranslation();
  return (
    <ul className="swaps">
      <li>
        <Swap name="mail" icon="mail" />
      </li>
      <li>
        <Swap name="stores" icon="receipt" />
      </li>
      <li>
        <div className="swap swap-honest">
          <strong className="swap-new">{t("landing.swap.notTitle")}</strong>
          <ul className="swap-reasons">
            {(["Nutrition", "Stores", "Receipt"] as const).map((reason) => (
              <li key={reason} className="swap-reason">
                <Icon name="close" size={18} />
                {t(`landing.swap.not${reason}`)}
              </li>
            ))}
          </ul>
        </div>
      </li>
    </ul>
  );
}
