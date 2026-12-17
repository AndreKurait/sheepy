import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACTIONS, RESERVED, chordOf, normalChord, formatChord, parseKeys, keysOf, actionOf, runsWhileTyping,
  inTextField, setChord, removeChord, resetAction, changed, filterActions, bindable,
} from "../src/lib/keys.js";
import { commandList } from "../src/lib/commands.js";

const press = (key, mods = {}, code) => ({ key, code, ...mods });
const run = (e, changes = {}) => actionOf(chordOf(e), keysOf(changes));

test("a key press becomes a shortcut, its modifiers in the Mac's order", () => {
  assert.equal(chordOf(press("k", { metaKey: true })), "cmd+k");
  assert.equal(chordOf(press("F", { metaKey: true, shiftKey: true })), "shift+cmd+f");
  assert.equal(chordOf(press("s", { metaKey: true, ctrlKey: true })), "ctrl+cmd+s");
  assert.equal(chordOf(press("S", { metaKey: true, ctrlKey: true })), "ctrl+cmd+s", "caps lock");
  assert.equal(chordOf(press("Tab", { ctrlKey: true, shiftKey: true })), "ctrl+shift+tab");
  assert.equal(chordOf(press("ArrowDown", { altKey: true })), "alt+down");
  assert.equal(chordOf(press("Escape", { shiftKey: true })), "shift+escape");
  assert.equal(chordOf(press("F5")), "f5");
  assert.equal(chordOf(press(",", { metaKey: true })), "cmd+,");
});

test("a key that types something else with ⇧ or ⌥ is read by where it is", () => {
  assert.equal(chordOf(press("{", { metaKey: true, shiftKey: true }, "BracketLeft")), "shift+cmd+[");
  assert.equal(chordOf(press("+", { metaKey: true, shiftKey: true }, "Equal")), "shift+cmd+=");
  assert.equal(chordOf(press("!", { metaKey: true, shiftKey: true }, "Digit1")), "shift+cmd+1");
  assert.equal(chordOf(press("å", { metaKey: true, altKey: true }, "KeyA")), "alt+cmd+a");
  assert.equal(chordOf(press("Dead", { ctrlKey: true }, "Backquote")), "ctrl+`", "a keyboard where ` is a dead key");
  assert.equal(chordOf(press("ö", { metaKey: true }, "BracketLeft")), "cmd+[", "a keyboard with other keys there");
  // A layout's own letters count as what they type: ⌘Z on a German keyboard is ⌘Z.
  assert.equal(chordOf(press("z", { metaKey: true }, "KeyY")), "cmd+z");
});

test("a modifier on its own, or nothing, isn't a shortcut", () => {
  for (const k of ["Shift", "Meta", "Control", "Alt", "CapsLock"]) assert.equal(chordOf(press(k, { metaKey: true })), null);
  assert.equal(chordOf(null), null);
  assert.equal(chordOf(press("Unidentified")), null);
});

test("every default shortcut is written the one way key presses are, and none is taken twice", () => {
  const seen = new Map();
  for (const a of ACTIONS) {
    for (const k of a.keys) {
      assert.equal(normalChord(k), k, `${a.id}: ${k}`);
      assert.ok(!RESERVED[k], `${a.id} takes ${k}, which ${RESERVED[k]}`);
      assert.ok(!seen.has(k), `${k}: ${seen.get(k)} and ${a.id}`);
      seen.set(k, a.id);
    }
  }
  assert.equal(new Set(ACTIONS.map((a) => a.id)).size, ACTIONS.length, "ids are unique");
});

test("every action with a palette command runs that command; the others are carried out by the window", () => {
  const ids = new Set(commandList([], {}).map((c) => c.id));
  const windowOnly = ["palette", "find-next", "find-previous", "previous-session", "next-session", "previous-unread", "next-unread", "focus-message",
    ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `session-${n}`)];
  for (const a of ACTIONS) assert.ok(ids.has(a.id) || windowOnly.includes(a.id), `${a.id} runs nothing`);
});

