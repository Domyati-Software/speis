import { writeFileSync } from "node:fs";
import { QueryClient } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { I18nextProvider } from "react-i18next";
import { test, vi } from "vitest";
import { commitReceipt, receiptReview } from "../src/add/receipt";
import { initialUnpack, unpack } from "../src/add/unpack";
import * as optimistic from "../src/data/optimistic";
import type { ApiStock, Command } from "../src/data/speis";
import { createSync, type OutboxEntry, type SyncData } from "../src/data/sync";
import { createI18n } from "../src/i18n";
import { findReceipt } from "../src/scanner/findReceipt";
import type { FoodChoice, Location } from "../src/ui/model";
import { NameForm } from "../src/ui/NameForm";
import { Learned } from "../src/welcome/Demo";

// Exercise the real append, claim and acknowledgement logic without disk latency.
vi.mock("idb-keyval", () => {
  let saved: OutboxEntry[] = [];
  return {
    update: async (_key: string, apply: (entries: OutboxEntry[]) => OutboxEntry[]) => {
      saved = apply(saved);
    },
  };
});

type Timing = { label: string; samples: number; medianMs: number; p95Ms: number };

function report(results: Timing[]) {
  console.table(results);
  const output = process.env.SPEIS_BENCH_OUTPUT;
  if (output) writeFileSync(output, JSON.stringify(results, null, 2));
}

function summarize(label: string, times: number[]): Timing {
  times.sort((a, b) => a - b);
  const samples = times.length;
  return {
    label,
    samples,
    medianMs: Number(times[Math.floor(samples / 2)]?.toFixed(4)),
    p95Ms: Number(times[Math.ceil(samples * 0.95) - 1]?.toFixed(4)),
  };
}

function sampleImage(size: number) {
  const width = Math.floor((size * 2) / 3);
  const data = new Uint8ClampedArray(width * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < width; x++) {
      const u = x / width,
        v = y / size;
      const dark =
        u > 0.28 && u < 0.73 && v > 0.15 && v < 0.86 && (v * 40) % 1 < 0.4 && (u * 80) % 1 < 0.44;
      const val = u > 0.2 && u < 0.8 && v > 0.08 && v < 0.92 ? (dark ? 22 : 239) : 87;
      data.set([val, val, val, 255], (y * width + x) * 4);
    }
  return { width, height: size, data };
}

async function compareScanner(path: string) {
  const { findReceipt: baseline } = await import(/* @vite-ignore */ path);
  const detectors: [typeof findReceipt, typeof findReceipt] = [baseline, findReceipt];
  const rows: Timing[] = [];
  for (const size of [360, 1600]) {
    const pixels = sampleImage(size);
    const expected = JSON.stringify(findReceipt(pixels));
    const samples: [number[], number[]] = [[], []];
    const n = size > 500 ? 40 : 120;
    for (let i = -10; i < n; i++) {
      for (const index of i % 2 ? ([1, 0] as const) : ([0, 1] as const)) {
        const start = performance.now();
        const result = detectors[index](pixels);
        const elapsed = performance.now() - start;
        if (!result || JSON.stringify(result) !== expected) throw Error("different scanner output");
        if (i >= 0) samples[index].push(elapsed);
      }
    }
    const deltas = samples[1].map((x, i) => {
      const earlier = samples[0][i];
      if (earlier === undefined) throw Error("missing paired measurement");
      return x - earlier;
    });
    rows.push(
      summarize(`baseline ${size}`, samples[0]),
      summarize(`current ${size}`, samples[1]),
      summarize(`difference ${size}`, deltas),
    );
  }
  report(rows);
}

