import { useSyncExternalStore } from "react";

/** Chrome's install prompt. It fires once per page load, often before any screen mounts. */
export type InstallPromptEvent = Event & {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

export type InstallState = { canPrompt: boolean; installed: boolean };

export type InstallStore = {
  subscribe(listener: () => void): () => void;
  state(): InstallState;
  /** Shows Chrome's prompt. The event works once, so it is gone afterwards either way. */
  install(): Promise<"accepted" | "dismissed" | "unavailable">;
};

/** Keeps the prompt from showing on its own and holds on to it until someone taps Install. */
export function createInstallStore(target: EventTarget): InstallStore {
  let deferred: InstallPromptEvent | null = null;
  let state: InstallState = { canPrompt: false, installed: false };
  const listeners = new Set<() => void>();
  const set = (next: InstallState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  target.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferred = event as InstallPromptEvent;
    set({ ...state, canPrompt: true });
  });
  target.addEventListener("appinstalled", () => {
    deferred = null;
    set({ canPrompt: false, installed: true });
  });
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    state: () => state,
    async install() {
      const event = deferred;
      if (!event) return "unavailable";
      deferred = null;
      await event.prompt();
      const { outcome } = await event.userChoice;
      set({ canPrompt: false, installed: state.installed || outcome === "accepted" });
      return outcome;
    },
  };
}

let store: InstallStore | null = null;

/** Called once at app start, before the first render. */
export function listenForInstall() {
  store ??= createInstallStore(window);
}

const idle: InstallState = { canPrompt: false, installed: false };

export function useInstall(): InstallState & { install: InstallStore["install"] } {
  const state = useSyncExternalStore(
    (listener) => store?.subscribe(listener) ?? (() => undefined),
    () => store?.state() ?? idle,
  );
  return { ...state, install: () => store?.install() ?? Promise.resolve("unavailable") };
}

export type Device = { userAgent: string; maxTouchPoints: number; standalone: boolean };

/** The browser that can put Speis on the Home Screen when the current one cannot. */
export type HomeBrowser = "safari" | "chrome";

/**
 * How the Home Screen step looks on this device: Safari's Share steps on an iPhone, Chrome's own
 * prompt where it offered one, the browser menu on Android without a prompt, the way out to Safari
 * or Chrome from an app's own browser, or nothing when the app already runs on its own or a desktop
 * browser has nothing to offer.
 */
export type HomeScreenMode =
  | "ios"
  | "prompt"
  | "menu"
  | "skip"
  | { kind: "open_in"; browser: HomeBrowser };

export function isIosDevice({
  userAgent,
  maxTouchPoints,
}: Pick<Device, "userAgent" | "maxTouchPoints">): boolean {
  return (
    /iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes("Macintosh") && maxTouchPoints > 1)
  );
}

export function isAppleDevice(device: Pick<Device, "userAgent" | "maxTouchPoints">): boolean {
  return isIosDevice(device) || /Macintosh|Mac OS X/.test(device.userAgent);
}

/** Apps that open links in their own browser, which has no way onto the Home Screen. */
const IN_APP_MARKERS: readonly RegExp[] = [
  /WhatsApp/, // WhatsApp
  /Instagram/, // Instagram
  /FBAN|FBAV|FB_IAB/, // Facebook and Messenger
];

/** Other browsers on an iPhone. They keep Safari's token, but only Safari adds to the Home Screen. */
const IOS_OTHER_BROWSERS: readonly RegExp[] = [
  /CriOS/, // Chrome
  /FxiOS/, // Firefox
  /EdgiOS/, // Edge
];

/** An app's own browser on Android. Its menu has no install item. */
const ANDROID_WEBVIEW = /; wv\)/;

const matches = (userAgent: string, markers: readonly RegExp[]) =>
  markers.some((marker) => marker.test(userAgent));

/** Safari itself: apps' web views leave out the Safari token, other browsers add their own. */
function isSafari(userAgent: string): boolean {
  return (
    userAgent.includes("Safari/") &&
    !matches(userAgent, IOS_OTHER_BROWSERS) &&
    !matches(userAgent, IN_APP_MARKERS)
  );
}

function isAndroidInApp(userAgent: string): boolean {
  return (
    /Android/.test(userAgent) &&
    (ANDROID_WEBVIEW.test(userAgent) || matches(userAgent, IN_APP_MARKERS))
  );
}

export function homeScreenMode(device: Device, canPrompt: boolean): HomeScreenMode {
  if (device.standalone) return "skip";
  if (isIosDevice(device)) {
    return isSafari(device.userAgent) ? "ios" : { kind: "open_in", browser: "safari" };
  }
  if (isAndroidInApp(device.userAgent)) return { kind: "open_in", browser: "chrome" };
  if (canPrompt) return "prompt";
  if (/Android/.test(device.userAgent)) return "menu";
  return "skip";
}

export function currentDevice(): Device {
  return {
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    standalone:
      window.matchMedia?.("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true,
  };
}
