import { useRef, useState } from 'react';
import { useAppStore } from '../store';
import { FAMILIES, normalizeSpec } from '../core/robots/generate';
import { ROBOT_LIBRARY } from '../core/project/robots';
import { TEMPLATE_FILES } from '../core/project/template';
import { AsciiRobot } from './Ascii';

/** First screen: say what you want, or press a robot that is already moving. */
export function StartScreen() {
  const [idea, setIdea] = useState('');
  const [hover, setHover] = useState<string | null>(null);
  const createRobot = useAppStore((s) => s.createRobot);
  const sendChat = useAppStore((s) => s.sendChat);
  const setStarted = useAppStore((s) => s.setStarted);
  const setMobileTab = useAppStore((s) => s.setMobileTab);
  const loadRobot = useAppStore((s) => s.loadRobot);
  const newLoosePart = useAppStore((s) => s.newLoosePart);
  const openFromDisk = useAppStore((s) => s.openFromDisk);
  const working = useAppStore((s) => s.working);
  const untouched = useAppStore((s) => s.files['robot.xml'] === TEMPLATE_FILES.find((f) => f.path === 'robot.xml')?.content);
  const busy = useAppStore((s) => s.agentBusy);
  const file = useRef<HTMLInputElement>(null);

  const go = () => {
    const text = idea.trim();
    if (!text) return;
    setMobileTab('agent');
    void sendChat(text);
  };

  return (
    <main className="start">
      <form
        className="start-ask"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <h1>Describe a robot.</h1>
        <p>You get a working simulation, a list of parts to buy, and files to print the rest.</p>
        <div className="start-line">
          <input
            value={idea} onChange={(e) => setIdea(e.target.value)} aria-label="Describe a robot"
            placeholder="a small robot dog" autoComplete="off" enterKeyHint="go"
          />
          <button type="submit" className="btn primary" disabled={busy || !idea.trim()}>{busy ? 'Building it' : 'Build it'}</button>
        </div>
      </form>

      <div className="start-robots">
        {FAMILIES.map((f) => (
          <button
            key={f.id} type="button" className="start-robot" disabled={working !== null || busy}
            onMouseEnter={() => setHover(f.id)} onMouseLeave={() => setHover(null)}
            onFocus={() => setHover(f.id)} onBlur={() => setHover(null)}
            onClick={() => void createRobot(normalizeSpec({ family: f.id }))}
          >
            <AsciiRobot family={f.id} playing={hover === null || hover === f.id} />
            <span className="start-name">{f.name}</span>
            <span className="start-what">{f.line}</span>
          </button>
        ))}
      </div>

      <p className="start-more">
        <button type="button" className="link-btn" onClick={() => void newLoosePart('bracket')}>Design a single part</button>
        {ROBOT_LIBRARY.map((r) => (
          <button key={r.id} type="button" className="link-btn" onClick={() => void loadRobot(r.id)}>Open the SO-ARM100</button>
        ))}
        <button type="button" className="link-btn" onClick={() => file.current?.click()}>Open a file</button>
        <button type="button" className="link-btn" onClick={() => setStarted(true)}>{untouched ? 'Start from simple shapes' : 'Carry on with my robot'}</button>
        <input
          ref={file} type="file" hidden accept=".zip,.json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void openFromDisk(f);
            e.target.value = '';
          }}
        />
      </p>
    </main>
  );
}
