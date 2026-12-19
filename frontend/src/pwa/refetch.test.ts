import { afterEach, describe, expect, it, vi } from "vitest";
import { refetchFailed } from "./refetch";

const succeed = (request: Request, response: Response) => refetchFailed({ request, response });

describe("refetchFailed", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a good response without fetching again", async () => {
    const network = vi.fn();
    vi.stubGlobal("fetch", network);
    const ok = new Response("app");

    expect(await succeed(new Request("https://speis.test/assets/app-1.js"), ok)).toBe(ok);
    expect(network).not.toHaveBeenCalled();
  });

  it("fetches a cached 404 again past the HTTP cache", async () => {
    const fresh = new Response("waste");
    const network = vi.fn().mockResolvedValue(fresh);
    vi.stubGlobal("fetch", network);
    const request = new Request("https://speis.test/assets/waste-Dsc_Eta1.js");

    expect(await succeed(request, new Response("", { status: 404 }))).toBe(fresh);
    expect(network).toHaveBeenCalledWith(request, { cache: "reload" });
  });
});
