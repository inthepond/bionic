import CodeMirror from '@uiw/react-codemirror';
import { javascript } from '@codemirror/lang-javascript';
import { xml } from '@codemirror/lang-xml';
import { oneDark } from '@codemirror/theme-one-dark';
import { useAppStore } from '../store';

function extensionsFor(path: string) {
  if (path.endsWith('.xml')) return [xml()];
  if (path.endsWith('.json')) return [javascript()];
  return [javascript()];
}

export function EditorPane() {
  const activeFile = useAppStore((s) => s.activeFile);
  const content = useAppStore((s) => s.files[s.activeFile] ?? '');
  const updateFile = useAppStore((s) => s.updateFile);
  const run = useAppStore((s) => s.run);

  return (
    <div className="editor-pane">
      <div className="editor-header">
        <span>{activeFile}</span>
        <span className="editor-hint">edits auto-save; press Run to apply to the sim</span>
      </div>
      <div className="editor-scroll">
        <CodeMirror
          value={content}
          theme={oneDark}
          extensions={extensionsFor(activeFile)}
          onChange={(value) => updateFile(activeFile, value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              run();
            }
          }}
          basicSetup={{ lineNumbers: true, foldGutter: true }}
          style={{ fontSize: 13 }}
        />
      </div>
    </div>
  );
}
