import { useCallback, useEffect, useState } from "react";
import { NotStarted } from "../data/outcome";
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

const DEVICE_KEY = "speis.pushDevice.v1";
type Device = { userId: string; endpoint: string };
type PushClient = Pick<SpeisData, "pushKey" | "signUpForPush">;
const listeners = new Set<() => void>();

function remembered(): Device | null {
  try {
    const value = JSON.parse(localStorage.getItem(DEVICE_KEY) ?? "null");
    if (
      typeof value?.userId !== "string" ||
      !value.userId.trim() ||
      typeof value.endpoint !== "string" ||
      new URL(value.endpoint).protocol !== "https:"
    )
      return null;
    return { userId: value.userId, endpoint: value.endpoint };
  } catch {
    return null;
  }
}

function remember(device: Device | null) {
  try {
    if (device) localStorage.setItem(DEVICE_KEY, JSON.stringify(device));
    else localStorage.removeItem(DEVICE_KEY);
    // Older builds stored an endpoint without a verifiable account binding.
    localStorage.removeItem("speis.pushEndpoint");
    localStorage.removeItem("speis.pushOwner");
  } catch {
    // An incomplete enrollment must never enable automatic sign-up.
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

async function readInputs(data: SpeisData, userId?: string): Promise<PushInputs> {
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
  const saved = remembered();
  return {
    supported: key !== null,
    iosInBrowser,
    permission: Notification.permission,
    endpoint: subscription?.endpoint ?? null,
    remembered: saved && saved.userId === userId ? saved.endpoint : null,
  };
}

// Each signed-in session has its own client.
const signingUp = new WeakMap<PushClient, Promise<void>>();
const checked = new WeakSet<PushClient>();

/** Subscribes this browser with the server's key and sends the subscription to the server. A
 * call while one runs joins it: two subscribe() calls at once can leave two endpoints. */
export function signUp(data: PushClient, userId: string): Promise<void> {
  const running = signingUp.get(data);
  if (running) return running;
  const task = subscribe(data, userId).finally(() => {
    signingUp.delete(data);
  });
  signingUp.set(data, task);
  return task;
}

/** How long signing up waits for the service worker before it says it could not connect. */
export const WORKER_WAIT_MS = 15_000;

function workerReady(): Promise<ServiceWorkerRegistration> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("No service worker")), WORKER_WAIT_MS);
    void navigator.serviceWorker.ready.then((registration) => {
      clearTimeout(timer);
      resolve(registration);
    });
  });
}

/** This browser's address for pushes, made with the server's key. */
async function pushAddress(data: PushClient) {
  const key = await data.pushKey();
  if (!key) throw new Error("Push is off on this server");
  const { pushManager } = await workerReady();
  const options = { userVisibleOnly: true, applicationServerKey: keyBytes(key) };
  // A subscription made with another key cannot be reused, so it makes way for a new one.
  const subscription = await pushManager.subscribe(options).catch(async () => {
    await (await pushManager.getSubscription())?.unsubscribe();
    return pushManager.subscribe(options);
  });
  const { endpoint, keys } = subscription.toJSON();
  if (!endpoint || !keys?.p256dh || !keys.auth) throw new Error("The browser gave no keys");
  return { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

async function subscribe(data: PushClient, userId: string): Promise<void> {
  const address = await pushAddress(data).catch((cause) => {
    throw new NotStarted(cause);
  });
  await data.signUpForPush(address);
  remember({ endpoint: address.endpoint, userId });
  checked.add(data);
  for (const listener of listeners) listener();
}

/**
 * Turns on reminders for this account on this browser: asks for permission only while the browser
 * has not been asked, so a phone that already allowed them signs up without a prompt. Resolves
 * "refused" when the person says no, and rejects when signing up fails.
 */
export async function register(data: PushClient, userId: string): Promise<"on" | "refused"> {
  if (!browserCanPush()) return "refused";
  const permission =
    Notification.permission === "default"
      ? await Notification.requestPermission()
      : Notification.permission;
  if (permission !== "granted") return "refused";
  await signUp(data, userId);
  return "on";
}

/** Browser permission survives logout. Release a previous account's device subscription. */
export async function releasePreviousDevice(userId: string | null): Promise<void> {
  if (!browserCanPush() || (userId && remembered()?.userId === userId)) return;
  const subscription = await currentSubscription();
  if (userId && remembered()?.userId === userId) return;
  remember(null);
  await subscription?.unsubscribe();
}

/** Only a complete opt-in for this session's account allows automatic renewal. */
export async function keepSignedUp(data: PushClient, userId: string): Promise<void> {
  if (checked.has(data) || !browserCanPush() || Notification.permission !== "granted") return;
  const saved = remembered();
  if (saved?.userId !== userId) return;
  const subscription = await currentSubscription();
  if (subscription?.endpoint === saved.endpoint) {
    checked.add(data);
    return;
  }
  if (remembered()?.userId === userId) await signUp(data, userId);
}

/** Before sign-out: the next person on this phone must not get this person's reminders. */
export async function signOff(data: SpeisData): Promise<void> {
  await signingUp.get(data)?.catch(() => undefined);
  checked.delete(data);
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
export function usePush(data: SpeisData, userId?: string) {
  const [state, setState] = useState<PushState>();
  const refresh = useCallback(
    async () => setState(pushState(await readInputs(data, userId))),
    [data, userId],
  );
  useEffect(() => {
    void refresh();
    const listener = () => void refresh();
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, [refresh]);
  const run = useCallback(
    async <T>(action: () => Promise<T>): Promise<T> => {
      try {
        return await action();
      } finally {
        await refresh();
      }
    },
    [refresh],
  );
  return {
    state,
    /** Asks for permission, then signs up once it is granted. */
    allow: () => run(async () => (userId ? register(data, userId) : "refused")),
    signUp: () => (userId ? run(() => signUp(data, userId)) : Promise.resolve()),
  };
}
