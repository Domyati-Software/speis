import type { CaptureResult } from "posthog-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAnalyticsController,
  type EnabledAnalyticsConfig,
  isAnalyticsEnabled,
  type PostHogClient,
  sanitizeBrowserEvent,
} from "./posthog";
import {
  ANALYTICS_OPT_OUT_KEY,
  isAnalyticsOptedOut,
  resetAnalyticsPreferenceMemory,
  setAnalyticsOptOut,
} from "./preference";

const ENABLED: EnabledAnalyticsConfig = {
  enabled: true,
  api_key: "phc_test_key",
  api_host: "https://intelligence.speis.jsorial.com",
};

const DISABLED = { enabled: false as const };

/** Models real posthog-js 1.467.3 consent semantics: reset clears consent and identify drops when opted out. */
function makeConsentAwarePostHog(initialDistinctId = "anon-1") {
  let distinctId = initialDistinctId;
  let optedOutByDefault = false;
  let consent: "granted" | "denied" | "pending" = "pending";
  let sessionId = "session-1";
  let sessionCounter = 1;
  const calls: string[] = [];
  const captured: Array<{ event: string; properties?: Record<string, unknown> }> = [];

  const isCapturing = () => consent === "granted" || (consent === "pending" && !optedOutByDefault);

  const client: PostHogClient = {
    init: vi.fn((_token, config) => {
      optedOutByDefault = Boolean(config.opt_out_capturing_by_default);
      calls.push("init");
    }),
    identify: vi.fn((id: string, properties?: Record<string, unknown>) => {
      calls.push(`identify:${id}`);
      distinctId = id;
      if (isCapturing()) {
        captured.push({ event: "$identify", properties });
      }
    }),
    get_distinct_id: vi.fn(() => distinctId),
    get_session_id: vi.fn(() => sessionId),
    capture: vi.fn((eventName: string, properties?: Record<string, unknown>) => {
      calls.push(`capture:${eventName}`);
      if (isCapturing()) {
        captured.push({ event: eventName, properties });
      }
    }),
    opt_out_capturing: vi.fn(() => {
      calls.push("opt_out");
      consent = "denied";
    }),
    opt_in_capturing: vi.fn(() => {
      calls.push("opt_in");
      consent = "granted";
    }),
    stopSessionRecording: vi.fn(() => {
      calls.push("stop_recording");
    }),
    set_config: vi.fn(() => {
      calls.push("set_config");
    }),
    reset: vi.fn(() => {
      calls.push("reset");
      consent = "pending";
      distinctId = "anon-reset";
      sessionCounter += 1;
      sessionId = `session-${sessionCounter}`;
    }),
  };
  const loader = vi.fn(async () => client);
  return { client, loader, calls, captured, isCapturing };
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

afterEach(() => {
  resetAnalyticsPreferenceMemory();
  vi.unstubAllGlobals();
});

describe("isAnalyticsEnabled", () => {
  it("accepts only enabled config with non-blank key and host", () => {
    expect(isAnalyticsEnabled(null)).toBe(false);
    expect(isAnalyticsEnabled(undefined)).toBe(false);
    expect(isAnalyticsEnabled({ enabled: false })).toBe(false);
    expect(
      isAnalyticsEnabled({ enabled: true, api_key: "   ", api_host: "https://eu.i.posthog.com" }),
    ).toBe(false);
    expect(isAnalyticsEnabled({ enabled: true, api_key: "phc_abc", api_host: "   " })).toBe(false);
    expect(isAnalyticsEnabled(ENABLED)).toBe(true);
  });
});

describe("analytics opt-out preference", () => {
  it("reads and writes opt-out flag in localStorage", () => {
    const storage = makeMemoryStorage();
    vi.stubGlobal("localStorage", storage);

    expect(isAnalyticsOptedOut()).toBe(false);

    setAnalyticsOptOut(true);
    expect(storage.getItem(ANALYTICS_OPT_OUT_KEY)).toBe("1");
    expect(isAnalyticsOptedOut()).toBe(true);

    setAnalyticsOptOut(false);
    expect(storage.getItem(ANALYTICS_OPT_OUT_KEY)).toBeNull();
    expect(isAnalyticsOptedOut()).toBe(false);
  });

  it("fails closed when localStorage reads throw and retains denial in memory when writes throw", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(isAnalyticsOptedOut()).toBe(false);
    setAnalyticsOptOut(true);
    expect(isAnalyticsOptedOut()).toBe(true);

    resetAnalyticsPreferenceMemory();
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    expect(isAnalyticsOptedOut()).toBe(true);
    setAnalyticsOptOut(true);
    expect(isAnalyticsOptedOut()).toBe(true);
    setAnalyticsOptOut(false);
    expect(isAnalyticsOptedOut()).toBe(false);
  });
});

