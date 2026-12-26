import { type ReactNode, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../ui/Icon";
import { Fridge, groceries } from "./Fridge";

function ease(value: number, start: number, end: number) {
  const x = Math.min(1, Math.max(0, (value - start) / (end - start)));
  return x * x * (3 - 2 * x);
}

/** One reversible timeline. Work in the illustration's coordinates so the same
 * paths line up with the shelves even when the phone turns sideways. */
function animate(hero: HTMLElement) {
  function part<T extends Element>(selector: string) {
    const element = hero.querySelector<T>(selector);
    if (!element) throw new Error(`Missing hero element ${selector}`);
    return element;
  }
  const panel = part<HTMLElement>(".hero-panel");
  const orbit = part<SVGGElement>(".orbit");
  const door = part<SVGGElement>(".fridge-door");
  const front = part<SVGGElement>(".door-front");
  const inside = part<SVGGElement>(".door-inside");
  const receipt = part<SVGGElement>(".receipt-track");
  const reminder = part<SVGGElement>(".milk-reminder");
  const items = hero.querySelectorAll<SVGGElement>(".grocery");
  let frame = 0;
  let previous = -1;

  function draw() {
    frame = 0;
    const travel = hero.offsetHeight - panel.offsetHeight;
    const progress = travel > 0 ? Math.max(0, Math.min(1, panel.offsetTop / travel)) : 0;
    if (progress === previous) return;
    previous = progress;

    const scene = progress < 0.21 ? "intro" : progress < 0.69 ? "scan" : "dates";
    if (hero.dataset.scene !== scene) hero.dataset.scene = scene;

    const open = ease(progress, 0.06, 0.29);
    const lift = ease(progress, 0.63, 0.87);
    orbit.style.opacity = String(1 - open);
    door.setAttribute(
      "transform",
      `translate(222 345) skewY(${open * 9}) scale(${1 - 1.42 * open} 1) translate(-222 -345)`,
    );
    front.style.visibility = open < 1 / 1.42 ? "visible" : "hidden";
    inside.style.visibility = open < 1 / 1.42 ? "hidden" : "visible";
    receipt.setAttribute(
      "transform",
      `translate(${377 + 198 * open} ${641 - 418 * open}) rotate(${-9 + 19 * open}) scale(${1 + open * 0.46})`,
    );
    receipt.style.opacity = String(1 - ease(progress, 0.61, 0.72));
    reminder.style.opacity = String(ease(progress, 0.76, 0.87));
    groceries.forEach(([name, x, y, angle, shelfX, shelfY, size], index) => {
      const item = items.item(index);
      const start = 0.15 + index * 0.031;
      const pack = ease(progress, start, start + 0.21);
      const forward = name === "milk" ? lift : 0;
      const left = x + (shelfX - x) * pack - 140 * forward;
      const top = y + (shelfY - y) * pack - 85 * Math.sin(pack * Math.PI) + 35 * forward;
      const scale = 1 + (size - 1) * pack + 1.15 * forward;
      item.setAttribute(
        "transform",
        `translate(${left} ${top}) rotate(${angle * (1 - pack) - 10 * forward}) scale(${scale})`,
      );
      item.style.setProperty("--float", `${8 * (1 - pack)}px`);
    });
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(draw);
  }
  const resize = new ResizeObserver(schedule);
  resize.observe(panel);
  resize.observe(hero);
  window.addEventListener("scroll", schedule);
  draw();
  return () => {
    resize.disconnect();
    cancelAnimationFrame(frame);
    window.removeEventListener("scroll", schedule);
  };
}

export function Hero({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const hero = useRef<HTMLElement>(null);
  useEffect(() => {
    if (hero.current) return animate(hero.current);
  }, []);
  return (
    <section ref={hero} className="pantry-hero">
      <div className="hero-panel site-width">
        <div className="hero-copy">
          <div className="hero-intro">
            <h1>
              {t("landing.hero.title")} <em>{t("landing.hero.accent")}</em> {t("landing.hero.end")}
            </h1>
            <p className="hero-sub">{t("landing.hero.subtitle")}</p>
            <div className="hero-actions">
              {children}
              <a href="#journey" id="landing-hero-secondary" className="site-how">
                {t("landing.hero.ctaSecondary")} <Icon name="down" size={18} />
              </a>
            </div>
          </div>
          <h2 className="hero-scan">
            {t("landing.hero.scan")} <em>{t("landing.hero.fill")}</em>
          </h2>
          <h2 className="hero-dates">
            {t("landing.hero.dates")} <em>{t("landing.hero.first")}</em>
          </h2>
        </div>
        <Fridge />
      </div>
    </section>
  );
}
