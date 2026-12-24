/** The parent folder of a path, or "" at the root. */
export function parentOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? "" : path.slice(0, index);
}

/** The last segment of a path. */
export function baseName(path: string): string {
  const index = path.lastIndexOf("/");
  return index === -1 ? path : path.slice(index + 1);
}

/** Joins a folder and a name; a root folder adds no slash. */
export function edgeName(dir: string, name: string): string {
  return dir.length > 0 ? `${dir}/${name}` : name;
}

/** A folder's name for messages; the library root reads as Grapple. */
export function folderLabel(folder: string): string {
  return folder.length === 0 ? "Grapple" : baseName(folder);
}
