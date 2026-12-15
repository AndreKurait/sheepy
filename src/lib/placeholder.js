// What the message box says when empty, and when the chat is narrow (beside
// the file panel, or a small window): the long ones would wrap under it.

/** Below this width (px) the chat is narrow: shorter words in its header and message box. */
export const NARROW_CHAT_PX = 600;

/** Whether a chat this wide is narrow. */
export const isNarrow = (width) => Number.isFinite(width) && width > 0 && width < NARROW_CHAT_PX;

/** The message box's placeholder. */
export function placeholder({ agentName = "Claude", working = false, blocked = false, narrow = false } = {}) {
  if (blocked) return narrow ? "Answer above, or type your own" : "Answer the question above, or type your own answer";
  if (working) return narrow ? `Queued until ${agentName} is ready` : `Message ${agentName} (it's queued until ${agentName} is ready)`;
  return `Message ${agentName}`;
}
