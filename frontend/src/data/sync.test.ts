import { QueryClient } from "@tanstack/react-query";
import { get, update } from "idb-keyval";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { toMe } from "./map";
import type { ApiMe, ApiRecipe, ApiStock, Command, ReceiptLink } from "./speis";
import {
  type CommandEnd,
  createSync,
  keys,
  type OutboxEntry,
  receiveProfile,
  restoreCachedMe,
  type SyncData,
} from "./sync";

let saved: OutboxEntry[];
vi.mock("idb-keyval", () => ({
  get: vi.fn(async () => structuredClone(saved)),
  update: vi.fn(async (_key, apply) => {
    saved = structuredClone(apply(structuredClone(saved)));
  }),
  del: async () => {
    saved = [];
  },
}));

beforeEach(() => {
  saved = [];
  vi.clearAllMocks();
});

const HOUSEHOLD = "h";
const server: ApiStock = { lots: [], shopping: [], trips: [] };
const catalog = { categories: [], foods: [], frequent: [] };
function user(id = "anna", homes = [HOUSEHOLD]): ApiMe {
  return {
    id,
    display_name: id,
    avatar_url: null,
    locale: "de",
    email: "a@example.test",
    main_household_id: HOUSEHOLD,
    onboarded: true,
    digest_times: ["08:00"],
    push_devices: 0,
    closed_prompts: [],
    reminders_paused_until: null,
    households: homes.map((id) => ({
      id,
      name: id,
      icon: "cottage",
      member_count: 1,
      owner_count: 1,
      role: "owner",
      notify_trips: true,
      notify_expiry: true,
      expiry_warning_days: [2, 0, -1],
      notify_check: true,
      check_every_days: 7,
      combine_check_with_expiry: true,
      notify_freezer: true,
      freezer_after_months: 3,
      freezer_every_days: 30,
      notify_receipts: true,
      receipt_push_silent: true,
      can_personalize: false,
      check_remind_at: null,
      show_after_shop: true,
      check_reminder_delay_minutes: 60,
    })),
  };
}

