// Finds every border radius the app writes: Tailwind classes, inline styles and CSS declarations.
// The guard (check-radius.ts) and the codemod (radius-codemod.ts) share it.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** The steps defined in `src/index.css`. What each one is for: `docs/design-system.md`. */
export const STEPS = ["sm", "lg", "xl", "2xl", "3xl", "full"] as const;
export type Step = (typeof STEPS)[number];

export type Radius = {
  file: string;
  line: number;
  start: number;
  end: number;
  /** The text to replace: a class without its variants, or the value of a declaration. */
  text: string;
  /** What is rounded: `rounded-tl` for a class, the property for a declaration. */
  target: string;
  /** `16px`, `2xl`, `var(--radius-2xl)`. A class without a value has the value ``. */
  value: string;
  /** A `definition` gives a step its size. An `unreadable` one is put together while the app runs,
   * such as `rounded-[${n}px]` or `{ borderRadius }`. */
  kind: "class" | "css" | "style" | "definition" | "unreadable";
  /** The class list or the selector it stands in, to tell one element from another. */
  context: string;
};

/** Outside the scale: "The public website and legal pages keep their own editorial styling"
 * (docs/design-system.md). The steps after sign-in share their folder and belong to the app. */
const WEBSITE =
  /^src\/welcome\/(?:public|PublicLayout|Landing|Home|Hero|Effort|DinnerDemo|KitchenDemo|IntelligenceDemo|Motion|illustrations|LegalPage|Impressum|Datenschutz)\.(?:css|tsx)$/;

const CLASS =
  /(?<![\w-])(rounded(?:-(?:tl|tr|bl|br|ss|se|es|ee|[trblse]))?)(?:-(\[[^\]]+\]|\([^)]+\)|[\w./]+))?(?![\w-])/g;
const ARBITRARY_PROPERTY = /\[(border(?:-\w+)*-radius|--radius[\w-]*):([^\]]+)\]/g;
/** A class that ends where its string does: the rest of it comes from an expression. */
const CUT_CLASS =
  /(?<![\w-])(?:(rounded)-(?:[\w-]*-)?(?:\[[^\]\s]*|\([^)\s]*)?|\[(border(?:-\w+)*-radius|--radius[\w-]*):[^\]]*)$/;
/** `--radius-*` and `--*` clear the steps of the scale. */
const DECLARATION =
  /(?<![\w-])(border(?:-\w+)*-radius|--radius[\w-]*\*?|--\*)\s*:\s*([^;}]+?)\s*(?:!\s*important\s*)?(?=[;}]|$)/g;
const STYLE_PROPERTY = /^(?:border\w*Radius|--radius[\w-]*)$/;

const STEP = STEPS.join("|");
/** A corner without a step is square or takes the corner of its parent. */
const NAMED = new RegExp(`^(?:none|${STEP})$`);
const CORNER = `(?:0(?:px)?|var\\(--radius-(?:${STEP})\\))`;
const WRITTEN = new RegExp(`^(?:inherit|${CORNER}(?: ${CORNER})*)$`);
const DEFINED = new RegExp(`^--radius-(?:\\*|${STEP})$`);
/** The one block that sets the steps. A second one, or a step set twice, changes the scale. */
const SCALE_FILE = "src/index.css";
const SCALE_BLOCK = /@theme static\s*\{[^}]*--radius-[^}]*\}/;
const SCALE = "the scale";

/** Classes of one plain word that stand beside `rounded`. */
const PLAIN_CLASS =
  /^(?:rounded|border|shadow|flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|truncate|underline|uppercase|italic|transition)$/;

/** What is wrong with a radius, or undefined when it is on the scale. */
export function problem({ kind, target, value, context }: Radius): string | undefined {
  switch (kind) {
    case "unreadable":
      return "is put together while the app runs, so it cannot be checked. Write a class of the scale";
    case "definition":
      return context === SCALE && DEFINED.test(target)
        ? undefined
        : "changes the scale. Only the first `@theme static` block of src/index.css sets a step, once";
    case "class":
      return NAMED.test(value) ? undefined : "is not a step of the scale";
    default:
      return WRITTEN.test(value) ? undefined : "is not a step of the scale";
  }
}

const frontend = fileURLToPath(new URL("..", import.meta.url));

/** The app and the stylesheet of its design guide, whose page draws one swatch for each step. */
export function sources(): string[] {
  return [...inSrc().filter(isApp), "scripts/design-system/guide.css"];
}

export const websiteSources = (): string[] => inSrc().filter((path) => WEBSITE.test(path));

const inSrc = (): string[] =>
  readdirSync(`${frontend}src`, { recursive: true, encoding: "utf8" })
    .map((path) => `src/${path}`)
    .sort();

/** A generated file or a test holds no screen. */
export const isApp = (path: string): boolean =>
  /\.(css|tsx?)$/.test(path) && !/\.(gen|test|d)\.tsx?$/.test(path) && !WEBSITE.test(path);

export const read = (file: string): string => readFileSync(`${frontend}${file}`, "utf8");