describe("sanitizeBrowserEvent", () => {
  it("replaces URLs with the route template and strips referrers, session entry URLs, top-level $set/$set_once, and exception messages", () => {
    vi.stubGlobal("window", { location: { origin: "https://speis.app" } });
    const raw = {
      event: "$identify",
      properties: {
        $current_url: "https://speis.app/h/1/inventory/have?q=milch",
        $pathname: "/invite/ABCD-EFGH-IJKL-MNOP",
        $referrer: "https://external.example/oauth?state=secret",
        $referring_domain: "external.example",
        $session_entry_url: "https://speis.app/invite/SECRET",
        $session_entry_pathname: "/invite/SECRET",
        $session_entry_referrer: "https://external.example",
        $initial_current_url: "https://speis.app/oauth/authorize?code_challenge=xyz",
        $exception_list: [{ type: "TypeError", value: "Milch failed" }],
      },
      $set: { $initial_referrer: "https://evil.example", email: "anna@example.com" },
      $set_once: {
        $initial_pathname: "/invite/SECRET",
        $initial_current_url: "https://speis.app/invite/SECRET",
        $current_url: "https://speis.app/invite/SECRET",
        $pathname: "/invite/SECRET",
      },
    } as unknown as CaptureResult;

    const clean = sanitizeBrowserEvent(raw, "/h/$householdId/inventory/have");
    expect(clean.properties.$current_url).toBe("https://speis.app/h/$householdId/inventory/have");
    expect(clean.properties.$pathname).toBe("/h/$householdId/inventory/have");
    expect(clean.properties.$referrer).toBeUndefined();
    expect(clean.properties.$referring_domain).toBeUndefined();
    expect(clean.properties.$session_entry_url).toBeUndefined();
    expect(clean.properties.$session_entry_pathname).toBeUndefined();
    expect(clean.properties.$session_entry_referrer).toBeUndefined();
    expect(clean.properties.$initial_current_url).toBeUndefined();
    expect(clean.$set).toEqual({ email: "anna@example.com" });
    expect(clean.$set_once).toEqual({});
    expect(clean.properties.$exception_list).toEqual([{ type: "TypeError", value: "TypeError" }]);
  });
});

