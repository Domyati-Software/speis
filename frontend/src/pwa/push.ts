import { useCallback, useEffect, useState } from "react";
import type { SpeisData } from "../data/speis";
import { currentDevice, isIosDevice } from "./install";

/**
 * Whether this phone gets the daily reminder: it cannot, it can only from the Home Screen app
 * (iOS), it has not been asked, it was refused, it allowed but the server does not have it, or
 * it is on.
 */
export type PushState =
  | "unsupported"
  | "home-screen-only"
  | "ask"
  | "blocked"
  | "not-signed-up"
  | "on";

export type PushInputs = {
  /** The server sends pushes and the browser can receive them. */
  supported: boolean;
  /** An iPhone or iPad outside the Home Screen app, where Safari has no push. */
  iosInBrowser: boolean;
  permission: NotificationPermission;
  /** This browser's current push subscription. */
  endpoint: string | null;
  /** The subscription this phone last sent to the server. */
  remembered: string | null;
};

export function pushState(inputs: PushInputs): PushState {
  if (inputs.iosInBrowser) return "home-screen-only";
  if (!inputs.supported) return "unsupported";
  if (inputs.permission === "denied") return "blocked";
  if (inputs.permission === "default") return "ask";
  return inputs.endpoint !== null && inputs.endpoint === inputs.remembered ? "on" : "not-signed-up";
}

const ENDPOINT_KEY = "speis.pushEndpoint";

/** Screens showing the push state, told when a sign-up or sign-off elsewhere changed it. */
const listeners = new Set<() => void>();

function remembered(): string | null {
  try {
    return localStorage.getItem(ENDPOINT_KEY);
  } catch {
    return null;
  }
}

function remember(endpoint: string | null) {
  try {
    if (endpoint) localStorage.setItem(ENDPOINT_KEY, endpoint);
    else localStorage.removeItem(ENDPOINT_KEY);
  } catch {
    // Without storage the phone signs up again on the next start, which is harmless.
  }
}

function browserCanPush(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

/** The current subscription, without waiting for a service worker that may never come. */
async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration();
  return (await registration?.pushManager.getSubscription()) ?? null;
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

async function readInputs(data: SpeisData): Promise<PushInputs> {
  const device = currentDevice();
  const iosInBrowser = isIosDevice(device) && !device.standalone;
  if (!browserCanPush()) {
    return {
      supported: false,
      iosInBrowser,
      permission: "default",
      endpoint: null,
      remembered: null,
    };
  }
  const [key, subscription] = await Promise.all([
    data.pushKey().catch(() => null),
    currentSubscription(),
  ]);
  return {
    supported: key !== null,
    iosInBrowser,
    permission: Notification.permission,
    endpoint: subscription?.endpoint ?? null,
    remembered: remembered(),
  };
}

let signingUp: Promise<void> | null = null;

/** Subscribes this browser with the server's key and sends the subscription to the server. A
 * call while one runs joins it: two subscribe() calls at once can leave two endpoints. */
export function signUp(data: SpeisData): Promise<void> {
  signingUp ??= subscribe(data).finally(() => {
    signingUp = null;
  });
  return signingUp;
}

async function subscribe(data: SpeisData): Promise<void> {
  const key = await data.pushKey();
  if (!key) throw new Error("Push is off on this server");
  const { pushManager } = await navigator.serviceWorker.ready;
  const options = { userVisibleOnly: true, applicationServerKey: keyBytes(key) };
  // A subscription made with another key cannot be reused, so it makes way for a new one.
  const subscription = await pushManager.subscribe(options).catch(async () => {
    await (await pushManager.getSubscription())?.unsubscribe();
    return pushManager.subscribe(options);
  });
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("The browser gave no keys");
  await data.signUpForPush({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } });
  remember(endpoint);
  for (const listener of listeners) listener();
}

let keptSignedUp = false;

/** Once per app start: signs this phone up again when the browser replaced its subscription or
 * the server never got it. */
export async function keepSignedUp(data: SpeisData): Promise<void> {
  if (keptSignedUp || !browserCanPush() || Notification.permission !== "granted") return;
  keptSignedUp = true;
  const subscription = await currentSubscription();
  if (subscription && subscription.endpoint === remembered()) return;
  await signUp(data);
}

/** Before sign-out: the next person on this phone must not get this person's reminders. */
export async function signOff(data: SpeisData): Promise<void> {
  remember(null);
  if (!browserCanPush()) return;
  const subscription = await currentSubscription();
  if (!subscription) return;
  try {
    await data.signOffPush(subscription.endpoint);
  } finally {
    await subscription.unsubscribe();
  }
}

/** This phone's push state for a screen, and signing up from it. */
export function usePush(data: SpeisData) {
  const [state, setState] = useState<PushState>();
  const refresh = useCallback(async () => setState(pushState(await readInputs(data))), [data]);
  useEffect(() => {
    void refresh();
    const listener = () => void refresh();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [refresh]);
  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      try {
        await action();
      } finally {
        await refresh();
      }
    },
    [refresh],
  );
  return {
    state,
    /** Asks for permission, then signs up once it is granted. */
    allow: () =>
      run(async () => {
        if ((await Notification.requestPermission()) === "granted") await signUp(data);
      }),
    signUp: () => run(() => signUp(data)),
  };
}
