// ⌘K's "How long things take": the store's summaries (src-tauri/src/timing.rs)
// as rows to show. Plain functions, tested in test/timings.test.js.

const LABELS = { new: "New session", resume: "Resume", fork: "Fork", restart: "Restart", open: "Open a chat" };

/** 640 ms, 2.9 s, 14 s. */
export function duration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1000) return `${Math.round(n)} ms`;
  if (n < 10000) return `${(n / 1000).toFixed(1)} s`;
  return `${Math.round(n / 1000)} s`;
}

/**
 * Its steps' medians in order: "look 12 ms · start 140 ms · ready 2.3 s
 * (agent 2.1 s)": the agent's own start is part of "ready".
 */
export function stepsText(steps) {
  const list = (steps ?? []).filter((s) => Array.isArray(s) && s.length === 2);
  const agent = list.find(([n]) => n === "agent");
  return list
    .filter(([n]) => n !== "agent")
    .map(([n, ms]) => (n === "ready" && agent ? `${n} ${duration(ms)} (agent ${duration(agent[1])})` : `${n} ${duration(ms)}`))
    .join(" · ");
}

/** The summaries as rows: { key, what, where, count, failed, typical, slow, worst, steps }. */
export function timingRows(summaries) {
  return (summaries ?? []).map((s) => ({
    key: `${s.kind}:${s.machine ?? ""}`,
    what: LABELS[s.kind] ?? s.kind,
    where: s.machine ?? "this computer",
    count: s.count ?? 0,
    failed: s.failed ?? 0,
    typical: s.count > s.failed ? duration(s.p50) : "—",
    slow: s.count > s.failed ? duration(s.p90) : "—",
    worst: s.count > s.failed ? duration(s.max) : "—",
    steps: stepsText(s.steps),
  }));
}
