import { describe, expect, it, vi } from "vitest";
import {
  createInstallStore,
  type Device,
  homeScreenMode,
  type InstallPromptEvent,
} from "./install";
import { manifest } from "./manifest";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const IPAD_AS_MAC =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36";
const ANDROID_FIREFOX = "Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0";
const DESKTOP_CHROME =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

const device = (userAgent: string, more: Partial<Device> = {}): Device => ({
  userAgent,
  maxTouchPoints: 0,
  standalone: false,
  ...more,
});

describe("homeScreenMode", () => {
  it("skips the step when Speis already runs from the Home Screen", () => {
    expect(homeScreenMode(device(ANDROID_CHROME, { standalone: true }), true)).toBe("skip");
    expect(homeScreenMode(device(IPHONE, { standalone: true }), false)).toBe("skip");
  });

  it("shows Safari's Share steps on an iPhone and on an iPad that reports a Mac", () => {
    expect(homeScreenMode(device(IPHONE), false)).toBe("ios");
    expect(homeScreenMode(device(IPAD_AS_MAC, { maxTouchPoints: 5 }), false)).toBe("ios");
    expect(homeScreenMode(device(IPAD_AS_MAC), false)).toBe("skip");
  });

  it("offers Chrome's prompt wherever Chrome sent one", () => {
    expect(homeScreenMode(device(ANDROID_CHROME), true)).toBe("prompt");
    expect(homeScreenMode(device(DESKTOP_CHROME), true)).toBe("prompt");
  });

  it("falls back to the browser menu on Android, and to nothing on a desktop", () => {
    expect(homeScreenMode(device(ANDROID_FIREFOX), false)).toBe("menu");
    expect(homeScreenMode(device(ANDROID_CHROME), false)).toBe("menu");
    expect(homeScreenMode(device(DESKTOP_CHROME), false)).toBe("skip");
  });
});

function promptEvent(outcome: "accepted" | "dismissed") {
  const prompt = vi.fn(async () => undefined);
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt,
    userChoice: Promise.resolve({ outcome }),
  }) as InstallPromptEvent;
  return { event, prompt };
}

describe("createInstallStore", () => {
  it("holds Chrome's prompt back and shows it on Install", async () => {
    const target = new EventTarget();
    const store = createInstallStore(target);
    const changed = vi.fn();
    store.subscribe(changed);
    const { event, prompt } = promptEvent("accepted");

    target.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(store.state()).toEqual({ canPrompt: true, installed: false });
    expect(changed).toHaveBeenCalled();
    expect(await store.install()).toBe("accepted");
    expect(prompt).toHaveBeenCalledOnce();
    expect(store.state()).toEqual({ canPrompt: false, installed: true });
    expect(await store.install()).toBe("unavailable");
  });

  it("drops a dismissed prompt, since Chrome allows each one only once", async () => {
    const target = new EventTarget();
    const store = createInstallStore(target);
    target.dispatchEvent(promptEvent("dismissed").event);

    expect(await store.install()).toBe("dismissed");
    expect(store.state()).toEqual({ canPrompt: false, installed: false });
  });

  it("counts an install from the browser's own menu", () => {
    const target = new EventTarget();
    const store = createInstallStore(target);
    target.dispatchEvent(promptEvent("accepted").event);

    target.dispatchEvent(new Event("appinstalled"));

    expect(store.state()).toEqual({ canPrompt: false, installed: true });
  });
});

describe("manifest", () => {
  it("meets Chrome's install criteria", () => {
    expect(manifest).toMatchObject({ id: "/", start_url: "/", display: "standalone" });
    expect(manifest.name).toBeTruthy();
    const sizes = (purpose?: string) =>
      manifest.icons
        .filter((i) => ("purpose" in i ? i.purpose : undefined) === purpose)
        .map((i) => i.sizes);
    expect(sizes()).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    expect(sizes("maskable")).toContain("512x512");
  });

  it("declares home-screen shortcuts and a receipt share target", () => {
    expect(manifest.shortcuts.map((s) => s.url)).toEqual([
      "/open/add",
      "/open/shopping",
      "/open/check",
    ]);
    expect(manifest.share_target).toEqual({
      action: "/share-target",
      method: "POST",
      enctype: "multipart/form-data",
      params: {
        files: [
          {
            name: "files",
            accept: ["application/pdf", ".pdf", "image/*"],
          },
        ],
      },
    });
  });
});
