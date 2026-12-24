import { describe, expect, it } from "vitest";
import cases from "../../../shared/stock-cases.json";
import { apply, type Lot, type LotCommand, learnedShelfLife, lotId } from "./apply";
import { foodShortfall } from "./optimistic";

type Case = {
  name: string;
  stock: Partial<Lot>[];
  command: LotCommand;
  actor?: keyof typeof cases.actors;
  needs_review?: boolean;
  expected: Partial<Lot>[];
  units: number;
};

const full = (lot: Partial<Lot>): Lot => ({ ...(cases.lot_defaults as Lot), ...lot });
const sorted = (lots: Lot[]) => [...lots].sort((a, b) => lotId(a).localeCompare(lotId(b)));

describe("apply matches shared/stock-cases.json", () => {
  it.each((cases.cases as unknown as Case[]).map((c) => [c.name, c] as const))("%s", (_, c) => {
    const outcome = apply(
      c.stock.map(full),
      c.command,
      cases.actors[c.actor ?? "anna"],
      c.needs_review ?? false,
      undefined,
      cases.freezers.includes(
        ("to_location_id" in c.command ? c.command.to_location_id : undefined) ??
          ("location_id" in c.command ? c.command.location_id : ""),
      ),
    );
    expect(sorted(outcome.stock)).toEqual(sorted(c.expected.map(full)));
    expect(outcome.units).toBe(c.units);
  });
});

type ShortfallCase = {
  name: string;
  stock: Partial<Lot>[];
  min_quantity: number;
  pack_size: number | null;
  packs: number;
};

describe("foodShortfall matches shared/stock-cases.json", () => {
  it.each((cases.shortfall_cases as ShortfallCase[]).map((c) => [c.name, c] as const))(
    "%s",
    (_, c) => {
      const milk = cases.lot_defaults.food_id;
      expect(foodShortfall(c.stock.map(full), milk, c.min_quantity, c.pack_size)).toBe(c.packs);
    },
  );
});

type LearnedCase = {
  name: string;
  command: Extract<LotCommand, { type: "add" | "set_expiry" }>;
  lot?: Partial<Lot>;
  learned: number | null;
};

/** The calendar day of `timestamp` in the offset `occurredAt` was written with. */
function dayIn(timestamp: string, occurredAt: string): string {
  const [, sign, hours, minutes] = /([+-])(\d\d):(\d\d)$/.exec(occurredAt) ?? [];
  const offset = (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) * 60_000;
  return new Date(Date.parse(timestamp) + offset).toISOString().slice(0, 10);
}

describe("learnedShelfLife matches shared/stock-cases.json", () => {
  it.each((cases.learned_cases as LearnedCase[]).map((c) => [c.name, c] as const))("%s", (_, c) => {
    const lot = c.lot && full(c.lot);
    const before = lot && {
      addedOn: dayIn(lot.added_at, c.command.occurred_at),
      openedOn: lot.opened_on ?? null,
    };
    expect(learnedShelfLife(c.command, before)).toBe(c.learned);
  });
});
