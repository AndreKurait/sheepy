import { useEffect, useRef } from "react";

type Item = { index: number; text: string; command: boolean };

// The conversation's outline, floating at its right edge: a tick for each of
// the person's prompts, the one in view marked. Hovering the ticks opens the
// list of prompts; clicking one goes to it.
export function Outline({ items, current, onJump }: { items: Item[]; current: number; onJump: (index: number) => void }) {
  const list = useRef<HTMLDivElement>(null);
  // The prompt in view stays in view in the list.
  useEffect(() => {
    const el = list.current?.querySelector<HTMLElement>(".outline-item.on");
    if (el && list.current) {
      const box = list.current;
      if (el.offsetTop < box.scrollTop || el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = el.offsetTop - box.clientHeight / 3;
    }
  }, [current]);
  if (items.length < 2) return null;
  // Ticks 8 px apart, squeezed into 280 px when there are many.
  const span = Math.min((items.length - 1) * 8, 280);
  return (
    <nav className="outline" aria-label="Outline of this conversation">
      <div className="outline-ticks" style={{ height: span + 2 }} aria-hidden="true">
        {items.map((it, i) => (
          <span key={it.index} className={`outline-tick ${i === current ? "on" : ""}`} style={{ top: items.length > 1 ? (i / (items.length - 1)) * span : 0 }} />
        ))}
      </div>
      <div className="outline-card">
        <div className="outline-title">{items.length} prompts</div>
        <div className="outline-list" ref={list} role="list">
          {items.map((it, i) => (
            <button key={it.index} role="listitem" className={`outline-item ${i === current ? "on" : ""} ${it.command ? "command" : ""}`}
              title={it.text} aria-current={i === current ? "true" : undefined} onClick={() => onJump(it.index)}>
              <span className="outline-n">{i + 1}</span>
              <span className="outline-text">{it.text}</span>
            </button>
          ))}
        </div>
      </div>
    </nav>
  );
}
