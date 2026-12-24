import { describe, expect, it } from "vitest";
import { glides, type Place } from "./motion";

const NONE = { x: 0, y: 0 };
const places = (entries: Record<string, [number, number]>) =>
  new Map<string, Place>(Object.entries(entries).map(([key, [x, y]]) => [key, { x, y }]));
const alone = () => undefined;

describe("glides", () => {
  it("moves a row from where it was to where it is", () => {
    const moves = glides(places({ a: [0, 100] }), places({ a: [0, 40] }), NONE, alone);
    expect(moves.get("a")).toEqual({ x: 0, y: 60 });
  });

  it("leaves a row that arrived and a row that did not move alone", () => {
    const moves = glides(places({ a: [0, 0] }), places({ a: [0, 0], b: [0, 60] }), NONE, alone);
    expect(moves.size).toBe(0);
  });

  it("ignores less than a pixel", () => {
    const moves = glides(places({ a: [0, 10] }), places({ a: [0.4, 10.6] }), NONE, alone);
    expect(moves.size).toBe(0);
  });

  it("does not move what the page scrolled back into place", () => {
    // The row is 60 px further down the page, and the page scrolled 60 px to keep it under the finger.
    const moves = glides(places({ a: [0, 100] }), places({ a: [0, 160] }), { x: 0, y: 60 }, alone);
    expect(moves.size).toBe(0);
  });

  it("moves a row only by what its group does not carry", () => {
    const before = places({ group: [0, 200], stays: [0, 240], closes: [0, 300] });
    const after = places({ group: [0, 140], stays: [0, 180], closes: [0, 180] });
    const inGroup = (key: string) => (key === "group" ? undefined : "group");
    const moves = glides(before, after, NONE, inGroup);
    expect(moves.get("group")).toEqual({ x: 0, y: 60 });
    expect(moves.has("stays")).toBe(false);
    expect(moves.get("closes")).toEqual({ x: 0, y: 60 });
  });
});