const api: SyncData = {
  me: async () => user(),
  foods: async () => catalog,
  recipes: async () => [],
  barcodes: async () => [],
  receiptLinks: async () => [],
  stock: async () => server,
  send: async () => [],
};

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
  const data: SyncData = {
    ...api,
    send: async (_: string, commands: Command[]) => {
      batches.push(commands);
      if (commands.some((c) => c.id === invalidId)) throw new ApiError(400, "validation");
      return commands.map((c) => ({ id: c.id, status: "applied" as const, reason: null }));
    },
    foods: async () => catalog,
    stock: async () => {
      if (state.stockFails) {
        state.stockFails = false;
        throw new TypeError("Failed to fetch");
      }
      return server;
    },
  };
  const queryClient = new QueryClient();
  return { sync: createSync(data, queryClient, "anna"), batches, state, queryClient };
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
  it("keeps the previous time offline and defaults expiry and check to the main household", () => {
    const client = new QueryClient();
    const households = [
      { isMain: true, notifyTrips: false },
      { isMain: false, notifyTrips: true },
    ];
    client.setQueryData(keys.me, { digestTime: "19:45", households });
    restoreCachedMe(client);
    expect(client.getQueryData(keys.me)).toEqual({
      pushDevices: 0,
      closedPrompts: ["reminder_card"],
      remindersPausedUntil: null,
      digestTimes: ["19:45"],
      households: [
        {
          ...households[0],
          notifyExpiry: true,
          expiryWarningDays: [2, 0, -1],
          notifyCheck: true,
          checkEveryDays: 7,
          combineCheckWithExpiry: true,
          notifyFreezer: true,
          freezerAfterMonths: 3,
          freezerEveryDays: 30,
        },
        {
          ...households[1],
          notifyExpiry: false,
          expiryWarningDays: [2, 0, -1],
          notifyCheck: false,
          checkEveryDays: 7,
          combineCheckWithExpiry: true,
          notifyFreezer: true,
          freezerAfterMonths: 3,
          freezerEveryDays: 30,
        },
      ],
    });
    expect(client.getQueryState(keys.me)?.isInvalidated).toBe(true);
  });

  it("backfills missing notifyCheck from notifyExpiry on multi-time profiles", () => {
    const client = new QueryClient();
    const households = [
      { isMain: true, notifyExpiry: false, notifyTrips: true },
      { isMain: false, notifyExpiry: true, notifyTrips: false },
    ];
    client.setQueryData(keys.me, { digestTimes: ["08:30", "20:00"], households });
    restoreCachedMe(client);
    expect(client.getQueryData(keys.me)).toEqual({
      remindersPausedUntil: null,
      pushDevices: 0,
      closedPrompts: ["reminder_card"],
      digestTimes: ["08:30", "20:00"],
      households: [
        {
          ...households[0],
          expiryWarningDays: [2, 0, -1],
          notifyCheck: false,
          checkEveryDays: 7,
          combineCheckWithExpiry: true,
          notifyFreezer: true,
          freezerAfterMonths: 3,
          freezerEveryDays: 30,
        },
        {
          ...households[1],
          expiryWarningDays: [2, 0, -1],
          notifyCheck: true,
          checkEveryDays: 7,
          combineCheckWithExpiry: true,
          notifyFreezer: true,
          freezerAfterMonths: 3,
          freezerEveryDays: 30,
        },
      ],
    });
    expect(client.getQueryState(keys.me)?.isInvalidated).toBe(true);
  });

  it("preserves explicit choices including notifyCheck false until the server can refresh them", () => {
    const client = new QueryClient();
    const profile = {
      digestTimes: ["08:30", "20:00"],
      households: [
        {
          isMain: false,
          notifyExpiry: true,
          expiryWarningDays: [7, 2, 0],
          notifyCheck: false,
          checkEveryDays: 14,
          combineCheckWithExpiry: false,
          notifyFreezer: false,
          freezerAfterMonths: 6,
          freezerEveryDays: 14,
          notifyTrips: true,
        },
      ],
      pushDevices: 1,
      closedPrompts: [],
      remindersPausedUntil: null,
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
  it("keeps a new recipe available while waiting for the server copy", async () => {
    const client = new QueryClient();
    const recipes = deferred<ApiRecipe[]>();
    const started = deferred<void>();
    const sync = createSync(
      {
        ...api,
        recipes: () => {
          started.resolve();
          return recipes.promise;
        },
      },
      client,
      "anna",
    );
    const fields = { name: "Linsensuppe", servings: 2, steps: "", ingredients: [] };
    const command: Command = {
      ...fields,
      type: "save_recipe",
      id: "save-1",
      recipe_id: "r",
      occurred_at: add.occurred_at,
    };
    const savedRecipe = { ...fields, id: "r", updated_at: command.occurred_at };
    const key = keys.recipes(HOUSEHOLD);
    client.setQueryData(key, []);
    let atRemoval: unknown;
    sync.subscribe(() => {
      if (!sync.entries().length) atRemoval = client.getQueryData(key);
    });
    sync.enqueue(HOUSEHOLD, [{ command }]);
    await started.promise;
    expect(sync.entries().map((entry) => entry.command.id)).toEqual(["save-1"]);
    recipes.resolve([savedRecipe]);
    await sync.settled();
    expect(atRemoval).toEqual([savedRecipe]);
  });

  describe("a receipt line that was just linked", () => {
    const link: Command = {
      type: "link_receipt_text",
      id: "link-1",
      occurred_at: add.occurred_at,
      text: "BIO LEICHTMILCH",
      food_id: "milk",
    };
    const linked = { text: "BIO LEICHTMILCH", food_id: "milk" } as ReceiptLink;
    const key = keys.receiptLinks(HOUSEHOLD);

    /** A server whose list of lines answers when the test says so, and counts how often it is read. */
    function linking(client: QueryClient) {
      const lines = deferred<ReceiptLink[]>();
      const state = { reads: 0 };
      const data: SyncData = {
        ...api,
        receiptLinks: () => {
          state.reads += 1;
          return lines.promise;
        },
      };
      return { sync: createSync(data, client, "anna"), lines, state };
    }

    it("stays in the outbox until the loaded list of lines has it", async () => {
      const client = new QueryClient();
      const { sync, lines, state } = linking(client);
      client.setQueryData(key, []);
      let atRemoval: unknown;
      sync.subscribe(() => {
        if (!sync.entries().length) atRemoval = client.getQueryData(key);
      });
      sync.enqueue(HOUSEHOLD, [{ command: link }]);
      await vi.waitFor(() => expect(state.reads).toBe(1));
      expect(sync.entries().map((entry) => entry.command.id)).toEqual(["link-1"]);
      lines.resolve([linked]);
      await sync.settled();
      expect(atRemoval).toEqual([linked]);
    });

    it("is not overwritten by a read of the list that began before the server had it", async () => {
      const client = new QueryClient();
      const { sync, lines } = linking(client);
      const early = deferred<ReceiptLink[]>();
      const earlyRead = client.fetchQuery({ queryKey: key, queryFn: () => early.promise });
      sync.enqueue(HOUSEHOLD, [{ command: link }]);
      lines.resolve([linked]);
      await sync.settled();
      early.resolve([]);
      await earlyRead.catch(() => undefined);
      expect(client.getQueryData(key)).toEqual([linked]);
    });

    it("reads no list that nothing has loaded", async () => {
      const { sync, state } = linking(new QueryClient());
      sync.enqueue(HOUSEHOLD, [{ command: link }]);
      await sync.settled();
      expect(state.reads).toBe(0);
      expect(sync.entries()).toEqual([]);
    });
  });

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
    const data = { ...api, stock };
    const client = new QueryClient();
    const sync = createSync(data, client, "anna");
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
    const data: SyncData = {
      ...api,
      stock: () => {
        started.resolve();
        return pending.promise;
      },
      send: async () => [],
    };
    const client = new QueryClient();
    const sync = createSync(data, client, "anna");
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
    const data = { ...api, stock };
    const client = new QueryClient();
    const sync = createSync(data, client, "anna");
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

it("finds the reports of the running month that phones saved before a month could be asked for", () => {
  expect(keys.impact(HOUSEHOLD, "3m")).toEqual(["impact", HOUSEHOLD, "3m"]);
  expect(keys.impact(HOUSEHOLD, "month", "2026-11-01")).toEqual([
    "impact",
    HOUSEHOLD,
    "month",
    "2026-11-01",
  ]);
});

it("continues syncing other households when a former household disappears after accepting a batch", async () => {
  const send = vi.fn(api.send);
  const data: SyncData = {
    ...api,
    send,
    stock: async (id: string) => {
      if (id === "former") throw new ApiError(404, null);
      return server;
    },
    me: async () => user(),
  };
  const client = new QueryClient();
  client.setQueryData(keys.stock("former"), server);
  const sync = createSync(data, client, "anna");
  sync.enqueue("former", [{ command: add }]);
  sync.enqueue(HOUSEHOLD, [{ command: { ...add, id: "second" } }]);
  await sync.settled();
  expect(sync.entries()).toEqual([]);
  expect(client.getQueryData(keys.stock("former"))).toBeUndefined();
  expect(client.getQueryData(keys.stock(HOUSEHOLD))).toBe(server);
  expect(send).toHaveBeenCalledTimes(2);
});

it("does not restore household data from a late response after sign-out", async () => {
  let finish: (value: ApiStock) => void = () => {};
  const delayed = new Promise<ApiStock>((resolve) => {
    finish = resolve;
  });
  const client = new QueryClient();
  const sync = createSync({ ...api, stock: () => delayed }, client, "anna");
  const pending = sync.stock(HOUSEHOLD);
  await Promise.resolve();
  await sync.clear();
  client.clear();
  finish(server);
  await expect(pending).rejects.toThrow("Session ended");
  expect(client.getQueryData(keys.stock(HOUSEHOLD))).toBeUndefined();
});

it("restores only the account's own outbox and verifies the user after an offline launch", async () => {
  const send = vi.fn(api.send);
  const me = vi.fn(api.me).mockResolvedValueOnce(user("ben"));
  const data = { ...api, send, me };
  saved = [{ command: add, householdId: HOUSEHOLD }];
  const sync = createSync(data, new QueryClient(), "anna", false);
  await sync.load();
  expect(get).toHaveBeenLastCalledWith("speis.outbox.anna");
  await sync.flush();
  expect(send).not.toHaveBeenCalled();
  expect(sync.entries()).toHaveLength(1);
  await sync.flush();
  expect(send).toHaveBeenCalledTimes(1);
  expect(sync.entries()).toHaveLength(0);
});

it("keeps edits made concurrently in another tab and acknowledges only the sent batch", async () => {
  const first = deferred<ApiStock>();
  const other = deferred<ApiStock>();
  const tab = (read: Promise<ApiStock>) =>
    createSync({ ...api, stock: () => read }, new QueryClient(), "anna");
  const a = tab(first.promise);
  const b = tab(other.promise);
  a.enqueue(HOUSEHOLD, [{ command: add }]);
  b.enqueue(HOUSEHOLD, [{ command: { ...add, id: "second" } }]);
  expect(saved.map((e) => e.command.id)).toEqual([add.id, "second"]);
  first.resolve(server);
  await a.settled();
  expect(saved.map((e) => e.command.id)).toEqual(["second"]);
  expect(await a.hasUnsent()).toBe(true);
  other.resolve(server);
  await b.settled();
  expect(saved).toEqual([]);
});

const offline: SyncData = {
  ...api,
  send: async () => {
    throw new TypeError("offline");
  },
};
const tab = (data = offline, confirmed = true) =>
  createSync(data, new QueryClient(), "anna", confirmed);

it("warns about a failed storage write and retains the pending command in memory", async () => {
  vi.mocked(update).mockRejectedValueOnce(new Error("quota"));
  const sync = tab();
  sync.enqueue(HOUSEHOLD, [{ command: add }]);
  await sync.settled();
  expect(sync.storageFailed()).toBe(true);
  expect(await sync.hasUnsent()).toBe(true);
});

it("replays an unsuccessful append before the next edit, once, in order", async () => {
  const sync = tab();
  vi.mocked(update).mockRejectedValueOnce(new Error("quota"));
  sync.enqueue(HOUSEHOLD, [{ command: add }]);
  await sync.settled();
  const second = { ...add, id: "second" };
  sync.enqueue(HOUSEHOLD, [{ command: second }]);
  await sync.settled();
  expect(sync.storageFailed()).toBe(false);
  const send = vi.fn(api.send);
  const reload = tab({ ...api, send });
  await reload.load();
  expect(reload.entries().map((e) => e.command)).toEqual([add, second]);
  await reload.flush();
  expect(send).toHaveBeenCalledExactlyOnceWith(HOUSEHOLD, [add, second]);
  expect(saved).toEqual([]);
});

it("keeps a failed cancellation visible and retries it before sending", async () => {
  const send = vi.fn(offline.send);
  const sync = tab({ ...api, send });
  sync.enqueue(HOUSEHOLD, [{ command: add }]);
  await sync.settled();
  vi.mocked(update).mockRejectedValueOnce(new Error("quota"));
  sync.undo(HOUSEHOLD, add.id);
  await sync.settled();
  expect(sync.storageFailed()).toBe(true);
  expect(await sync.hasUnsent()).toBe(true);
  await sync.flush();
  expect(send).toHaveBeenCalledOnce();
  expect(sync.storageFailed()).toBe(false);
  expect(sync.entries()).toEqual([]);
  const reload = tab();
  await reload.load();
  expect(reload.entries()).toEqual([]);
});

it("does not deliver an edit already cancelled in another tab", async () => {
  const a = tab();
  a.enqueue(HOUSEHOLD, [{ command: add }]);
  await a.settled();
  const send = vi.fn(api.send);
  const b = tab({ ...api, send });
  await b.load();
  a.undo(HOUSEHOLD, add.id);
  await a.settled();
  expect(saved).toEqual([]);
  await b.flush();
  expect(send).not.toHaveBeenCalled();
  expect(b.entries()).toEqual([]);
});

it("queues a server undo if another tab already claimed delivery", async () => {
  const started = deferred<void>();
  const finish = deferred<void>();
  const a = tab({
    ...api,
    send: async () => {
      started.resolve();
      await finish.promise;
      return [];
    },
  });
  a.enqueue(HOUSEHOLD, [{ command: add }]);
  await started.promise;
  const send = vi.fn(api.send);
  const b = tab({ ...api, send });
  await b.load();
  b.undo(HOUSEHOLD, add.id);
  await b.settled();
  expect(send).not.toHaveBeenCalled();
  finish.resolve();
  await a.settled();
  await b.flush();
  expect(send).toHaveBeenCalledExactlyOnceWith(HOUSEHOLD, [
    expect.objectContaining({ type: "undo", event_id: add.id }),
  ]);
  expect(saved).toEqual([]);
});

it("says whether a command has its effect: waiting or taken, and not undone", async () => {
  const command = (id: string) => ({ ...add, id });
  const refused = new Set(["refused", "undo-of-kept"]);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const sync = tab({
    ...api,
    send: async (_, commands) =>
      commands.map((c) => ({
        id: c.id,
        status: refused.has(c.id) ? ("rejected" as const) : ("applied" as const),
        reason: refused.has(c.id) ? ("stock_changed" as const) : null,
      })),
  });
  const send = (...commands: Command[]) =>
    sync.enqueue(
      HOUSEHOLD,
      commands.map((c) => ({ command: c })),
    );
  const undo = (id: string, event_id: string) =>
    ({ type: "undo", id, occurred_at: add.occurred_at, event_id }) as Command;

  expect(sync.stands("kept")).toBe(false);
  send(command("kept"), command("refused"), command("undone"));
  expect(["kept", "refused", "undone"].map(sync.stands)).toEqual([true, true, true]);
  await sync.settled();
  expect(["kept", "refused", "undone"].map(sync.stands)).toEqual([true, false, true]);

  send(undo("undo-of-kept", "kept"), undo("undo", "undone"));
  expect(["kept", "undone"].map(sync.stands)).toEqual([false, false]);
  await sync.settled();
  expect(["kept", "undone"].map(sync.stands)).toEqual([true, false]);
});

it("counts a command the server cannot read as without effect", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { sync } = setUp(add.id);
  sync.enqueue(HOUSEHOLD, [{ command: add }, { command: { ...add, id: "valid" } }]);
  await sync.settled();
  expect([add.id, "valid"].map(sync.stands)).toEqual([false, true]);
});

it("counts a command another tab delivered as taken", async () => {
  const send = vi.fn(offline.send);
  const a = tab({ ...api, send });
  a.enqueue(HOUSEHOLD, [{ command: add }]);
  await a.settled();
  const delivered = vi.fn<SyncData["send"]>(async (_, commands) =>
    commands.map(({ id }) => ({ id, status: "applied", reason: null })),
  );
  const b = tab({ ...api, send: delivered });
  const heard = vi.fn();
  b.onResult(heard);
  await b.load();
  await b.flush();
  expect(delivered).toHaveBeenCalledExactlyOnceWith(HOUSEHOLD, [add]);
  expect(heard).toHaveBeenCalledExactlyOnceWith({ id: add.id, status: "applied", reason: null });
  await a.flush();
  expect(send).toHaveBeenCalledOnce();
  expect(a.entries()).toEqual([]);
  expect(a.stands(add.id)).toBe(true);
});

it("reclaims a delivery abandoned by a closed tab", async () => {
  const time = vi.spyOn(Date, "now");
  try {
    const now = Date.now();
    const started = deferred<void>();
    const pending = deferred<void>();
    const first = tab({
      ...api,
      send: async () => {
        started.resolve();
        await pending.promise;
        return [];
      },
    });
    first.enqueue(HOUSEHOLD, [{ command: add }]);
    await started.promise;
    await first.clear("retain");
    const send = vi.fn(api.send);
    const second = tab({ ...api, send });
    await second.load();
    await second.flush();
    expect(send).not.toHaveBeenCalled();
    time.mockReturnValue(now + 60000);
    await second.flush();
    expect(send).toHaveBeenCalledExactlyOnceWith(HOUSEHOLD, [add]);
    pending.resolve();
  } finally {
    time.mockRestore();
  }
});

it("shares an account check and retries failed confirmation on reconnect", async () => {
  const homes = ["one", "two", "three"];
  const me = vi
    .fn(api.me)
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockResolvedValue(user("anna", homes));
  const send = vi.fn(api.send);
  const sync = tab({ ...api, me, send }, false);
  for (const id of homes) sync.enqueue(id, [{ command: { ...add, id } }]);
  await sync.settled();
  expect(me).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  await sync.flush();
  expect(me).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledTimes(3);
});

it("reads the account again when a setting was saved during the read", async () => {
  const client = new QueryClient();
  let answerOld!: (me: ApiMe) => void;
  const old = new Promise<ApiMe>((resolve) => {
    answerOld = resolve;
  });
  const saved = { ...user(), digest_times: ["12:45"] };
  const me = vi.fn<SyncData["me"]>().mockReturnValueOnce(old).mockResolvedValue(saved);
  const sync = createSync({ ...api, me }, client, "anna");
  client.setQueryData(keys.me, toMe(user()));

  const read = sync.me();
  receiveProfile(client, toMe(saved), () => toMe(saved));
  answerOld(user());

  expect(await read).toBe(saved);
  expect(client.getQueryData(keys.me)).toMatchObject({ digestTimes: ["12:45"] });
  expect(me).toHaveBeenCalledTimes(2);
});

it("only evicts household queries when membership changes", () => {
  const { sync, queryClient } = setUp();
  queryClient.setQueryData(["unrelated", "former"], 42);
  queryClient.setQueryData(keys.stock("former"), server);
  sync.applyAccount(user());
  expect(queryClient.getQueryData(["unrelated", "former"])).toBe(42);
  expect(queryClient.getQueryData(keys.stock("former"))).toBeUndefined();
});

it.each([
  ["a page of a receipt's photo", ["receiptPhoto", "former", "receipt", "page"]],
  ["the receipt mails that failed", ["mailFailures", "former"]],
])("forgets %s once the person is out of the household", (_, queryKey) => {
  const { sync, queryClient } = setUp();
  queryClient.setQueryData(queryKey, "loaded");
  sync.applyAccount(user());
  expect(queryClient.getQueryData(queryKey)).toBeUndefined();
});

it("recovers immediately after a reload when the previous page released its Web Lock", async () => {
  const request = vi.fn(async (_key: string, work: () => Promise<boolean>) => work());
  vi.stubGlobal("window", { navigator: { locks: { request } } });
  try {
    const abandoned = { householdId: HOUSEHOLD, command: add, claimedUntil: Date.now() + 30000 };
    saved = [abandoned];
    const send = vi.fn(api.send);
    const current = tab({ ...api, send });
    await current.load();
    await current.flush();
    expect(request).toHaveBeenCalledWith("speis.outbox.anna.h", expect.any(Function));
    expect(send).toHaveBeenCalledExactlyOnceWith(HOUSEHOLD, [add]);
    expect(saved).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("warns about a failed acknowledgement even with no visible entries", async () => {
  const sync = tab({
    ...api,
    stock: async () => {
      vi.mocked(update).mockRejectedValueOnce(new Error("quota"));
      return server;
    },
  });
  sync.enqueue(HOUSEHOLD, [{ command: add }]);
  await sync.settled();
  expect(sync.entries()).toEqual([]);
  expect(sync.storageFailed()).toBe(true);
  expect(saved).toHaveLength(1);
  await sync.flush();
  expect(sync.storageFailed()).toBe(false);
  expect(saved).toEqual([]);
});

it("delivers successive new edits from memory while device storage is unavailable", async () => {
  for (let i = 0; i < 4; i++) vi.mocked(update).mockRejectedValueOnce(new Error("quota"));
  const send = vi.fn(api.send);
  const sync = tab({ ...api, send });
  sync.enqueue(HOUSEHOLD, [{ command: add }]);
  await sync.settled();
  sync.enqueue(HOUSEHOLD, [{ command: { ...add, id: "second" } }]);
  await sync.settled();
  expect(send).toHaveBeenCalledTimes(2);
  expect(sync.entries()).toEqual([]);
  await sync.flush();
  expect(saved).toEqual([]);
  expect(sync.storageFailed()).toBe(false);
});

it("continues sending the rest of a batch cancelled while waiting for a Web Lock", async () => {
  const request = async (_key: string, work: () => Promise<boolean>) => {
    await Promise.resolve();
    return work();
  };
  vi.stubGlobal("window", { navigator: { locks: { request } } });
  try {
    const send = vi.fn(api.send);
    const sync = tab({ ...api, send });
    sync.enqueue(HOUSEHOLD, [{ command: add }, { command: { ...add, id: "cancelled" } }]);
    await sync.undo(HOUSEHOLD, "cancelled");
    await sync.settled();
    expect(send).toHaveBeenCalledExactlyOnceWith(HOUSEHOLD, [add]);
    expect(saved).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("resolves sync.undo only after local offline cancellation updates entries and notifies subscribers", async () => {
  const sync = tab({
    ...api,
    send: async () => {
      throw new TypeError("offline");
    },
  });
  sync.enqueue(HOUSEHOLD, [{ command: add }]);
  await sync.settled();
  expect(sync.entries()).toHaveLength(1);

  const gate = deferred<void>();
  const origImpl = vi.mocked(update).getMockImplementation();
  vi.mocked(update).mockImplementationOnce(async (key, updater) => {
    await gate.promise;
    return origImpl ? origImpl(key, updater) : undefined;
  });

  let notifiedEmpty = false;
  let resolved = false;
  sync.subscribe(() => {
    if (sync.entries().length === 0) notifiedEmpty = true;
  });

  const undoPromise = sync.undo(HOUSEHOLD, add.id).then(() => {
    resolved = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  expect(resolved).toBe(false);
  expect(sync.entries()).toHaveLength(1);

  gate.resolve();
  await undoPromise;
  expect(resolved).toBe(true);
  expect(notifiedEmpty).toBe(true);
  expect(sync.entries()).toEqual([]);
  expect(saved).toEqual([]);
});

/** What `sync` told of its commands. */
function endsOf(sync: ReturnType<typeof createSync>) {
  const ends: CommandEnd[] = [];
  sync.onResult((end) => ends.push(end));
  return ends;
}

describe("a refused command", () => {
  it.each([400, 413, 422])("is told when the server answers it alone with %i", async (status) => {
    const send = vi.fn(async (_: string, commands: Command[]) => {
      if (commands.some(({ id }) => id === "bad")) throw new ApiError(status, null);
      return commands.map(({ id }) => ({ id, status: "applied" as const, reason: null }));
    });
    const sync = tab({ ...api, send });
    const ends = endsOf(sync);
    sync.enqueue(HOUSEHOLD, [{ command: add }, { command: { ...add, id: "bad" } }]);
    await sync.settled();
    expect(ends).toEqual([
      { id: add.id, status: "applied", reason: null },
      { id: "bad", status: "rejected", reason: null },
    ]);
    expect(await sync.hasUnsent()).toBe(false);
  });

  it("is told for each command of a request that the server refuses for good", async () => {
    const sync = tab({
      ...api,
      send: async () => {
        throw new ApiError(410, null);
      },
    });
    const ends = endsOf(sync);
    sync.enqueue(HOUSEHOLD, [{ command: add }, { command: { ...add, id: "second" } }]);
    await sync.settled();
    expect(ends).toEqual([
      { id: add.id, status: "rejected", reason: null },
      { id: "second", status: "rejected", reason: null },
    ]);
    expect(sync.entries()).toEqual([]);
  });

  const refusals: Record<string, SyncData["send"]> = {
    "in its answer": async (_, commands) =>
      commands.map(({ id }) => ({ id, status: "rejected", reason: "stock_changed" })),
    "as one it cannot read": async () => {
      throw new ApiError(422, null);
    },
    "for good": async () => {
      throw new ApiError(410, null);
    },
  };

  it.each(Object.entries(refusals))(
    "%s is told once and stops counting, and one whose undo is refused counts again",
    async (_, refuse) => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      let send: SyncData["send"] = async (_, commands) =>
        commands.map(({ id }) => ({ id, status: "applied", reason: null }));
      const sync = tab({ ...api, send: (id, commands) => send(id, commands) });
      sync.enqueue(HOUSEHOLD, [{ command: add }]);
      await sync.settled();
      const ends = endsOf(sync);
      send = refuse;

      sync.enqueue(HOUSEHOLD, [{ command: { ...add, id: "refused" } }]);
      expect(sync.stands("refused")).toBe(true);
      await sync.settled();
      expect(sync.stands("refused")).toBe(false);
      expect(ends).toEqual([expect.objectContaining({ id: "refused", status: "rejected" })]);

      await sync.undo(HOUSEHOLD, add.id);
      expect(sync.stands(add.id)).toBe(false);
      const undo = sync.entries()[0]?.command.id;
      await sync.settled();
      expect(sync.stands(add.id)).toBe(true);
      expect(ends.slice(1)).toEqual([expect.objectContaining({ id: undo, status: "rejected" })]);
    },
  );

  it("is not told when it only could not be sent", async () => {
    const sync = tab({
      ...api,
      send: async () => {
        throw new ApiError(503, null);
      },
    });
    const ends = endsOf(sync);
    sync.enqueue(HOUSEHOLD, [{ command: add }]);
    await sync.settled();
    expect(ends).toEqual([]);
    expect(await sync.hasUnsent()).toBe(true);
  });
});

describe("while the server ends the session", () => {
  it("sends what waits, and takes neither a new command nor an undo", async () => {
    let offline = true;
    const send = vi.fn(async () => {
      if (offline) throw new TypeError("offline");
      return [];
    });
    const sync = tab({ ...api, send });
    const ends = endsOf(sync);
    sync.enqueue(HOUSEHOLD, [{ command: add }]);
    await sync.settled();
    sync.setLeaving(true);
    sync.enqueue(HOUSEHOLD, [{ command: { ...add, id: "a" } }, { command: { ...add, id: "b" } }]);
    // Whoever sent them says first that it is done.
    expect(ends).toEqual([]);
    expect(await sync.undo(HOUSEHOLD, add.id)).toBe(false);
    expect(ends).toEqual([
      { status: "too_late", ids: ["a", "b"] },
      { status: "not_undone", id: add.id },
    ]);
    expect(sync.entries().map(({ command }) => command.id)).toEqual([add.id]);
    expect(["a", "b", add.id].map(sync.stands)).toEqual([false, false, true]);
    offline = false;
    await sync.flush();
    expect(send).toHaveBeenLastCalledWith(HOUSEHOLD, [add]);
    expect(saved).toEqual([]);

    sync.setLeaving(false);
    sync.enqueue(HOUSEHOLD, [{ command: { ...add, id: "c" } }]);
    await sync.settled();
    expect(send).toHaveBeenLastCalledWith(HOUSEHOLD, [{ ...add, id: "c" }]);
  });
});
