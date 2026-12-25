// Finds every border radius the app writes: Tailwind classes, inline styles and CSS declarations.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/** The steps defined in `src/index.css`. What each one is for: `docs/design-system.md`. */
export const STEPS = ["sm", "lg", "xl", "2xl", "3xl", "full"] as const;

export type Radius = { at: number; text: string; onScale: boolean };

/** Outside the scale: "The public website and legal pages keep their own editorial styling"
 * (docs/design-system.md). The steps after sign-in share their folder and belong to the app. */
const WEBSITE =
  /^src\/welcome\/(?:public|PublicLayout|Landing|Home|Hero|Effort|Story|Swap|CheckDemo|DinnerDemo|KitchenDemo|IntelligenceDemo|Motion|illustrations|LegalPage|Impressum|Datenschutz)\.(?:css|tsx)$/;

const STEP = STEPS.join("|");
const PROPERTY = String.raw`border(?:-\w+)*-radius|--radius[\w-]*`;

/** A class up to the next space, so one that an expression completes (`rounded-[${n}px]`) is cut
 * short and is no step. */
const CLASS = new RegExp(
  String.raw`(?<![\w-])(?:rounded(?!\w)(?:-\S*)?|\[(?:${PROPERTY}):\S*)`,
  "g",
);
const STEP_CLASS = new RegExp(
  `^rounded(?:-(?:tl|tr|bl|br|ss|se|es|ee|[trblse]))?-(?:none|${STEP})!?$`,
);
/** Attributes that a person reads or hears, the one place for the word "rounded" in code. */
const TEXT_NAME = /^(?:alt|title|placeholder|aria-[\w-]+)$/;

/** `--radius-*` and `--*` clear the steps of the scale. */
const DECLARATION = new RegExp(
  String.raw`(?<![\w-])((?:${PROPERTY})\*?|--\*)\s*:\s*([^;}]+?)\s*(?:!\s*important\s*)?(?=[;}]|$)`,
  "g",
);
const STYLE_PROPERTY = /^(?:border\w*Radius|--radius[\w-]*)$/;
const CORNER = String.raw`(?:0(?:px)?|var\(--radius-(?:${STEP})\))`;
const STEP_VALUE = new RegExp(`^(?:inherit|${CORNER}(?:\\s+${CORNER})*)$`);

/** The one block that may set a step, and only once. */
const SCALE_FILE = "src/index.css";
const SCALE_BLOCK = /@theme static\s*\{[^}]*--radius-[^}]*\}/;
const SCALE_NAME = new RegExp(String.raw`^--radius-(?:\*|${STEP})$`);

const frontend = fileURLToPath(new URL("..", import.meta.url));

/** The app and the stylesheet of its design guide. A generated file or a test holds no screen. */
export const sources = (): string[] => [
  ...readdirSync(`${frontend}src`, { recursive: true, encoding: "utf8" })
    .map((path) => `src/${path}`)
    .filter((path) => /\.(css|tsx?)$/.test(path) && !/\.(gen|test|d)\.tsx?$/.test(path))
    .filter((path) => !WEBSITE.test(path))
    .sort(),
  "scripts/design-system/guide.css",
];

export const read = (file: string): string => readFileSync(`${frontend}${file}`, "utf8");

export const radii = (file: string, code: string): Radius[] =>
  file.endsWith(".css") ? inCss(file, code) : inScript(file, code);

const inClasses = (list: string, offset: number): Radius[] =>
  [...list.matchAll(CLASS)].map((match) => ({
    at: offset + match.index,
    text: match[0],
    onScale: STEP_CLASS.test(match[0]),
  }));

function inCss(file: string, source: string): Radius[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
  const block = file === SCALE_FILE ? SCALE_BLOCK.exec(code) : null;
  const scaleEnd = block ? block.index + block[0].length : 0;
  const set = new Set<string>();
  const declared = [...code.matchAll(DECLARATION)].map(
    ({ index: at, 1: name = "", 2: value = "" }) => {
      const text = `${name}: ${value}`;
      if (!name.startsWith("--")) return { at, text, onScale: STEP_VALUE.test(value) };
      const inScale = block !== null && at > block.index && at < scaleEnd;
      const onScale = inScale && SCALE_NAME.test(name) && !set.has(name);
      set.add(name);
      return { at, text, onScale };
    },
  );
  const lists = [
    ...code.matchAll(/@apply\s([^;}]+)/g),
    ...code.matchAll(/@source\s+inline\(\s*("[^"]*|'[^']*)/g),
  ].flatMap(({ index, 0: rule, 1: list = "" }) =>
    inClasses(list, index + rule.length - list.length),
  );
  return [...declared, ...lists];
}

/** Every string and every key of an object is read as classes, wherever it goes: text belongs in the
 * i18n files. Only the literal value of `alt`, `title`, `placeholder` or `aria-*` is text. */
function inScript(file: string, code: string): Radius[] {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const found: Radius[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddleOrTemplateTail(node)) &&
      !(ts.isJsxAttribute(node.parent) && TEXT_NAME.test(node.parent.name.getText(tree)))
    ) {
      const start = node.getStart(tree) + 1;
      const list = code.slice(start, node.getEnd()).replace(/(?:\$\{|["'`])$/, "");
      found.push(...inClasses(list, start));
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      if (ts.isIdentifier(node.name)) found.push(...inClasses(node.name.text, node.getStart(tree)));
      const name = node.name.getText(tree).replace(/[["'`\]]/g, "");
      if (STYLE_PROPERTY.test(name)) {
        const value = ts.isPropertyAssignment(node) ? node.initializer : undefined;
        found.push({
          at: node.getStart(tree),
          text: value ? `${name}: ${value.getText(tree)}` : name,
          onScale: !name.startsWith("--") && value !== undefined && isStepValue(value),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

/** An expression has no value to check. */
const isStepValue = (value: ts.Expression): boolean =>
  (ts.isNumericLiteral(value) || ts.isStringLiteralLike(value)) && STEP_VALUE.test(value.text);
