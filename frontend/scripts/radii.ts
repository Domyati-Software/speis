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
  /^src\/welcome\/(?:public|PublicLayout|Landing|Home|Hero|Effort|DinnerDemo|KitchenDemo|IntelligenceDemo|Motion|illustrations|LegalPage|Impressum|Datenschutz)\.(?:css|tsx)$/;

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
const CLASS_NAME = /class(?:Name)?$/i;
/** Attributes that a person reads or hears. */
const TEXT_NAME = /^(?:alt|title|placeholder|aria-[\w-]+)$/;
const CLASS_HELPER = /^(?:clsx|cn|cx|classNames|twMerge|twJoin)$/;
/** Classes of one plain word that stand beside `rounded`. */
const PLAIN_CLASS =
  /^(?:rounded|border|shadow|flex|grid|block|inline|hidden|relative|absolute|fixed|sticky|truncate|underline|uppercase|italic|transition)$/;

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
  const applied = [...code.matchAll(/@apply\s([^;}]+)/g)].flatMap(({ index, 1: list = "" }) =>
    inClasses(list, index + "@apply ".length),
  );
  return [...declared, ...applied];
}

/** The constants and functions of a file that a `className` takes its classes from, also through
 * another constant. What only a condition reads, as in `open ? BOX : ""`, gives no class. */
function classSources(tree: ts.SourceFile): Set<string> {
  const values = new Map<string, ts.Node | undefined>();
  const lists: ts.JsxAttribute[] = [];
  const collect = (node: ts.Node) => {
    if (ts.isVariableDeclaration(node)) values.set(node.name.getText(tree), node.initializer);
    if (ts.isJsxAttribute(node) && CLASS_NAME.test(node.name.getText(tree))) lists.push(node);
    ts.forEachChild(node, collect);
  };
  collect(tree);

  const names = new Set<string>();
  const follow = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      if (names.has(node.text)) return;
      names.add(node.text);
      const value = values.get(node.text);
      if (value && !ts.isFunctionLike(value)) follow(value);
    } else if (ts.isConditionalExpression(node)) {
      follow(node.whenTrue);
      follow(node.whenFalse);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      follow(node.right);
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      follow(node.expression);
    } else if (ts.isCallExpression(node) && !CLASS_HELPER.test(node.expression.getText(tree))) {
      follow(node.expression);
    } else {
      ts.forEachChild(node, follow);
    }
  };
  for (const { initializer } of lists) if (initializer) follow(initializer);
  return names;
}

/** The attribute a string belongs to. For the class in `title={<b className="…" />}` it is the inner. */
function attributeOf(node: ts.Node): string | undefined {
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isJsxAttribute(at)) return at.name.getText();
  }
}

/** Whether a string is a list of classes or text, in which `rounded` is a word. Its place decides:
 * an attribute, a class helper, a constant that a `className` uses. A string whose place says
 * neither, such as an exported constant, is a list when its words look like classes. */
function isClassList(node: ts.Node, text: string, names: Set<string>): boolean {
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isJsxAttribute(at)) return CLASS_NAME.test(at.name.getText());
    if (ts.isCallExpression(at) && CLASS_HELPER.test(at.expression.getText())) return true;
    if (ts.isPropertyAssignment(at) && CLASS_NAME.test(at.name.getText())) return true;
    if (ts.isVariableDeclaration(at) || ts.isFunctionDeclaration(at)) {
      if (at.name && names.has(at.name.getText())) return true;
    }
  }
  const words = text.trim().split(/\s+/);
  if (words.some((word) => /^[A-Z]|[.,!?]$/.test(word))) return false;
  return words.every((word) => PLAIN_CLASS.test(word)) || words.some((word) => /[-:[]/.test(word));
}

function inScript(file: string, code: string): Radius[] {
  const tree = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const names = classSources(tree);
  const found: Radius[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteralLike(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddleOrTemplateTail(node)) &&
      !TEXT_NAME.test(attributeOf(node) ?? "")
    ) {
      const start = node.getStart(tree) + 1;
      const list = code.slice(start, node.getEnd()).replace(/(?:\$\{|["'`])$/, "");
      found.push(
        ...inClasses(list, start).filter(
          ({ text }) => text !== "rounded" || isClassList(node, list, names),
        ),
      );
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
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
