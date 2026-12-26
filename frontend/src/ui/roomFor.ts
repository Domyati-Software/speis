/** The least width of a field that shows all of `value`, at any text size. Give it as `minWidth`.
 * A `ch` is the width of a digit, and few letters are wider on average. */
export const roomFor = (value: string) => `calc(${value.length}ch + 12px)`;
