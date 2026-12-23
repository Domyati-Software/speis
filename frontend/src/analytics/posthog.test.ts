import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type AnalyticsConfig,
  createAnalyticsController,
  type PostHogClient,
  toAnalyticsConfig,
} from "./posthog";
import { ANALYTICS_OPT_OUT_KEY, isAnalyticsOptedOut, setAnalyticsOptOut } from "./preference";

const ENABLED: AnalyticsConfig = {
  enabled: true,
  apiKey: "phc_test_key",
  apiHost: "https://intelligence.speis.jsorial.com",
};

const DISABLED: AnalyticsConfig = { enabled: false };

function makeFakePostHog(initialDistinctId = "anon-1") {
  let distinctId = initialDistinctId;
  const client: PostHogClient = {
    init: vi.fn(),
    identify: vi.fn((id: string) => {
      distinctId = id;
    }),
    get_distinct_id: vi.fn(() => distinctId),
    capture: vi.fn(),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
    reset: vi.fn(() => {
      distinctId = "anon-reset";
    }),
  };
  const loader = vi.fn(async () => client);
  return { client, loader };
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
  vi.unstubAllGlobals();
});

describe("toAnalyticsConfig", () => {
  it("returns disabled for null, undefined, disabled, or missing key", () => {
    expect(toAnalyticsConfig(null)).toEqual({ enabled: false });
    expect(toAnalyticsConfig(undefined)).toEqual({ enabled: false });
    expect(toAnalyticsConfig({ enabled: false, api_key: "phc_123", api_host: "/api/t" })).toEqual({
      enabled: false,
    });
    expect(toAnalyticsConfig({ enabled: true, api_key: null, api_host: "/api/t" })).toEqual({
      enabled: false,
    });
    expect(toAnalyticsConfig({ enabled: true, api_key: "   " })).toEqual({ enabled: false });
  });

  it("returns enabled config with default or explicit apiHost", () => {
    expect(toAnalyticsConfig({ enabled: true, api_key: "phc_abc" })).toEqual({
      enabled: true,
      apiKey: "phc_abc",
      apiHost: "https://eu.i.posthog.com",
    });
    expect(
      toAnalyticsConfig({
        enabled: true,
        api_key: "phc_abc",
        api_host: "https://intelligence.speis.jsorial.com",
      }),
    ).toEqual({
      enabled: true,
      apiKey: "phc_abc",
      apiHost: "https://intelligence.speis.jsorial.com",
    });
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

  it("fails safely when localStorage is unavailable or throws", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(isAnalyticsOptedOut()).toBe(false);
    expect(() => setAnalyticsOptOut(true)).not.toThrow();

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
    expect(isAnalyticsOptedOut()).toBe(false);
    expect(() => setAnalyticsOptOut(true)).not.toThrow();
    expect(() => setAnalyticsOptOut(false)).not.toThrow();
  });
});

describe("createAnalyticsController", () => {
  it("does not load posthog when disabled, signed out, or opted out", async () => {
    const { loader } = makeFakePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({ config: DISABLED, userId: "user-1", optedOut: false });
    await controller.sync({ config: ENABLED, userId: null, optedOut: false });
    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: true });
    controller.capturePageview("https://speis.app/h/1");

    expect(loader).not.toHaveBeenCalled();
  });

  it("loads once, initializes with hardened defaults and EU ui_host, identifies, and captures pageviews", async () => {
    const { client, loader } = makeFakePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    controller.capturePageview("https://speis.app/h/1");

    expect(loader).toHaveBeenCalledTimes(1);
    expect(client.init).toHaveBeenCalledTimes(1);
    expect(client.init).toHaveBeenCalledWith("phc_test_key", {
      defaults: "2026-08-30",
      api_host: ENABLED.apiHost,
      ui_host: "https://eu.posthog.com",
      capture_pageview: false,
      capture_pageleave: true,
      capture_exceptions: true,
      persistence: "localStorage+cookie",
      person_profiles: "identified_only",
      autocapture: true,
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: "*",
      },
    });
    expect(client.identify).toHaveBeenCalledTimes(1);
    expect(client.identify).toHaveBeenCalledWith("user-1");
    expect(client.capture).toHaveBeenCalledWith("$pageview", {
      $current_url: "https://speis.app/h/1",
    });
  });

  it("skips identify when persisted distinct_id already matches the signed-in user", async () => {
    const { client, loader } = makeFakePostHog("user-1");
    const controller = createAnalyticsController(loader);

    await controller.sync({
      config: ENABLED,
      userId: "user-1",
      email: "anna@example.com",
      optedOut: false,
    });
    controller.capturePageview("https://speis.app/h/1");

    expect(client.identify).not.toHaveBeenCalled();
    expect(client.capture).toHaveBeenCalledWith("$pageview", {
      $current_url: "https://speis.app/h/1",
    });
  });

  it("resets before identifying when switching directly between two users", async () => {
    const { client, loader } = makeFakePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({
      config: ENABLED,
      userId: "user-1",
      email: "anna@example.com",
      optedOut: false,
    });
    await controller.sync({
      config: ENABLED,
      userId: "user-2",
      email: "ben@example.com",
      optedOut: false,
    });

    expect(client.reset).toHaveBeenCalledTimes(1);
    expect(client.identify).toHaveBeenCalledTimes(2);
    expect(client.identify).toHaveBeenLastCalledWith("user-2", { email: "ben@example.com" });
  });

  it("opts out and resets, skips pageviews while opted out, and opts back in when re-enabled", async () => {
    const { client, loader } = makeFakePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: true });
    controller.capturePageview("https://speis.app/h/1/settings");

    expect(client.opt_out_capturing).toHaveBeenCalledTimes(1);
    expect(client.reset).toHaveBeenCalledTimes(1);
    expect(client.capture).not.toHaveBeenCalled();

    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    controller.capturePageview("https://speis.app/h/1/stock");

    expect(client.opt_in_capturing).toHaveBeenCalledTimes(1);
    expect(client.identify).toHaveBeenCalledTimes(2);
    expect(client.identify).toHaveBeenLastCalledWith("user-1");
    expect(client.capture).toHaveBeenCalledTimes(1);
    expect(client.capture).toHaveBeenCalledWith("$pageview", {
      $current_url: "https://speis.app/h/1/stock",
    });
  });

  it("sends user email and marks local test users on identify", async () => {
    const { client, loader } = makeFakePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({
      config: ENABLED,
      userId: "user-2",
      email: "anna@example.com",
      optedOut: false,
    });
    expect(client.identify).toHaveBeenCalledWith("user-2", { email: "anna@example.com" });

    await controller.sync({
      config: ENABLED,
      userId: "dev-user-1",
      email: "dev@dev.localhost",
      optedOut: false,
      isTestUser: true,
    });
    expect(client.identify).toHaveBeenCalledWith("dev-user-1", {
      email: "dev@dev.localhost",
      $internal_or_test_user: true,
    });
  });

  it("resets on sign-out and ignores subsequent pageviews", async () => {
    const { client, loader } = makeFakePostHog();
    const controller = createAnalyticsController(loader);

    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    await controller.sync({ config: ENABLED, userId: null, optedOut: false });
    controller.capturePageview("https://speis.app/login");

    expect(client.reset).toHaveBeenCalledTimes(1);
    expect(client.capture).not.toHaveBeenCalled();
  });

  it("buffers events before sync resolves and flushes them in order after identify", async () => {
    const { client, loader } = makeFakePostHog();
    const controller = createAnalyticsController(loader);

    controller.captureEvent("onboarding_step_viewed", { step: "intro" });
    controller.captureEvent("onboarding_step_completed", { step: "intro" });
    expect(client.capture).not.toHaveBeenCalled();

    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: false });

    expect(client.identify).toHaveBeenCalledTimes(1);
    expect(client.capture).toHaveBeenCalledTimes(2);
    expect(client.capture).toHaveBeenNthCalledWith(1, "onboarding_step_viewed", { step: "intro" });
    expect(client.capture).toHaveBeenNthCalledWith(2, "onboarding_step_completed", {
      step: "intro",
    });

    controller.captureEvent("onboarding_step_viewed", { step: "demo" });
    expect(client.capture).toHaveBeenNthCalledWith(3, "onboarding_step_viewed", { step: "demo" });
  });

  it("clears queued events and ignores new events when disabled, signed out, or opted out", async () => {
    const { client, loader } = makeFakePostHog();

    const disabledController = createAnalyticsController(loader);
    disabledController.captureEvent("onboarding_step_viewed", { step: "intro" });
    await disabledController.sync({ config: DISABLED, userId: "user-1", optedOut: false });
    disabledController.captureEvent("onboarding_step_viewed", { step: "demo" });
    await disabledController.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    expect(client.capture).not.toHaveBeenCalled();

    const signedOutController = createAnalyticsController(loader);
    signedOutController.captureEvent("onboarding_step_viewed", { step: "intro" });
    await signedOutController.sync({ config: ENABLED, userId: null, optedOut: false });
    await signedOutController.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    expect(client.capture).not.toHaveBeenCalled();

    const optedOutController = createAnalyticsController(loader);
    optedOutController.captureEvent("onboarding_step_viewed", { step: "intro" });
    await optedOutController.sync({ config: ENABLED, userId: "user-1", optedOut: true });
    optedOutController.captureEvent("onboarding_step_viewed", { step: "demo" });
    await optedOutController.sync({ config: ENABLED, userId: "user-1", optedOut: false });
    expect(client.capture).not.toHaveBeenCalled();
  });

  it("caps queued pending events at 25", async () => {
    const { client, loader } = makeFakePostHog();
    const controller = createAnalyticsController(loader);

    for (let i = 0; i < 30; i += 1) {
      controller.captureEvent("onboarding_step_viewed", { index: i });
    }
    await controller.sync({ config: ENABLED, userId: "user-1", optedOut: false });

    expect(client.capture).toHaveBeenCalledTimes(25);
    expect(client.capture).toHaveBeenNthCalledWith(1, "onboarding_step_viewed", { index: 0 });
    expect(client.capture).toHaveBeenNthCalledWith(25, "onboarding_step_viewed", { index: 24 });
  });
});
