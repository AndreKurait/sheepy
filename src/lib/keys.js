// Keyboard shortcuts: which keys run which action, as each person sets them.
// A shortcut is written "shift+cmd+f": its modifiers in the Mac's order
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
  // The = key is shown as Mac menus show zoom in: ⌘+.
  "=": "+",
};
// "+" typed without ⇧ (the number pad's, or a German or Nordic keyboard's
// own + key) is the key a US keyboard has "=" and "+" on: a shortcut on it
// is written with "=", whichever way the keyboard reaches it.
const PLUS = "+";
const PLUS_KEY = "=";
// The key under the finger, for when what it types changed (⇧ and ⌥ turn
// "1" into "!" and "f" into "ƒ"): a US layout's character for each.
const CODES = {
  Backquote: "`", Minus: "-", Equal: "=", BracketLeft: "[", BracketRight: "]", Backslash: "\\",
  Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/",
};
const MOD_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "OS", "Hyper", "Super"]);

/**
 * The actions a shortcut can run: { id, title, group, keys }. `keys`: the
 * default shortcuts. An id that's also a command in the palette
 * (lib/commands.js) runs that command, and has its title and group.
 */
export const ACTIONS = [
  { id: "palette", title: "Show commands", group: "General", keys: ["cmd+k"] },
  { id: "shortcuts", title: "Keyboard shortcuts…", group: "Help", keys: ["cmd+/"] },
  { id: "new", title: "New session…", group: "Sessions", keys: ["cmd+n"] },
  { id: "search", title: "Search conversations…", group: "Search", keys: ["shift+cmd+f"] },
  { id: "archived", title: "Archived sessions…", group: "Sessions", keys: [] },
  { id: "find", title: "Find in this conversation", group: "Search", keys: ["cmd+f"] },
  // As the find bar's Enter (up, to older messages) and ⇧Enter (down).
  { id: "find-next", title: "Find the match above", group: "Search", keys: ["cmd+g"] },
  { id: "find-previous", title: "Find the match below", group: "Search", keys: ["shift+cmd+g"] },
  { id: "previous-session", title: "Previous session", group: "Go to", keys: ["ctrl+shift+tab", "shift+cmd+["] },
  { id: "next-session", title: "Next session", group: "Go to", keys: ["ctrl+tab", "shift+cmd+]"] },
  { id: "next-unread", title: "Next unread session", group: "Go to", keys: ["alt+cmd+a"] },
  { id: "previous-unread", title: "Previous unread session", group: "Go to", keys: [] },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `session-${n}`, title: `Session ${n} in the sidebar`, group: "Go to", keys: [`cmd+${n}`] })),
  { id: "session-9", title: "Last session in the sidebar", group: "Go to", keys: ["cmd+9"] },
  { id: "back", title: "Back", group: "View", keys: ["cmd+["] },
  { id: "forward", title: "Forward", group: "View", keys: ["cmd+]"] },
  { id: "focus-message", title: "Type a message", group: "Sessions", keys: [] },
  { id: "stop", title: "Stop the agent", group: "Sessions", keys: ["cmd+."] },
  { id: "mark-unread", title: "Mark this session as unread", group: "Sessions", keys: ["shift+cmd+u"] },
  { id: "mark-all-read", title: "Mark all sessions as read", group: "Sessions", keys: ["shift+escape"] },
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
 * Shortcuts that mean something to macOS or to every Mac app, which Sheepy
 * won't take: setting one is refused with this reason. Some never reach
 * Sheepy at all, as macOS takes them first (the screenshots, ⌃← and ⌃→).
 */
export const RESERVED = {
  "cmd+q": "quits Sheepy", "cmd+w": "closes the window", "cmd+h": "hides Sheepy", "alt+cmd+h": "hides the other apps",
  "cmd+m": "minimizes the window", "ctrl+cmd+f": "makes the window full screen", "cmd+tab": "switches apps",
  "cmd+space": "opens Spotlight", "cmd+`": "switches windows", "ctrl+space": "switches the input language",
  "ctrl+up": "opens Mission Control", "ctrl+down": "shows the app's windows", "alt+cmd+escape": "force quits apps",
  "cmd+c": "copies", "cmd+v": "pastes", "cmd+x": "cuts", "cmd+a": "selects all", "cmd+z": "undoes", "shift+cmd+z": "redoes", "shift+cmd+/": "opens the Help menu",
  "shift+cmd+3": "takes a screenshot", "shift+cmd+4": "takes a screenshot of part of the screen", "shift+cmd+5": "opens the screenshot tools",
  "ctrl+cmd+q": "locks the screen", "shift+cmd+q": "logs out", "alt+cmd+d": "shows or hides the Dock",
  "ctrl+left": "moves to the space on the left", "ctrl+right": "moves to the space on the right",
};

/**
 * Keys that edit text in every Mac text field, and the message box's own:
 * refused, because shortcuts with ⌘ or ⌃ run while the person types.
 */
