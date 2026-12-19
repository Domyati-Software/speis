import { describe, expect, it } from "vitest";
import type { ApiRecallAlert } from "../data/speis";
import { filterRecalls, safeNoticeUrl } from "./RecallNotices";

const makeRecall = (id: string, foodIds: string[]): ApiRecallAlert => ({
  id,
  title: `Recall ${id}`,
  product_description: `Product ${id}`,
  manufacturer: "Example GmbH",
  reason: "Fremdkörper",
  packaging: "150 g",
  best_before: "25.12.2026",
  lot_number: "3819988",
  states: ["Bayern"],
  link: "https://www.lebensmittelwarnung.de/example.html",
  published_at: "2026-12-18T14:10:00Z",
  matched_foods: foodIds.map((food_id) => ({ food_id, variants: [] })),
});

describe("filterRecalls", () => {
  const alerts = [
    makeRecall("r1", ["food-salami"]),
    makeRecall("r2", ["food-chili", "food-salami"]),
    makeRecall("r3", ["food-oat-milk"]),
  ];

  it("returns all alerts when no food filter is given", () => {
    expect(filterRecalls(alerts).map((a) => a.id)).toEqual(["r1", "r2", "r3"]);
  });

  it("filters to alerts matching a specific foodId", () => {
    expect(filterRecalls(alerts, { foodId: "food-salami" }).map((a) => a.id)).toEqual(["r1", "r2"]);
    expect(filterRecalls(alerts, { foodId: "food-oat-milk" }).map((a) => a.id)).toEqual(["r3"]);
    expect(filterRecalls(alerts, { foodId: "food-butter" })).toEqual([]);
  });

  it("excludes locally hidden recall ids", () => {
    expect(
      filterRecalls(alerts, { foodId: "food-salami", hidden: new Set(["r1"]) }).map((a) => a.id),
    ).toEqual(["r2"]);
  });
});

describe("safeNoticeUrl", () => {
  it("accepts https and http official notice URLs", () => {
    expect(safeNoticeUrl("https://www.lebensmittelwarnung.de/Meldung.html")).toBe(
      "https://www.lebensmittelwarnung.de/Meldung.html",
    );
    expect(safeNoticeUrl("http://example.test/notice")).toBe("http://example.test/notice");
  });

  it("rejects non-http protocols and malformed URLs", () => {
    expect(safeNoticeUrl("javascript:alert(1)")).toBeNull();
    expect(safeNoticeUrl("data:text/html,hi")).toBeNull();
    expect(safeNoticeUrl("not a url")).toBeNull();
  });
});
