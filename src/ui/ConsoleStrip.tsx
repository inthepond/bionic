import { useEffect, useRef } from 'react';
import { useAppStore } from '../store';

export function ConsoleStrip() {
  const logs = useAppStore((s) => s.logs);
  const error = useAppStore((s) => s.simError);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [logs, error]);

  return (
    <div className="console">
      <div className="console-header">Console</div>
      <div className="console-body">
        {logs.map((l, i) => (
          <div key={i} className={`console-line level-${l.level}`}>
            <span className="console-level">{l.level}</span>
            <span>{l.text}</span>
          </div>
        ))}
        {logs.length === 0 && <div className="console-line level-system">script console.log output appears here</div>}
        <div ref={endRef} />
      </div>
    </div>
  );
}
