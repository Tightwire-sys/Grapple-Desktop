/** A file or request size in B, KB or MB. */
export function formatByteSize(bytes: number, allowMegabytes = true): string {
  if (bytes < 1024) return `${bytes} B`;
  if (!allowMegabytes || bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
