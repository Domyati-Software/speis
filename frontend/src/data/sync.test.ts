import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import type { ApiStock, Command, SpeisData } from "./speis";
import { createSync, keys } from "./sync";

vi.mock("idb-keyval", () => ({
  get: async () => undefined,
  set: async () => undefined,
  del: async () => undefined,
}));

const HOUSEHOLD = "h";
const server: ApiStock = { lots: [], shopping: [], trips: [] };
const catalog = { categories: [], foods: [], frequent: [] };
const add = {
  type: "shopping_add",
  id: "add-1",
  occurred_at: "2026-12-05T10:00:00+01:00",
  text: "Kerzen",
} as Command;

/** A server that takes every batch; `stockFails` makes the next stock fetch fail. */
function setUp(invalidId?: string) {
  const batches: Command[][] = [];
  const state = { stockFails: false };
  const data = {
    send: async (_: string, commands: Command[]) => {
      batches.push(commands);
      if (commands.some((c) => c.id === invalidId)) throw new ApiError(400, "validation");
      return commands.map((c) => ({ id: c.id, status: "applied" }));
    },
    foods: async () => catalog,
    stock: async () => {
      if (state.stockFails) {
        state.stockFails = false;
        throw new TypeError("Failed to fetch");
      }
      return server;
    },
  } as unknown as SpeisData;
  const queryClient = new QueryClient();
  return { sync: createSync(data, queryClient), batches, state, queryClient };
}

/** The server took `add`, then the stock fetch after it failed. */
async function sentButUnseen() {
  const setup = setUp();
  setup.state.stockFails = true;
  setup.sync.enqueue(HOUSEHOLD, [{ command: add }]);
  await setup.sync.settled();
  return setup;
}

describe("sync", () => {
  it("cancels a queued stock check as one unit while an earlier batch is in flight", async () => {
    const { sync, batches } = setUp();
    sync.enqueue(HOUSEHOLD, [{ command: add }]);
    const check: Command = {
      type: "check_stock",
      id: "count",
      occurred_at: add.occurred_at,
      food_id: "milk",
      edits: [
        {
          lot: { food_id: "milk", location_id: "fridge", expires_on: null },
          eaten: 1,
          discarded: 1,
        },
      ],
      minimum: { previous: 0, quantity: 2 },
      purchase: { action: "buy", packs: 1 },
    };
    sync.enqueue(HOUSEHOLD, [{ command: check }]);
    sync.undo(HOUSEHOLD, check.id);
    await sync.settled();
    expect(batches).toEqual([[add]]);
    expect(sync.entries()).toEqual([]);
  });

  it("isolates malformed commands without losing valid changes on either side", async () => {
    const { sync, batches } = setUp("bad");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const valid = { ...add, id: "last" };
    try {
      sync.enqueue(HOUSEHOLD, [
        { command: add },
        { command: { ...add, id: "bad" } },
        { command: valid },
      ]);
      await sync.settled();
      expect(batches.filter((batch) => batch.every((c) => c.id !== "bad")).flat()).toEqual([
        add,
        valid,
      ]);
      expect(sync.entries()).toEqual([]);
      expect(log).toHaveBeenCalledOnce();
    } finally {
      log.mockRestore();
    }
  });

  it("keeps a batch whose stock fetch failed, so it still shows, and does not send it again", async () => {
    const { sync, batches, queryClient } = await sentButUnseen();
    expect(sync.entries()).toEqual([{ householdId: HOUSEHOLD, command: add, sent: true }]);

    await sync.flush();
    expect(batches).toEqual([[add]]);
    expect(sync.entries()).toEqual([]);
    expect(queryClient.getQueryData(keys.stock(HOUSEHOLD))).toBe(server);
  });

  it("asks the server to undo a batch it took, even when no stock showed it yet", async () => {
    const { sync, batches } = await sentButUnseen();
    sync.undo(HOUSEHOLD, add.id);
    await sync.settled();
    expect(batches[1]).toEqual([expect.objectContaining({ type: "undo", event_id: add.id })]);
  });

  it("has the server's foods when a command that changed a food leaves the outbox", async () => {
    const { sync, queryClient } = setUp();
    let foodsWhenDropped: unknown;
    sync.subscribe(() => {
      if (sync.entries().length === 0)
        foodsWhenDropped = queryClient.getQueryData(keys.foods(HOUSEHOLD));
    });
    sync.enqueue(HOUSEHOLD, [
      {
        command: {
          type: "set_min_quantity",
          id: "min-1",
          occurred_at: "2026-12-05T10:00:00+01:00",
          food_id: "milk",
          min_quantity: 4,
        },
      },
    ]);
    await sync.settled();
    expect(foodsWhenDropped).toBe(catalog);
  });

  it("refreshes foods before a create_category command leaves the outbox", async () => {
    const { sync, queryClient } = setUp();
    let foodsWhenDropped: unknown;
    sync.subscribe(() => {
      if (sync.entries().length === 0)
        foodsWhenDropped = queryClient.getQueryData(keys.foods(HOUSEHOLD));
    });
    sync.enqueue(HOUSEHOLD, [
      {
        command: {
          type: "create_category",
          id: "cat-1",
          occurred_at: "2026-12-05T10:00:00+01:00",
          name: "Reiseproviant",
        },
      },
    ]);
    await sync.settled();
    expect(foodsWhenDropped).toBe(catalog);
  });

  it("drops sent commands when a stock query fetches the stock", async () => {
    const { sync, queryClient } = await sentButUnseen();
    await sync.stock(HOUSEHOLD);
    expect(sync.entries()).toEqual([]);
    expect(queryClient.getQueryData(keys.stock(HOUSEHOLD))).toBe(server);
  });
});
