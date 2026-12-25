import { encode } from "uqr";
import { FOOD_ICONS, type FoodIconName } from "../ui/foodIcons.gen";
import { resolveIllustration } from "../ui/foodModifiers";
import type { TileHue } from "../ui/model";
import { type MosaicSlot, mosaicLayout } from "../ui/mosaic";
import type { RescuedFood } from "../ui/rescued";
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  type CardWords,
  cardFileName,
  type InviteCard,
  type MilestoneCard,
  type MonthlyCard,
  monthlyFigures,
  periodName,
  type ShareCard,
  savedMoney,
  validUntil,
} from "./cards";
import { circle, DISPLAY, type Ink, illustration, roundRect, SANS, text } from "./paint";

/** A card looks the same whatever theme its sender uses: it is read in someone else's chat. These
 * are the light theme's colours from `system.css`. */
export const COLOR = {
  card: "#ffffff",
  panel: "#e6f0df",
  ink: "#192e24",
  ink2: "#526459",
  brand: "#2e6a4c",
  brandInk: "#185335",
  brandSoft: "#e1efdf",
  forest: "#1f4d36",
  onForest: "#e2ece3",
};

/** The light tiles of `index.css`: a tile's ground and its letters. */
export const TILE: Record<TileHue, { ground: string; letters: string }> = {
  cream: { ground: "#f3ebdd", letters: "#6b5530" },
  green: { ground: "#ddebd8", letters: "#2e5a2a" },
  peach: { ground: "#f6e0d5", letters: "#7a3b22" },
  lilac: { ground: "#e8e6f0", letters: "#444066" },
  blue: { ground: "#e3eef4", letters: "#2f5266" },
  red: { ground: "#f7dcd6", letters: "#8a2e22" },
  butter: { ground: "#fbf0c9", letters: "#6b5410" },
  amber: { ground: "#fbebd0", letters: "#7a4a00" },
  grey: { ground: "#eeeae0", letters: "#5f655e" },
  tin: { ground: "#e2e6ec", letters: "#3b4656" },
};

/** What each card is drawn on, and the colours of the footer on it. */
const SURFACE: Record<ShareCard["kind"], { ground: string; ink: string; quiet: string }> = {
  monthly: { ground: COLOR.forest, ink: COLOR.card, quiet: COLOR.onForest },
  milestone: { ground: COLOR.brandSoft, ink: COLOR.ink, quiet: COLOR.ink2 },
  invite: { ground: COLOR.panel, ink: COLOR.ink, quiet: COLOR.ink2 },
};

const MARGIN = 80;
const CENTER = CARD_WIDTH / 2;
const INNER = CARD_WIDTH - 2 * MARGIN;

