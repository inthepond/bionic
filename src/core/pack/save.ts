/**
 * Saves a file to the user's computer. Inside a claude.ai page ordinary
 * downloads are blocked and the host offers its own way; everywhere else a
 * plain link does it.
 */
interface HostDownloads {
  save(file: { filename: string; data: Blob }): Promise<unknown>;
}

export async function saveFile(filename: string, data: Uint8Array | string, type: string): Promise<void> {
  const blob = new Blob([data as BlobPart], { type });
  const claude = (globalThis as { claude?: { use(name: string): Promise<unknown> } }).claude;
  if (claude) {
    const host = (await claude.use('downloads').catch(() => null)) as HostDownloads | null;
    if (host) {
      await host.save({ filename, data: blob });
      return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
