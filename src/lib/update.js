// When Sheepy asks GitHub for a newer release: at start, every hour, and
// when its window comes to the front if the last ask was a while ago (a Mac
// that slept, or Sheepy left in the background). GitHub allows 60 asks an
// hour without an account; this makes at most 5.

export const UPDATE_EVERY = 60 * 60 * 1000;
export const UPDATE_ON_FOCUS = 15 * 60 * 1000;

/** Whether to ask again on focus: `last` (ms, 0 for never) long enough before `now`. */
export function checkDue(last, now, gap = UPDATE_ON_FOCUS) {
  if (!Number.isFinite(last) || last <= 0) return true;
  if (!Number.isFinite(now)) return false;
  // A clock set back: ask, rather than wait for it to catch up.
  return now < last || now - last >= gap;
}
