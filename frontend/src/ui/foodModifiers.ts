import type { SvgNode } from "./foodArtwork";
import { FOOD_ICONS, FOOD_VARIANTS, type FoodIconName, ICON_EXAMPLES } from "./foodIcons.gen";

type Alternate = keyof typeof FOOD_VARIANTS;
type Rules = {
  [Name in FoodIconName]?: {
    matches: RegExp;
    drawing?: Extract<Alternate, `${Name}:${string}`>;
  }[];
};

// The printed product name can be the variety. Match whole words, including receipt abbreviations.
const red = /\b(?:red|rot(?:e|en|er|es)?)\b/;
const green = /\b(?:green|gruene?[nrs]?)\b/;
const white = /\b(?:white|weiss(?:e|en|er|es)?)\b/;
const yellow = /\b(?:yellow|gelb(?:e|en|er|es)?)\b/;
const mixed = /\b(?:mix\w*|gemischt\w*|bunt\w*|assorted)\b/;
const vanilla = /\b(?:van|vanilla|vanille\w*)\b/;
const chocolate = /\b(?:chocolat[e]?|choc|cocoa|kakao|schoko\w*|sch)\b/;

const rules: Rules = {
  grape: [{ matches: green }, { matches: red, drawing: "grape:red" }],
  "glass-water": [
    {
      matches: /\b(?:still(?:es)?|naturelle?|ohne kohlensaeure)\b/,
      drawing: "glass-water:still",
    },
    {
      matches: /\b(?:med|medium|sanft)\b/,
      drawing: "glass-water:medium",
    },
    {
      matches: /\b(?:sparkling|sprudel\w*|classic|klassik|prickelnd\w*|mit kohlensaeure)\b/,
      drawing: "glass-water:sparkling",
    },
  ],
  "bell-pepper": [
    { matches: red },
    { matches: yellow, drawing: "bell-pepper:yellow" },
    { matches: green, drawing: "bell-pepper:green" },
  ],
  onion: [
    { matches: red },
    { matches: yellow, drawing: "onion:yellow" },
    { matches: white, drawing: "onion:white" },
  ],
  pesto: [
    {
      matches: /\b(?:green|gruen\w*|verde|geno|genovese|basil|basilikum)\b/,
      drawing: "pesto:green",
    },
    { matches: /\b(?:red|rot\w*|rosso|ros|tomat\w*)\b/, drawing: "pesto:red" },
  ],
  "chocolate-bar": [
    {
      matches: /\b(?:milk chocolate|vollmilch\w*|alpenvoll\w*|milchschokolade)\b/,
    },
    { matches: white, drawing: "chocolate-bar:white" },
    {
      matches: /\b(?:dark|dunkel\w*|zartbitter\w*|halbbitter\w*|edelbitter\w*|bittersweet)\b/,
      drawing: "chocolate-bar:dark",
    },
  ],
  pudding: [
    { matches: vanilla, drawing: "pudding:vanilla" },
    { matches: chocolate, drawing: "pudding:chocolate" },
  ],
  yogurt: [
    { matches: /\b(?:plain|natur|natural)\b/ },
    {
      matches: /\b(?:strawberr(?:y|ies)|erd|erdbeer\w*)\b/,
      drawing: "yogurt:strawberry",
    },
    {
      matches: /\b(?:blueberr(?:y|ies)|(?:heidel|blau)beer\w*)\b/,
      drawing: "yogurt:blueberry",
    },
    { matches: /\b(?:cherr(?:y|ies)|kirsch\w*)\b/, drawing: "yogurt:cherry" },
    { matches: /\b(?:peach|pfirsich\w*)\b/, drawing: "yogurt:peach" },
    { matches: vanilla, drawing: "yogurt:vanilla" },
    { matches: chocolate, drawing: "yogurt:chocolate" },
  ],
};

function varietyDrawing(name: FoodIconName, variant: string): Alternate | undefined {
  const choices = rules[name];
  if (!choices) return undefined;
  let text = variant
    .normalize()
    .toLowerCase()
    .replaceAll("ü", "ue")
    .replaceAll("ä", "ae")
    .replaceAll("ß", "ss")
    .replace(/[^a-z]+/g, " ")
    .trim();

  if (name === "glass-water") {
    text = text
      .replace(/\b(?:non sparkling|ohne sprudel)\b/g, "still")
      .replace(/\blightly sparkling\b/g, "medium");
  }
  if (name === "grape" && /\b(?:white|weiss\w*|black|schwarz\w*)\b/.test(text)) return undefined;
  const matches = choices.filter(({ matches }) => matches.test(text));
  if (matches.length > 1 || mixed.test(text)) {
    return name === "bell-pepper" ? "bell-pepper:mixed" : undefined;
  }
  return matches[0]?.drawing;
}

function milkFat(input: string): string | undefined {
  const text = input.trim();
  if (text.indexOf("%") !== text.lastIndexOf("%")) return undefined;
  const match = /(?:^|\s)(\d(?:[.,]\d)?)\s*%/u.exec(text);
  if (!match) return undefined;
  const before = text.slice(0, match.index).trim();
  const after = text.slice(match.index + match[0].length).trim();
  // Accept a selected percentage or a dairy description ending in a fat claim and/or volume.
  if (before && !/\b(?:\w*milch|milk|whole|fat|fett)\s*$/i.test(before)) return undefined;
  if (
    !/^(?:(?:fett|fat|milkfat)\b)?[\s,;.-]*(?:\d+(?:[.,]\d+)?\s*(?:l|ml|liter|litre))?$/i.test(
      after,
    )
  )
    return undefined;
  return `${match[1]}%`;
}

const flourTypes = new Set(ICON_EXAMPLES.flour.map((type) => type.replace(/^Tipo /i, "")));

function flourType(input: string): string | undefined {
  const text = input.trim();
  if (flourTypes.has(text)) return text;

  // Remove complete measurements before counting candidates, including unsupported types.
  const description = text.replace(
    /\d+(?:[.,]\d+)?[\s-]*(?:mg|kg|g|gramm?|grams?|ml|oz|lb)\b/gi,
    " ",
  );
  const candidates = description.match(/\d+/g);
  if (candidates?.length !== 1) return undefined;
  const type = /\b(?:type?|tipo|[a-z]*mehl|flour)[\s.:-]*(\d+)\b/i.exec(description)?.[1];
  return type && flourTypes.has(type) ? type : undefined;
}

type Illustration = {
  nodes: readonly SvgNode[];
  caption?: { text: string; x: number; y: number; ink: string };
};

export function resolveIllustration(
  name: FoodIconName,
  variant: string | null | undefined,
  showLabel: boolean,
): Illustration {
  const base = FOOD_ICONS[name];
  if (!variant) return { nodes: base };
  if (name === "milk" && showLabel) {
    const text = milkFat(variant);
    if (text)
      return { nodes: FOOD_VARIANTS["milk:fat"], caption: { text, x: 42, y: 64, ink: "#25495c" } };
  }
  if (name === "flour" && showLabel) {
    const text = flourType(variant);
    if (text) return { nodes: base, caption: { text, x: 45, y: 64, ink: "#503522" } };
  }
  const key = varietyDrawing(name, variant);
  return { nodes: key ? FOOD_VARIANTS[key] : base };
}
