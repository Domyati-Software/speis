// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the probes are source code
import { describe, expect, it } from "vitest";
import { radii, read, sources } from "./radii";

const failing = (file: string, code: string) =>
  radii(file, code)
    .filter(({ onScale }) => !onScale)
    .map(({ text }) => text);

const tsx = (code: string) => failing("src/ui/Probe.tsx", code);
const css = (code: string) => failing("src/ui/probe.css", code);

/** A file and the classes in it, in the order they stand. */
const classesOf = (file: string, source: string) => ({
  file,
  source,
  classes: radii(file, source)
    .filter(({ text }) => text.startsWith("rounded-"))
    .sort((a, b) => a.at - b.at),
});

/** Puts a wrong class in place of every class in a file and returns those the guard lets through. */
const substitute = ({ file, source, classes }: ReturnType<typeof classesOf>, wrong: string) => {
  const starts: number[] = [];
  let code = "";
  let end = 0;
  for (const { at, text } of classes) {
    code += source.slice(end, at);
    starts.push(code.length);
    code += wrong;
    end = at + text.length;
  }
  code += source.slice(end);
  const caught = new Set(radii(file, code).flatMap(({ at, onScale }) => (onScale ? [] : [at])));
  const missed = starts.filter((at) => !caught.has(at)).map((at) => `${file}:${at}`);
  return { places: starts.length, missed };
};

