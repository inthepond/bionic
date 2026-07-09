import { useAppStore } from '../store';

export function Toolbar() {
  const status = useAppStore((s) => s.simStatus);
  const error = useAppStore((s) => s.simError);
  const time = useAppStore((s) => s.time);
  const tick = useAppStore((s) => s.tick);
  const checksum = useAppStore((s) => s.checksum);
  const run = useAppStore((s) => s.run);
  const pause = useAppStore((s) => s.pause);
  const resume = useAppStore((s) => s.resume);
  const reset = useAppStore((s) => s.reset);
  const exportReplay = useAppStore((s) => s.exportReplay);

  return (
    <header className="toolbar">
      <div className="brand">
        <span className="brand-name">bionic</span>
        <span className="brand-tag">robot engineering IDE</span>
      </div>

      <div className="controls">
        <button className="btn primary" onClick={run} disabled={status === 'loading'}>
          Run
        </button>
        {status === 'running' ? (
          <button className="btn" onClick={pause}>
            Pause
          </button>
        ) : (
          <button className="btn" onClick={resume} disabled={status !== 'paused'}>
            Resume
          </button>
        )}
        <button className="btn" onClick={reset} disabled={status === 'idle' || status === 'loading'}>
          Reset
        </button>
        <button
          className="btn"
          onClick={() => void exportReplay()}
          disabled={status === 'idle' || status === 'loading'}
          title="Download a replay file: anyone can re-run it and verify the state hashes bit-for-bit"
        >
          Export replay
        </button>
      </div>

      <div className="telemetry">
        <span className={`status status-${status}`}>{error ? 'error' : status}</span>
        <span className="stat">
          t <b>{time.toFixed(2)}s</b>
        </span>
        <span className="stat">
          tick <b>{tick}</b>
        </span>
        <span className="stat checksum" title="deterministic state hash: identical runs match bit-for-bit">
          state <b>{checksum ? checksum.slice(0, 12) : '—'}</b>
        </span>
      </div>
    </header>
  );
}
