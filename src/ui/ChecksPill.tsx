import { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { currentChecks, useAppStore } from '../store';
import { mergedCatalog, partById } from '../catalog';

const WORDS = { pass: 'Fine', warn: 'Look at this', fail: 'Problem', todo: 'To do' } as const;

/** One line that says whether this robot could be built, opening into the reasons. */
export function ChecksPill() {
  const state = useAppStore(useShallow((s) => ({ files: s.files, summary: s.summary, built: s.built, clashes: s.clashes })));
  const select = useAppStore((s) => s.select);
  const assignPart = useAppStore((s) => s.assignPart);
  const checks = useMemo(() => currentChecks(state), [state]);
  const parts = useMemo(() => mergedCatalog(state.files), [state.files]);
  const [open, setOpen] = useState(false);
  const ready = useAppStore((s) => s.scene !== null);
  if (!ready || checks.length === 0) return null;
  const top = checks[0];
  const passing = checks.every((c) => c.level === 'pass');
  return (
    <div className={`checks${open ? ' open' : ''}`}>
      <button type="button" className={`checks-top level-${top.level}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="dot" aria-hidden="true" />
        {passing ? 'Every check passes' : top.title}
      </button>
      {open && (
        <ul>
          {checks.map((c) => {
            const better = c.suggestPart ? partById(parts, c.suggestPart) : undefined;
            return (
              <li key={c.id} className={`level-${c.level}`}>
                <span className="check-word">{WORDS[c.level]}</span>
                <div>
                  <b>{c.title}</b>
                  <p>{c.detail}</p>
                  {c.level !== 'pass' && (
                    <p className="check-actions">
                      {better && c.slot && (
                        <button type="button" className="link-btn" onClick={() => void assignPart(c.slot!, better.id, true)}>Use {better.name}</button>
                      )}
                      {c.slot && (
                        <button type="button" className="link-btn" onClick={() => select(c.slot!)}>Open the part</button>
                      )}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
