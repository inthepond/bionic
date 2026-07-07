import type { ProjectFile } from '../project/template';

/**
 * OPFS-backed project store (works in every modern browser, unlike the
 * Chromium-only File System Access pickers). Flat file list for v0.1.
 * Kept behind this small interface so FSA/remote adapters can slot in later.
 */
export interface ProjectStore {
  list(): Promise<string[]>;
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  ensureSeeded(files: ProjectFile[]): Promise<void>;
}

export async function openOpfsProject(projectName = 'default'): Promise<ProjectStore> {
  const root = await navigator.storage.getDirectory();
  const app = await root.getDirectoryHandle('bionic', { create: true });
  const dir = await app.getDirectoryHandle(projectName, { create: true });

  const store: ProjectStore = {
    async list() {
      const names: string[] = [];
      // entries() is missing from lib.dom as of TS 5.x
      const iter = (dir as unknown as { keys(): AsyncIterableIterator<string> }).keys();
      for await (const name of iter) names.push(name);
      return names.sort();
    },
    async read(path) {
      const handle = await dir.getFileHandle(path);
      const file = await handle.getFile();
      return file.text();
    },
    async write(path, content) {
      const handle = await dir.getFileHandle(path, { create: true });
      const writable = await (
        handle as unknown as { createWritable(): Promise<{ write(c: string): Promise<void>; close(): Promise<void> }> }
      ).createWritable();
      await writable.write(content);
      await writable.close();
    },
    async ensureSeeded(files) {
      // Seed each missing file individually, so projects created before a
      // template file existed (e.g. robot.manifest.json) gain it on next boot
      // without touching files the user has edited.
      const existing = new Set(await store.list());
      for (const f of files) {
        if (!existing.has(f.path)) await store.write(f.path, f.content);
      }
    },
  };
  return store;
}
