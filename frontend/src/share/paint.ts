import type { SvgNode } from "../ui/foodArtwork";

export type Ink = CanvasRenderingContext2D;

export const DISPLAY = '"Fraunces Variable", Georgia, serif';
export const SANS = '"Nunito Variable", system-ui, sans-serif';

export function roundRect(
  ctx: Ink,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
  fill: string,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.fillStyle = fill;
  ctx.fill();
}

export function circle(ctx: Ink, x: number, y: number, radius: number, fill: string) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

type TextStyle = {
  weight: number;
  size: number;
  family: string;
  color: string;
  align?: CanvasTextAlign;
  /** The widest a line may get. */
  width: number;
};

/** Text is not shrunk below this size. */
const SMALLEST = 18;

/** Draws `text` with its first baseline at `y`, broken into at most `lines` lines and shrunk until
 * it fits. Returns the last baseline. */
export function text(
  ctx: Ink,
  value: string,
  x: number,
  y: number,
  style: TextStyle & { lines?: number; leading?: number },
): number {
  const { weight, family, width, lines = 1, leading = 1.25 } = style;
  ctx.fillStyle = style.color;
  ctx.textAlign = style.align ?? "left";
  ctx.textBaseline = "alphabetic";
  const breakAt = (size: number) => {
    ctx.font = `${weight} ${size}px ${family}`;
    return wrap(ctx, value, width);
  };
  const fits = (broken: string[]) =>
    broken.length <= lines && broken.every((line) => ctx.measureText(line).width <= width);
  let size = style.size;
  let broken = breakAt(size);
  while (size > SMALLEST && !fits(broken)) {
    size -= 2;
    broken = breakAt(size);
  }
  const step = size * leading;
  broken.forEach((line, index) => {
    ctx.fillText(line, x, y + index * step);
  });
  return y + (broken.length - 1) * step;
}

function wrap(ctx: Ink, value: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  // A no-break space keeps "23 €" and "92 %" on one line.
  for (const word of value.split(/[ \n]+/)) {
    const longer = line ? `${line} ${word}` : word;
    if (line && ctx.measureText(longer).width > width) {
      lines.push(line);
      line = word;
    } else line = longer;
  }
  lines.push(line);
  return lines;
}

/** Draws a food illustration into the square of `size` at `x`, `y`, as `FoodIcon` does in the app. */
export function illustration(
  ctx: Ink,
  nodes: readonly SvgNode[],
  x: number,
  y: number,
  size: number,
) {
  for (const [tag, attrs] of nodes) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size / 100, size / 100);
    transform(ctx, attrs.transform);
    ctx.lineCap = (attrs.strokeLinecap as CanvasLineCap | undefined) ?? "round";
    ctx.lineJoin = (attrs.strokeLinejoin as CanvasLineJoin | undefined) ?? "round";
    ctx.lineWidth = Number(attrs.strokeWidth ?? 3);
    const path = new Path2D(tag === "path" ? attrs.d : undefined);
    if (tag !== "path") {
      const rx = Number(attrs.rx ?? attrs.r);
      const ry = Number(attrs.ry ?? attrs.r);
      path.ellipse(Number(attrs.cx), Number(attrs.cy), rx, ry, 0, 0, Math.PI * 2);
    }
    const fill = attrs.fill ?? "none";
    if (fill !== "none") {
      ctx.fillStyle = fill;
      ctx.fill(path);
    }
    const stroke = attrs.stroke ?? "#543321";
    if (stroke !== "none") {
      ctx.strokeStyle = stroke;
      ctx.stroke(path);
    }
    ctx.restore();
  }
}

/** Applies the SVG transforms the illustrations use: rotate about a point, translate, scale. */
function transform(ctx: Ink, value: string | undefined) {
  for (const [, name, list = ""] of (value ?? "").matchAll(/(\w+)\(([^)]*)\)/g)) {
    const [a = 0, b = 0, c = 0] = list.split(/[ ,]+/).map(Number);
    if (name === "translate") ctx.translate(a, b);
    else if (name === "scale") ctx.scale(a, a);
    else if (name === "rotate") {
      ctx.translate(b, c);
      ctx.rotate((a * Math.PI) / 180);
      ctx.translate(-b, -c);
    } else throw new Error(`unknown transform ${name}`);
  }
}
