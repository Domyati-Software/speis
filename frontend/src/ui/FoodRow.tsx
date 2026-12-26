import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { type FoodChoice, shortNames } from "./model";
import { Tile, useLotName } from "./parts";

/** One food in the report or its preview: what it is, a line about it and its value. */
export function FoodRow({
  householdId,
  food,
  variant = null,
  units = 1,
  detail,
  aside,
  below,
  linked = true,
}: {
  householdId: string;
  food: FoodChoice | undefined;
  variant?: string | null;
  units?: number;
  detail: string;
  aside: ReactNode;
  /** An action for this food, under the row and outside its link. */
  below?: ReactNode;
  /** False inside a card that is one link already. */
  linked?: boolean;
}) {
  const lotName = useLotName();
  const label = food ? lotName(food, variant) : "?";
  const content = (
    <>
      <Tile
        short={food?.short ?? shortNames("?")}
        icon={food?.icon ?? null}
        variant={variant}
        tile={food?.tile ?? "grey"}
        size="md"
        homemade={food?.homemade}
        count={units}
      />
      <span className="min-w-0 flex-1 max-[20rem]:basis-40">
        <span className="block truncate font-bold">{label}</span>
        <span className="block text-xs font-semibold text-ink-2 [overflow-wrap:anywhere]">
          {detail}
        </span>
      </span>
      {aside}
    </>
  );
  const rowClass =
    "flex min-h-14 items-center gap-3 px-3.5 py-2 max-[20rem]:flex-wrap max-[20rem]:justify-end";
  return (
    <div data-motion className="border-divider border-t first:border-t-0">
      {food && linked ? (
        <Link
          to="/h/$householdId/food/$foodId"
          params={{ householdId, foodId: food.id }}
          className={`pressable ${rowClass} text-ink no-underline`}
        >
          {content}
        </Link>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
      {below}
    </div>
  );
}
