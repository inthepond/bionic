import type { ProjectFile } from '../project/template';

/**
 * OPFS-backed project store (works in every modern browser, unlike the
 * Chromium-only File System Access pickers). Text files at the top level;
 * binary derived assets (meshes) live under nested paths like
 * "assets/Base.stl". Kept behind this small interface so FSA/remote
 * adapters can slot in later.
 */
export interface ProjectStore {
  /** All paths, nested ones joined with '/'. */
  list(): Promise<string[]>;
  read(path: string): Promise<string>;
  write(path: string, content: string): Promise<void>;
  readBinary(path: string): Promise<Uint8Array>;
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
  remove(path: string): Promise<void>;
  ensureSeeded(files: ProjectFile[]): Promise<void>;
}

/** Binary derived assets; everything else in a project is diffable text. */
export function isBinaryPath(path: string): boolean {
  return /\.(stl|obj|msh|png|jpg|jpeg)$/i.test(path);
}

export async function openOpfsProject(projectName = 'default'): Promise<ProjectStore> {
  const root = await navigator.storage.getDirectory();
  const app = await root.getDirectoryHandle('bionic', { create: true });
  const dir = await app.getDirectoryHandle(projectName, { create: true });

  async function dirFor(path: string, create: boolean): Promise<[FileSystemDirectoryHandle, string]> {
    const parts = path.split('/');
    let d = dir;
    for (const part of parts.slice(0, -1)) {
      d = await d.getDirectoryHandle(part, { create });
    }
    return [d, parts[parts.length - 1]];
  }

  async function writeBytes(path: string, data: string | Uint8Array): Promise<void> {
    const [d, name] = await dirFor(path, true);
    const handle = await d.getFileHandle(name, { create: true });
    const writable = await (
      handle as unknown as {
        createWritable(): Promise<{ write(c: string | Uint8Array): Promise<void>; close(): Promise<void> }>;
      }
    ).createWritable();
    await writable.write(data);
    await writable.close();
  }

  async function fileAt(path: string): Promise<File> {
    const [d, name] = await dirFor(path, false);
    const handle = await d.getFileHandle(name);
    return handle.getFile();
  }

  async function listDir(d: FileSystemDirectoryHandle, prefix: string, out: string[]): Promise<void> {
    // entries() is missing from lib.dom as of TS 5.x
    const iter = (d as unknown as { entries(): AsyncIterableIterator<[string, FileSystemHandle]> }).entries();
    for await (const [name, handle] of iter) {
      if (handle.kind === 'directory') {
        await listDir(handle as FileSystemDirectoryHandle, `${prefix}${name}/`, out);
      } else {
        out.push(`${prefix}${name}`);
      }
    }
  }

  const store: ProjectStore = {
    async list() {
      const names: string[] = [];
      await listDir(dir, '', names);
      return names.sort();
    },
    async read(path) {
      return (await fileAt(path)).text();
    },
    async write(path, content) {
      await writeBytes(path, content);
    },
    async readBinary(path) {
      return new Uint8Array(await (await fileAt(path)).arrayBuffer());
    },
    async writeBinary(path, bytes) {
      await writeBytes(path, bytes);
    },
    async remove(path) {
      const [d, name] = await dirFor(path, false);
      await d.removeEntry(name, { recursive: true });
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
