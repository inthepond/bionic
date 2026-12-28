import { useEffect, useRef, useState } from 'react';
import { useAppStore } from '../store';
import { Logo } from './Logo';
import { ROBOT_LIBRARY } from '../core/project/robots';

function FileMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const busy = useAppStore((s) => s.agentBusy);
  const { setStarted, openFromDisk, exportProject, exportReplay, exportPack, loadRobot } = useAppStore.getState();
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', away);
    };
  }, [open]);
  const item = (label: string, act: () => void, hint?: string) => (
    <button type="button" role="menuitem" disabled={busy} onClick={() => { setOpen(false); act(); }}>
      {label}
      {hint && <span>{hint}</span>}
    </button>
  );
  return (
    <div className="menu" ref={root}>
      <button type="button" className="btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        File
      </button>
      {open && (
        <div className="menu-list" role="menu">
          {item('New robot', () => setStarted(false))}
          {item('Open', () => file.current?.click(), 'a project, build pack or replay')}
          <hr />
          {item('Save project', () => void exportProject(), 'everything, as one file')}
          {item('Save build pack', () => void exportPack(), 'shopping list and print files')}
          {item('Save replay', () => void exportReplay(), 'anyone can re-run it and get the same result')}
          <hr />
          {ROBOT_LIBRARY.map((r) => (
            <div key={r.id} data-robot={r.id}>{item(r.name, () => void loadRobot(r.id), `open robot arm, ${r.license}`)}</div>
          ))}
        </div>
      )}
      <input
        ref={file} type="file" hidden accept=".zip,.json"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void openFromDisk(f);
          e.target.value = '';
        }}
      />
    </div>
  );
}

export function Toolbar() {
  const status = useAppStore((s) => s.simStatus);
  const time = useAppStore((s) => s.time);
  const tick = useAppStore((s) => s.tick);
  const checksum = useAppStore((s) => s.checksum);
  const started = useAppStore((s) => s.started);
  const view = useAppStore((s) => s.view);
  const undoable = useAppStore((s) => s.checkpoints.length > 0 && !s.agentBusy);
  const { run, pause, resume, reset, undo, setView, setStarted } = useAppStore.getState();

  return (
    <header className="toolbar">
      <button type="button" className="brand" onClick={() => setStarted(false)} aria-label="bionic, start again">
        <Logo />
      </button>

      {started && (
        <nav className="views" aria-label="View">
          <button type="button" aria-pressed={view === 'build'} onClick={() => setView('build')}>Build</button>
          <button type="button" aria-pressed={view === 'code'} onClick={() => setView('code')}>Code</button>
        </nav>
      )}

      <div className="telemetry" hidden={!started}>
        <span className={`status status-${status}`}>{status}</span>
        <span className="stat">{time.toFixed(1)} s</span>
        <span className="stat deep-only">tick {tick}</span>
        <span className="stat deep-only" title="A fingerprint of the whole run. Equal fingerprints mean identical runs, on any machine.">
          state {checksum ? checksum.slice(0, 12) : 'none'}
        </span>
      </div>

      {started && (
        <div className="controls">
          {status === 'running' ? (
            <button type="button" className="btn" onClick={pause}>Pause</button>
          ) : (
            <button type="button" className="btn" onClick={status === 'paused' ? resume : run} disabled={status === 'loading'}>Play</button>
          )}
          <button type="button" className="btn" onClick={view === 'code' ? run : reset} disabled={status === 'loading'} title="Start again from the beginning with the current files">
            Restart
          </button>
          <button type="button" className="btn" onClick={() => void undo()} disabled={!undoable}>Undo</button>
          <FileMenu />
        </div>
      )}
    </header>
  );
}
