import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { shortNames } from "../ui/model";
import { Tile } from "../ui/parts";
import { products } from "./demoFoods";
import { StoryStep } from "./Story";

const answers = ["still", "less", "gone"] as const;
type Answer = (typeof answers)[number];

/** When Speis asks outside the fridge check. Each line is the app's own question. */
const moments = [
  ["receipt", "shop"],
  ["bell", "push"],
  ["snow", "freezer"],
] as const;

export function CheckDemo() {
  const { t } = useTranslation();
  const [given, setGiven] = useState<Answer[]>([]);
  const ask = useRef<HTMLDivElement>(null);
  // Eight days after the receipt, five after the pasta.
  const lots = [
    {
      ...products.eggs,
      name: t("landing.demo.eggs"),
      why: t("check.why.pace", { usual: 7, seenDays: 8 }),
    },
    {
      icon: "cheese",
      tile: "butter",
      name: t("landing.recipe.cheese"),
      why: t("check.why.opened", { count: 5 }),
    },
    {
      icon: "yogurt",
      tile: "blue",
      name: t("landing.check.yogurt"),
      why: t("check.why.stale", { seenDays: 9, horizon: 7 }),
    },
  ] as const;
  const lot = lots[given.length];
  const labels = {
    still: t("check.still"),
    less: t("check.less"),
    gone: t("landing.check.gone"),
  };

  function move(next: Answer[]) {
    // The buttons are replaced with each food. Tab starts at the new ones.
    ask.current?.focus({ preventScroll: true });
    setGiven(next);
  }

  return (
    <StoryStep
      id="check"
      when={t("landing.check.when")}
      title={
        <>
          {t("landing.check.title")} <em>{t("landing.check.accent")}</em>
        </>
      }
      body={t("landing.check.body")}
    >
      <div className="check-scene">
        <div className="check-card">
          <strong>
            <Icon name="fridgeCheck" />
            {t("check.title")}
            <span>
              {given.length} / {lots.length}
            </span>
          </strong>
          <progress value={given.length} max={lots.length} aria-label={t("check.progress")} />
          <div className="check-ask" ref={ask} tabIndex={-1} aria-live="polite" aria-atomic="true">
            {lot ? (
              <fieldset className="check-lot" key={lot.icon}>
                <legend>{lot.name}</legend>
                <Tile icon={lot.icon} tile={lot.tile} size="xl" short={shortNames(lot.name)} />
                <small>{lot.why}</small>
                <div>
                  {answers.map((answer) => (
                    <button
                      type="button"
                      key={answer}
                      data-answer={answer}
                      onClick={() => move([...given, answer])}
                    >
                      {labels[answer]}
                    </button>
                  ))}
                </div>
              </fieldset>
            ) : (
              <div className="check-done">
                <Icon name="check" size={30} />
                <b>{t("check.doneTitle")}</b>
                <ul>
                  {answers.map((answer) => (
                    <li key={answer}>
                      <b>{given.filter((one) => one === answer).length}</b> {labels[answer]}
                    </li>
                  ))}
                </ul>
                <button type="button" className="check-again" onClick={() => move([])}>
                  <Icon name="undo" size={18} />
                  {t("landing.check.again")}
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="check-moments">
          <span className="feature-label" id="check-also">
            {t("landing.check.also")}
          </span>
          <ul aria-labelledby="check-also">
            {moments.map(([icon, moment]) => (
              <li key={moment}>
                <Icon name={icon} size={20} />
                <span>
                  <small>{t(`landing.check.${moment}When`)}</small>
                  {t(`landing.check.${moment}Ask`)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </StoryStep>
  );
}
