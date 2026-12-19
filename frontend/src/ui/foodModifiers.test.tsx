import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FOOD_ICONS, FOOD_VARIANTS, type FoodIconName, ICON_EXAMPLES } from "./foodIcons.gen";
import { resolveIllustration } from "./foodModifiers";
import { FoodIcon } from "./parts";
import { variantLabel } from "./variety";

describe("grape colours", () => {
  const grapes = (variant?: string) =>
    renderToStaticMarkup(<FoodIcon name="grape" variant={variant} size="md" />);

  it.each(["Red", "Rot", "ROTE WEINTRAUBEN", "TRAUBEN 500G ROT", "Red seedless"])(
    "changes only the berries for %s",
    (variant) => {
      const red = grapes(variant);
      expect(red).toContain("#e56b79");
      expect(red.replaceAll("#e56b79", "#bcdb68").replaceAll("#6b233f", "#38562a")).toBe(grapes());
    },
  );

  it.each([
    "Grün",
    "Green",
    "HERZ.TRAUB.KL.MIX",
    "Red & green",
    "rot/weiß",
    "GRÜN-ROT",
    "red mix",
    "Fred",
    "",
  ])("keeps the original grapes for %s", (variant) => expect(grapes(variant)).toBe(grapes()));

  it("keeps other food illustrations independent", () => {
    for (const name of ["raisins", "wheat", "cheese"] as const) {
      expect(
        renderToStaticMarkup(<FoodIcon name={name} variant="Red Type 405" size="hero" />),
      ).toBe(renderToStaticMarkup(<FoodIcon name={name} size="hero" />));
    }
  });
});

describe("flour labels", () => {
  it.each([
    ["405", "405"],
    ["550", "550"],
    ["630", "630"],
    ["1050", "1050"],
    ["Tipo 00", "00"],
    ["Dinkelmehl Type 630 1kg", "630"],
    ["Flour 550", "550"],
    ["WEIZENMEHL TYP405", "405"],
  ])("labels %s without printing the input description", (variant, digits) => {
    for (const size of ["xl", "hero", "card"] as const) {
      const bag = renderToStaticMarkup(<FoodIcon name="flour" variant={variant} size={size} />);
      expect(bag).toContain(`>${digits}</text>`);
    }
  });

  it.each(["sm", "md", "lg", "category"] as const)("leaves %s tiles legible", (size) => {
    expect(
      renderToStaticMarkup(<FoodIcon name="flour" variant="1050" size={size} />),
    ).not.toContain("<text");
  });

  it.each([
    "",
    "AURORA WEIZENMEHL",
    "550 g",
    "Flour 550g",
    "Mehl 405 g",
    "Mehl 405-g-Packung",
    "Typ405-g-Packung",
    "Typ 405/812",
    "Typ 405 oder 812",
    "Type 405 Type 812",
    "Type 405/550",
    "Typ405/550",
    "Flour 550 or 405",
    "Type 630 Type 405",
    "Type 999",
    "Order 405",
  ])("leaves the panel blank for %s", (variant) =>
    expect(
      renderToStaticMarkup(<FoodIcon name="flour" variant={variant} size="card" />),
    ).not.toContain("<text"),
  );
});

