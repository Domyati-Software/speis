const START = "\u2068";
const END = "\u2069";
/** All that touches a name, such as its quotes or a stop. A no-break space ties a word to it. */
const TIED = `((?:[^\\s${START}]|\u00a0)*)`;
const NAME = new RegExp(`${TIED}${START}([^${END}]*)${END}${TIED}`, "g");

/**
 * Marks a name someone gave a food, a place, a person or a home, for a message in a toast. A
 * household can use all the letters it likes there, and the words that say what happened stay
 * readable: only the name is cut.
 */
export const nameIn = (name: string) => `${START}${name}${END}`;

/** A message, with each marked name on one line that ends in "…" when it is too long. It stays one
 * run of text, so copying it adds no line breaks. */
export function Message({ text }: { text: string }) {
  const parts = [];
  let from = 0;
  for (const match of text.matchAll(NAME)) {
    const [all, before, name, after = ""] = match;
    parts.push(
      text.slice(from, match.index),
      <span key={match.index} className="whitespace-nowrap">
        <span
          style={{ maxWidth: `calc(100% - ${after.length}ch)` }}
          className="inline-block truncate align-bottom"
        >
          {before}
          <bdi>{name}</bdi>
        </span>
        {after}
      </span>,
    );
    from = match.index + all.length;
  }
  return [...parts, text.slice(from)];
}
