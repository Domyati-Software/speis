import type { SvgNode } from "../src/ui/foodArtwork";
import foods from "./food-icons/foods.json" with { type: "json" };
import packages from "./food-icons/packages.json" with { type: "json" };
import produce from "./food-icons/produce.json" with { type: "json" };
import varieties from "./food-icons/varieties.json" with { type: "json" };

type Attributes = Record<string, string>;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function attributes(value: unknown): value is Attributes {
  return (
    record(value) && Object.values(value).every((v) => typeof v === "string" && v.trim() !== "")
  );
}

const allowed = new Set([
  "fill",
  "stroke",
  "strokeWidth",
  "strokeLinecap",
  "strokeLinejoin",
  "data-part",
  "transform",
  "cx",
  "cy",
  "rx",
  "ry",
  "r",
  "d",
]);

function radius(value: string | undefined) {
  return Number.isFinite(Number(value)) && Number(value) > 0;
}

function nodes(name: string, input: unknown): SvgNode[] {
  if (!Array.isArray(input)) throw new Error(`${name} needs an array of SVG nodes`);
  return input.map((node: unknown, index): SvgNode => {
    const where = `${name}[${index}]`;
    if (!Array.isArray(node) || node.length !== 2 || !attributes(node[1])) {
      throw new Error(`${where} needs [tag, string attributes]`);
    }
    const [tag, attrs] = node;
    if (tag !== "path" && tag !== "ellipse" && tag !== "circle") {
      throw new Error(`${where} unsupported tag ${tag}`);
    }
    for (const key of Object.keys(attrs)) {
      if (!allowed.has(key)) throw new Error(`${where} unsupported attribute ${key}`);
    }
    const valid =
      tag === "path"
        ? /^[Mm]\s*[-.\d]/.test(attrs.d ?? "")
        : Number.isFinite(Number(attrs.cx)) &&
          Number.isFinite(Number(attrs.cy)) &&
          (tag === "circle" ? radius(attrs.r) : radius(attrs.rx) && radius(attrs.ry));
    if (!valid) throw new Error(`${where} missing or invalid ${tag} geometry`);
    return [tag, attrs];
  });
}

function expand(name: string, input: unknown, source: Map<string, unknown>): SvgNode[] {
  if (Array.isArray(input)) return nodes(name, input);
  if (
    !record(input) ||
    typeof input.base !== "string" ||
    Object.keys(input).some((k) => !["base", "paint", "mark"].includes(k))
  ) {
    throw new Error(`${name} needs a drawing or a recipe`);
  }
  const { base, paint = {}, mark = [] } = input;
  const raw = source.get(base);
  if (!Array.isArray(raw)) throw new Error(`${name} needs a flat base drawing: ${base}`);
  if (!record(paint)) throw new Error(`${name} needs paint by part`);
  const unused = new Set(Object.keys(paint));
  const result = nodes(base, raw).map(([tag, attrs]): SvgNode => {
    const part = attrs["data-part"];
    if (!part || !Object.hasOwn(paint, part)) return [tag, attrs];
    const colors = paint[part];
    if (
      !attributes(colors) ||
      Object.keys(colors).some((key) => key !== "fill" && key !== "stroke")
    ) {
      throw new Error(`${name} invalid paint for ${part}`);
    }
    unused.delete(part);
    return [tag, { ...attrs, ...colors }];
  });
  if (unused.size) throw new Error(`${name} has unknown parts: ${[...unused].join(", ")}`);
  return result.concat(nodes(`${name}.mark`, mark));
}

export function loadArtwork(...families: Record<string, unknown>[]) {
  const source = new Map<string, unknown>();
  for (const family of families) {
    for (const [name, drawing] of Object.entries(family)) {
      if (source.has(name)) throw new Error(`Duplicate drawing: ${name}`);
      if (!/^[a-z0-9-]+(:[a-z0-9-]+)?$/.test(name)) throw new Error(`Invalid drawing key: ${name}`);
      source.set(name, drawing);
    }
  }

  const drawings: Record<string, SvgNode[]> = {};
  const variants: Record<string, SvgNode[]> = {};
  for (const name of [...source.keys()].sort()) {
    const drawing = expand(name, source.get(name), source);

    for (const [index, [, { fill, stroke }]] of drawing.entries()) {
      for (const color of [fill, stroke]) {
        if (color !== undefined && color !== "none" && !/^#[a-f0-9]{6}$/i.test(color)) {
          throw new Error(`${name}[${index}] invalid colour ${color}`);
        }
      }
    }
    if (!drawing.some(([, { fill }]) => fill && fill !== "none")) {
      throw new Error(`${name} needs a visible fill`);
    }
    const target = name.includes(":") ? variants : drawings;
    target[name] = drawing;
  }
  return { drawings, variants };
}

export const { drawings, variants } = loadArtwork(foods, packages, produce, varieties);
