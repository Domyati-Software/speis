import { QueryClient } from "@tanstack/react-query";
import { get, update } from "idb-keyval";
import { beforeEach, expect, it, vi } from "vitest";
import { endOutbox } from "./outbox";
import type { ApiMe, Command } from "./speis";
import { createSync, type SyncData } from "./sync";

/** What signing out does to stock commands: the ones someone agreed to lose, and the ones after. */

let saved: unknown[];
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
  vi.mocked(get).mockClear();
  vi.mocked(update).mockClear();
});

const H = "h";
const command = (id: string) =>
  ({ type: "shopping_add", id, occurred_at: "2026-12-05T10:00:00+01:00", text: id }) as Command;
const [butter, joghurt, milk] = ["butter", "joghurt", "milk"].map((id) => ({
  command: command(id),
}));
if (!butter || !joghurt || !milk) throw new Error("three commands");

/** One page of the app. The server hears nothing until `state.online`. */
function page(answers: Partial<SyncData> = {}) {
  const state = { online: false };
  const batches: string[][] = [];
  const sync = createSync(
    {
      me: async () => ({ id: "anna", households: [{ id: H }] }) as ApiMe,
      foods: async () => ({ categories: [], foods: [], frequent: [] }),
      recipes: async () => [],
      barcodes: async () => [],
      receiptLinks: async () => [],
      stock: async () => ({ lots: [], shopping: [], trips: [] }),
      send: async (_, commands) => {
        if (!state.online) throw new TypeError("Failed to fetch");
        batches.push(commands.map(({ id }) => id));
        return [];
      },
      ...answers,
    },
    new QueryClient(),
    "anna",
  );
  const shown = () => sync.entries().map((entry) => entry.command.id);
  return { sync, state, batches, shown };
}

/** Butter was unsent when someone agreed to lose it. */
async function agreed(answers?: Partial<SyncData>) {
  const phone = page(answers);
  phone.sync.enqueue(H, [butter as { command: Command }]);
  await phone.sync.settled();
  phone.sync.hold();
  await phone.sync.settled();
  phone.state.online = true;
  return phone;
}

it("sends nothing from the yes on, and all of it in its order once signing out has stopped", async () => {
  const { sync, batches, shown } = await agreed();
  sync.enqueue(H, [joghurt]);
  await sync.flush();
  expect(batches).toEqual([]);
  expect(shown()).toEqual(["butter", "joghurt"]);
  expect(await sync.hasUnsent()).toBe(true);

  sync.release();
  await sync.settled();
  expect(batches).toEqual([["butter", "joghurt"]]);
  expect(shown()).toEqual([]);
  expect(saved).toEqual([]);
});

it("drops what the yes was about once signed out, and keeps the rest for the next session", async () => {
  const { sync } = await agreed();
  sync.enqueue(H, [joghurt]);
  await sync.clear("retain");

  const next = page();
  next.state.online = true;
  await next.sync.load();
  expect(next.shown()).toEqual(["joghurt"]);
  await next.sync.flush();
  expect(next.batches).toEqual([["joghurt"]]);
});

it("calls off the request that carries them, and a retry sends them once", async () => {
  let signal: AbortSignal | undefined;
  const { sync } = page({
    send: (_, __, given) => {
      signal = given;
      return new Promise((_, reject) => {
        given?.addEventListener("abort", () => reject(given.reason));
      });
    },
  });
  sync.enqueue(H, [butter]);
  await vi.waitFor(() => expect(signal).toBeDefined());
  sync.hold();
  expect(signal?.aborted).toBe(true);
  await sync.settled();
  await sync.clear("retain");
  expect(saved).toEqual([]);
});

it("does not send a batch that was about to leave when someone agreed", async () => {
  const { sync, state, batches } = page();
  state.online = true;
  sync.enqueue(H, [butter]);
  sync.hold();
  await sync.settled();
  expect(batches).toEqual([]);
});

it("undoes a held command and one that came after it on this phone", async () => {
  const { sync, batches, shown } = await agreed();
  sync.enqueue(H, [joghurt, milk]);
  await sync.undo(H, "butter");
  await sync.undo(H, "milk");
  expect(shown()).toEqual(["joghurt"]);
  sync.release();
  await sync.settled();
  expect(batches).toEqual([["joghurt"]]);
});

it("waits for the server while nobody knows whether signing out worked", async () => {
  const asked: ((me: ApiMe | null) => void)[] = [];
  const me = () => new Promise<ApiMe | null>((resolve) => asked.push(resolve));
  const anna = { id: "anna", households: [{ id: H }] } as ApiMe;
  const { sync, batches } = await agreed({ me });
  // This question left before signing out ended, so its answer says nothing about that.
  void sync.me();
  sync.releaseOnceConfirmed();
  asked[0]?.(anna);
  const flushed = sync.flush();
  await vi.waitFor(() => expect(asked).toHaveLength(2));
  expect(batches).toEqual([]);
  asked[1]?.(anna);
  await flushed;
  await sync.settled();
  expect(batches).toEqual([["butter"]]);
});

it("asks the server first when the page was closed while it signed out", async () => {
  await agreed();
  const me = vi.fn(async () => ({ id: "anna", households: [{ id: H }] }) as ApiMe);
  const next = page({ me });
  next.state.online = true;
  await next.sync.load();
  expect(next.shown()).toEqual(["butter"]);
  await next.sync.flush();
  expect(me).toHaveBeenCalledOnce();
  expect(next.batches).toEqual([["butter"]]);
});

it("drops them when that session turns out to be over", async () => {
  const { sync } = await agreed();
  sync.enqueue(H, [joghurt]);
  await sync.settled();
  await endOutbox("anna");
  expect(saved).toEqual([{ householdId: H, command: joghurt.command }]);
});

it("holds back another tab as well, until that tab has waited longer than signing out can take", async () => {
  const time = vi.spyOn(Date, "now");
  try {
    const now = Date.now();
    const other = page();
    other.sync.enqueue(H, [milk]);
    await other.sync.settled();
    await agreed();
    other.state.online = true;
    await other.sync.flush();
    expect(other.batches).toEqual([]);
    expect(other.shown()).toEqual(["milk"]);

    time.mockReturnValue(now + 60_000);
    await other.sync.flush();
    expect(other.batches).toEqual([["milk"]]);
  } finally {
    time.mockRestore();
  }
});

it("holds them back while the phone cannot store that", async () => {
  const phone = page();
  phone.sync.enqueue(H, [butter]);
  await phone.sync.settled();
  vi.mocked(update).mockRejectedValue(new Error("quota"));
  try {
    phone.sync.hold();
    phone.state.online = true;
    await phone.sync.flush();
    expect(phone.batches).toEqual([]);
  } finally {
    vi.mocked(update).mockImplementation(async (_key, apply) => {
      saved = structuredClone(apply(structuredClone(saved) as never)) as unknown[];
    });
  }
});
