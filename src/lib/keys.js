// Keyboard shortcuts: which keys run which action, as each person sets them.
// A shortcut is written "cmd+shift+f": its modifiers in the Mac's order
// (ctrl, alt, shift, cmd), then the key. The defaults are in ACTIONS; a
// person's changes are kept apart from them (only what differs), so a
// later Sheepy's new defaults still reach them. Plain functions, tested in
// test/keys.test.js.

const MODS = ["ctrl", "alt", "shift", "cmd"];
const MOD_SIGN = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘" };
const NAMED = {
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
  Enter: "enter", Escape: "escape", Tab: "tab", " ": "space", Backspace: "backspace", Delete: "delete",
  Home: "home", End: "end", PageUp: "pageup", PageDown: "pagedown",
};
const NAMED_SIGN = {
  up: "↑", down: "↓", left: "←", right: "→", enter: "↩", escape: "Esc", tab: "⇥", space: "Space",
  backspace: "⌫", delete: "⌦", home: "↖", end: "↘", pageup: "⇞", pagedown: "⇟",
};
// The key under the finger, for when what it types changed (⇧ and ⌥ turn
// "1" into "!" and "f" into "ƒ"): a US layout's character for each.
const CODES = {
  Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/",
};
const MOD_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS", "Hyper", "Super"]);

/**
 * The actions a shortcut can run: { id, title, group, keys, typing? }.
 * `keys`: the default shortcuts. `typing`: it runs while the person types
 * in a text field too (shortcuts with ⌘ or ⌃ always do; others don't, so
 * they don't take keys from the message box). An id that's also a command
 * in the palette (lib/commands.js) runs that command.
 */
export const ACTIONS = [
  { id: "palette", title: "Show commands", group: "General", keys: ["cmd+k"] },
  { id: "shortcuts", title: "Keyboard shortcuts…", group: "General", keys: ["cmd+/"] },
  { id: "new", title: "New session…", group: "Sessions", keys: ["cmd+n"] },
  { id: "search", title: "Search conversations…", group: "Search", keys: ["shift+cmd+f"] },
  { id: "archived", title: "Archived sessions…", group: "Search", keys: [] },
  { id: "find", title: "Find in this conversation", group: "Search", keys: ["cmd+f"] },
  { id: "find-next", title: "Find the next match", group: "Search", keys: ["cmd+g"] },
  { id: "find-previous", title: "Find the previous match", group: "Search", keys: ["shift+cmd+g"] },
  { id: "previous-session", title: "Previous session", group: "Go to", keys: ["ctrl+shift+tab", "shift+cmd+["] },
  { id: "next-session", title: "Next session", group: "Go to", keys: ["ctrl+tab", "shift+cmd+]"] },
  { id: "next-unread", title: "Next unread session", group: "Go to", keys: ["alt+cmd+a"] },
  { id: "previous-unread", title: "Previous unread session", group: "Go to", keys: [] },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `session-${n}`, title: `Session ${n} in the sidebar`, group: "Go to", keys: [`cmd+${n}`] })),
  { id: "session-9", title: "Last session in the sidebar", group: "Go to", keys: ["cmd+9"] },
  { id: "back", title: "Back", group: "Go to", keys: ["cmd+["] },
  { id: "forward", title: "Forward", group: "Go to", keys: ["cmd+]"] },
  { id: "focus-message", title: "Type a message", group: "Sessions", keys: [] },
  { id: "stop", title: "Stop the agent", group: "Sessions", keys: ["cmd+."] },
  { id: "mark-unread", title: "Mark this session as unread", group: "Sessions", keys: ["shift+cmd+u"] },
  { id: "mark-all-read", title: "Mark all sessions as read", group: "Sessions", keys: ["shift+escape"], typing: true },
  { id: "fork-session", title: "Fork this session", group: "Sessions", keys: [] },
  { id: "restart-session", title: "Restart this session", group: "Sessions", keys: [] },
  { id: "close-session", title: "Close this session…", group: "Sessions", keys: [] },
  { id: "close-group", title: "Close this session's group…", group: "Sessions", keys: [] },
  { id: "move-to-chat", title: "Move this session to Sheepy's chat", group: "Sessions", keys: [] },
  { id: "move-to-terminal", title: "Move this session to a terminal", group: "Sessions", keys: [] },
  { id: "agent-settings", title: "Agent settings…", group: "Sessions", keys: ["cmd+,"] },
  { id: "sidebar", title: "Show or hide the sidebar", group: "View", keys: ["ctrl+cmd+s", "shift+cmd+s"] },
  { id: "shell", title: "Show or hide the terminal", group: "View", keys: ["ctrl+`"] },
  { id: "zoom-in", title: "Zoom in", group: "View", keys: ["cmd+=", "shift+cmd+="] },
  { id: "zoom-out", title: "Zoom out", group: "View", keys: ["cmd+-"] },
  { id: "zoom-reset", title: "Actual size", group: "View", keys: ["cmd+0"] },
  { id: "reload", title: "Reload window", group: "Help", keys: ["cmd+r"] },
  { id: "restart", title: "Restart Sheepy", group: "Help", keys: [] },
  { id: "logs", title: "Show logs", group: "Help", keys: [] },
  { id: "timings", title: "How long things take…", group: "Help", keys: [] },
  { id: "setup", title: "Check setup…", group: "Help", keys: [] },
];

