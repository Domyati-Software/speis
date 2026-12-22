import { describe, expect, it, vi } from "vitest";
import {
  keepSignedUp,
  type PushInputs,
  pushState,
  register,
  releasePreviousDevice,
  signUp,
  WORKER_WAIT_MS,
} from "./push";

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/phone-1";

const inputs = (more: Partial<PushInputs> = {}): PushInputs => ({
  supported: true,
  iosInBrowser: false,
  permission: "granted",
  endpoint: ENDPOINT,
  remembered: ENDPOINT,
  ...more,
});

describe("pushState", () => {
  it("is on when the server has this browser's subscription", () => {
    expect(pushState(inputs())).toBe("on");
  });

  it("is not signed up when the browser replaced its subscription or has none", () => {
    expect(pushState(inputs({ remembered: "https://fcm.googleapis.com/fcm/send/old" }))).toBe(
      "not-signed-up",
    );
    expect(pushState(inputs({ remembered: null }))).toBe("not-signed-up");
    expect(pushState(inputs({ endpoint: null, remembered: null }))).toBe("not-signed-up");
  });

  it("asks until the person answers the phone's prompt", () => {
    expect(pushState(inputs({ permission: "default", endpoint: null }))).toBe("ask");
  });

  it("is blocked once the person refused, even with an old subscription", () => {
    expect(pushState(inputs({ permission: "denied" }))).toBe("blocked");
  });

  it("points an iPhone in Safari to the Home Screen app", () => {
    expect(pushState(inputs({ iosInBrowser: true, supported: false, permission: "default" }))).toBe(
      "home-screen-only",
    );
  });

  it("is unsupported where the browser or the server cannot push", () => {
    expect(pushState(inputs({ supported: false }))).toBe("unsupported");
  });
});

it("does not treat a previous person's browser permission as a new opt-in", async () => {
  const unsubscribe = vi.fn();
  const pushKey = vi.fn();
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("window", { Notification, PushManager: {} });
  vi.stubGlobal("navigator", {
    serviceWorker: {
      getRegistration: async () => ({
        pushManager: {
          getSubscription: async () => ({ endpoint: ENDPOINT, unsubscribe }),
        },
      }),
    },
  });
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify({ userId: "anna", endpoint: ENDPOINT }),
    removeItem: vi.fn(),
  });
  try {
    await releasePreviousDevice("ben");
    await keepSignedUp({ pushKey, signUpForPush: vi.fn() }, "ben");
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(pushKey).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  null,
  "{",
  JSON.stringify({ userId: "anna" }),
  JSON.stringify({ endpoint: ENDPOINT }),
  JSON.stringify({ userId: "anna", endpoint: "bad" }),
])(
  "requires complete device enrollment even after a failed storage write (%s)",
  async (initial) => {
    vi.stubGlobal("Notification", { permission: "granted" });
    vi.stubGlobal("window", { Notification, PushManager: {} });
    const subscription = {
      endpoint: ENDPOINT,
      toJSON: () => ({ endpoint: ENDPOINT, keys: { auth: "a", p256dh: "p" } }),
    };
    const registration = {
      pushManager: { getSubscription: async () => null, subscribe: async () => subscription },
    };
    vi.stubGlobal("navigator", {
      serviceWorker: {
        ready: Promise.resolve(registration),
        getRegistration: async () => registration,
      },
    });
    const setItem = vi.fn(() => {
      throw new Error("quota");
    });
    vi.stubGlobal("localStorage", { getItem: () => initial, setItem });
    const data = { pushKey: async () => "YQ", signUpForPush: vi.fn() };
    try {
      await signUp(data, "anna");
      expect(setItem).toHaveBeenCalledExactlyOnceWith(
        "speis.pushDevice.v1",
        JSON.stringify({ endpoint: ENDPOINT, userId: "anna" }),
      );
      await keepSignedUp({ ...data }, "anna");
      expect(data.signUpForPush).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("retries a failed renewal and checks each account session independently", async () => {
  vi.stubGlobal("Notification", { permission: "granted" });
  vi.stubGlobal("window", { Notification, PushManager: {} });
  const sub = { toJSON: () => ({ endpoint: ENDPOINT, keys: { auth: "a", p256dh: "p" } }) };
  const registration = {
    pushManager: { getSubscription: async () => null, subscribe: async () => sub },
  };
  vi.stubGlobal("navigator", {
    serviceWorker: {
      ready: Promise.resolve(registration),
      getRegistration: async () => registration,
    },
  });
  let owner = "anna";
  vi.stubGlobal("localStorage", {
    getItem: () => JSON.stringify({ userId: owner, endpoint: ENDPOINT }),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  });
  const anna = {
    pushKey: async () => "YQ",
    signUpForPush: vi.fn().mockRejectedValueOnce(new Error("offline")),
  };
  const ben = { ...anna, signUpForPush: vi.fn() };
  try {
    await expect(keepSignedUp(anna, "anna")).rejects.toThrow("offline");
    await keepSignedUp(anna, "anna");
    await keepSignedUp(anna, "anna");
    expect(anna.signUpForPush).toHaveBeenCalledTimes(2);
    owner = "ben";
    await keepSignedUp(ben, "ben");
    expect(ben.signUpForPush).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("register", () => {
  function stubBrowser(permission: NotificationPermission, ready: Promise<unknown>) {
    const requestPermission = vi.fn(async () => "granted" as const);
    vi.stubGlobal("Notification", { permission, requestPermission });
    vi.stubGlobal("window", { Notification, PushManager: {} });
    vi.stubGlobal("navigator", { serviceWorker: { ready } });
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
    return requestPermission;
  }
  const registration = {
    pushManager: {
      subscribe: async () => ({
        toJSON: () => ({ endpoint: ENDPOINT, keys: { auth: "a", p256dh: "p" } }),
      }),
    },
  };

  it("signs up a browser that already allowed reminders without asking again", async () => {
    const requestPermission = stubBrowser("granted", Promise.resolve(registration));
    const data = { pushKey: async () => "YQ", signUpForPush: vi.fn() };
    try {
      expect(await register(data, "anna")).toBe("on");
      expect(requestPermission).not.toHaveBeenCalled();
      expect(data.signUpForPush).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("asks a browser that was never asked", async () => {
    const requestPermission = stubBrowser("default", Promise.resolve(registration));
    const data = { pushKey: async () => "YQ", signUpForPush: vi.fn() };
    try {
      expect(await register(data, "anna")).toBe("on");
      expect(requestPermission).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails instead of waiting forever for a service worker that never starts", async () => {
    vi.useFakeTimers();
    stubBrowser("granted", new Promise(() => {}));
    const data = { pushKey: async () => "YQ", signUpForPush: vi.fn() };
    try {
      const signing = expect(register(data, "anna")).rejects.toThrow("No service worker");
      await vi.advanceTimersByTimeAsync(WORKER_WAIT_MS);
      await signing;
      expect(data.signUpForPush).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
