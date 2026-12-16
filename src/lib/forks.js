// Forks: sessions started from another's conversation, so far or up to a
// message in it. Sheepy keeps which session is a fork of which
// (src-tauri/src/store.rs: forks); a fork's helper says so while it runs
// (`helper.fork`: the parent; `helper.forkAt`: the point), its own id
// coming once it has one (Claude Code: with its first message). Tested in
// test/forks.test.js.
import { sessionOfLog } from "./sessions.js";

const machineOf = (address) => (address?.includes("/") ? address.split("/")[0] : null);

/** A terminal's session id: its helper's, else its log's. */
export function sessionOf(t, logs = {}) {
  return t?.helper?.session ?? sessionOfLog(logs[t?.address]) ?? null;
}

/**
 * The links to keep ({ session, machine, parent, at, agent, cwd, title }):
 * forks whose helpers now know their own id, not kept yet. `records`: what
 * Sheepy remembers of sessions (by id), for the parent's name.
 */
export function newLinks(terms, forks = {}, records = {}) {
  const out = [];
  for (const t of terms ?? []) {
    const h = t?.helper;
    if (!h?.fork || !h.session || h.session === h.fork || forks[h.session]) continue;
    out.push({
      session: h.session,
      machine: machineOf(t.address),
      parent: h.fork,
      at: h.forkAt ?? null,
      agent: h.agent ?? null,
      cwd: t.foreground?.cwd ?? t.cwd ?? null,
      title: records[h.fork]?.title ?? null,
    });
  }
  return out;
}

/**
 * What `session` was forked from ({ parent, at, title, machine, cwd, agent }),
 * or null. A fork that has no id of its own yet is known by its helper.
 */
export function forkOf(session, terminal, forks = {}, records = {}) {
  const kept = session ? forks[session] : null;
  if (kept) return { parent: kept.parent, at: kept.at ?? null, title: records[kept.parent]?.title ?? kept.title ?? null,
    machine: kept.machine ?? null, cwd: kept.cwd ?? null, agent: kept.agent ?? null };
  const h = terminal?.helper;
  if (!h?.fork) return null;
  return { parent: h.fork, at: h.forkAt ?? null, title: records[h.fork]?.title ?? null,
    machine: machineOf(terminal.address), cwd: terminal.foreground?.cwd ?? terminal.cwd ?? null, agent: h.agent ?? null };
}

/** The addresses of the terminals running forks: their sidebar rows say so. */
export function forkedAddresses(terms, logs = {}, forks = {}) {
  const out = new Set();
  for (const t of terms ?? []) {
    if (t?.helper?.fork) { out.add(t.address); continue; }
    const s = sessionOf(t, logs);
    if (s && forks[s]) out.add(t.address);
  }
  return out;
}

/**
 * Where a fork's parent is open now (`open`: revive.js' openSessions, by
 * session id): its terminal's address, if it's on the fork's machine.
 */
export function parentAddress(link, open = {}) {
  const o = link ? open[link.parent] : null;
  return o && (o.machine ?? null) === (link.machine ?? null) ? o.address : null;
}
