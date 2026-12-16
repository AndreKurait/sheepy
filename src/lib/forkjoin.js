// A Claude Code fork's log holds its parent's conversation only from the
// parent's last compaction: it begins with a few bookkeeping records, then
// the compaction's own record, copied from the parent's log with its id.
// Where that record is in the parent's log is where the fork's history
// joins it: everything before is the parent's earlier conversation, shown
// in the fork (view only) once its own log is all loaded.

const ID = /^[0-9a-fA-F][0-9a-fA-F-]{7,63}$/;

/**
 * The id of the compaction record a fork's log begins with, from its first
 * lines ({ line } from offset 0, oldest first); null when the log begins
 * with the conversation itself (the parent was never compacted, or it's no
 * fork), or the first lines aren't there.
 */
export function forkBoundary(lines, look = 60) {
  for (const l of (lines ?? []).slice(0, look)) {
    let d;
    try { d = JSON.parse(l?.line ?? ""); } catch { continue; }
    if (!d || typeof d !== "object") continue;
    if (d.type === "system" && d.subtype === "compact_boundary") return typeof d.uuid === "string" && ID.test(d.uuid) ? d.uuid : null;
    // The conversation began without one.
    if (d.type === "user" || d.type === "assistant") return null;
  }
  return null;
}

/** The parent's log beside the fork's (the same project folder); null for an id that's no session's. */
export function parentLog(file, parent) {
  if (typeof file !== "string" || typeof parent !== "string" || !ID.test(parent)) return null;
  const cut = file.lastIndexOf("/");
  if (cut < 0 || !file.endsWith(".jsonl")) return null;
  const log = `${file.slice(0, cut)}/${parent}.jsonl`;
  return log === file ? null : log;
}

/** Lines of the parent's log as the fork's: before its own, offsets below 0. */
export function asEarlier(lines, end) {
  return (lines ?? []).map((l) => ({ ...l, at: l.at - end }));
}
