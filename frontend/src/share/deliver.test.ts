import { afterEach, describe, expect, it, vi } from "vitest";
import { canShareFile, copyFile, shareFile } from "./deliver";

const file = new File(["png"], "speis-100.png", { type: "image/png" });

afterEach(() => vi.unstubAllGlobals());

describe("canShareFile", () => {
  it("needs a share sheet that takes this file", () => {
    vi.stubGlobal("navigator", {});
    expect(canShareFile(file)).toBe(false);
    // Desktop Safari before 15 and some WebViews share text only.
    vi.stubGlobal("navigator", { share: vi.fn() });
    expect(canShareFile(file)).toBe(false);
    vi.stubGlobal("navigator", { share: vi.fn(), canShare: () => false });
    expect(canShareFile(file)).toBe(false);
    vi.stubGlobal("navigator", { share: vi.fn(), canShare: () => true });
    expect(canShareFile(file)).toBe(true);
  });
});

describe("shareFile", () => {
  const sharing = (share: () => Promise<void>) => {
    vi.stubGlobal("navigator", { share });
    return shareFile(file, "Hallo");
  };

  it("tells closing the share sheet from a share that failed", async () => {
    expect(await sharing(async () => undefined)).toBe("shared");
    expect(await sharing(() => Promise.reject(new DOMException("", "AbortError")))).toBe(
      "cancelled",
    );
    expect(await sharing(() => Promise.reject(new DOMException("", "NotAllowedError")))).toBe(
      "failed",
    );
  });
});

describe("copyFile", () => {
  const copying = (clipboard: object) => {
    vi.stubGlobal("navigator", { clipboard });
    vi.stubGlobal("ClipboardItem", class {});
    return copyFile(file, "in Worten");
  };
  const refuse = () => Promise.reject(new DOMException("", "NotAllowedError"));

  it("copies the picture, else the words, else says it could not", async () => {
    expect(await copying({ write: async () => undefined })).toBe("image");
    const writeText = vi.fn(async () => undefined);
    expect(await copying({ write: refuse, writeText })).toBe("text");
    expect(writeText).toHaveBeenCalledWith("in Worten");
    expect(await copying({ write: refuse, writeText: refuse })).toBe("failed");
  });
});
