import { useEffect } from 'react';
import { useAppStore, type MobileTab } from './store';
import { Logo } from './ui/Logo';
import { Toolbar } from './ui/Toolbar';
import { FileTree } from './ui/FileTree';
import { ComponentTree } from './ui/ComponentTree';
import { Viewport } from './ui/Viewport';
import { EditorPane } from './ui/EditorPane';
import { ConsoleStrip } from './ui/ConsoleStrip';
import { ChatPanel } from './ui/ChatPanel';
import { PartsPanel } from './ui/PartsPanel';
import { PartStudio } from './ui/PartStudio';
import { StartScreen } from './ui/StartScreen';
import { ChecksPill } from './ui/ChecksPill';
import { EnvironmentButton, EnvironmentPanel } from './ui/EnvironmentPanel';

const TABS: { id: MobileTab; name: string }[] = [
  { id: 'robot', name: 'Robot' },
  { id: 'parts', name: 'Parts' },
  { id: 'agent', name: 'Ask' },
  { id: 'code', name: 'Code' },
];

function Notice() {
  const notice = useAppStore((s) => s.notice);
  const working = useAppStore((s) => s.working);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => useAppStore.setState({ notice: null }), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  const text = working ? 'Building the parts' : notice;
  return (
    <div className="notice" role="status" aria-live="polite" data-on={text ? 'yes' : 'no'}>
      {text}
    </div>
  );
}

export default function App() {
  const booted = useAppStore((s) => s.booted);
  const bootError = useAppStore((s) => s.bootError);
  const started = useAppStore((s) => s.started);
  const view = useAppStore((s) => s.view);
  const tab = useAppStore((s) => s.mobileTab);
  const selected = useAppStore((s) => s.selected);
  const arrangeOpen = useAppStore((s) => s.arranging);
  const simError = useAppStore((s) => s.simError);
  const storeKind = useAppStore((s) => s.storeKind);
  const boot = useAppStore((s) => s.boot);
  const setMobileTab = useAppStore((s) => s.setMobileTab);

  useEffect(() => {
    void boot();
  }, [boot]);

  useEffect(() => {
    document.documentElement.dataset.depth = started && view === 'code' ? 'deep' : 'surface';
  }, [started, view]);

  if (!booted) {
    return (
      <div className="boot-screen">
        <div className="brand"><Logo /></div>
        <div className="boot-note">{bootError ? `bionic could not start: ${bootError}` : 'Opening your project'}</div>
      </div>
    );
  }

  const studio = view === 'build' && selected !== null;
  const arranging = arrangeOpen && view === 'build' && !studio;
  return (
    <div className={`app view-${view} tab-${tab}${started ? '' : ' at-start'}`}>
      <Toolbar />
      {!started ? (
        <StartScreen />
      ) : (
        <div className="workspace">
          <aside className="left-col" inert={arranging}>
            {view === 'build' ? (
              <PartsPanel />
            ) : (
              <>
                <FileTree />
                <ComponentTree />
              </>
            )}
          </aside>
          <main className="center-col">
            <Viewport hidden={studio} />
            {studio && <PartStudio />}
            {view === 'build' && !studio && <ChecksPill />}
            {view === 'build' && !studio && <EnvironmentButton />}
            {view === 'build' && simError && !studio && <p className="sim-error">{simError}</p>}
            {view === 'code' && (
              <>
                <EditorPane />
                <ConsoleStrip />
              </>
            )}
          </main>
          {arranging && <EnvironmentPanel />}
          <aside className="right-col">
            <ChatPanel />
          </aside>
        </div>
      )}
      {started && (
        <nav className="tabs" aria-label="Sections">
          {TABS.map((t) => (
            <button key={t.id} type="button" aria-pressed={tab === t.id} onClick={() => setMobileTab(t.id)}>
              {t.name}
            </button>
          ))}
        </nav>
      )}
      {storeKind === 'memory' && started && <p className="not-saved">This page can't store files, so save your project before you close it.</p>}
      <Notice />
    </div>
  );
}