test("client", async () => {
  const baseline = process.env.SPEIS_SCAN_BASELINE;
  if (baseline) return compareScanner(baseline);
  const results: Timing[] = [];
  async function bench(label: string, run: () => unknown, n = 100, inner = 1) {
    for (let i = 0; i < Math.min(n, 15); i++) await run();
    const times = [];
    for (let j = 0; j < n; j++) {
      const start = performance.now();
      for (let i = 0; i < inner; i++) await run();
      times.push((performance.now() - start) / inner);
    }
    results.push(summarize(label, times));
  }

  const at = "2026-12-01T10:00:00Z";
  const fridge: Location = { id: "fridge", kind: "fridge", name: "Fridge" };
  const foods: FoodChoice[] = Array.from({ length: 300 }, (_, i) => ({
    id: `food-${i}`,
    names: { en: `Food ${i}`, de: `Food ${i}` },
    short: { en: "Fo", de: "Fo" },
    aliases: [],
    icon: null,
    category: "dairy",
    tile: "blue",
    addCount: 0,
    defaultLocationId: null,
    kindDays: {},
    openedDays: null,
    custom: false,
    homemade: false,
    variants: [],
    needsVariant: false,
    minQuantity: 1,
    locationKind: "fridge",
    dateKind: "best_before",
    predictions: { fridge: { fixed: null, learned: null, built_in: 5 } },
    packSize: null,
  }));
  const context = {
    actor: "me",
    foods: new Map(foods.map((f) => [f.id, f])),
    snapshots: new Map(),
  };
  const list: Command[] = Array.from({ length: 500 }, (_, i) => ({
    type: "add",
    id: `a${i}`,
    food_id: `food-${i % foods.length}`,
    location_id: "fridge",
    units: 1,
    occurred_at: at,
    date_kind: "best_before",
    expires_on: null,
  }));
  const stock: ApiStock = {
    ...optimistic.applyAll({ lots: [], shopping: [], trips: [] }, list.slice(0, 300), context),
    shopping: foods.slice(0, 60).map((f) => ({
      id: f.id,
      food_id: f.id,
      text: null,
      quantity: 1,
      variant: null,
      auto: false,
      added_by: null,
      added_at: at,
      checked_at: null,
      checked_by: null,
    })),
  };
  if (stock.lots.length !== 300) throw Error("unexpected stock size");
  for (const n of [1, 20, 200, 500]) {
    const batch = list.slice(0, n);
    await bench(
      `prepare ${n}`,
      () => optimistic.prepareBatch(stock, batch, context),
      n > 100 ? 30 : 100,
    );
  }
  for (const n of [20, 200, 500]) {
    const batch = list.slice(0, n);
    await bench(`apply ${n}`, () => optimistic.applyAll(stock, batch, context), n > 100 ? 30 : 100);
    await bench(`JSON encode ${n}`, () => JSON.stringify(batch));
  }
  const ctx = {
    locations: [fridge],
    today: "2026-12-01",
    newId: () => crypto.randomUUID(),
    now: () => at,
  };
  const items = foods.slice(0, 20).map((food, i) => ({
    text: `ITEM ${i}`,
    name: `ITEM ${i}`,
    units: 1,
    offered: { kind: "known" as const, foodId: food.id, variant: "Fresh", units: 1 },
    match: { kind: "known" as const, food, variant: "Fresh" },
    unitPriceCents: 119,
  }));
  const review = receiptReview(
    { items, store: "rewe", incomplete: null, captureId: null, waitingId: null },
    ctx,
  );
  const added = commitReceipt(review, ctx);
  if (added.entries.length !== 20) throw Error("wrong receipt size");
  const entry = added.entries[0];
  if (!entry) throw Error("missing receipt entry");
  const first = unpack(initialUnpack, { type: "added", entries: [entry] }, ctx).state;
  await bench(
    "restore receipt",
    () => unpack(initialUnpack, { type: "re_add", entry }, ctx),
    100,
    20,
  );
  const staged = unpack(
    initialUnpack,
    {
      type: "stage_basket",
      items: items.map(({ match: { food } }) => ({
        food,
        shoppingItem: {
          id: food.id,
          name: food.names.en,
          foodId: food.id,
          units: 2,
          variant: null,
          text: null,
          source: "manual",
          checked: false,
          claimedBy: null,
          addedBy: null,
        },
      })),
    },
    ctx,
  ).state;
  await bench(
    "unpack",
    () => unpack(initialUnpack, { type: "add_now", food: entry.food, units: 2 }, ctx),
    100,
    20,
  );
  await bench(
    "large pack",
    () =>
      unpack(
        initialUnpack,
        { type: "add_now", food: { ...entry.food, packSize: 10 }, units: 100 },
        ctx,
      ),
    100,
    20,
  );
  await bench(
    "edit receipt",
    () =>
      unpack(
        unpack(first, { type: "edit_entry", entryId: entry.id }, ctx).state,
        { type: "commit" },
        ctx,
      ),
    100,
    20,
  );
  await bench("basket 20", () => unpack(staged, { type: "commit_staged" }, ctx), 100, 10);
  await bench(
    "receipt 20",
    () =>
      commitReceipt(
        receiptReview(
          { items, store: "rewe", incomplete: null, captureId: null, waitingId: null },
          ctx,
        ),
        ctx,
      ),
    100,
    10,
  );
  for (const size of [360, 1600]) {
    const pixels = sampleImage(size);
    await bench(
      `scanner ${size}`,
      () => {
        if (!findReceipt(pixels)) throw Error("no quad");
      },
      size > 500 ? 15 : 80,
    );
  }
  const i18n = createI18n("de");
  for (const [name, component] of [
    [
      "welcome",
      <Learned
        key="learned"
        taught={foods.slice(0, 2).map((food, index) => ({
          key: index === 0 ? "orangeJuice" : "cake",
          before: index === 0 ? { kind: "unknown" } : { kind: "suggested", food, variant: null },
          printed: food.names.de,
          food,
        }))}
        onDone={() => {}}
        progress={{ step: 2, of: 5 }}
      />,
    ],
    [
      "form",
      <NameForm
        key="form"
        initial="Kitchen"
        label="Rename"
        submitLabel="Save"
        onSubmit={async () => {}}
        maxLength={40}
      />,
    ],
  ] as const) {
    await bench(
      name,
      () => renderToStaticMarkup(<I18nextProvider i18n={i18n}>{component}</I18nextProvider>),
      100,
      5,
    );
  }
  for (const [n, h, delay] of [
    [20, 1, 0],
    [500, 1, 0],
    [20, 2, 10],
  ] as const) {
    const data: SyncData = {
      me: async () => null,
      foods: async () => ({ foods: [], categories: [], frequent: [] }),
      recipes: async () => [],
      barcodes: async () => [],
      receiptLinks: async () => [],
      send: async (_home: string, commands: Command[]) => {
        if (delay) await new Promise((r) => setTimeout(r, delay));
        return commands.map(({ id }) => ({ id, status: "applied" as const, reason: null }));
      },
      stock: async () => stock,
    };
    const clients = new QueryClient();
    const sync = createSync(data, clients, "benchmark");
    await bench(
      `flush ${n} x ${h}`,
      async () => {
        for (let j = 0; j < h; j++)
          sync.enqueue(
            `h${j}`,
            list.slice(0, n).map((command) => ({
              command: { ...command, id: j + command.id },
            })),
          );
        await sync.settled();
        if (sync.entries().length) throw Error("not flushed");
      },
      delay ? 20 : 100,
    );
  }
  report(results);
});