/**
 * Shortcuts that mean something to macOS or to every Mac app's text
 * editing, which Sheepy won't take: setting one is refused with this reason.
 */
export const RESERVED = {
  "cmd+q": "quits Sheepy", "cmd+w": "closes the window", "cmd+h": "hides Sheepy", "alt+cmd+h": "hides the other apps",
  "cmd+m": "minimizes the window", "ctrl+cmd+f": "makes the window full screen", "cmd+tab": "switches apps",
  "cmd+space": "opens Spotlight", "cmd+`": "switches windows", "ctrl+space": "switches the input language",
  "ctrl+up": "opens Mission Control", "ctrl+down": "shows the app's windows", "alt+cmd+escape": "force quits apps",
  "cmd+c": "copies", "cmd+v": "pastes", "cmd+x": "cuts", "cmd+a": "selects all", "cmd+z": "undoes", "shift+cmd+z": "redoes", "shift+cmd+/": "opens the Help menu",
};

/** The shortcut a key press makes ("cmd+shift+f"), or null for a modifier on its own. */
export function chordOf(e) {
  if (!e || MOD_KEYS.has(e.key)) return null;
  const key = keyName(e);
  if (!key) return null;
  const mods = MODS.filter((m) => (m === "ctrl" ? e.ctrlKey : m === "alt" ? e.altKey : m === "shift" ? e.shiftKey : e.metaKey));
  return [...mods, key].join("+");
}

function keyName(e) {
  const k = String(e.key ?? "");
  if (NAMED[k]) return NAMED[k];
  if (/^F([1-9]|1[0-9])$/.test(k)) return k.toLowerCase();
  // What the key types, when that's plain: the person's own layout. With
  // ⇧ or ⌥ it types something else, so the key itself is read instead.
  if (k.length === 1 && /[a-z0-9]/i.test(k) && !e.altKey) return k.toLowerCase();
  if (k.length === 1 && /[!-~]/.test(k) && !/[a-z0-9]/i.test(k) && !e.shiftKey && !e.altKey) return k;
  const code = String(e.code ?? "");
  const m = /^(?:Key([A-Z])|Digit([0-9])|Numpad([0-9]))$/.exec(code);
  if (m) return (m[1] ?? m[2] ?? m[3]).toLowerCase();
  if (CODES[code]) return CODES[code];
  if (k.length === 1 && /[!-~]/.test(k)) return k.toLowerCase();
  return null;
}

