import { encode } from "uqr";
import { FOOD_ICONS, type FoodIconName } from "../ui/foodIcons.gen";
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  type CardWords,
  cardFileName,
  type ShareCard,
  validUntil,
} from "./cards";
import { circle, DISPLAY, type Ink, illustration, roundRect, SANS, text } from "./paint";

/** A card looks the same whatever theme its sender uses: it is read in someone else's chat. These
 * are the light theme's colours from `system.css`. */
const COLOR = {
  canvas: "#f8f8f3",
  card: "#ffffff",
  panel: "#e6f0df",
  ink: "#192e24",
  ink2: "#526459",
  brand: "#2e6a4c",
  brandInk: "#185335",
  brandSoft: "#e1efdf",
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
  switch (card.kind) {
    case "milestone":
      drawMilestone(ctx, card, words);
      break;
    case "invite":
      drawInvite(ctx, card, words);
      break;
  }
  drawFooter(ctx, logo, COLOR.ink, COLOR.ink2);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("the canvas gave no picture");
  return new File([blob], cardFileName(card), { type: "image/png" });
}

/** A canvas does not wait for a web font: text drawn before it has loaded stays in the fallback. */
async function loadFonts() {
  const letters = "AZaz09äöüß€%~✓";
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

function drawMilestone(
  ctx: Ink,
  { milestone }: Extract<ShareCard, { kind: "milestone" }>,
  { t, language }: CardWords,
) {
  ctx.fillStyle = COLOR.brandSoft;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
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

function drawInvite(ctx: Ink, card: Extract<ShareCard, { kind: "invite" }>, words: CardWords) {
  const { t } = words;
  ctx.fillStyle = COLOR.panel;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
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
