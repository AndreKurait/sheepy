// The folders an agent worked in during a conversation: where it ran
// commands (`cd`, `pushd`, `git -C`, Codex's `workdir`) and the folders of
// the files it read or changed by their full path. A relative path it
// writes in a message may be from one of them rather than from the
// session's folder (another checkout it reviewed, say), so the viewer looks
// there too when the file isn't in the session's folder. Plain functions,
// tested in test/workplaces.test.js.

import { dirName, resolvePath } from "./artifacts.js";

/** How many folders a conversation remembers (the most recent ones). */
export const MOST_PLACES = 24;

// A path as a shell command has it: quoted, or up to a space or an operator.
const ARG = String.raw`(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|()<>"']+))`;
const MOVES = new RegExp(String.raw`(?:^|[\s;&|(])(?:cd|pushd)\s+${ARG}|(?:^|[\s;&|(])git\s+-C\s+${ARG}`, "g");
// Codex's patches name the files they change.
const PATCHED = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;

const full = (p) => typeof p === "string" && (p.startsWith("/") || p === "~" || p.startsWith("~/"));
// A path worth keeping: a real one, not a variable, a pattern or a sub-shell.
const plain = (p) => typeof p === "string" && p !== "" && !/[$`*?[\]{}\n]/.test(p);

/**
 * The full paths of the folders a tool call's input worked in, in the order
 * it names them. Relative `cd`s count from a full one before them in the
 * same command; on their own they're left out (where they started isn't
 * known here).
 */
export function placesOf(input) {
  let v = input;
  if (typeof v === "string") {
    try { v = JSON.parse(v); } catch { return patched(v); }
  }
  if (!v || typeof v !== "object") return [];
  const out = [];
  const add = (p) => { if (plain(p) && full(p)) out.push(resolvePath(p, null)); };
  for (const k of ["workdir", "cwd"]) add(v[k]);
  const c = v.command ?? v.cmd;
  const command = typeof c === "string" ? c : Array.isArray(c) && c.every((x) => typeof x === "string") ? c.join(" ") : null;
  if (command) {
    let here = full(v.workdir) ? v.workdir : full(v.cwd) ? v.cwd : null;
    for (const m of command.matchAll(MOVES)) {
      const p = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6];
      if (!plain(p) || p === "-") continue;
      const at = full(p) ? resolvePath(p, null) : here ? resolvePath(p, here) : null;
      if (!at) continue;
      out.push(at);
      // `git -C` doesn't move the shell; `cd` and `pushd` do.
      if (m[4] == null && m[5] == null && m[6] == null) here = at;
    }
  }
  for (const k of ["file_path", "notebook_path"]) if (plain(v[k]) && full(v[k])) add(dirName(v[k]));
  if (plain(v.path) && full(v.path)) add(v.path);
  if (typeof v.input === "string") out.push(...patched(v.input));
  return out.filter((p) => p && p !== "/" && p !== "~");
}

function patched(text) {
  const out = [];
  for (const m of String(text).matchAll(PATCHED)) {
    const p = m[1].trim();
    if (plain(p) && full(p)) out.push(dirName(resolvePath(p, null)));
  }
  return out.filter((p) => p && p !== "/" && p !== "~");
}

/** `list` (oldest first) with `found` added as the most recent, each once, the newest MOST_PLACES. */
export function addPlaces(list, found) {
  if (!found?.length) return list;
  const next = list.filter((p) => !found.includes(p));
  for (const p of found) if (!next.includes(p)) next.push(p);
  return next.length > MOST_PLACES ? next.slice(-MOST_PLACES) : next;
}

/**
 * Where to look for a file the agent named by a relative path: the folders
 * it worked in, the most recent first, then the session's own `folder`.
 */
export function searchOrder(places, folder) {
  const out = [];
  for (const p of [...(places ?? [])].reverse()) if (p && !out.includes(p)) out.push(p);
  const f = String(folder ?? "").replace(/\/+$/, "");
  if (f && f !== "/" && f !== "~") {
    const at = out.indexOf(f);
    if (at >= 0) out.splice(at, 1);
    out.push(f);
  }
  return out;
}
