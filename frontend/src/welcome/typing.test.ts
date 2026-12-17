import { expect, it } from "vitest";
import { groceries, typingFrames } from "./typing";

it.each(["en", "de"] as const)(
  "corrects each typo and the Speis cameo before counting 30 distinct items in %s",
  (language) => {
    const words = groceries[language];
    const frames = typingFrames(words);
    expect(new Set(words).size).toBe(30);
    expect(frames.filter((frame) => frame.error)).toHaveLength(4);
    expect(frames.filter((frame) => frame.text === "Speis")).toHaveLength(1);
    frames.forEach((frame, i) => {
      if (!frame.error && frame.text !== "Speis") return;
      if (frame.text === "Speis") expect(frame.completed).toBe(3);
      expect(frame.text).not.toBe(words[frame.completed]);
      expect(frames[i + 1]?.text).toBe(frame.text.slice(0, -1));
      const corrected = frames.slice(i + 1).find((next) => next.completed > frame.completed);
      expect(corrected?.text).toBe(words[frame.completed]);
    });
    const completed = frames.filter(
      (frame, i) => frame.completed > (frames[i - 1]?.completed ?? 0),
    );
    expect(completed.map((frame) => frame.text)).toEqual(words);
    expect(completed.at(-1)?.completed).toBe(30);
  },
);
