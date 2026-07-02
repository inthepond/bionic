import { useEffect } from 'react';
import { useAppStore } from './store';
import { Toolbar } from './ui/Toolbar';
import { FileTree } from './ui/FileTree';
import { ComponentTree } from './ui/ComponentTree';
import { Viewport } from './ui/Viewport';
import { EditorPane } from './ui/EditorPane';
import { ConsoleStrip } from './ui/ConsoleStrip';
import { ChatPanel } from './ui/ChatPanel';

export default function App() {
  const booted = useAppStore((s) => s.booted);
  const bootError = useAppStore((s) => s.bootError);
  const bootStage = useAppStore((s) => s.bootStage);
  const boot = useAppStore((s) => s.boot);

  useEffect(() => {
    void boot();
  }, [boot]);

  if (!booted) {
    return (
      <div className="boot-screen">
        <div className="brand-name">bionic</div>
        <div className="boot-note">
          {bootError ? `boot failed: ${bootError}` : `loading project… (${bootStage})`}
        </div>
      </div>
    );
  }

  return (
    <div className="app">
      <Toolbar />
      <div className="workspace">
        <aside className="left-col">
          <FileTree />
          <ComponentTree />
        </aside>
        <main className="center-col">
          <Viewport />
          <EditorPane />
          <ConsoleStrip />
        </main>
        <aside className="right-col">
          <ChatPanel />
        </aside>
      </div>
    </div>
  );
}
