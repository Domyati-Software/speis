import "../../src/index.css";
import "./guide.css";
import { type CSSProperties, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider, useTranslation } from "react-i18next";
import { Figure, type Part, Shares, Title } from "../../src/home/Tiles";
import { createI18n } from "../../src/i18n";
import { RecipePot } from "../../src/recipes/RecipePot";
import { Icon } from "../../src/ui/Icon";
import { formatMoney, formatMonthName } from "../../src/ui/impactFormat";
import { addDays, expiryBadge, type IsoDate, type StockItem } from "../../src/ui/model";
import { listMotion } from "../../src/ui/motion";
import {
  Checkbox,
  Choice,
  EmptyState,
  LevelBars,
  Pill,
  PrimaryButton,
  SectionTitle,
  Segmented,
  SwitchRow,
  Tile,
  useLanguage,
  useToday,
} from "../../src/ui/parts";
import { Stepper } from "../../src/ui/Stepper";
import { StockActionSheet } from "../../src/ui/StockList";

const i18n = createI18n("en");
const sections = ["Colour", "Typography", "Layout", "Components", "Patterns", "Motion"] as const;
const palette = [
  ["canvas", "Canvas"],
  ["card", "Card"],
  ["line", "Outline"],
  ["chip", "Neutral"],
  ["ink", "Text"],
  ["ink-2", "Supporting text"],
  ["brand", "Primary action"],
  ["brand-ink", "Headings"],
  ["brand-soft", "Highlight"],
  ["green-line", "Later"],
  ["amber-ink", "Soon"],
  ["danger-ink", "Today"],
  ["focus", "Focus"],
  ["freeze-ink", "Frozen"],
  ["forest-card", "Report"],
  ["on-forest", "Report text"],
] as const;
const pairs = [
  ["ink", "canvas"],
  ["ink-2", "card"],
  ["brand-ink", "brand-soft"],
  ["white", "brand"],
  ["danger-ink", "card"],
  ["amber-ink", "card"],
  ["on-forest", "forest-card"],
  ["white", "danger"],
] as const;

