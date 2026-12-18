import "../../src/index.css";
import "./studio.css";
import { type ComponentProps, useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { createI18n } from "../../src/i18n";

import { type FoodIconName, ICON_EXAMPLES } from "../../src/ui/foodIcons.gen";
import type { TileHue } from "../../src/ui/model";
import { Tile } from "../../src/ui/parts";
import { variantLabel } from "../../src/ui/variety";
import { FOOD_ICONS } from "./drawings";

const hues = [
  "cream",
  "green",
  "peach",
  "lilac",
  "blue",
  "red",
  "butter",
  "amber",
  "grey",
  "tin",
] as const satisfies readonly TileHue[];
const sizes = [
  "sm",
  "md",
  "lg",
  "category",
  "xl",
  "hero",
  "card",
] as const satisfies readonly ComponentProps<typeof Tile>["size"][];
const names = Object.keys(FOOD_ICONS).sort() as FoodIconName[];

const examples: Partial<Record<FoodIconName, readonly string[]>> = ICON_EXAMPLES;

function downloadDrawing(button: HTMLButtonElement, name: string) {
  const icon = button.closest("section")?.querySelector('[data-size="card"] [data-tile] > svg');
  if (!icon) throw new Error(`No artwork for ${name}`);
  const svg = icon.cloneNode(true) as SVGSVGElement;
  svg.removeAttribute("class");
  svg.removeAttribute("aria-hidden");
  svg.setAttribute("width", "100");
  svg.setAttribute("height", "100");
  const link = document.createElement("a");
  link.download = `${name}.svg`;
  link.href = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  link.click();
}

function Studio() {
  const [query, setQuery] = useState("");
  const [variant, setVariant] = useState("");
  const [tile, setTile] = useState<TileHue>("cream");
  const [badges, setBadges] = useState(false);
  const visible = names.filter((name) => name.includes(query.trim().toLowerCase()));
  return (
    <>
      <header>
        <h1>Food icons</h1>
        <input
          type="search"
          aria-label="Filter icons"
          placeholder="Find an icon"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <input
          type="text"
          aria-label="Variety"
          placeholder="Variety, e.g. Red or 405"
          value={variant}
          onChange={(e) => setVariant(e.target.value)}
        />
        <select
          aria-label="Tile colour"
          value={tile}
          onChange={(e) => setTile(e.target.value as TileHue)}
        >
          {hues.map((hue) => (
            <option key={hue}>{hue}</option>
          ))}
        </select>
        <label>
          <input type="checkbox" checked={badges} onChange={(e) => setBadges(e.target.checked)} />{" "}
          Badges
        </label>
        <output>
          {visible.length} / {names.length}
        </output>
      </header>
      {visible.map((name) => (
        <section key={name}>
          <div className="drawing">
            <h2>{name}</h2>
            {examples[name]
              ?.map((text) => variantLabel(text, "en"))
              .map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={variant === value}
                  onClick={() => setVariant(variant === value ? "" : value)}
                >
                  {value}
                </button>
              ))}
            <button
              type="button"
              aria-label={`Save ${name} SVG`}
              onClick={(event) => downloadDrawing(event.currentTarget, name)}
            >
              Save SVG
            </button>
          </div>
          {sizes.map((size) => (
            <figure key={size} data-size={size}>
              <Tile
                size={size}
                tile={tile}
                icon={name}
                variant={variant}
                short={{ de: "", en: "" }}
                count={badges ? 2 : undefined}
                homemade={badges}
              />
              <figcaption>{size}</figcaption>
            </figure>
          ))}
        </section>
      ))}
    </>
  );
}

const root = document.getElementById("studio");
if (root)
  createRoot(root).render(
    <I18nextProvider i18n={createI18n("en")}>
      <Studio />
    </I18nextProvider>,
  );
