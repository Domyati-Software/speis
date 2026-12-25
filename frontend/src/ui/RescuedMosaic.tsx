import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { FoodIconName } from "./foodIcons.gen";
import { type MosaicLayout, type MosaicSlot, mosaicLayout } from "./mosaic";
import { FoodIcon, Tile, useName } from "./parts";
import type { RescuedFood } from "./rescued";

/** The rescued foods as a picture, and as a list for a screen reader. */
export function RescuedMosaic({ foods }: { foods: readonly RescuedFood[] }) {
  const layout = mosaicLayout(foods);
  if (layout.tiles.length === 0) return null;
  return (
    <>
      <Mosaic
        layout={layout}
        itemKey={({ food }) => food.id}
        draw={({ food, variant, units }) => (
          <Tile
            short={food.short}
            icon={food.icon}
            variant={variant}
            tile={food.tile}
            homemade={food.homemade}
            size="fill"
            count={units}
          />
        )}
      />
      <RescuedFoodList foods={foods} />
    </>
  );
}

/** What a mosaic of these foods shows, for a screen reader. */
export function RescuedFoodList({ foods }: { foods: readonly RescuedFood[] }) {
  const { t } = useTranslation();
  const name = useName();
  const { tiles, more } = mosaicLayout(foods);
  if (tiles.length === 0) return null;
  return (
    <ul className="sr-only">
      {tiles.map(({ item: { food, units } }) => (
        <li key={food.id}>{`${name(food.names)} ×${units}`}</li>
      ))}
      {more && <li>{t("flows.impact.rescued.more", { count: more.count })}</li>}
    </ul>
  );
}

const WAITING: readonly FoodIconName[] = ["milk", "bread-loaf", "banana", "carrot", "egg"];

/** The places of a mosaic that nobody has filled yet, with a faint food in each. */
export function EmptyMosaic() {
  return (
    <Mosaic
      layout={mosaicLayout(WAITING)}
      itemKey={(icon) => icon}
      draw={(icon) => (
        <span className="flex size-full items-center justify-center rounded-xl border-2 border-white/25 border-dashed">
          <span className="flex size-full items-center justify-center opacity-35 grayscale">
            <FoodIcon name={icon} />
          </span>
        </span>
      )}
    />
  );
}

const place = ({ x, y, w, h }: MosaicSlot) => ({
  gridColumn: `${x + 1} / span ${w}`,
  gridRow: `${y + 1} / span ${h}`,
});

function Mosaic<Item>({
  layout: { columns, rows, tiles, more },
  itemKey,
  draw,
}: {
  layout: MosaicLayout<Item>;
  itemKey: (item: Item) => string;
  draw: (item: Item) => ReactNode;
}) {
  return (
    <div
      aria-hidden="true"
      className="grid min-h-0 w-full gap-2 [--color-card:var(--color-forest-card)]"
      style={{
        aspectRatio: `${columns} / ${rows}`,
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
      }}
    >
      {tiles.map(({ slot, item }) => (
        <span key={itemKey(item)} style={place(slot)}>
          {draw(item)}
        </span>
      ))}
      {more && (
        <span
          style={place(more.slot)}
          className="flex items-center justify-center rounded-xl bg-white/15 text-control font-extrabold text-on-forest tabular-nums"
        >
          +{more.count}
        </span>
      )}
    </div>
  );
}
