import { describe, expect, it } from "vitest";
import { confirmRead, gateRead, openGate } from "./confirm";

function firstAccepted(frames: (string | null)[]): { code: string; frame: number } | null {
  let previous: string | null = null;
  for (const [frame, current] of frames.entries()) {
    const step = confirmRead(previous, current);
    if (step.accepted !== null) return { code: step.accepted, frame };
    previous = step.previous;
  }
  return null;
}

describe("confirmRead", () => {
  it("accepts a code on the second consecutive frame that reads it", () => {
    expect(firstAccepted([null, "4006381333931", "4006381333931"])).toEqual({
      code: "4006381333931",
      frame: 2,
    });
  });

  it("never accepts a single frame", () => {
    expect(firstAccepted(["4006381333931"])).toBeNull();
  });

  it("rejects two different codes in a row", () => {
    expect(firstAccepted(["4006381333931", "4006381333932", null])).toBeNull();
  });

  it("starts over when a frame in between reads nothing", () => {
    expect(firstAccepted(["4006381333931", null, "4006381333931"])).toBeNull();
  });

  it("accepts the code that repeats after a misread", () => {
    expect(firstAccepted(["4006381333932", "4006381333931", "4006381333931"])).toEqual({
      code: "4006381333931",
      frame: 2,
    });
  });
});

function acceptedAt(frames: [number, string | null][]): number[] {
  let gate = openGate;
  const accepted: number[] = [];
  for (const [now, current] of frames) {
    const step = gateRead(gate, current, now);
    gate = step.gate;
    if (step.accepted !== null) accepted.push(now);
  }
  return accepted;
}

describe("gateRead", () => {
  it("reads a package held in view once", () => {
    expect(
      acceptedAt([
        [0, "A"],
        [40, "A"],
        [80, "A"],
        [500, "A"],
        [1000, "A"],
        [1500, "A"],
      ]),
    ).toEqual([40]);
  });

  it("reads a held package once when the phone looks only now and then", () => {
    expect(
      acceptedAt([
        [0, "A"],
        [40, "A"],
        [2000, "A"],
        [2040, "A"],
      ]),
    ).toEqual([40]);
  });

  it("reads the same code again after it left the frame", () => {
    expect(
      acceptedAt([
        [0, "A"],
        [40, "A"],
        [80, null],
        [900, null],
        [940, "A"],
        [980, "A"],
      ]),
    ).toEqual([40, 980]);
  });

  it("reads a different code at once", () => {
    expect(
      acceptedAt([
        [0, "A"],
        [40, "A"],
        [80, "B"],
        [120, "B"],
      ]),
    ).toEqual([40, 120]);
  });
});