describe("the radius guard", () => {
  it.each([
    `<b className="rounded-xl sm:rounded-t-3xl rounded-br-sm hover:rounded-full rounded-none" />`,
    `<b className={clsx("rounded-2xl", open && "rounded-b-none")} />`,
    `<b className="rounded-xl! border" />`,
    "<b className={`rounded-xl${open ? ' shadow' : ''}`} />",
    "<b className={`rounded-xl ${open ? 'rounded-lg' : ''} border`} />",
    `<b style={{ borderRadius: "var(--radius-xl)" }} />`,
    `<b style={{ borderRadius: "var(--radius-xl) var(--radius-xl) 0 0" }} />`,
    `<b style={{ borderBottomLeftRadius: 0 }} />`,
    `<b style={{ borderRadius: "0px" }} />`,
    `<b style={{ borderRadius: "inherit" }} />`,
    `const drawing = { radius: 13, rx: 4 };`,
    `<img alt="A rounded, dark-green tile" />`,
  ])("lets %s pass", (code) => {
    expect(tsx(code)).toEqual([]);
  });

  it.each([
    [`<b className="rounded-[18px]" />`, "rounded-[18px]"],
    [`<b className="rounded-md" />`, "rounded-md"],
    [`<b className="rounded" />`, "rounded"],
    [`<b className={clsx("card rounded", open && "p-2")} />`, "rounded"],
    [`const box = "border rounded";`, "rounded"],
    [`const box = "rounded bg-card pressable";`, "rounded"],
    [`<b className="sm:rounded-tl-[26%]" />`, "rounded-tl-[26%]"],
    [`<b className="[border-radius:17px]" />`, "[border-radius:17px]"],
    [`<b className={clsx("border", open && "rounded-4xl")} />`, "rounded-4xl"],
    [`<b style={{ borderRadius: 13 }} />`, "borderRadius: 13"],
    [`<b style={{ borderRadius: "13px" }} />`, `borderRadius: "13px"`],
    [`<b style={{ "borderTopLeftRadius": "50%" }} />`, `borderTopLeftRadius: "50%"`],
    [`<b style={{ borderRadius: "var(--tile)" }} />`, `borderRadius: "var(--tile)"`],
  ])("fails %s, which is no step", (code, text) => {
    expect(tsx(code)).toEqual([text]);
  });

  it.each([
    `<b className="rounded!" />`,
    `<b className="rounded border!" />`,
    `<b className="Card rounded" />`,
    `<b className="rounded-2xl! sm:rounded" />`,
    `<b className={open ? "Card rounded" : "border"} />`,
    `<b className={open && "Card rounded"} />`,
    "<b className={`Card rounded ${open ? 'p-2' : ''}`} />",
    "<b className={`${size} Card rounded`} />",
    `<Tile boxClassName="Card rounded" />`,
    `<Step title={<b className="Card rounded" />} />`,
    `<b className={clsx("Card rounded", open && "p-2")} />`,
    `const box = cn("Card rounded", open && "p-2");`,
    `const SIZE = { sm: { className: "Card rounded" } };`,
    `const BOX = "Card rounded"; <b className={BOX} />`,
    "const BOX = 'Card rounded'; <b className={`${BOX} p-2`} />",
    `const SIZE = { sm: "Card rounded" }; <b className={SIZE[size]} />`,
    "const BOX = 'Card rounded'; const WIDE = `${BOX} w-full`; <b className={open ? WIDE : ''} />",
    `const box = (open: boolean) => (open ? "Card rounded" : ""); <b className={box(true)} />`,
    `function box() { return "Card rounded"; } <b className={box()} />`,
    `const { box } = { sm: { box: "Card rounded!" } }[size]; <b className={box} />`,
    `const button = (className: string) => <b className={className} />; button("Card rounded!");`,
    "const button = (look: string) => <b className={look} />; button(`${QUIET} rounded!`);",
    `function box() { return BOX; } const BOX = "Card rounded"; <b className={box()} />`,
    `export const BOX = "Card rounded";`,
    `<b {...{ "className": "Card rounded" }} />`,
    `cva("Card", { variants: { size: { sm: "Card rounded" } } });`,
    `tv({ slots: { base: "Card rounded" } });`,
    `clsx({ "Card rounded": open });`,
    `clsx({ rounded: open });`,
    `<b className={clsx("Card", { rounded })} />`,
    `const LOOK = { rounded: true }; <b className={clsx(LOOK)} />`,
    `<b data-look="Card rounded" />`,
    `<Tile box="Card rounded" />`,
    `["Card", "rounded"].join(" ");`,
    `<Step title={open ? "Card rounded" : ""} />`,
    `const hint = "A rounded rectangle";`,
  ])("fails the bare class in %s, wherever it stands", (code) => {
    expect(tsx(code)).toEqual(["rounded"]);
  });

  it.each([
    `<img alt="slightly rounded corners" />`,
    `<img alt="rounded" />`,
    `<img alt="a rounded-off corner" />`,
    `<b title="slightly rounded corners" />`,
    `<b placeholder="rounded-corner-box" />`,
    `<b aria-label="border with rounded corners" />`,
    `<b className="rounded-xl" title="slightly rounded corners" />`,
    `<b>slightly rounded corners</b>`,
    `const rounded = Math.ceil(2.5); round(rounded);`,
    `const { rounded } = price; total.rounded = { [rounded]: 1, sum: rounded };`,
    `type Price = { rounded: number }; <Tile rounded />;`,
    `const roundedTotal = "roundedTotal well-rounded";`,
    `// a rounded card\nconst card = "border";`,
  ])("reads the word in %s as text", (code) => {
    expect(tsx(code)).toEqual([]);
  });

  it.each([
    [`const borderRadius = 13; <b style={{ borderRadius }} />`, "borderRadius"],
    [`<b style={{ borderRadius: size }} />`, "borderRadius: size"],
    [`<b style={{ borderRadius: inherit }} />`, "borderRadius: inherit"],
    [`<b style={{ borderRadius: open ? 13 : 0 }} />`, "borderRadius: open ? 13 : 0"],
    ["<b style={{ borderRadius: `${n}px` }} />", "borderRadius: `${n}px`"],
    ["<b className={`border rounded-[${n}px] p-2`} />", "rounded-["],
    ["<b className={`${a} rounded-tl-[calc(${n}px)]`} />", "rounded-tl-[calc("],
    ["<b className={`rounded-[calc(var(--gap)+${n}px)]`} />", "rounded-[calc(var(--gap)+"],
    ["<b className={`rounded-${step}`} />", "rounded-"],
    ["<b className={`rounded-t-${step} border`} />", "rounded-t-"],
    [`<b className={"rounded-[" + n + "px]"} />`, "rounded-["],
    ["<b className={`[border-radius:${n}px]`} />", "[border-radius:"],
    ["<b className={`[--radius-xl:${n}px]`} />", "[--radius-xl:"],
  ])("fails %s, which it cannot read", (code, text) => {
    expect(tsx(code)).toEqual([text]);
  });

  it.each([
    ".a { border-radius: var(--radius-xl); }",
    ".a { border-radius: var(--radius-xl) !important; }",
    ".a { border-radius: var(--radius-3xl) var(--radius-3xl) 0 0 }",
    ".a { border-top-left-radius: 0px; border-radius: 0 !important }",
    ".a { @apply rounded-xl border; }",
    "/* border-radius: 13px; */",
  ])("lets %s pass in a stylesheet", (code) => {
    expect(css(code)).toEqual([]);
  });

  it.each([
    [".a { border-radius: 13px; }", "border-radius: 13px"],
    [".a { border-radius: 13px !important; }", "border-radius: 13px"],
    [".a { border-start-start-radius: 50% }", "border-start-start-radius: 50%"],
    [".a { border-radius: var(--radius-new) }", "border-radius: var(--radius-new)"],
    [".a { @apply rounded-md border; }", "rounded-md"],
    [".a { @apply rounded px-2!; }", "rounded"],
    [".a { @apply Card rounded!; }", "rounded"],
    [`@source inline("Card rounded!");`, "rounded"],
    [`@source inline("{hover:,}rounded");`, "rounded"],
    [`@source inline('rounded-[17px]');`, "rounded-[17px]"],
  ])("fails %s in a stylesheet", (code, text) => {
    expect(css(code)).toEqual([text]);
  });

  it("lets only the theme block of src/index.css give a step its size", () => {
    const scale = "@theme static { --radius-*: initial; --radius-2xl: 16px; }";
    expect(failing("src/index.css", scale)).toEqual([]);
    expect(failing("src/index.css", `${scale} .oops { --radius-2xl: 17px }`)).toEqual([
      "--radius-2xl: 17px",
    ]);
    expect(failing("src/index.css", `${scale} @theme static { --radius-xl: 17px }`)).toEqual([
      "--radius-xl: 17px",
    ]);
    expect(failing("src/index.css", `${scale} @theme static { --radius-*: initial }`)).toEqual([
      "--radius-*: initial",
    ]);
    expect(
      failing("src/index.css", "@theme static { --radius-xl: 12px; --radius-xl: 17px; }"),
    ).toEqual(["--radius-xl: 17px"]);
    expect(failing("src/index.css", "@theme static { --radius-huge: 40px; }")).toEqual([
      "--radius-huge: 40px",
    ]);
    expect(css(scale)).toEqual(["--radius-*: initial", "--radius-2xl: 16px"]);
    expect(css("@theme { --radius-*: initial }")).toEqual(["--radius-*: initial"]);
    expect(css("@theme { --*: initial }")).toEqual(["--*: initial"]);
    expect(tsx(`<b className="rounded-xl [--radius-xl:17px]" />`)).toEqual(["[--radius-xl:17px]"]);
    expect(tsx(`<b style={{ "--radius-xl": "17px" }} />`)).toEqual([`--radius-xl: "17px"`]);
    expect(tsx(`<b style={{ ["--radius-xl"]: size }} />`)).toEqual(["--radius-xl: size"]);
  });

  it("reads the string after a generic arrow in a .ts file", () => {
    const code = `const id = <T>(x: T) => x;\nexport const BOX = "Card rounded!";`;
    expect(failing("src/ui/probe.ts", code)).toEqual(["rounded"]);
  });

  const WRONG = ["rounded!", "rounded", "rounded-[17px]"];

  // Parsing the whole app takes seconds on a busy machine, so it happens once for all of them.
  const app = sources()
    .filter((file) => !file.endsWith(".css"))
    .map((file) => classesOf(file, read(file)))
    .filter(({ classes }) => classes.length > 0);

  it.each(WRONG)(
    "fails %s in place of any class the app has today",
    (wrong) => {
      const results = app.map((file) => substitute(file, wrong));
      expect(results.flatMap(({ missed }) => missed)).toEqual([]);
      expect(results.reduce((sum, { places }) => sum + places, 0)).toBeGreaterThan(500);
    },
    30_000,
  );

  it.each(WRONG)("puts %s in place of classes only, not of text or a comment", (wrong) => {
    const code = `// was rounded-md\n<img alt="rounded-off" className="p-2 rounded-xl border" />`;
    expect(substitute(classesOf("src/ui/Probe.tsx", code), wrong)).toEqual({
      places: 1,
      missed: [],
    });
  });
});
