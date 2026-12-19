import { describe, expect, it } from "vitest";
import { localPath } from "./login";

describe("localPath", () => {
  it("accepts local paths on this origin", () => {
    expect(localPath("/")).toBe("/");
    expect(localPath("/h/123?tab=stock")).toBe("/h/123?tab=stock");
    expect(localPath("/invite/ABCD-1234")).toBe("/invite/ABCD-1234");
  });

  it("rejects redirects that leave the origin", () => {
    for (const bad of [
      "https://evil.example/",
      "//evil.example",
      "/\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "javascript:alert(1)",
      "relative/path",
      undefined,
    ]) {
      expect(localPath(bad)).toBeUndefined();
    }
  });
});
