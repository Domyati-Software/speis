// Moves every border radius of the app onto the scale in `src/index.css`. Safe to run again.
//
//   node scripts/radius-codemod.ts                move them and list what changed by 4 px or more
//   node scripts/radius-codemod.ts --website      the same for the public website, which is left out
//   node scripts/radius-codemod.ts --count        count the distinct values in the working tree
//   node scripts/radius-codemod.ts --count main   the same in a commit or branch
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import {
  isApp,
  type Radius,
  radii,
  read,
  STEPS,
  type Step,
  sources,
  websiteSources,
} from "./radii.ts";

/** Where a value goes unless a role below says otherwise. */
const BY_VALUE: Record<string, Step> = {
  // Marks: a thin bar, a skeleton line, a small tick, the tail of a speech bubble.
  "3px": "sm",
  "4px": "sm",
  "5px": "sm",
  "6px": "sm",
  // Parts inside a card: a small tile, a badge.
  "7px": "lg",
  "10px": "lg",
  // Compact controls and the tiles of a row.
  "11px": "xl",
  "12px": "xl",
  "13px": "xl",
  "var(--radius-control)": "xl",
  // Cards, rows, and the controls as tall as a row: a field, a main action.
  "14px": "2xl",
  "16px": "2xl",
  "18px": "2xl",
  "20px": "2xl",
  "var(--radius-row)": "2xl",
  "var(--radius-action)": "2xl",
  // Sheets, dialogs and the large panels of a page.
  "24px": "3xl",
  "26px": "3xl",
  "28px": "3xl",
  "32px": "3xl",
  "var(--radius-feature)": "3xl",
  "26%": "3xl",
  // Circles and pills.
  "999px": "full",
  "50%": "full",
  // Only the public website writes these.
  "28%": "2xl",
  "22px": "3xl",
  "36px": "3xl",
  "clamp(26px, 3.4vw, 44px)": "3xl",
  "clamp(28px, 4vw, 56px)": "3xl",
  "clamp(28px, 5vw, 64px)": "3xl",
  "30px": "full",
};

/** Elements whose role asks for another step than their number. `near` is part of the class list or
 * the selector. Without a step, the corner stays as it is. */
const BY_ROLE: { file: string; near: string; step?: Step; why: string }[] = [
  {
    file: "src/welcome/Intro.tsx",
    near: "size-9 shrink-0",
    step: "lg",
    why: "a tile of 36 px, the same one as in Reminder.tsx",
  },
  {
    file: "src/household/ShortcutPreview.tsx",
    near: "bg-[var(--tb)]",
    step: "lg",
    why: "a tag and a tile inside a card, beside a tile that is lg already",
  },
  {
    file: "src/household/ShortcutPreview.tsx",
    near: "border-line bg-card",
    step: "xl",
    why: "a row inset in a card of 16 px",
  },
  {
    file: "src/ui/parts.tsx",
    near: "size-12",
    step: "xl",
    why: "a food tile inset in a card of 16 px",
  },
  {
    file: "src/food/QuantitySheet.tsx",
    near: "min-h-[58px]",
    step: "2xl",
    why: "a control as tall as a row",
  },
  {
    file: "src/welcome/DinnerDemo.css",
    near: ".demo-add",
    step: "xl",
    why: "a compact control of 46 px",
  },
  {
    file: "src/welcome/Effort.css",
    near: ".effort-shelf > *",
    step: "xl",
    why: "food tiles, eight to a row",
  },
  { file: "src/welcome/KitchenDemo.css", near: ".expiry-label", step: "full", why: "a pill" },
  {
    file: "src/welcome/KitchenDemo.css",
    near: ".grocery-bag::before",
    why: "the handle of a drawn paper bag, half an ellipse",
  },
];

/** What Tailwind's own names measured before the scale replaced them. */
const TAILWIND: Record<string, string> = {
  "": "4px",
  xs: "2px",
  sm: "4px",
  md: "6px",
  lg: "8px",
  xl: "12px",
  "2xl": "16px",
  "3xl": "24px",
  "4xl": "32px",
};
const TOKENS: Record<string, string> = {
  "var(--radius-control)": "12px",
  "var(--radius-row)": "16px",
  "var(--radius-action)": "18px",
  "var(--radius-feature)": "24px",
};
/** A radius that something is drawn with, and that this file can read. */
const isUse = ({ kind }: Radius) => kind !== "definition" && kind !== "unreadable";
const isStep = (value: string): value is Step => (STEPS as readonly string[]).includes(value);
const CORNERS = ["tl", "tr", "br", "bl"];

const roleOf = (radius: Radius) =>
  BY_ROLE.find(({ file, near }) => radius.file === file && radius.context.includes(near));