describe("createAnalyticsController", () => {
  it("does not load posthog when disabled, signed out, or opted out", async () => {
    const { loader } = makeConsentAwarePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({ config: DISABLED, userId: "user-1", optedOut: false });
    await controller.sync({ config: ENABLED, userId: null, optedOut: false });
    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: true });
    controller.capturePageview("/h/$householdId");

    expect(loader).not.toHaveBeenCalled();
  });

  it("initializes fail-closed in memory, opts in before identify, and keeps email on identify", async () => {
    const { client, loader, calls, captured, isCapturing } = makeConsentAwarePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({
      config: ENABLED,
      userId: "user-1",
      email: "anna@example.com",
      optedOut: false,
    });
    controller.capturePageview("/h/$householdId");

    expect(loader).toHaveBeenCalledTimes(1);
    expect(client.init).toHaveBeenCalledWith(
      "phc_test_key",
      expect.objectContaining({
        defaults: "2026-08-30",
        api_host: ENABLED.api_host,
        ui_host: "https://eu.posthog.com",
        opt_out_capturing_by_default: true,
        persistence: "memory",
        person_profiles: "identified_only",
        capture_pageview: false,
        capture_pageleave: false,
        capture_exceptions: false,
        autocapture: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        disable_session_recording: true,
      }),
    );
    expect(calls.indexOf("opt_in")).toBeLessThan(calls.indexOf("identify:user-1"));
    expect(client.opt_in_capturing).toHaveBeenCalledWith({ captureEventName: false });
    expect(captured[0]).toEqual({ event: "$identify", properties: { email: "anna@example.com" } });
    expect(isCapturing()).toBe(true);
    expect(controller.getSessionId("user-1")).toBe("session-2");
    expect(controller.getSessionId("user-2")).toBeNull();
  });

  it("stops recording, resets, then opts out on opt-out and sign-out, keeping capturing disabled", async () => {
    const { loader, calls, captured, isCapturing } = makeConsentAwarePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({
      config: ENABLED,
      userId: "user-1",
      email: "anna@example.com",
      optedOut: false,
    });
    calls.length = 0;

    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: true });
    expect(calls).toEqual(["stop_recording", "reset", "opt_out"]);
    expect(isCapturing()).toBe(false);
    expect(controller.getSessionId("user-1")).toBeNull();

    // Opting back in must still emit $identify with email after opt_in.
    captured.length = 0;
    calls.length = 0;
    await controller.sync({
      config: ENABLED,
      userId: "user-1",
      email: "anna@example.com",
      optedOut: false,
    });
    expect(calls.indexOf("opt_in")).toBeLessThan(calls.indexOf("identify:user-1"));
    expect(captured[0]).toEqual({ event: "$identify", properties: { email: "anna@example.com" } });

    // Sign-out also leaves capturing disabled.
    calls.length = 0;
    await controller.sync({ config: ENABLED, userId: null, optedOut: false });
    expect(calls).toEqual(["stop_recording", "reset", "opt_out"]);
    expect(isCapturing()).toBe(false);
  });

  it("resets on fresh-load cross-account switch so session IDs never carry over", async () => {
    const { loader, calls, captured } = makeConsentAwarePostHog("user-1");
    const controller = createAnalyticsController(loader);

    await controller.sync({
      config: ENABLED,
      userId: "user-2",
      email: "ben@example.com",
      optedOut: false,
    });
    expect(calls.indexOf("reset")).toBeLessThan(calls.indexOf("identify:user-2"));
    expect(captured[0]).toEqual({ event: "$identify", properties: { email: "ben@example.com" } });
  });

  it("buffers intro events across pending root-to-welcome transition and drops mismatched users", async () => {
    const { loader, captured } = makeConsentAwarePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({ config: undefined, userId: null, optedOut: false });
    controller.captureEvent("onboarding_step_viewed", { step: "intro" }, "user-1");
    controller.captureEvent("onboarding_step_viewed", { step: "other" }, "user-2");

    await controller.sync({
      config: ENABLED,
      userId: "user-1",
      email: "anna@example.com",
      optedOut: false,
    });
    expect(captured.map((item) => item.event)).toEqual(["$identify", "onboarding_step_viewed"]);
    expect(captured[1]?.properties).toEqual({ step: "intro" });
  });

  it("retries loading posthog-js after a rejected dynamic import", async () => {
    const { client } = makeConsentAwarePostHog();
    const loader = vi
      .fn<() => Promise<PostHogClient>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(client);
    const controller = createAnalyticsController(loader);

    await expect(
      controller.sync({ config: ENABLED, userId: "user-1", optedOut: false }),
    ).rejects.toThrow("offline");
    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    expect(loader).toHaveBeenCalledTimes(2);
    expect(client.init).toHaveBeenCalledTimes(1);
  });

  it("clears queued events when disabled or opted out and caps queue at 25", async () => {
    const { client, loader } = makeConsentAwarePostHog();

    const disabledController = createAnalyticsController(loader);
    disabledController.captureEvent("onboarding_step_viewed", { step: "intro" }, "user-1");
    await disabledController.sync({ config: DISABLED, userId: "user-1", optedOut: false });
    await disabledController.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    expect(client.capture).not.toHaveBeenCalled();

    const cappedController = createAnalyticsController(loader);
    for (let i = 0; i < 30; i += 1) {
      cappedController.captureEvent("onboarding_step_viewed", { index: i }, "user-1");
    }
    await cappedController.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    expect(client.capture).toHaveBeenCalledTimes(25);
  });
});

describe("api session header attachment", () => {
  it("attaches X-POSTHOG-SESSION-ID when active for the user and omits it otherwise", async () => {
    const seenHeaders: Array<string | null> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = input instanceof Request ? input.headers : new Headers(init?.headers);
        seenHeaders.push(headers.get("X-POSTHOG-SESSION-ID"));
        return new Response(JSON.stringify({ enabled: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );

    const getSessionId = vi.fn((userId: string) => (userId === "user-1" ? "session-abc" : null));
    vi.resetModules();
    vi.doMock("./posthog", () => ({ getAnalyticsSessionId: getSessionId }));
    try {
      const { createApiData } = await import("../data/api");
      const activeClient = createApiData("https://speis.test", {
        userId: "user-1",
        active: () => true,
        answered: () => undefined,
        expired: () => {},
      });
      await activeClient.analyticsConfig();

      const otherClient = createApiData("https://speis.test", {
        userId: "user-2",
        active: () => true,
        answered: () => undefined,
        expired: () => {},
      });
      await otherClient.analyticsConfig();

      expect(seenHeaders).toEqual(["session-abc", null]);
    } finally {
      vi.doUnmock("./posthog");
      vi.resetModules();
    }
  });
});