test("the defaults: what other Mac apps use", () => {
  assert.equal(run(press("k", { metaKey: true })), "palette");
  assert.equal(run(press("n", { metaKey: true })), "new");
  assert.equal(run(press("/", { metaKey: true })), "shortcuts");
  assert.equal(run(press(",", { metaKey: true })), "agent-settings");
  assert.equal(run(press("Tab", { ctrlKey: true })), "next-session");
  assert.equal(run(press("Tab", { ctrlKey: true, shiftKey: true })), "previous-session");
  assert.equal(run(press("}", { metaKey: true, shiftKey: true }, "BracketRight")), "next-session");
  assert.equal(run(press("[", { metaKey: true })), "back");
  assert.equal(run(press("1", { metaKey: true })), "session-1");
  assert.equal(run(press("9", { metaKey: true })), "session-9");
  assert.equal(run(press("u", { metaKey: true, shiftKey: true })), "mark-unread");
  assert.equal(run(press("Escape", { shiftKey: true })), "mark-all-read");
  assert.equal(run(press("`", { ctrlKey: true }, "Backquote")), "shell");
  assert.equal(run(press("+", { metaKey: true, shiftKey: true }, "Equal")), "zoom-in", "⌘+ with ⇧");
  assert.equal(run(press("=", { metaKey: true })), "zoom-in", "⌘+ without");
  assert.equal(run(press("s", { metaKey: true })), null, "⌘S does nothing");
  assert.equal(run(press("b", { metaKey: true })), null, "⌘B stays bold in the message box");
  assert.equal(run(press("w", { metaKey: true })), null, "⌘W stays the Mac's");
  assert.equal(run(press("k")), null);
});

test("shortcuts with ⌘ or ⌃ run while typing; the others only for actions that ask to", () => {
  assert.ok(runsWhileTyping("cmd+k", "palette"));
  assert.ok(runsWhileTyping("ctrl+tab", "next-session"));
  assert.ok(runsWhileTyping("shift+escape", "mark-all-read"), "it marks itself as safe while typing");
  assert.ok(!runsWhileTyping("alt+down", "next-session"), "⌥↓ moves the cursor in a box");
  assert.ok(!runsWhileTyping("j", "next-session"));
  assert.ok(!runsWhileTyping(null, "palette"));
});

test("text fields are where the person types; buttons and checkboxes aren't", () => {
  assert.ok(inTextField({ tagName: "TEXTAREA" }));
  assert.ok(inTextField({ tagName: "INPUT", type: "text" }));
  assert.ok(inTextField({ tagName: "INPUT", type: "search" }));
  assert.ok(inTextField({ tagName: "INPUT" }), "no type: text");
  assert.ok(inTextField({ tagName: "DIV", isContentEditable: true }));
  assert.ok(!inTextField({ tagName: "INPUT", type: "checkbox" }));
  assert.ok(!inTextField({ tagName: "BUTTON" }));
  assert.ok(!inTextField(null));
  assert.ok(!inTextField(window_()));
});
function window_() { return { addEventListener() {} }; }

test("written shortcuts made tidy, or refused", () => {
  assert.equal(normalChord("Cmd+Shift+F"), "shift+cmd+f");
  assert.equal(normalChord("command+option+a"), "alt+cmd+a");
  assert.equal(normalChord("control+`"), "ctrl+`");
  assert.equal(normalChord("cmd++"), "cmd+=");
  assert.equal(normalChord("f12"), "f12");
  assert.equal(normalChord("cmd+cmd+k"), null, "twice");
  assert.equal(normalChord("hyper+k"), null);
  assert.equal(normalChord("cmd+"), null);
  assert.equal(normalChord("cmd+enterprise"), null);
  assert.equal(normalChord(""), null);
  assert.equal(normalChord(null), null);
});

test("how shortcuts are shown", () => {
  assert.equal(formatChord("shift+cmd+f"), "⇧⌘F");
  assert.equal(formatChord("ctrl+cmd+s"), "⌃⌘S");
  assert.equal(formatChord("ctrl+shift+tab"), "⌃⇧⇥");
  assert.equal(formatChord("alt+shift+down"), "⌥⇧↓");
  assert.equal(formatChord("shift+escape"), "⇧Esc");
  assert.equal(formatChord("cmd+,"), "⌘,");
  assert.equal(formatChord("f5"), "F5");
  assert.equal(formatChord(""), "");
  assert.equal(formatChord(null), "");
});

test("stored changes come back; anything odd is dropped", () => {
  assert.deepEqual(parseKeys('{"palette":["cmd+p"],"sidebar":[]}'), { palette: ["cmd+p"], sidebar: [] });
  assert.deepEqual(parseKeys('{"palette":["Cmd+P","cmd+p","nonsense+p"]}'), { palette: ["cmd+p"] }, "tidied, once each");
  assert.deepEqual(parseKeys('{"theme-dark":["ctrl+cmd+d"]}'), { "theme-dark": ["ctrl+cmd+d"] }, "a palette command");
  assert.deepEqual(parseKeys('{"go:t1":["cmd+j"]}'), {}, "a session isn't an action");
  assert.deepEqual(parseKeys('{"palette":"cmd+p"}'), {});
  for (const bad of [null, "", "{", "7", "[]", '"x"']) assert.deepEqual(parseKeys(bad), {});
  assert.ok(!bindable(""));
  assert.ok(!bindable("x".repeat(100)));
});