function stepFor(value: string, radius: Radius): Step {
  const step = roleOf(radius)?.step ?? BY_VALUE[value];
  if (!step) {
    throw new Error(`${radius.file}:${radius.line}: no step for ${radius.target} ${radius.text}`);
  }
  return step;
}

/** The corners of a value, `clamp(…)` and `var(…)` kept whole. */
const corners = (value: string): string[] => value.match(/[\w-]+\([^)]*\)|[^\s_]+/g) ?? [];

function moved(radius: Radius): string {
  const { kind, target, value, text } = radius;
  const role = roleOf(radius);
  if (role && !role.step) return text;
  if (kind === "class") {
    if (value === "none" || isStep(value)) return text;
    const written = corners(TAILWIND[value] ?? value);
    if (written.length === 1) return `${target}-${stepFor(written[0] as string, radius)}`;
    const steps = written.map((corner) => stepFor(corner, radius));
    // One class for the corner most of them share, and one for each that differs.
    const main = steps.toSorted(
      (a, b) => steps.filter((s) => s === b).length - steps.filter((s) => s === a).length,
    )[0];
    const others = steps.flatMap((step, i) =>
      step === main ? [] : [`${target}-${CORNERS[i]}-${step}`],
    );
    return [`${target}-${main}`, ...others].join(" ");
  }
  const steps = corners(value).map((corner) =>
    /^(?:0|inherit|var\(--radius-(?:sm|lg|xl|2xl|3xl|full)\))$/.test(corner)
      ? corner
      : `var(--radius-${stepFor(corner, radius)})`,
  );
  return kind === "style" ? `"${steps.join(" ")}"` : steps.join(" ");
}

/** The sizes a radius sets, whichever way it is written. A square corner is none. */
function sizes({ kind, value }: Radius): string[] {
  return corners(kind === "class" ? (TAILWIND[value] ?? value) : value)
    .map((corner) => {
      const step = kind === "class" ? corner : /^var\(--radius-(\w+)\)$/.exec(corner)?.[1];
      if (step === "full" || corner === "999px" || corner === "50%") return "full";
      return TOKENS[corner] ?? (step && TAILWIND[step]) ?? corner;
    })
    .filter((size) => !["0", "none", "inherit"].includes(size));
}

const px = (value: string): number[] =>
  corners(value).map((corner) => Number.parseFloat(TOKENS[corner] ?? corner));
const STEP_PX: Record<string, number> = { sm: 4, lg: 8, xl: 12, "2xl": 16, "3xl": 24 };

/** How far the corners moved, in px. A circle stays one, and a fluid size has no single answer. */
function change(radius: Radius, after: string): string | undefined {
  const steps = [...after.matchAll(/(?:rounded(?:-(?:[trbl]{1,2}))?-|--radius-)(\w+)/g)].map(
    (match) => match[1] as string,
  );
  const value = radius.kind === "class" ? (TAILWIND[radius.value] ?? radius.value) : radius.value;
  if (/50%|999px/.test(value)) return;
  if (/%|clamp/.test(value)) return "fluid";
  if (steps.includes("full")) return "a pill before and after";
  const before = px(value).filter((size) => size > 0);
  const now = steps.map((step) => STEP_PX[step] as number);
  const most = Math.max(...before) - Math.max(...now);
  return Math.abs(most) >= 4 ? `${most > 0 ? "−" : "+"}${Math.abs(most)} px` : undefined;
}

function count(ref: string | undefined): void {
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });
  const files = ref
    ? git("ls-tree", "-r", "--name-only", ref, "--", "src").split("\n").filter(isApp)
    : sources().filter((file) => file.startsWith("src/"));
  const uses = new Map<string, number>();
  for (const file of files) {
    for (const radius of radii(file, ref ? git("show", `${ref}:./${file}`) : read(file))) {
      if (!isUse(radius)) continue;
      for (const size of new Set(sizes(radius))) uses.set(size, (uses.get(size) ?? 0) + 1);
    }
  }
  for (const [size, times] of [...uses].sort((a, b) => b[1] - a[1])) console.log(times, size);
  console.log(`${uses.size} distinct sizes`);
}

const args = process.argv.slice(2);
if (args[0] === "--count") {
  count(args[1]);
} else {
  for (const file of args[0] === "--website" ? websiteSources() : sources()) {
    let code = read(file);
    for (const radius of radii(file, code).reverse()) {
      if (!isUse(radius)) continue;
      const after = moved(radius);
      if (after === radius.text) continue;
      code = code.slice(0, radius.start) + after + code.slice(radius.end);
      const by = change(radius, after);
      if (by) console.log(`${by}\t${file}:${radius.line}\t${radius.text} → ${after}`);
    }
    if (code !== read(file)) writeFileSync(new URL(`../${file}`, import.meta.url), code);
  }
}
