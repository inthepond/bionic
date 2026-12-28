import type { ProjectFile } from '../project/template';
import { openOpfsProject, type ProjectStore } from './opfs';

/**
 * Where a project is kept. OPFS first; some embedded pages and private
 * windows do not allow it, so IndexedDB is next, and memory is the last
 * resort: bionic always opens, and says so when nothing will be saved.
 */
export type StoreKind = 'opfs' | 'indexeddb' | 'memory';

function keyValueStore(kv: {
  keys(): Promise<string[]>;
  get(k: string): Promise<string | Uint8Array | undefined>;
  set(k: string, v: string | Uint8Array): Promise<void>;
  del(k: string): Promise<void>;
}): ProjectStore {
  const need = async (path: string) => {
    const v = await kv.get(path);
    if (v === undefined) throw new Error(`"${path}" does not exist`);
    return v;
  };
  const store: ProjectStore = {
    list: async () => (await kv.keys()).sort(),
    read: async (path) => {
      const v = await need(path);
      return typeof v === 'string' ? v : new TextDecoder().decode(v);
    },
    write: (path, content) => kv.set(path, content),
    readBinary: async (path) => {
      const v = await need(path);
      return typeof v === 'string' ? new TextEncoder().encode(v) : v;
    },
    writeBinary: (path, bytes) => kv.set(path, bytes),
    remove: (path) => kv.del(path),
    ensureSeeded: async (files: ProjectFile[]) => {
      const have = new Set(await kv.keys());
      for (const f of files) if (!have.has(f.path)) await kv.set(f.path, f.content);
    },
  };
  return store;
}

function memoryStore(): ProjectStore {
  const map = new Map<string, string | Uint8Array>();
  return keyValueStore({
    keys: async () => [...map.keys()],
    get: async (k) => map.get(k),
    set: async (k, v) => void map.set(k, v),
    del: async (k) => void map.delete(k),
  });
}

async function indexedDbStore(): Promise<ProjectStore> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('bionic', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB is not available'));
    req.onblocked = () => reject(new Error('IndexedDB is blocked'));
  });
  const run = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<T> =>
    new Promise((resolve, reject) => {
      const req = fn(db.transaction('files', mode).objectStore('files'));
      req.onsuccess = () => resolve(req.result as T);
      req.onerror = () => reject(req.error ?? new Error('storage failed'));
    });
  return keyValueStore({
    keys: () => run<string[]>('readonly', (s) => s.getAllKeys()),
    get: (k) => run('readonly', (s) => s.get(k)),
    set: (k, v) => run('readwrite', (s) => s.put(v, k)),
    del: (k) => run('readwrite', (s) => s.delete(k)),
  });
}

export async function openProjectStore(): Promise<{ store: ProjectStore; kind: StoreKind }> {
  try {
    const store = await openOpfsProject();
    // Some browsers hand out a directory but refuse to write into it.
    await store.write('.probe', 'ok');
    await store.remove('.probe');
    return { store, kind: 'opfs' };
  } catch {
    // fall through
  }
  try {
    const store = await indexedDbStore();
    await store.list();
    return { store, kind: 'indexeddb' };
  } catch {
    return { store: memoryStore(), kind: 'memory' };
  }
}

/** localStorage that never throws (it is off limits in some embedded pages). */
export const prefs = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(`bionic.${key}`);
    } catch {
      return null;
    }
  },
  set(key: string, value: string | null): void {
    try {
      if (value === null) localStorage.removeItem(`bionic.${key}`);
      else localStorage.setItem(`bionic.${key}`, value);
    } catch {
      // the choice simply lasts for this visit
    }
  },
};