export const TEXT_EDITING = {
  "cmd+left": "moves to the start of the line", "cmd+right": "moves to the end of the line",
  "cmd+up": "moves to the start of the text", "cmd+down": "moves to the end of the text", "cmd+backspace": "deletes to the start of the line",
  "ctrl+a": "moves to the start of the line", "ctrl+e": "moves to the end of the line", "ctrl+k": "deletes to the end of the line",
  "ctrl+y": "puts back what ⌃K deleted", "ctrl+n": "moves down a line", "ctrl+p": "moves up a line",
  "ctrl+f": "moves forward a letter", "ctrl+b": "moves back a letter", "ctrl+d": "deletes the letter after",
  "ctrl+h": "deletes the letter before", "ctrl+t": "swaps two letters", "ctrl+o": "opens a new line",
  "cmd+b": "makes text bold in the message box", "cmd+i": "makes text italic in the message box", "cmd+e": "makes text code in the message box",
};

// Keys for typing and closing things, refused on their own, and the ones
// for moving around (the focus, a selection, a resize handle's ⇧ steps),
// refused with ⇧ alone too.
const TYPING_KEYS = ["escape", "enter", "backspace", "delete", "space"];
const MOVING_KEYS = ["tab", "up", "down", "left", "right", "home", "end", "pageup", "pagedown"];

/** The shortcut a key press makes ("shift+cmd+f"), or null for a modifier on its own. */
export function chordOf(e) {
  if (!e || MOD_KEYS.has(e.key)) return null;
  const key = keyName(e);
  if (!key) return null;
  const mods = MODS.filter((m) => (m === "ctrl" ? e.ctrlKey : m === "alt" ? e.altKey : m === "shift" ? e.shiftKey : e.metaKey));
  return [...mods, key].join("+");
}

function keyName(e) {
  const k = String(e.key ?? "");
  const code = String(e.code ?? "");
  if (NAMED[k]) return NAMED[k];
  // ⌥Space types a no-break space.
  if (code === "Space") return "space";
  if (/^F([1-9]|1[0-9])$/.test(k)) return k.toLowerCase();
  // What the key types, when that's plain: the person's own layout. With
  // ⇧ or ⌥ it types something else, so the key itself is read instead.
  if (k.length === 1 && /[a-z0-9]/i.test(k) && !e.altKey) return k.toLowerCase();
  if (k.length === 1 && /[!-~]/.test(k) && !/[a-z0-9]/i.test(k) && !e.shiftKey && !e.altKey) return k === PLUS ? PLUS_KEY : k;
  const m = /^(?:Key([A-Z])|Digit([0-9])|Numpad([0-9]))$/.exec(code);
  if (m) return (m[1] ?? m[2] ?? m[3]).toLowerCase();
  if (CODES[code]) return CODES[code];
  if (k.length === 1 && /[!-~]/.test(k)) return k.toLowerCase();
  return null;
}

/** A shortcut made tidy ("Shift+Cmd+F" → "shift+cmd+f"), or null if it isn't one. */
export function normalChord(text) {
  const parts = String(text ?? "").toLowerCase().split("+");
  // "cmd++": the plus key.
  if (parts.length > 1 && parts[parts.length - 1] === "" && parts[parts.length - 2] === "") parts.splice(-2, 2, PLUS_KEY);
  const key = parts.pop();
  const mods = new Set();
  for (const m of parts) {
    if (!MODS.includes(m) || mods.has(m)) return null;
    mods.add(m);
  }
  if (!key || !isKey(key)) return null;
  return [...MODS.filter((m) => mods.has(m)), key].join("+");
}

function isKey(k) {
  return Object.values(NAMED).includes(k) || /^f([1-9]|1[0-9])$/.test(k) || (k.length === 1 && /[!-~]/.test(k) && !/[A-Z]/.test(k));
}

/** How a shortcut is shown: "shift+cmd+f" → "⇧⌘F". */
export function formatChord(chord) {
  if (!chord) return "";
  const parts = chord.split("+");
  const key = parts.pop();
  return parts.map((m) => MOD_SIGN[m] ?? "").join("") + (NAMED_SIGN[key] ?? key.toUpperCase());
}

/** " (⇧⌘F)" for a title: an action's first shortcut, or nothing when it has none. `keys`: from keysOf. */
export function shortcutHint(keys, id) {
  const k = keys[id]?.[0];
  return k ? ` (${formatChord(k)})` : "";
}

/** @typedef {Record<string, string[]>} Keys Each action's shortcuts, by action id. */

/**
 * A person's changes from what was stored: { [action]: [shortcut, …] }.
 * Only actions in `known` are kept, since a later Sheepy can drop a theme
 * or a command, and a kept one would take its key for nothing. Shortcuts
 * are kept only if setting them now would be allowed.
 * @param {string | null} stored
 * @param {Set<string>} known the ids of ACTIONS and of the palette's commands
 * @returns {Keys}
 */
