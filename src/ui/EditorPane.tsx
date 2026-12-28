import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { xml } from '@codemirror/lang-xml';
import { useAppStore } from '../store';
import { deepTheme } from './codeTheme';

function extensionsFor(path: string) {
  if (path.endsWith('.xml')) return [xml()];
  if (path.endsWith('.py')) return [python()];
  return [javascript()];
}

export function EditorPane() {
  const activeFile = useAppStore((s) => s.activeFile);
  const content = useAppStore((s) => s.files[s.activeFile] ?? '');
  const updateFile = useAppStore((s) => s.updateFile);
  const run = useAppStore((s) => s.run);
  const paths = useAppStore((s) => Object.keys(s.files).filter((p) => !p.startsWith('assets/')).sort().join('\n')).split('\n');
  const openFile = useAppStore((s) => s.openFile);

  return (
    <div className="editor-pane">
      <div className="editor-header">
        <span className="editor-file">{activeFile}</span>
        {/* Phones have no room for the file list. */}
        <select className="file-select" aria-label="File" value={activeFile} onChange={(e) => openFile(e.target.value)}>
          {paths.map((p) => (
            <option key={p}>{p}</option>
          ))}
        </select>
        <span className="editor-hint">Saved as you type. Restart to run it.</span>
      </div>
      <div className="editor-scroll">
        <CodeMirror
          value={content}
          theme={deepTheme}
          extensions={extensionsFor(activeFile)}
          onChange={(value) => updateFile(activeFile, value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              run();
            }
          }}
          basicSetup={{ lineNumbers: true, foldGutter: true }}
        />
      </div>
    </div>
  );
}