export function radii(file: string, code: string): Radius[] {
  return file.endsWith(".css") ? inCss(file, code) : inScript(file, code);
}

function classes(text: string, offset: number, context: string): Omit<Radius, "file" | "line">[] {
  const named = [...text.matchAll(CLASS)].map((match) => ({
    start: offset + match.index,
    end: offset + match.index + match[0].length,
    text: match[0],
    target: match[1] as string,
    value: (match[2] ?? "").replace(/^\[(.*)\]$/, "$1").replace(/^\((.*)\)$/, "var($1)"),
    kind: "class" as const,
    context,
  }));
  const written = [...text.matchAll(ARBITRARY_PROPERTY)].map((match) => ({
    start: offset + match.index,
    end: offset + match.index + match[0].length,
    text: match[0],
    target: match[1] as string,
    value: match[2] as string,
    kind: kindOf(match[1] as string, "class"),
    context,
  }));
  return [...named, ...written];
}

const kindOf = (target: string, kind: Radius["kind"]): Radius["kind"] =>
  target.startsWith("--") ? "definition" : kind;

function withPlace(file: string, code: string, found: Omit<Radius, "file" | "line">[]): Radius[] {
  return found
    .sort((a, b) => a.start - b.start)
    .map((radius) => ({
      ...radius,
      file,
      line: code.slice(0, radius.start).split("\n").length,
    }));
}

function inCss(file: string, source: string): Radius[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  const selector = (at: number) => {
    const before = code.slice(0, code.lastIndexOf("{", at));
    return before
      .slice(
        Math.max(before.lastIndexOf("}"), before.lastIndexOf("{"), before.lastIndexOf(";")) + 1,
      )
      .replace(/\s+/g, " ")
      .trim();
  };
  const block = file === SCALE_FILE ? SCALE_BLOCK.exec(code) : null;
  const set = new Set<string>();
  const inScale = (at: number, target: string) => {
    if (!block || at < block.index || at >= block.index + block[0].length) return false;
    const first = !set.has(target);
    set.add(target);
    return first;
  };
  const declared = [...code.matchAll(DECLARATION)].map((match) => {
    const value = match[2] as string;
    const start = match.index + match[0].indexOf(value, match[0].indexOf(":"));
    return {
      start,
      end: start + value.length,
      text: value,
      target: match[1] as string,
      value: value.replace(/\s+/g, " "),
      kind: kindOf(match[1] as string, "css"),
      context: inScale(match.index, match[1] as string) ? SCALE : selector(match.index),
    };
  });
  const applied = [...code.matchAll(/@apply\s([^;}]+)/g)].flatMap((match) =>
    classes(match[1] as string, match.index + 7, selector(match.index)),
  );
  return withPlace(file, code, [...declared, ...applied]);
}

/** Whether a bare `rounded` in a string is a class, or a word such as in "A rounded rectangle". */
function isClassList(node: ts.Node, text: string): boolean {
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isJsxAttribute(at)) return /class(?:Name)?$/i.test(at.name.getText());
  }
  const words = text.trim().split(/\s+/);
  if (words.some((word) => /^[A-Z]|[.,!?]$/.test(word))) return false;
  return words.every((word) => PLAIN_CLASS.test(word)) || words.some((word) => /[-:[]/.test(word));
}

function inScript(file: string, code: string): Radius[] {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: Omit<Radius, "file" | "line">[] = [];
  const style = (name: ts.Node, value: ts.Node, object: ts.Node) => {
    const target = name.getText(tree).replace(/[["'`\]]/g, "");
    if (!STYLE_PROPERTY.test(target)) return;
    const readable = ts.isNumericLiteral(value) || ts.isStringLiteralLike(value);
    found.push({
      start: value.getStart(tree),
      end: value.getEnd(),
      text: value.getText(tree),
      target,
      value: ts.isNumericLiteral(value) ? `${value.text}px` : readable ? value.text : "",
      kind: kindOf(target, readable ? "style" : "unreadable"),
      context: object.getText(tree).replace(/\s+/g, " "),
    });
  };
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddleOrTemplateTail(node)
    ) {
      const list = ts.isStringLiteralLike(node) ? node : node.parent;
      const whole = ts.isTemplateSpan(list) ? list.parent : list;
      const context = whole.getText(tree).slice(1, -1);
      const start = node.getStart(tree) + 1;
      const text = code.slice(start, node.getEnd()).replace(/(?:\$\{|["'`])$/, "");
      found.push(
        ...classes(text, start, context).filter(
          (radius) => radius.text !== "rounded" || isClassList(node, text),
        ),
      );
      const cut = CUT_CLASS.exec(text);
      if (cut) {
        found.push({
          start: start + cut.index,
          end: start + text.length,
          text: cut[0],
          target: (cut[1] ?? cut[2]) as string,
          value: "",
          kind: "unreadable",
          context,
        });
      }
    }
    if (ts.isPropertyAssignment(node)) style(node.name, node.initializer, node.parent);
    if (ts.isShorthandPropertyAssignment(node)) style(node.name, node.name, node.parent);
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return withPlace(file, code, found);
}
