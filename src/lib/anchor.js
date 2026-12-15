// Where a comment's quote is in a document, found again after the document
// changes, as the W3C's TextQuoteSelector finds it: the quote itself, with
// the text just before and after it (prefix, suffix) to choose among
// repeats. A quote that's no longer there is stale. And where the comment
// cards go beside the document. Plain functions over the document's text
// as one string (the viewer's rendered text), tested in test/anchor.test.js.

/** How much text before and after a quote is kept to tell repeats apart. */
export const CONTEXT = 32;

const SPACE = /\s/;

/**
 * Text with each run of white space as one space, ends trimmed, and where
 * each of its characters was in the original (`at`), so a match in it can
 * be mapped back. Line breaks and indents differ between how a quote was
 * selected and how a document is drawn; words don't.
 */
export function squash(text) {
  const s = String(text ?? "");
  let out = "";
  const at = [];
  let space = false;
  for (let i = 0; i < s.length; i += 1) {
    if (SPACE.test(s[i])) { space = out.length > 0; continue; }
    if (space) { out += " "; at.push(i - 1); space = false; }
    out += s[i];
    at.push(i);
  }
  return { text: out, at };
}

/**
 * A selection of `full` (start to end) as an anchor: its quote, trimmed of
 * white space at its ends, and the text around it. null for nothing but
 * white space.
 */
export function describe(full, start, end, context = CONTEXT) {
  const s = String(full ?? "");
  let a = Math.max(0, Math.min(start, end)), b = Math.min(s.length, Math.max(start, end));
  while (a < b && SPACE.test(s[a])) a += 1;
  while (b > a && SPACE.test(s[b - 1])) b -= 1;
  if (a >= b) return null;
  const before = squash(s.slice(Math.max(0, a - context * 3), a)).text;
  const after = squash(s.slice(b, b + context * 3)).text;
  return { quote: s.slice(a, b), prefix: before.slice(-context), suffix: after.slice(0, context), start: a, end: b };
}

// Markdown an agent may have typed into a quote that the drawn document
// doesn't show: emphasis, code marks, a link's address, a heading's or a
// list's or a quote's mark at the start of a line.
function unmark(q) {
  return String(q)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|\n)\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/g, "$1")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,;:!?]|$)/g, "$1$2");
}

// Every place `q` is in `hay`.
function every(hay, q) {
  const out = [];
  if (!q) return out;
  for (let i = hay.indexOf(q); i >= 0; i = hay.indexOf(q, i + 1)) out.push(i);
  return out;
}

// How many characters two strings share at their ends (`fromEnd`) or starts.
function shared(a, b, fromEnd) {
  let n = 0;
  const m = Math.min(a.length, b.length);
  while (n < m && (fromEnd ? a[a.length - 1 - n] === b[b.length - 1 - n] : a[n] === b[n])) n += 1;
  return n;
}

/**
 * Where an anchor's quote is in `full` now: { start, end } (offsets in
 * `full`), or null when it's gone (stale). White space doesn't matter;
 * among several matches, the one whose surroundings best match its prefix
 * and suffix wins, then the one nearest `near` (where it was), then the
 * first. A quote with Markdown in it (an agent's) is looked for as drawn
 * too.
 * @param {string} full
 * @param {{ quote?: string, prefix?: string, suffix?: string }} anchor
 * @param {number | null} [near]
 */
export function locate(full, anchor, near = null) {
  const quote = String(anchor?.quote ?? "");
  const hay = squash(full);
  for (const q of [squash(quote).text, squash(unmark(quote)).text]) {
    if (!q) continue;
    const hits = every(hay.text, q);
    if (!hits.length) continue;
    const prefix = squash(anchor?.prefix ?? "").text;
    const suffix = squash(anchor?.suffix ?? "").text;
    let best = null;
    for (const i of hits) {
      const before = hay.text.slice(Math.max(0, i - prefix.length - 1), i).trimEnd();
      const after = hay.text.slice(i + q.length, i + q.length + suffix.length + 1).trimStart();
      const score = shared(before, prefix.trimEnd(), true) + shared(after, suffix.trimStart(), false);
      const start = hay.at[i];
      const distance = near == null ? 0 : Math.abs(start - near);
      if (!best || score > best.score || (score === best.score && distance < best.distance)) {
        best = { score, distance, start, end: hay.at[i + q.length - 1] + 1 };
      }
    }
    return { start: best.start, end: best.end };
  }
  return null;
}

/**
 * Every thread's place in `full`: { [id]: { start, end } | null }. null
 * for a thread whose quote is gone (stale); a thread with no quote (about
 * the whole document) isn't in it. `was`: the places found before, so a
 * repeated quote stays where it was.
 */
export function anchorAll(full, threads, was = {}) {
  const out = {};
  for (const t of threads ?? []) {
    if (!String(t?.quote ?? "").trim()) continue;
    out[t.id] = locate(full, t, was?.[t.id]?.start ?? null);
  }
  return out;
}

/** The last heading at or before an offset: its text, or null. `headings`: [{ at, text }] in order. */
export function headingAt(headings, offset) {
  let found = null;
  for (const h of headings ?? []) {
    if (h.at > offset) break;
    found = h.text;
  }
  return found;
}

/**
 * Where the cards go in the margin: each as near as it can be to its
 * highlight (`want`, its top) without two overlapping, `gap` apart. The
 * focused card is exactly at its highlight, the ones above it moved up
 * and the ones below moved down; none above `min`. `cards`: [{ id, want,
 * height }]. Returns { [id]: top }.
 * @param {{ id: string, want: number, height: number }[]} cards
 * @param {string | null} [focused]
 * @param {number} [gap]
 * @param {number} [min]
 * @returns {Record<string, number>}
 */
export function stackCards(cards, focused = null, gap = 8, min = 0) {
  const list = [...(cards ?? [])].map((c, i) => ({ ...c, i })).sort((a, b) => a.want - b.want || a.i - b.i);
  const tops = list.map((c) => Math.max(min, c.want));
  const f = list.findIndex((c) => c.id === focused);
  const from = Math.max(0, f);
  for (let k = from + 1; k < list.length; k += 1) tops[k] = Math.max(tops[k], tops[k - 1] + list[k - 1].height + gap);
  if (f > 0) {
    for (let k = f - 1; k >= 0; k -= 1) tops[k] = Math.min(tops[k], tops[k + 1] - list[k].height - gap);
    // Pushed past the top: everything moves down from there instead.
    if (tops[0] < min) {
      tops[0] = min;
      for (let k = 1; k < list.length; k += 1) tops[k] = Math.max(tops[k], tops[k - 1] + list[k - 1].height + gap);
    }
  }
  return Object.fromEntries(list.map((c, k) => [c.id, Math.round(tops[k])]));
}