/** Draws a card and returns it as a PNG file, ready to share, save or copy. */
export async function drawCard(card: ShareCard, words: CardWords): Promise<File> {
  const [logo] = await Promise.all([loadImage("/pwa-192x192.png"), loadFonts()]);
  const canvas = document.createElement("canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2d canvas");
  const { ground, ink, quiet } = SURFACE[card.kind];
  ctx.fillStyle = ground;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  drawFooter(ctx, logo, ink, quiet);
  switch (card.kind) {
    case "monthly":
      drawMonthly(ctx, card, words);
      break;
    case "milestone":
      drawMilestone(ctx, card, words);
      break;
    case "invite":
      drawInvite(ctx, card, words);
      break;
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("the canvas gave no picture");
  return new File([blob], cardFileName(card), { type: "image/png" });
}

/** A canvas does not wait for a web font: text drawn before it has loaded stays in the fallback. */
async function loadFonts() {
  const letters = "AZaz09äöüß€%~×–";
  await Promise.allSettled([
    document.fonts.load(`650 80px ${DISPLAY}`, letters),
    document.fonts.load(`800 40px ${SANS}`, letters),
  ]);
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

function drawFooter(ctx: Ink, logo: HTMLImageElement, ink: string, quiet: string) {
  const size = 72;
  const y = CARD_HEIGHT - MARGIN - size;
  ctx.drawImage(logo, MARGIN, y, size, size);
  text(ctx, "Speis", MARGIN + size + 20, y + 50, {
    weight: 800,
    size: 40,
    family: SANS,
    color: ink,
    width: 300,
  });
  text(ctx, new URL(__SITE_URL__).host, CARD_WIDTH - MARGIN, y + 48, {
    weight: 700,
    size: 32,
    family: SANS,
    color: quiet,
    align: "right",
    width: 500,
  });
}

const GAP = 20;

/** A period's savings over the mosaic of its foods, on the dark green of the Impact page. */
function drawMonthly(ctx: Ink, card: MonthlyCard, words: CardWords) {
  const { t, language } = words;
  const { columns, rows, tiles, more } = mosaicLayout(card.rescued.foods);
  const cell = (INNER - (columns - 1) * GAP) / columns;
  const mosaic = Math.max(0, rows * (cell + GAP) - GAP);
  // A short mosaic would leave its hole at the bottom. Half of it goes above the period.
  const top = 100 + (4 * (cell + GAP) - GAP - mosaic) / 2;

  const line = { family: SANS, color: COLOR.onForest, width: INNER };
  text(ctx, periodName(card, language), MARGIN, tiles.length > 0 ? top + 20 : top - 20, {
    ...line,
    weight: 800,
    size: 42,
  });
  text(ctx, savedMoney(card, language), MARGIN, top + 160, {
    ...line,
    weight: 650,
    // Without foods to show, the amount is the picture.
    size: tiles.length > 0 ? 140 : 190,
    family: DISPLAY,
    color: COLOR.card,
  });
  text(ctx, t("shareCard.monthly.saved"), MARGIN, top + 222, { ...line, weight: 800, size: 42 });

  const at = ({ x, y, w, h }: MosaicSlot) => ({
    x: MARGIN + x * (cell + GAP),
    y: top + 276 + y * (cell + GAP),
    width: w * (cell + GAP) - GAP,
    height: h * (cell + GAP) - GAP,
  });
  for (const { slot, item } of tiles) drawFood(ctx, item, at(slot), language);
  if (more) {
    const { x, y, width, height } = at(more.slot);
    roundRect(ctx, x, y, width, height, 28, "rgb(255 255 255 / 0.15)");
    text(ctx, `+${more.count}`, x + width / 2, y + height / 2 + 16, {
      ...line,
      weight: 800,
      size: 46,
      align: "center",
      width: width - 16,
    });
  }

  const figures = monthlyFigures(card, words);
  const column = (INNER - (figures.length - 1) * GAP * 2) / figures.length;
  figures.forEach(({ value, label }, index) => {
    const x = MARGIN + index * (column + GAP * 2);
    const y = top + 276 + mosaic + 74;
    text(ctx, value, x, y, {
      ...line,
      weight: 650,
      size: 64,
      family: DISPLAY,
      color: COLOR.card,
      width: column,
    });
    text(ctx, label, x, y + 42, { ...line, weight: 700, size: 32, width: column, lines: 2 });
  });
}

function drawFood(
  ctx: Ink,
  { food, variant, units }: RescuedFood,
  place: { x: number; y: number; width: number; height: number },
  language: CardWords["language"],
) {
  const { x, y, width, height } = place;
  const { ground, letters } = TILE[food.tile];
  roundRect(ctx, x, y, width, height, 28, ground);
  const size = Math.min(width, height) * 0.72;
  if (food.icon) {
    const { nodes } = resolveIllustration(food.icon, variant, false);
    illustration(ctx, nodes, x + (width - size) / 2, y + (height - size) / 2, size);
  } else {
    text(ctx, food.short[language] || food.short.de, x + width / 2, y + height / 2 + size * 0.18, {
      weight: 800,
      size: size * 0.5,
      family: SANS,
      color: letters,
      align: "center",
      width: width - 16,
    });
  }
  if (units < 2) return;
  // On the corner and not in it, as on the app's tiles, so it does not cover a small picture.
  const badge = { width: 26 + 17 * `×${units}`.length, height: 42 };
  const left = x + width - badge.width + 12;
  const top = y - 14;
  roundRect(ctx, left - 5, top - 5, badge.width + 10, badge.height + 10, 26, COLOR.forest);
  roundRect(ctx, left, top, badge.width, badge.height, 21, COLOR.brand);
  text(ctx, `×${units}`, left + badge.width / 2, top + 31, {
    weight: 800,
    size: 28,
    family: SANS,
    color: COLOR.card,
    align: "center",
    width: badge.width,
  });
}

/** Foods around the number, clockwise from the top. */
const RING: readonly FoodIconName[] = [
  "tomato",
  "cheese",
  "carrot",
  "yogurt",
  "apple",
  "bread-loaf",
  "broccoli",
  "egg",
  "strawberry",
  "milk",
];

function drawMilestone(ctx: Ink, { milestone }: MilestoneCard, { t, language }: CardWords) {
  const y = 480;
  RING.forEach((name, index) => {
    const angle = (index / RING.length) * Math.PI * 2 - Math.PI / 2;
    const at = [CENTER + Math.cos(angle) * 350, y + Math.sin(angle) * 350] as const;
    circle(ctx, ...at, 82, COLOR.card);
    illustration(ctx, FOOD_ICONS[name], at[0] - 56, at[1] - 56, 112);
  });
  circle(ctx, CENTER, y, 224, COLOR.brand);
  text(ctx, new Intl.NumberFormat(language).format(milestone), CENTER, y + 40, {
    weight: 650,
    size: 170,
    family: DISPLAY,
    color: COLOR.card,
    align: "center",
    width: 370,
  });
  text(ctx, t("milestone.badge"), CENTER, y + 118, {
    weight: 800,
    size: 48,
    family: SANS,
    color: COLOR.brandSoft,
    align: "center",
    width: 320,
  });
  const below = text(ctx, t(`milestone.m${milestone}.title`), CENTER, 1030, {
    weight: 650,
    size: 84,
    family: DISPLAY,
    color: COLOR.brandInk,
    align: "center",
    width: INNER,
  });
  text(ctx, t("shareCard.milestone.line"), CENTER, below + 68, {
    weight: 700,
    size: 42,
    family: SANS,
    color: COLOR.ink2,
    align: "center",
    width: INNER,
    lines: 2,
  });
}

/** Light modules around a code, as the standard asks for, so a camera can tell it from the card. */
const QUIET_ZONE = 4;

function drawInvite(ctx: Ink, card: InviteCard, words: CardWords) {
  const { t } = words;
  const centered = { align: "center", width: INNER } as const;
  text(ctx, t("shareCard.invite.heading"), CENTER, 160, {
    ...centered,
    weight: 650,
    size: 80,
    family: DISPLAY,
    color: COLOR.brandInk,
  });
  text(ctx, t("shareCard.invite.hint"), CENTER, 226, {
    ...centered,
    weight: 700,
    size: 40,
    family: SANS,
    color: COLOR.ink2,
  });

  const { data, size } = encode(card.url, { ecc: "M", border: QUIET_ZONE });
  // Whole pixels per module: a blurred edge is what makes a small code hard to read.
  const module = Math.floor(720 / size);
  const side = module * size;
  const left = Math.round(CENTER - side / 2);
  const top = 276;
  roundRect(ctx, left, top, side, side, 48, COLOR.card);
  ctx.fillStyle = COLOR.ink;
  data.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) ctx.fillRect(left + x * module, top + y * module, module, module);
    });
  });

  text(ctx, card.code, CENTER, top + side + 92, {
    ...centered,
    weight: 800,
    size: 60,
    family: SANS,
    color: COLOR.ink,
  });
  text(ctx, validUntil(card.lastDay, words), CENTER, top + side + 148, {
    ...centered,
    weight: 700,
    size: 34,
    family: SANS,
    color: COLOR.ink2,
  });
}
