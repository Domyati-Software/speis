// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the probes are source code
import { describe, expect, it } from "vitest";
import { radii } from "./radii";

const failing = (file: string, code: string) =>
  radii(file, code)
    .filter(({ onScale }) => !onScale)
    .map(({ text }) => text);

const tsx = (code: string) => failing("src/ui/Probe.tsx", code);
const css = (code: string) => failing("src/ui/probe.css", code);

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
    `const hint = "A rounded rectangle";`,
    `const hint = "the rounded corner of a card";`,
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
  ])("fails the bare class in %s, whatever stands beside it", (code) => {
    expect(tsx(code)).toEqual(["rounded"]);
  });

  it.each([
    `<img alt="slightly rounded corners" />`,
    `<img alt="rounded" />`,
    `<img alt="a rounded-off corner" />`,
    `<b placeholder="rounded-corner-box" />`,
    `<b title="slightly rounded corners" />`,
    `<b aria-label="border with rounded corners" />`,
    "<b aria-label={`${n} rounded corners`} />",
    `<b aria-label={open ? "rounded" : "square"} />`,
    `<b className="rounded-xl" title="slightly rounded corners" />`,
    `<b>slightly rounded corners</b>`,
    `const en = { corner: "slightly rounded corners" };`,
    `const hint = "slightly rounded corners"; <b className="border" title={hint} />`,
    `const card = { title: "slightly rounded corners" }; <b className={card.title ? "p-2" : ""} />`,
    `const roundedTotal = "roundedTotal";`,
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
});
