// The conversation's outline: the person's prompts, to see its shape and
// jump to one. Plain functions, tested in test/outline.test.js.

const MAX = 90;

/** A prompt as the outline shows it: its first line that says something, spaces made single, cut short. */
export function promptLine(text) {
  // Without a quote's marks: a prompt that starts by quoting reads as its words.
  const line = String(text ?? "").split("\n").map((l) => l.replace(/^\s*(?:>\s*)+/, "").replace(/\s+/g, " ").trim()).find((l) => l) ?? "";
  return line.length > MAX ? `${line.slice(0, MAX - 1).trimEnd()}…` : line;
}

/**
 * The prompts in `entries`, in order: [{ index, text, command }]. A prompt
 * that's only an image is "Image"; a slash command is shown as it was typed.
 */
export function outlineOf(entries) {
  const out = [];
  (entries ?? []).forEach((e, index) => {
    if (e?.kind !== "user") return;
    const text = promptLine(e.text) || ((e.images ?? []).length ? "Image" : "");
    if (text) out.push({ index, text, command: Boolean(e.command) });
  });
  return out;
}

/** The prompt the view is in: the last one at or before entry `top`; else the first. -1 for none. */
export function currentOf(items, top) {
  if (!items?.length) return -1;
  let at = 0;
  for (let i = 0; i < items.length; i++) {
    if (items[i].index <= top) at = i;
    else break;
  }
  return at;
}

/**
 * How to go to a prompt `distance` px from the top of a view `height` px
 * tall: "glide" (a smooth scroll) when it's near, within two and a half
 * views either way, else "fade" (out, there, in: a long scroll through
 * messages not drawn yet can't be smooth). Not drawn yet (null): "fade".
 */
export function jumpKind(distance, height) {
  if (distance == null || !Number.isFinite(distance) || !(height > 0)) return distance === 0 ? "glide" : "fade";
  return Math.abs(distance) <= height * 2.5 ? "glide" : "fade";
}
