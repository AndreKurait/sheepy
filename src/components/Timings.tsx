import { useEffect, useState } from "react";
import { core } from "../lib/core";
import { timingRows } from "../lib/timings.js";
import { useReturnFocus } from "./focus";

type Row = { key: string; what: string; where: string; count: number; failed: number; typical: string; slow: string; worst: string; steps: string };

// How long things took over the last month (⌘K): typical (the median), slow
// (one in ten is slower), the slowest, and each step's typical time.
export function Timings({ onClose }: { onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useReturnFocus(true);
  useEffect(() => {
    core.storeTimings().then((s) => setRows(timingRows(s) as Row[])).catch((e) => setError(String(e)));
  }, []);
  return (
    <div className="palette-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } }}>
      <div className="palette timings" role="dialog" aria-modal="true" aria-label="How long things take">
        <div className="palette-title">How long things take</div>
        {error && <div className="hint" role="alert">{error}</div>}
        {!rows && !error && <div className="hint">Reading…</div>}
        {rows && rows.length === 0 && <div className="hint">Nothing timed yet: start, resume or open a session.</div>}
        {rows && rows.length > 0 && (
          <table>
            <thead>
              <tr><th>What</th><th>Where</th><th>Times</th><th>Typical</th><th>Slow</th><th>Slowest</th></tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td>{r.what}{r.steps && <div className="timing-steps">{r.steps}</div>}</td>
                  <td>{r.where}</td>
                  <td>{r.count}{r.failed > 0 && <span className="timing-failed"> ({r.failed} failed)</span>}</td>
                  <td>{r.typical}</td>
                  <td>{r.slow}</td>
                  <td>{r.worst}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="palette-foot">The last 30 days. Typical: half are faster. Slow: one in ten is slower. Each step's time is its typical one.</div>
        <div className="form-actions"><button className="primary" autoFocus onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