test("a person's changes go over the defaults, and the rest stay", () => {
  const keys = keysOf({ palette: ["cmd+p"], sidebar: [] });
  assert.deepEqual(keys.palette, ["cmd+p"]);
  assert.deepEqual(keys.sidebar, []);
  assert.deepEqual(keys.search, ["shift+cmd+f"]);
  assert.equal(actionOf("cmd+k", keys), null, "⌘K no longer opens the commands");
  assert.equal(actionOf("cmd+p", keys), "palette");
  assert.equal(actionOf(null, keys), null);
});

test("setting a shortcut takes it from the action that had it", () => {
  const r = setChord({}, "fork-session", "cmd+n");
  assert.deepEqual(r.took, ["new"]);
  assert.deepEqual(r.changes, { "fork-session": ["cmd+n"], new: [] });
  assert.equal(actionOf("cmd+n", keysOf(r.changes)), "fork-session");
});

test("setting replaces an action's shortcuts, or adds one", () => {
  assert.deepEqual(setChord({}, "palette", "cmd+p").changes, { palette: ["cmd+p"] });
  assert.deepEqual(setChord({}, "palette", "cmd+p", { replace: false }).changes, { palette: ["cmd+k", "cmd+p"] });
  // Back to exactly the default: no change kept, so a later default reaches the person.
  assert.deepEqual(setChord({ palette: ["cmd+p"] }, "palette", "cmd+k").changes, {});
  assert.deepEqual(setChord({}, "palette", "cmd+k", { replace: false }).changes, {}, "adding one it has");
});

test("shortcuts the Mac or typing needs are refused, with why", () => {
  assert.match(setChord({}, "palette", "cmd+q").error, /quits Sheepy/);
  assert.match(setChord({}, "palette", "cmd+c").error, /copies/);
  assert.match(setChord({}, "palette", "shift+cmd+z").error, /redoes/);
  assert.match(setChord({}, "palette", "enter").error, /on its own/);
  assert.match(setChord({}, "palette", "escape").error, /on its own/);
  assert.match(setChord({}, "palette", "nonsense").error, /isn't a shortcut/);
  assert.ok(setChord({}, "palette", "j").changes, "a plain letter works outside text fields");
  assert.ok(setChord({}, "palette", "alt+enter").changes, "with a modifier, Enter is fine");
});

test("removing one shortcut, and resetting an action", () => {
  assert.deepEqual(removeChord({}, "sidebar", "shift+cmd+s"), { sidebar: ["ctrl+cmd+s"] });
  assert.deepEqual(removeChord({ sidebar: ["ctrl+cmd+s"] }, "sidebar", "shift+cmd+s"), { sidebar: ["ctrl+cmd+s"] }, "one it doesn't have");
  assert.ok(changed({ sidebar: [] }, "sidebar"));
  assert.ok(!changed({}, "sidebar"));
  // ⌘N went to Fork; resetting New takes it back.
  const took = setChord({}, "fork-session", "cmd+n").changes;
  const back = resetAction(took, "new");
  assert.deepEqual(back, {}, "Fork has no shortcut by default: nothing left to keep");
  assert.equal(actionOf("cmd+n", keysOf(back)), "new");
  assert.deepEqual(resetAction({}, "new"), {}, "nothing to reset");
});

test("a palette command can take a shortcut and lose it", () => {
  const more = [...ACTIONS, { id: "theme-dark", title: "Appearance: Dark", group: "View", keys: [] }];
  const r = setChord({}, "theme-dark", "ctrl+cmd+d", { actions: more });
  assert.deepEqual(r.changes, { "theme-dark": ["ctrl+cmd+d"] });
  assert.equal(actionOf("ctrl+cmd+d", keysOf(r.changes)), "theme-dark");
  assert.deepEqual(resetAction(r.changes, "theme-dark", more), {});
});

test("finding an action by its name or its shortcut", () => {
  const keys = keysOf({});
  assert.ok(filterActions(ACTIONS, keys, "hide the sidebar").some((a) => a.id === "sidebar"));
  assert.ok(filterActions(ACTIONS, keys, "SIDEBAR").every((a) => /sidebar/i.test(a.title)));
  assert.ok(filterActions(ACTIONS, keys, "⌘K").some((a) => a.id === "palette"));
  assert.ok(filterActions(ACTIONS, keys, "cmd+k").some((a) => a.id === "palette"));
  assert.ok(filterActions(ACTIONS, keys, "go to").length >= 4, "by its group");
  assert.deepEqual(filterActions(ACTIONS, keys, "nothing like this"), []);
  assert.equal(filterActions(ACTIONS, keys, "").length, ACTIONS.length);
});