function token(name: string) {
  if (name === "white") return "#ffffff";
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
  // CSS minification can shorten #ffffff to #fff.
  return value.replace(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/i, "#$1$1$2$2$3$3");
}
function luminance(hex: string) {
  return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
    const v = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return sum + weight * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
}
function ratio(a: string, b: string) {
  const x = luminance(token(a)),
    y = luminance(token(b));
  return ((Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)).toFixed(2);
}
function Section({
  title,
  description,
  children,
}: {
  title: (typeof sections)[number];
  description: string;
  children: ReactNode;
}) {
  const id = title.toLowerCase();
  return (
    <section className="guide-section" id={id} aria-labelledby={`${id}-title`}>
      <div className="guide-heading">
        <h2 className="app-display" id={`${id}-title`}>
          <span>0{sections.indexOf(title) + 1}</span>
          {title}
        </h2>
        <p>{description}</p>
      </div>
      {children}
    </section>
  );
}
function Palette() {
  const [notice, setNotice] = useState<{ label: string; message: string; copied: boolean }>();
  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice({ label, message: `Copied ${label} · ${value}`, copied: true });
    } catch {
      setNotice({
        label,
        message: `${label} · ${value} · Select the value to copy it.`,
        copied: false,
      });
    }
  };
  return (
    <Section
      title="Colour"
      description="Choose a role first. Switch themes to see how the same role changes. Select a swatch to copy its hex value."
    >
      <div className="swatches">
        {palette.map(([key, label]) => {
          const color = token(key);
          return (
            <button
              key={key}
              type="button"
              className="swatch surface-group"
              onClick={() => void copy(label, color)}
              aria-label={`Copy ${label} ${color}`}
            >
              <span className="swatch-fill" style={{ backgroundColor: color }}>
                {notice?.label === label && notice.copied && (
                  <span className="copy-confirm">Copied</span>
                )}
              </span>
              <span>
                <strong>{label}</strong>
                <code>{color}</code>
              </span>
              <span>
                <code>--{key}</code>
                <Icon name="copy" size={14} />
              </span>
            </button>
          );
        })}
      </div>
      <p className="copy-note" role="status">
        {notice?.message}
      </p>
      <h3 className="section-title">Text contrast</h3>
      <p>
        These ratios use the current CSS values. Our target for regular text is 4.5:1 or higher.
      </p>
      <div className="pair-grid">
        {pairs.map(([text, bg]) => (
          <div key={text + bg} className="pair">
            <span style={{ color: token(text), background: token(bg) }}>Aa</span>
            <div>
              <strong>{ratio(text, bg)}:1</strong>
              <small>
                {text} on {bg}
              </small>
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

const type = [
  ["page-title", "Inventory", "Page title", "Fraunces · 28 / 38"],
  ["detail-title", "Food and waste", "Detail title", "Fraunces · 26 / 34"],
  ["feature-title", "Cook tonight", "Feature title", "Fraunces · 24 / 30"],
  ["form-title", "Ingredients", "Form section", "Fraunces · 22"],
  ["sheet-title", "Move to", "Sheet title", "Nunito · 21"],
  ["section-title", "From your kitchen", "List heading", "Nunito · 16 / 18"],
  ["sample-body", "Choose a food or scan a barcode.", "Body & input", "Nunito · 16"],
  ["section-label", "This month", "Short label", "Nunito · 13"],
  ["sample-meta", "Confirmed today", "Supporting text", "Nunito · 13"],
] as const;
/** The named sizes between Tailwind's own steps. */
const steps = [
  ["text-micro", "×4", "A count on a tile, a tag", "11"],
  ["text-note", "Best before · fridge", "A caption, a short label", "13"],
  ["text-control", "Check the whole fridge", "A compact action", "15"],
  ["text-lead", "Add to inventory", "A main action", "17"],
  ["text-title", "Ingredients", "A heading in a card", "22"],
  ["text-display", "12 saved", "A display figure", "26 · 34 · 40"],
] as const;
function Typography() {
  return (
    <Section
      title="Typography"
      description="Fraunces introduces a screen or a group of tasks. Nunito carries instructions, ingredients, amounts and controls. Sizes are in pixels for phone and larger layouts."
    >
      <div className="surface-group type-table">
        {type.map(([style, example, role, spec]) => (
          <div key={style}>
            <span className={style}>{example}</span>
            <div>
              <strong>{role}</strong>
              <small>{spec}</small>
              {!style.startsWith("sample-") && <code>.{style}</code>}
            </div>
          </div>
        ))}
      </div>
      <div className="surface-group type-table">
        {steps.map(([step, example, role, size]) => (
          <div key={step}>
            <span className={`${step} font-extrabold`}>{example}</span>
            <div>
              <strong>{role}</strong>
              <small>Nunito · {size}</small>
              <code>.{step}</code>
            </div>
          </div>
        ))}
      </div>
      <p>
        Every size is a named step: Tailwind's own, or one of these. A size in square brackets on a
        screen fails the tests. Use sentence case and let food names wrap. Reserve uppercase for
        short labels. Line up changing counts with tabular numerals.
      </p>
    </Section>
  );
}
function Layout() {
  return (
    <Section
      title="Layout"
      description="Start with a 4 px grid. Keep related items close and give separate tasks more space."
    >
      <div className="guide-two">
        <article className="surface-group demo">
          <h3 className="section-title">Spacing</h3>
          {(
            [
              [4, "Icon detail"],
              [8, "Rows and related actions"],
              [12, "Food tile to name"],
              [16, "Phone page inset"],
              [24, "Form sections"],
              [32, "Large screen inset"],
            ] as const
          ).map(([v, label]) => (
            <div className="spacing" key={v}>
              <code>{v} px</code>
              <span style={{ width: v }} />
              {label}
            </div>
          ))}
        </article>
        <article className="surface-group demo">
          <h3 className="section-title">Corner radius</h3>
          <div className="corners">
            {(
              [
                ["sm", "Mark"],
                ["lg", "Part of a card"],
                ["xl", "Compact control"],
                ["2xl", "Card, field, action"],
                ["3xl", "Sheet, panel"],
              ] as const
            ).map(([step, role]) => (
              <div key={step}>
                <span style={{ borderRadius: `var(--radius-${step})` }} />
                <strong>{role}</strong>
                <code>
                  {step} · {token(`radius-${step}`)}
                </code>
              </div>
            ))}
          </div>
          <p>
            Use pills for a filter or a short status. Round navigation buttons use a 44 px square
            target.
          </p>
        </article>
      </div>
      <div className="sizes">
        {(
          [
            ["target-size", "Touch target"],
            ["field-size", "Text field"],
            ["action-size", "Main action"],
          ] as const
        ).map(([k, label]) => (
          <div key={k}>
            <span style={{ height: token(k) }} />
            <div>
              <strong>{label}</strong>
              <small>{token(k)} minimum</small>
            </div>
          </div>
        ))}
      </div>
      <h3 className="section-title">Responsive layouts</h3>
      <div className="frames">
        <article>
          <div className="frame phone" aria-hidden="true">
            <div />
            <div />
            <div />
            <div />
          </div>
          <strong>Phone · from 320 px</strong>
          <p>Stack food rows. Keep the tabs or the main action within thumb reach.</p>
        </article>
        <article>
          <div className="frame tablet" aria-hidden="true">
            <div />
            <div />
            <div />
            <div />
          </div>
          <strong>Tablet · from 768 px</strong>
          <p>Use two columns for food lists. A single item can span both columns.</p>
        </article>
        <article>
          <div className="frame desktop" aria-hidden="true">
            <div />
            <div />
          </div>
          <strong>Desktop · from 1024 px</strong>
          <p>
            Move tabs to the header and keep them on a food or recipe page. Give the extra width to
            a second column before a row gets stretched.
          </p>
        </article>
      </div>
      <h3 className="section-title">Page widths</h3>
      <div className="frames">
        <article>
          <div className="frame width wide" aria-hidden="true">
            <div />
            <div />
            <div />
          </div>
          <strong>Several columns</strong>
          <p>
            Home, the inventory and the settings hub fill the frame:{" "}
            <code>{'<TabPage width="wide">'}</code>.
          </p>
        </article>
        <article>
          <div className="frame width narrow" aria-hidden="true">
            <div />
          </div>
          <strong>One column</strong>
          <p>
            The shopping list and one settings section read at one column:{" "}
            <code>{'<TabPage width="narrow">'}</code>.
          </p>
        </article>
        <article>
          <div className="frame width detail" aria-hidden="true">
            <div />
            <div />
          </div>
          <strong>One food or recipe</strong>
          <p>
            <code>DetailPage</code>: a phone shows Back, a desktop keeps the tabs. A{" "}
            <code>wide</code> page places the details beside the stock, a <code>narrow</code> one
            stays one column for reading.
          </p>
        </article>
      </div>
    </Section>
  );
}
function Controls() {
  const { t } = useTranslation();
  const de = useLanguage() === "de";
  const [name, setName] = useState("");
  const [portions, setPortions] = useState(2);
  const [saved, setSaved] = useState("");
  const [place, setPlace] = useState<"fridge" | "pantry" | "freezer">("fridge");
  const [level, setLevel] = useState<"low" | "half" | "full">("half");
  const [notify, setNotify] = useState(true);
  return (
    <Section
      title="Components"
      description="Try the controls in English and German. The examples keep changes on this page."
    >
      <div className="guide-two">
        <article className="surface-group demo">
          <h3 className="section-title">Inputs & actions</h3>
          <p>Give every input a name. Save stays disabled until the recipe has a name.</p>
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) setSaved(name.trim());
            }}
          >
            <label className="guide-label">
              {t("recipes.edit.name")}
              <span className="field bg-canvas">
                <Icon name="book" />
                <input
                  value={name}
                  onChange={(e) => {
                    setName(e.target.value);
                    setSaved("");
                  }}
                  placeholder={t("recipes.edit.namePlaceholder")}
                  maxLength={80}
                />
              </span>
            </label>
            <div className="inline-demo">
              <strong>{t("recipes.edit.portions")}</strong>
              <div className="portion-pill">
                <Stepper
                  value={portions}
                  size="compact"
                  label={t("recipes.edit.portions")}
                  fewer={t("recipes.cook.fewer")}
                  more={t("recipes.cook.more")}
                  onChange={(v) => {
                    setPortions(v);
                    setSaved("");
                  }}
                />
              </div>
            </div>
            <PrimaryButton type="submit" disabled={!name.trim()} icon="check">
              {t("recipes.edit.saveNew")}
            </PrimaryButton>
            <button
              type="button"
              className="pressable action-secondary action-compact"
              onClick={() => {
                setName("");
                setSaved("");
                setPortions(2);
              }}
            >
              {de ? "Zurücksetzen" : "Reset"}
            </button>
            <button type="button" data-tone="quiet" className="pressable action-text self-center">
              {de ? "Schätzung behalten" : "Keep the estimate"}
            </button>
            <p role="status">
              {saved &&
                `${de ? "Beispiel gespeichert" : "Example saved"} · ${saved} · ${t("recipes.portions", { count: portions })}`}
            </p>
          </form>
        </article>
        <article className="surface-group demo">
          <h3 className="section-title">Choices & settings</h3>
          <p>
            Use a filter for a subset, a segmented control for one value and a switch for an
            independent setting.
          </p>
          <div className="choice-row">
            {(["fridge", "pantry", "freezer"] as const).map((key) => (
              <Choice key={key} on={place === key} onClick={() => setPlace(key)}>
                {t(`household.locations.kind.${key}`)}
              </Choice>
            ))}
          </div>
          <Segmented
            label={de ? "Füllstand" : "Level"}
            value={level}
            onChange={setLevel}
            options={(["low", "half", "full"] as const).map((key) => ({
              value: key,
              label: (
                <>
                  <LevelBars level={key} />
                  {t(`levelShort.${key}`)}
                </>
              ),
            }))}
          />
          <div className="outline-wrap">
            <SwitchRow
              checked={notify}
              title={de ? "Erinnerungen" : "Reminders"}
              line={de ? "Morgens um 8 Uhr" : "Every morning at 8 am"}
              onChange={setNotify}
            />
          </div>
        </article>
      </div>
      <div className="icon-line">
        {(
          [
            "back",
            "close",
            "search",
            "plus",
            "check",
            "pencil",
            "basket",
            "scan",
            "book",
            "pot",
            "calendar",
            "bin",
          ] as const
        ).map((icon) => (
          <span key={icon}>
            <Icon name={icon} size={22} />
            <code>{icon}</code>
          </span>
        ))}
      </div>
      <p>
        Draw action icons on a 24-unit grid with rounded strokes. Give icon buttons a translated
        accessible name. Use round buttons for Back and Close. Keep removal separate.
      </p>
      <div className="guide-note">
        <Icon name="check" size={22} />
        <p>
          <strong>Keyboard and touch.</strong> Tab through the controls to see the focus ring. A
          press gives brief feedback. With reduced motion on, the controls stay still. Use a real
          disabled button when the action is unavailable.
        </p>
      </div>
    </Section>
  );
}
const sampleFoods = [
  { icon: "tomato", tile: "red", de: "Tomaten", en: "Tomatoes", dateKind: "best_before", days: 0 },
  {
    icon: "mozzarella",
    tile: "cream",
    de: "Mozzarella",
    en: "Mozzarella",
    dateKind: "use_by",
    days: 1,
  },
  {
    icon: "carrot",
    tile: "green",
    de: "Karotten",
    en: "Carrots",
    dateKind: "best_before",
    days: 5,
  },
  { icon: "yogurt", tile: "blue", de: "Joghurt", en: "Yogurt", dateKind: "best_before", days: -1 },
] as const;
function Patterns() {
  const { t } = useTranslation();
  const language = useLanguage();
  const [q, setQ] = useState("");
  const today = "2026-03-16";
  const matches = sampleFoods.filter((food) =>
    food[language].toLowerCase().includes(q.trim().toLowerCase()),
  );
  const places = [
    ["fridge", 8, "bg-bar-on"],
    ["freezer", 4, "bg-chart-frozen"],
    ["pantry", 8, "bg-amber-fill"],
  ] as const;
  const stock: Part[] = places.map(([kind, value, color]) => ({
    key: kind,
    value,
    color,
    label: `${t(`landing.kitchen.${kind}`)} ${value}`,
  }));
  const results = [
    ["eaten", 5, "bg-chart-eaten"],
    ["frozen", 1, "bg-chart-frozen"],
    ["thrown", 1, "bg-chart-discarded"],
  ] as const;
  const outcomes: Part[] = results.map(([kind, value, color]) => ({
    key: kind,
    value,
    color,
    label: t(`flows.waste.legend.${kind}`, { count: value }),
  }));
  return (
    <Section
      title="Patterns"
      description="Keep food names, dates and actions in predictable positions. Reserve the strongest contrast for the next decision."
    >
      <div className="guide-two">
        <article className="demo guide-example">
          <h3 className="section-title">Search & stock</h3>
          <p>
            Try filtering the food list. Keep the date next to its meaning, even on a narrow phone.
          </p>
          <div className="field">
            <Icon name="search" />
            <input
              type="search"
              value={q}
              aria-label={t("add.searchPlaceholder")}
              placeholder={t("add.searchPlaceholder")}
              onChange={(e) => setQ(e.target.value)}
            />
            {q && (
              <button
                className="clear-demo"
                type="button"
                aria-label={t("common.clear")}
                onClick={() => setQ("")}
              >
                <Icon name="close" />
              </button>
            )}
          </div>
          <ul className="surface-group guide-list">
            {matches.map((food) => {
              const badge = expiryBadge(
                { expiresOn: addDays(today, food.days), dateKind: food.dateKind },
                today,
                t,
                language,
              );
              return (
                <li key={food.icon}>
                  <Tile icon={food.icon} tile={food.tile} short={{ en: "", de: "" }} />
                  <div>
                    <strong>{food[language]}</strong>
                    <small>{badge.caption}</small>
                  </div>
                  <Pill badge={badge} />
                </li>
              );
            })}
            {!matches.length && <li>{language === "de" ? "Keine Treffer" : "No matches"}</li>}
          </ul>
        </article>
        <article className="demo guide-example">
          <h3 className="section-title">Featured recipe</h3>
          <p>Give one suggestion a larger surface. Reuse its ingredient art on the detail page.</p>
          <div className="surface-feature guide-feature">
            <strong>{t("recipes.suggest.label")}</strong>
            <div className="fan">
              {sampleFoods.slice(0, 3).map((food) => (
                <Tile
                  key={food.icon}
                  icon={food.icon}
                  tile={food.tile}
                  short={{ en: "", de: "" }}
                  size="hero"
                />
              ))}
            </div>
            <div className="feature-title">
              {language === "de" ? "Bunter Gemüsesalat" : "Garden salad"}
            </div>
            <span>{t("recipes.usesExpiring")}</span>
            <span>
              <Icon name="check" size={18} />
              {t("recipes.allHome", { count: 3 })}
            </span>
          </div>
        </article>
      </div>
      <article className="demo">
        <h3 className="section-title">Summary tiles</h3>
        <p>
          One tile answers one question with one figure. The label names the place or the period,
          the bar under the figure shows how it splits, and the whole tile opens the page that holds
          the detail. A result takes the report tone. Leave a figure out when nobody has data for
          it.
        </p>
        <div className="guide-tiles">
          <div className="stat-tile">
            <Title>{t("tabs.inventory")}</Title>
            <Figure value={20} unit={t("home.atHome", { count: 20 })} />
            <Shares parts={stock} />
          </div>
          <div className="stat-tile" data-tone="report">
            <Title tone="text-on-forest">{formatMonthName(today, language, "long")}</Title>
            <Figure value={formatMoney(1444, "EUR", language)} unit={t("home.month.saved")} />
            <Shares parts={outcomes} />
          </div>
        </div>
      </article>
      <div className="guide-note">
        <Icon name="calendar" size={24} />
        <p>
          <strong>Date badges.</strong> Fill the badge for a use-by date and outline it for a
          best-before date. Once a best-before date passes, show the eye icon and a check prompt.
          Pair every colour with a date or status.
        </p>
      </div>
      <h3 className="section-title">Rows, groups and sheets</h3>
      <div className="guidance">
        <p>
          <strong>Group</strong> Put <code>SectionTitle</code> above a group and pass its{" "}
          <code>count</code>. The chip sits right after the name on every page.
        </p>
        <p>
          <strong>Row</strong> Food tile, name, then date or amount. The “…” at the end opens the
          same menu wherever the food is listed. Tapping the row opens the food.
        </p>
        <p>
          <strong>Sheet</strong> Use a sheet for a short decision that keeps the page in view. Give
          it a <code>sheet-title</code>, three to five actions and the destructive one last, in red.
        </p>
        <p>
          <strong>Main action</strong> One filled button per view. Everything else is soft, outlined
          or a text link.
        </p>
      </div>
      <h3 className="section-title">When the list changes</h3>
      <div className="guidance">
        <p>
          <strong>Loading</strong> Reserve the space a row needs. Keep search available while the
          next items arrive.
        </p>
        <p>
          <strong>Empty</strong> Offer the first useful action. For an empty search result, keep the
          query visible and easy to clear.
        </p>
        <p>
          <strong>Error</strong> Say what failed beside the action. Keep the food or recipe draft in
          place so the person can retry.
        </p>
      </div>
    </Section>
  );
}
/** One full pack of a sample food in the fridge, as the app's own row menu wants it. */
function sampleLot(food: (typeof sampleFoods)[number], today: IsoDate): StockItem {
  const location = { id: "fridge", name: "Fridge", kind: "fridge" } as const;
  const expiresOn = addDays(today, food.days);
  return {
    id: food.icon,
    key: { food_id: food.icon, location_id: location.id, expires_on: expiresOn, variant: null },
    foodId: food.icon,
    names: { de: food.de, en: food.en },
    short: { de: "", en: "" },
    icon: food.icon,
    variant: null,
    needsVariant: false,
    category: "dairy",
    tile: food.tile,
    location,
    level: "full",
    units: 1,
    expiresOn,
    dateKind: food.dateKind,
    openedOn: null,
    frozenOn: null,
    needsReview: false,
    estimated: false,
    homemade: false,
    counted: false,
    predictions: {},
    openedDays: null,
    addedOn: today,
    addedBy: null,
    confirmedOn: today,
    confirmedAt: `${today}T12:00:00Z`,
    source: null,
  };
}

const curves = [
  ["out", "--ease-out", "Things that arrive", "Page blocks, rows, a dialog · 220–320 ms"],
  ["sheet", "--ease-sheet", "A sheet arrives", "Rises from the bottom edge · 340 ms"],
  ["in", "--ease-in", "A sheet leaves", "Back the way it came · 160–240 ms"],
  ["spring", "--ease-spring", "A tap is confirmed", "Tick, tab icon, count chip · 300 ms"],
] as const;
function Motion() {
  const { t } = useTranslation();
  const language = useLanguage();
  const de = language === "de";
  const today = "2026-03-16";
  const [gone, setGone] = useState<string[]>([]);
  const [menu, setMenu] = useState<(typeof sampleFoods)[number]>();
  const [ticked, setTicked] = useState(false);
  const [units, setUnits] = useState(2);
  const [played, setPlayed] = useState(false);
  const left = sampleFoods.filter((food) => !gone.includes(food.icon));
  // The menu asks the real calendar whether a food is past its date.
  const now = useToday();
  const view = "menu";
  const close = () => setMenu(undefined);
  const take = () => {
    if (menu) setGone([...gone, menu.icon]);
    close();
  };
  return (
    <Section
      title="Motion"
      description="Motion says what happened: where a sheet came from, that a tap was taken, where a row went. No single movement runs longer than about a third of a second and nothing blocks a tap."
    >
      <div className="guide-two">
        <article className="demo guide-example">
          <h3 className="section-title">A list that changes</h3>
          <p>
            Open the “…” of a row and eat the food. The sheet rises and leaves, the rows below glide
            up and the count pops. Undo brings the row back.
          </p>
          <div className="motion-list" ref={listMotion}>
            <SectionTitle
              count={left.length}
              aside={
                gone.length > 0 && (
                  <button
                    type="button"
                    className="pressable action-outline action-inline"
                    onClick={() => setGone(gone.slice(0, -1))}
                  >
                    {t("common.undo")}
                  </button>
                )
              }
            >
              {t("home.eatSoon")}
            </SectionTitle>
            {left.length > 0 ? (
              <ul className="surface-group guide-list">
                {left.map((food) => {
                  const badge = expiryBadge(
                    { expiresOn: addDays(today, food.days), dateKind: food.dateKind },
                    today,
                    t,
                    language,
                  );
                  return (
                    <li key={food.icon} data-motion>
                      <Tile icon={food.icon} tile={food.tile} short={{ en: "", de: "" }} />
                      <div>
                        <strong>{food[language]}</strong>
                        <small>{badge.caption}</small>
                      </div>
                      <Pill badge={badge} />
                      <button
                        type="button"
                        className="pressable icon-button"
                        aria-label={`${food[language]} · ${de ? "Aktionen" : "Actions"}`}
                        onClick={() => setMenu(food)}
                      >
                        <Icon name="more" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState icon="fridgeCheck" title={t("home.calm")} body={t("check.nothingBody")}>
                <button
                  type="button"
                  className="pressable action-secondary action-compact"
                  onClick={() => setGone([])}
                >
                  {de ? "Zurücksetzen" : "Reset"}
                </button>
              </EmptyState>
            )}
          </div>
          {menu && (
            <StockActionSheet
              item={sampleLot(menu, now)}
              view={view}
              onSelect={(next) => (next === "eaten" || next === "discarded" ? take() : close())}
              commit={take}
              onClose={close}
            />
          )}
        </article>
        <article className="surface-group demo">
          <h3 className="section-title">Four curves</h3>
          <p>Each curve has one job. Play them at their real speed.</p>
          <div className="curves">
            {curves.map(([key, name, use, where]) => (
              <div key={key}>
                <div className="curve-track" aria-hidden="true">
                  <span
                    className={`curve-dot curve-${key}`}
                    style={{ "--at": played ? 1 : 0 } as CSSProperties}
                  />
                </div>
                <strong>{use}</strong>
                <small>{where}</small>
                <code>{name}</code>
              </div>
            ))}
          </div>
          <button
            type="button"
            className="pressable action-secondary action-compact"
            onClick={() => setPlayed(!played)}
          >
            {played ? "Play back" : "Play"}
          </button>
          <h3 className="section-title">A tap is taken</h3>
          <p>The control gives under the finger, then the result pops or ticks once.</p>
          <div className="inline-demo">
            <Checkbox
              checked={ticked}
              onChange={() => setTicked(!ticked)}
              className="flex min-h-11 items-center gap-3 font-extrabold"
            >
              {t("actions.eaten")}
            </Checkbox>
            <div className="portion-pill">
              <Stepper
                value={units}
                size="compact"
                label={t("recipes.edit.portions")}
                fewer={t("recipes.cook.fewer")}
                more={t("recipes.cook.more")}
                onChange={setUnits}
              />
            </div>
          </div>
        </article>
      </div>
      <div className="guidance">
        <p>
          <strong>Arrive, then rest</strong> Nothing keeps a transform after it has arrived. A
          transformed block would hold on to the fixed bars inside it, so entrances fill backwards
          only and a sheet renders on the body.
        </p>
        <p>
          <strong>Only on change</strong> A count pops when its number changes, never when the page
          opens. A page staggers its blocks once and later blocks appear at once.
        </p>
        <p>
          <strong>Reduced motion</strong> Things fade instead of travel and rows change place at
          once. Print and the PDF of this guide use the same rule.
        </p>
      </div>
    </Section>
  );
}
function Guide() {
  const [dark, setDark] = useState(false);
  const language = useLanguage();
  return (
    <>
      <header className="guide-bar">
        <div>
          <a href="#start" className="guide-logo app-display">
            <img
              width={32}
              height={32}
              src={document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href}
              alt=""
            />
            Speis
          </a>
          <nav aria-label="Guide">
            {sections.map((section) => (
              <a href={`#${section.toLowerCase()}`} key={section}>
                {section}
              </a>
            ))}
          </nav>
          <div className="tools">
            <button
              type="button"
              className="pressable action-outline action-inline"
              aria-label="German examples"
              title={language === "de" ? "Show English examples" : "Show German examples"}
              aria-pressed={language === "de"}
              onClick={() => void i18n.changeLanguage(language === "de" ? "en" : "de")}
            >
              <Icon name="globe" size={17} />
              {language.toUpperCase()}
            </button>
            <button
              type="button"
              aria-label="Dark theme"
              aria-pressed={dark}
              className="pressable action-outline action-inline"
              onClick={() => {
                document.documentElement.dataset.appTheme = dark ? "light" : "dark";
                setDark(!dark);
              }}
            >
              <Icon name={dark ? "sun" : "moon"} size={18} />
              {dark ? "Light" : "Dark"}
            </button>
          </div>
        </div>
      </header>
      <main>
        <div className="surface-feature guide-hero" id="start">
          <div>
            <div className="section-label">Speis · Draft 01</div>
            <h1 className="app-display">Design system</h1>
            <p>Shared styles and working controls for the Speis kitchen.</p>
          </div>
          <RecipePot />
        </div>
        <Palette key={dark ? "dark" : "light"} />
        <Typography />
        <Layout />
        <Controls />
        <Patterns />
        <Motion />
        <footer>Speis design system · Draft 01</footer>
      </main>
    </>
  );
}
const root = document.getElementById("guide");
if (root)
  createRoot(root).render(
    <I18nextProvider i18n={i18n}>
      <Guide />
    </I18nextProvider>,
  );