/** A shortcut made tidy ("Shift+Cmd+F" → "shift+cmd+f"), or null if it isn't one. */
export function normalChord(text) {
  const parts = String(text ?? "").toLowerCase().split("+");
  // "cmd++": a plus key.
  if (parts.length > 1 && parts[parts.length - 1] === "" && parts[parts.length - 2] === "") parts.splice(-2, 2, "=");
  const key = parts.pop();
  const alias = { command: "cmd", meta: "cmd", control: "ctrl", option: "alt", opt: "alt" };
  const mods = new Set();
  for (const p of parts) {
    const m = alias[p] ?? p;
    if (!MODS.includes(m) || mods.has(m)) return null;
    mods.add(m);
  }
  if (!key || !isKey(key)) return null;
  return [...MODS.filter((m) => mods.has(m)), key].join("+");
}

function isKey(k) {
  return Object.values(NAMED).includes(k) || /^f([1-9]|1[0-9])$/.test(k) || (k.length === 1 && /[!-~]/.test(k) && !/[A-Z]/.test(k));
}

/** How a shortcut is shown: "cmd+shift+f" → "⌘⇧F". */
export function formatChord(chord) {
  if (!chord) return "";
  const parts = chord.split("+");
  const key = parts.pop();
  const sign = NAMED_SIGN[key] ?? (key.length === 1 ? key.toUpperCase() : key.toUpperCase());
  return parts.map((m) => MOD_SIGN[m] ?? "").join("") + sign;
}

/** @typedef {Record<string, string[]>} Keys Each action's shortcuts, by action id. */

/**
 * A person's changes from what was stored: { [action]: [shortcut, …] }, unknown actions and shortcuts dropped.
 * @returns {Keys}
 */
