import { useAppStore } from '../store';

const FILE_BADGES: Record<string, string> = {
  xml: 'MJCF',
  js: 'JS',
  json: 'CFG',
};

export function FileTree() {
  const files = useAppStore((s) => s.files);
  const activeFile = useAppStore((s) => s.activeFile);
  const openFile = useAppStore((s) => s.openFile);

  return (
    <div className="panel">
      <div className="panel-header">Files</div>
      <div className="panel-body">
        {Object.keys(files)
          .sort()
          .map((path) => {
            const ext = path.split('.').pop() ?? '';
            return (
              <button
                key={path}
                className={`tree-row ${path === activeFile ? 'active' : ''}`}
                onClick={() => openFile(path)}
              >
                <span className="tree-label">{path}</span>
                <span className="tree-badge">{FILE_BADGES[ext] ?? ext.toUpperCase()}</span>
              </button>
            );
          })}
      </div>
    </div>
  );
}
