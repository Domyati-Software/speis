import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";

/** A chore other apps leave to you. What Speis does instead follows it. */
export function Elsewhere({ chore }: { chore: string }) {
  const { t } = useTranslation();
  return (
    <p className="swap-old">
      <span className="swap-tag">{t("landing.swap.elsewhere")}</span> {chore}
    </p>
  );
}

const swaps = [
  ["mail", "mail"],
  ["stores", "receipt"],
] as const;

/** What fits no single step of the story, and when Speis is the wrong choice. */
export function MoreSwaps() {
  const { t } = useTranslation();
  return (
    <ul className="swaps">
      {swaps.map(([name, icon]) => (
        <li key={name} className="swap" data-swap={name}>
          <span className="swap-icon">
            <Icon name={icon} size={24} />
          </span>
          <div>
            <Elsewhere chore={t(`landing.swap.${name}Old`)} />
            <strong className="swap-new">{t(`landing.swap.${name}New`)}</strong>
            <p className="swap-body">{t(`landing.swap.${name}Body`)}</p>
          </div>
        </li>
      ))}
      <li className="swap swap-honest">
        <strong className="swap-new">{t("landing.swap.notTitle")}</strong>
        <ul className="swap-reasons">
          {(["Nutrition", "Stores", "Receipt"] as const).map((reason) => (
            <li key={reason} className="swap-reason">
              <Icon name="close" size={18} />
              {t(`landing.swap.not${reason}`)}
            </li>
          ))}
        </ul>
      </li>
    </ul>
  );
}
