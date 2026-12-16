// Features turned off for now, while they're reworked. Each can be turned
// on again on this computer, without a new build, from the window's
// console: localStorage.setItem("feature:<name>", "on"), then reload.
// Tested in test/features.test.js.

/** Each feature's default: on (true) or off (false). */
export const FEATURES = {
  // A session's sub-agents listed under it in the sidebar (they stay one
  // click away in the conversation, on each sub-agent's tool call).
  sidebarSubagents: false,
};

/** Whether feature `name` is on: as set on this computer, else its default. Unknown features are off. */
export function feature(name, store = globalThis.localStorage) {
  let set = null;
  try { set = store?.getItem?.(`feature:${name}`) ?? null; } catch { set = null; }
  if (set === "on") return Object.hasOwn(FEATURES, name);
  if (set === "off") return false;
  return FEATURES[name] === true;
}
