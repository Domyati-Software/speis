/** The least width of a field that shows all of `value`, at any text size. Give it as `minWidth`.
 * A `ch` is the width of a digit, and few letters are wider on average. */
export const roomFor = (value: string) => `calc(${value.length}ch + 12px)`;

/** Keeps a typed number within the five digits that its field has room for: a longer one loses the
 * zeros in front of it, and never a digit that counts. */
export const withoutSpareZeros = (typed: string) =>
  typed.length > 5 ? typed.replace(/^0+(?=\d)/, "") : typed;