describe("illustrated varieties", () => {
  it("renders the catalog examples in both languages and exercises every alternate", () => {
    const seen = new Set<string>();
    const alternates = Object.entries(FOOD_VARIANTS);
    for (const [name, values] of Object.entries(ICON_EXAMPLES)) {
      const icon = name as FoodIconName;
      for (const value of values) {
        for (const variant of [value, variantLabel(value, "en")]) {
          const { nodes } = resolveIllustration(icon, variant, true);
          const key = alternates.find(([, drawing]) => drawing === nodes)?.[0];
          if (key) {
            expect(key.startsWith(`${name}:`)).toBe(true);
            seen.add(key);
          }
          const rendered = renderToStaticMarkup(
            <FoodIcon name={icon} variant={variant} size="card" />,
          );
          expect(rendered).toMatch(/<(path|ellipse|circle) /);
          if (icon === "milk" || icon === "flour") expect(rendered).toContain("<text");
        }
      }
    }
    expect(seen).toEqual(new Set(Object.keys(FOOD_VARIANTS)));
  });

  it.each([
    ["onion", "White", "#fffceb"],
    ["yogurt", "Kirsche", "#b41e4a"],
    ["yogurt", "Cherry", "#b41e4a"],
    ["yogurt", "Pfirsich", "#ff9059"],
    ["yogurt", "Peach", "#ff9059"],
    ["pudding", "Vanilla", "#ffd264"],
    ["pudding", "Schoko", "#ae6741"],
  ] as const)("paints %s %s with its identifying colour", (name, variant, fill) => {
    expect(renderToStaticMarkup(<FoodIcon name={name} variant={variant} />)).toContain(
      `fill="${fill}"`,
    );
  });

  it.each([
    ["glass-water", "VOLVIC NATURELLE", "glass-water:still"],
    ["glass-water", "non-sparkling", "glass-water:still"],
    ["glass-water", "Ohne Sprudel", "glass-water:still"],
    ["glass-water", "SELTERS MED.12X1L", "glass-water:medium"],
    ["glass-water", "lightly sparkling", "glass-water:medium"],
    ["glass-water", "mit Kohlensäure", "glass-water:sparkling"],
    ["glass-water", "still / sparkling", undefined],
    ["bell-pepper", "G&G PAPRIKA MIX", "bell-pepper:mixed"],
    ["bell-pepper", "Rot, gelb und grün", "bell-pepper:mixed"],
    ["onion", "Weiße Zwiebeln", "onion:white"],
    ["pesto", "BARILLA PESTO ROS.", "pesto:red"],
    ["pesto", "BARILLA PESTO GENO", "pesto:green"],
    ["chocolate-bar", "RITTER SP.HALBBITTER", "chocolate-bar:dark"],
    ["chocolate-bar", "WEISSE TAFELSCHOKO", "chocolate-bar:white"],
    ["pudding", "PROTEINPUDD. SCH", "pudding:chocolate"],
    ["pudding", "PROTEINPUDD. VAN", "pudding:vanilla"],
    ["pudding", "Vanille & Schoko", undefined],
    ["yogurt", "ALMIGHURT ERD.", "yogurt:strawberry"],
    ["yogurt", "YOPRO BLAUBEERE", "yogurt:blueberry"],
    ["cream-cheese", "Blaubeere", undefined],
  ] as const)("interprets %s variety %s", (icon, variant, key) =>
    expect(resolveIllustration(icon, variant, true).nodes).toBe(
      key ? FOOD_VARIANTS[key] : FOOD_ICONS[icon],
    ),
  );
});

describe("milk cartons", () => {
  it.each([
    ["LAKFR H-MILCH 1.5%", "1.5%"],
    ["H-Milch 1,5%, 1 l", "1,5%"],
    ["Whole 3.8 %", "3.8%"],
  ])("labels large dairy cartons for %s", (variant, mark) => {
    expect(renderToStaticMarkup(<FoodIcon name="milk" variant={variant} size="xl" />)).toContain(
      `>${mark}</text>`,
    );
    expect(
      renderToStaticMarkup(<FoodIcon name="milk" variant={variant} size="md" />),
    ).not.toContain("<text");
    expect(
      renderToStaticMarkup(<FoodIcon name="drink-carton" variant={variant} size="card" />),
    ).not.toContain("<text");
  });
  it.each([
    "1.5 L",
    "1,5",
    "Milch 5% Rabatt",
    "Milch 0% Laktose",
    "Milch 3.5% protein",
    "Milch 5% Zucker",
    "Milch 1% / 15%",
    "15%",
    "1% or 3.5%",
    "3,55%",
  ])("leaves %s unlabelled", (variant) => {
    expect(
      renderToStaticMarkup(<FoodIcon name="milk" variant={variant} size="hero" />),
    ).not.toContain("<text");
  });
});