export function parseKeys(stored, known) {
  let v = null;
  try { v = JSON.parse(stored ?? "null"); } catch { v = null; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  /** @type {Keys} */
  const out = {};
  for (const [id, keys] of Object.entries(v)) {
    if (!known.has(id) || !Array.isArray(keys)) continue;
    out[id] = [...new Set(keys.map(normalChord).filter((c) => c && !refusal(c)))];
  }
  return out;
}

/**
 * Each action's shortcuts now: the defaults, with a person's changes over
 * them. A default that a person gave to another action gives way: a later
 * Sheepy's new default never takes a shortcut someone chose.
 * @param {Keys} changes
 * @param {{ id: string, keys: string[] }[]} [actions]
 * @returns {Keys}
 */
export function keysOf(changes, actions = ACTIONS) {
  const chosen = new Set(Object.values(changes ?? {}).flat());
  /** @type {Keys} */
  const out = {};
  for (const a of actions) out[a.id] = a.keys.filter((k) => !chosen.has(k));
  for (const [id, keys] of Object.entries(changes ?? {})) out[id] = keys;
  return out;
}

/** The action a shortcut runs, or null. `keys`: from keysOf. */
export function actionOf(chord, keys) {
  if (!chord) return null;
  for (const [id, list] of Object.entries(keys ?? {})) if (list.includes(chord)) return id;
  return null;
}

// The terminal panel's own shortcut, which runs in a terminal too.
const TERMINAL_CHORD = "ctrl+`";

/**
 * Whether a shortcut runs where its keys were pressed. The rule goes by the
 * keys, whatever action they run:
 * - "window" (nowhere that uses keys itself): every shortcut;
 * - "field" (a text field, or a dialog, a menu or the file viewer, which use
 *   plain keys and Esc themselves): shortcuts with ⌘ or ⌃ only;
 * - "terminal": shortcuts with ⌘, and ⌃` (the rest are the shell's keys).
 * @param {string | null} chord
 * @param {"window" | "field" | "terminal"} place
 */
export function runsAt(chord, place) {
  if (!chord) return false;
  const mods = chord.split("+").slice(0, -1);
  if (place === "terminal") return mods.includes("cmd") || chord === TERMINAL_CHORD;
  return place === "window" || mods.includes("cmd") || mods.includes("ctrl");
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

/** Why a shortcut can't be set (the Mac or typing needs it), or null when it can. */
export function refusal(chord) {
  if (RESERVED[chord]) return `${formatChord(chord)} ${RESERVED[chord]} in every Mac app.`;
  if (TEXT_EDITING[chord]) return `${formatChord(chord)} ${TEXT_EDITING[chord]} while you type.`;
  const [key, ...mods] = chord.split("+").reverse();
  const alone = !mods.length && (TYPING_KEYS.includes(key) || MOVING_KEYS.includes(key));
  const withShift = mods.length === 1 && mods[0] === "shift" && MOVING_KEYS.includes(key);
  if (alone || withShift) return `${formatChord(chord)} on its own is for typing, moving around and closing things. Add ⌘, ⌃ or ⌥.`;
  return null;
}

/**
 * Setting `chord` for action `id`: the changes after, or why it can't be.
 * The shortcut leaves any other action that had it (`took`: those actions),
 * since one shortcut runs one action. `replace`: the shortcut replaces the
 * action's others, instead of being added to them.
 * @param {Keys} changes
 * @param {string} id
 * @param {string} chord
 * @param {{ replace?: boolean, actions?: { id: string, keys: string[] }[] }} [options]
 * @returns {{ changes: Keys, took: string[], error?: undefined } | { error: string, changes?: undefined, took?: undefined }}
 */
export function setChord(changes, id, chord, { replace = true, actions = ACTIONS } = {}) {
  const c = normalChord(chord);
  if (!c) return { error: "That isn't a shortcut." };
  const why = refusal(c);
  if (why) return { error: why };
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
 * Changes the same as the defaults (in any order) are dropped, so later defaults still reach the person.
 * @param {Keys} changes
 * @param {{ id: string, keys: string[] }[]} actions
 * @returns {Keys}
 */
function tidy(changes, actions) {
  /** @type {Keys} */
  const out = {};
  for (const [id, keys] of Object.entries(changes)) {
    const d = actions.find((a) => a.id === id)?.keys ?? [];
    if (keys.length === d.length && keys.every((k) => d.includes(k))) continue;
    out[id] = keys;
  }
  return out;
}

/** Whether an action's shortcuts differ from its defaults. */
export function changed(changes, id) {
  return Object.prototype.hasOwnProperty.call(changes ?? {}, id);
}

/**
 * The actions for the shortcuts list, filtered by title or shortcut ("cmd k", "⌘K", "sidebar").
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