export function parseKeys(stored) {
  let v = null;
  try { v = JSON.parse(stored ?? "null"); } catch { v = null; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  /** @type {Keys} */
  const out = {};
  for (const [id, keys] of Object.entries(v)) {
    if (!bindable(id) || !Array.isArray(keys)) continue;
    out[id] = [...new Set(keys.map(normalChord).filter(Boolean))];
  }
  return out;
}

/** Whether an action id can take a shortcut: one of ACTIONS, or a palette command (appearance, fonts…). */
export function bindable(id) {
  return typeof id === "string" && id.length > 0 && id.length < 80 && !id.startsWith("go:");
}

/**
 * Each action's shortcuts now: the defaults, with a person's changes over them.
 * @param {Keys} changes
 * @param {{ id: string, keys: string[] }[]} [actions]
 * @returns {Keys}
 */
export function keysOf(changes, actions = ACTIONS) {
  /** @type {Keys} */
  const out = {};
  for (const a of actions) out[a.id] = a.keys;
  for (const [id, keys] of Object.entries(changes ?? {})) out[id] = keys;
  return out;
}

/** The action a shortcut runs, or null. `keys`: from keysOf. */
export function actionOf(chord, keys) {
  if (!chord) return null;
  for (const [id, list] of Object.entries(keys ?? {})) if (list.includes(chord)) return id;
  return null;
}

/** Whether a shortcut runs while the person types (in the message box, a search box). */
export function runsWhileTyping(chord, action) {
  if (!chord) return false;
  const mods = chord.split("+").slice(0, -1);
  return mods.includes("cmd") || mods.includes("ctrl") || Boolean(ACTIONS.find((a) => a.id === action)?.typing);
}

/** Whether a key press is in a field the person types in. */
export function inTextField(el) {
  if (!el || typeof el !== "object") return false;
  const tag = String(el.tagName ?? "").toLowerCase();
  if (tag === "textarea" || el.isContentEditable) return true;
  if (tag !== "input") return false;
  const type = String(el.type ?? "text").toLowerCase();
  return !["button", "checkbox", "radio", "range", "submit", "reset", "color", "file"].includes(type);
}

/**
 * Setting `chord` for action `id`: the changes after, or why it can't be.
 * The shortcut leaves any other action that had it (`took`: those actions),
 * since one shortcut runs one action. `replace`: the shortcut replaces the
 * action's others, instead of being added to them.
 */
/**
 * @param {Keys} changes
 * @param {string} id
 * @param {string} chord
 * @param {{ replace?: boolean, actions?: { id: string, keys: string[] }[] }} [options]
 * @returns {{ changes: Keys, took: string[], error?: undefined } | { error: string, changes?: undefined, took?: undefined }}
 */
export function setChord(changes, id, chord, { replace = true, actions = ACTIONS } = {}) {
  const c = normalChord(chord);
  if (!c) return { error: "That isn't a shortcut." };
  if (RESERVED[c]) return { error: `${formatChord(c)} ${RESERVED[c]} in every Mac app.` };
  if (!c.includes("+") && ["escape", "enter", "tab", "backspace", "delete", "space"].includes(c)) {
    return { error: `${formatChord(c)} on its own is for typing and closing things. Add ⌘, ⌃ or ⌥.` };
  }
  const now = keysOf(changes, actions);
  const next = { ...changes };
  /** @type {string[]} */
  const took = [];
  for (const [other, list] of Object.entries(now)) {
    if (other !== id && list.includes(c)) { next[other] = list.filter((k) => k !== c); took.push(other); }
  }
  const mine = replace ? [c] : [...new Set([...(now[id] ?? []), c])];
  next[id] = mine;
  return { changes: tidy(next, actions), took };
}

/**
 * Removing one of an action's shortcuts.
 * @param {Keys} changes
 * @param {string} id
 * @param {string} chord
 * @param {{ id: string, keys: string[] }[]} [actions]
 * @returns {Keys}
 */
export function removeChord(changes, id, chord, actions = ACTIONS) {
  const now = keysOf(changes, actions);
  return tidy({ ...changes, [id]: (now[id] ?? []).filter((k) => k !== chord) }, actions);
}

/**
 * An action back to its default shortcuts; anything else that had one of them gives it up.
 * @param {Keys} changes
 * @param {string} id
 * @param {{ id: string, keys: string[] }[]} [actions]
 * @returns {Keys}
 */
export function resetAction(changes, id, actions = ACTIONS) {
  const defaults = actions.find((a) => a.id === id)?.keys ?? [];
  const next = { ...changes };
  delete next[id];
  const now = keysOf(next, actions);
  for (const [other, list] of Object.entries(now)) {
    if (other === id) continue;
    const kept = list.filter((k) => !defaults.includes(k));
    if (kept.length !== list.length) next[other] = kept;
  }
  return tidy(next, actions);
}

/**
 * Changes the same as the defaults are dropped, so later defaults still reach the person.
 * @param {Keys} changes
 * @param {{ id: string, keys: string[] }[]} actions
 * @returns {Keys}
 */
function tidy(changes, actions) {
  /** @type {Keys} */
  const out = {};
  for (const [id, keys] of Object.entries(changes)) {
    const d = actions.find((a) => a.id === id)?.keys ?? [];
    if (keys.length === d.length && keys.every((k, i) => k === d[i])) continue;
    out[id] = keys;
  }
  return out;
}

/** Whether an action's shortcuts differ from its defaults. */
export function changed(changes, id) {
  return Object.prototype.hasOwnProperty.call(changes ?? {}, id);
}

/** The actions for the shortcuts list, filtered by title or shortcut ("cmd k", "⌘K", "sidebar"). */
/**
 * @template {{ id: string, title: string, group: string }} A
 * @param {A[]} list
 * @param {Keys} keys
 * @param {string} q
 * @returns {A[]}
 */
export function filterActions(list, keys, q) {
  const words = String(q ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((a) => {
    const shown = (keys[a.id] ?? []).map((k) => `${k} ${formatChord(k).toLowerCase()}`).join(" ");
    const hay = `${a.title} ${a.group} ${shown}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
