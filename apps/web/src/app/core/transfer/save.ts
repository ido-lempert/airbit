/**
 * Saves received bytes. Uses the File System Access API where available,
 * otherwise a Blob download. The blob is always typed as a generic binary
 * so the browser downloads it instead of rendering or opening it.
 */
export async function saveFile(data: Uint8Array, name: string): Promise<'saved' | 'downloaded' | 'cancelled'> {
  const blob = new Blob([data as BlobPart], { type: 'application/octet-stream' });
  const picker = (window as unknown as { showSaveFilePicker?: (o: object) => Promise<FileSystemFileHandleLike> })
    .showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker({ suggestedName: name });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      return 'saved';
    } catch (e) {
      if ((e as Error).name === 'AbortError') return 'cancelled';
      // fall through to a plain download (e.g. blocked in an iframe)
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return 'downloaded';
}

interface FileSystemFileHandleLike {
  createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }>;
}
