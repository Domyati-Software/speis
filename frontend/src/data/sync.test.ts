import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import type { ApiStock, Command, SpeisData } from "./speis";
import { createSync, keys, restoreCachedMe } from "./sync";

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

describe("restoring a saved profile", () => {
  it("keeps the previous time offline and defaults to the main household", () => {
    const client = new QueryClient();
    const households = [
      { isMain: true, notifyTrips: false },
      { isMain: false, notifyTrips: true },
    ];
    client.setQueryData(keys.me, { digestTime: "19:45", households });
    restoreCachedMe(client);
    expect(client.getQueryData(keys.me)).toEqual({
      digestTimes: ["19:45"],
      households: [
        { ...households[0], notifyExpiry: true },
        { ...households[1], notifyExpiry: false },
      ],
    });
    expect(client.getQueryState(keys.me)?.isInvalidated).toBe(true);
  });

  it("preserves explicit choices until the server can refresh them", () => {
    const client = new QueryClient();
    const profile = {
      digestTimes: ["08:30", "20:00"],
      households: [{ isMain: false, notifyExpiry: true }],
    };
    client.setQueryData(keys.me, profile);
    restoreCachedMe(client);
    expect(client.getQueryData(keys.me)).toEqual(profile);
    expect(client.getQueryState(keys.me)?.isInvalidated).toBe(true);
  });
});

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("sync across requests", () => {
  it("flushes other households even if one cannot sync", async () => {
    const { sync, state, queryClient } = setUp();
    state.stockFails = true;
    sync.enqueue("first", [{ command: add }]);
    sync.enqueue("second", [{ command: { ...add, id: "other" } }]);
    await sync.settled();
    expect(queryClient.getQueryData(keys.stock("second"))).toEqual(server);
    expect(sync.entries()).toEqual([{ householdId: "first", command: add, sent: true }]);
  });

  it("does not restore stale stock when a read started before an add", async () => {
    const first = deferred<ApiStock>();
    const started = deferred<void>();
    const stock = vi
      .fn(async () => server)
      .mockImplementationOnce(() => {
        started.resolve();
        return first.promise;
      });
    const data = { stock, send: async () => [] } as unknown as SpeisData;
    const client = new QueryClient();
    const sync = createSync(data, client);
    const read = sync.stock(HOUSEHOLD);
    await started.promise;
    sync.enqueue(HOUSEHOLD, [{ command: add }]);
    await sync.settled();
    first.resolve({ ...server, trips: [{ user_id: "old", started_at: add.occurred_at }] });
    expect(await read).toEqual(server);
    expect(client.getQueryData(keys.stock(HOUSEHOLD))).toEqual(server);
  });

  it("leaves the cache clear after sign-out during a refresh", async () => {
    const pending = deferred<ApiStock>();
    const started = deferred<void>();
    const data = {
      stock: () => {
        started.resolve();
        return pending.promise;
      },
      send: async () => [],
    } as unknown as SpeisData;
    const client = new QueryClient();
    const sync = createSync(data, client);
    sync.enqueue(HOUSEHOLD, [{ command: add }]);
    await started.promise;
    await sync.clear();
    client.clear();
    pending.resolve(server);
    await sync.settled();
    expect(client.getQueryData(keys.stock(HOUSEHOLD))).toBeUndefined();
    expect(sync.entries()).toEqual([]);
  });

  it("starts a fresh queue after sign-out even if the previous session is stuck", async () => {
    const pending = deferred<ApiStock>();
    const started = deferred<void>();
    const stock = vi
      .fn(async () => server)
      .mockImplementationOnce(() => {
        started.resolve();
        return pending.promise;
      });
    const data = { stock, send: async () => [] } as unknown as SpeisData;
    const client = new QueryClient();
    const sync = createSync(data, client);
    sync.enqueue(HOUSEHOLD, [{ command: add }]);
    await started.promise;
    await sync.clear();
    sync.enqueue(HOUSEHOLD, [{ command: add }]);
    await sync.settled();
    expect(stock).toHaveBeenCalledTimes(2);
    expect(sync.entries()).toEqual([]);
    pending.resolve(server);
  });

  it("invalidates cached waste totals after a discard", async () => {
    const { sync, queryClient } = setUp();
    const key = keys.waste(HOUSEHOLD, "2026-12");
    queryClient.setQueryData(key, {});
    sync.enqueue(HOUSEHOLD, [
      {
        command: {
          type: "discard",
          id: "d",
          occurred_at: add.occurred_at,
          lot: { food_id: "milk", location_id: "fridge", expires_on: null },
        },
      },
    ]);
    await sync.settled();
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  });
});
