import {
  IMPORT_MAX_FILES,
  IMPORT_MAX_FILE_MB,
  IMPORT_MAX_TOTAL_MB,
} from "./config";
import { baseName, edgeName, parentOf } from "./paths";

const MB = 1024 * 1024;

/** A dropped tree, already walked. Hidden and unsupported entries stay in the tree so they are counted. */
export type ImportNode =
  | { kind: "file"; name: string; size: number }
  | { kind: "folder"; name: string; children: ImportNode[] }
  | { kind: "symlink"; name: string }
  | { kind: "other"; name: string };

interface ImportTopItem {
  /** The final name in the destination folder. */
  name: string;
  /** The library-relative path of the top-level item. */
  path: string;
  sourceName: string;
  kind: "file" | "folder";
}

interface ImportFilePlan {
  /** The library-relative path to write. */
  path: string;
  /** The path inside the dropped tree. */
  sourcePath: string;
  /** The index of the dropped root in the native event's paths array. */
  rootIndex: number;
  /** The path inside that dropped root; empty when the root itself is the file. */
  sourceRelative: string;
  name: string;
  size: number;
}

type ImportLimit =
  | { kind: "files"; count: number }
  | { kind: "total"; bytes: number }
  | { kind: "file"; name: string };

export interface ImportPlan {
  destFolder: string;
  topLevel: ImportTopItem[];
  files: ImportFilePlan[];
  /** Folders to create in order, relative to the library root. */
  folders: string[];
  fileCount: number;
  totalBytes: number;
  skipped: number;
  limit: ImportLimit | null;
}

type ImportDropKind = "folder" | "file" | "empty";

/** Where a drop goes: a folder, the folder a file sits in, or the list's folder. */
export function importTarget(
  kind: ImportDropKind,
  path: string,
  listDir = "",
): string {
  if (kind === "folder") return path;
  if (kind === "file") return parentOf(path);
  return listDir;
}

function isHidden(name: string): boolean {
  return name.length === 0 || name.startsWith(".");
}

function splitName(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return [name, ""];
  return [name.slice(0, dot), name.slice(dot)];
}

function clashName(name: string, isFolder: boolean, counter: number): string {
  if (isFolder) return `${name} ${counter}`;
  const [stem, extension] = splitName(name);
  return `${stem} ${counter}${extension}`;
}

function freeName(name: string, isFolder: boolean, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  let counter = 2;
  for (;;) {
    const candidate = clashName(name, isFolder, counter);
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
    counter += 1;
  }
}

export function planImport(
  tree: readonly ImportNode[],
  destFolder: string,
  existingNames: readonly string[],
): ImportPlan {
  const used = new Set(existingNames);
  const topLevel: ImportTopItem[] = [];
  const files: ImportFilePlan[] = [];
  const folders: string[] = [];
  let totalBytes = 0;
  let skipped = 0;

  function walk(
    nodes: readonly ImportNode[],
    sourcePrefix: string,
    destPrefix: string,
    atTop: boolean,
    rootIndex: number,
    rootName: string,
  ): void {
    for (const node of nodes) {
      if (isHidden(node.name) || (node.kind !== "file" && node.kind !== "folder")) {
        skipped += 1;
        continue;
      }
      const name = atTop
        ? freeName(node.name, node.kind === "folder", used)
        : node.name;
      const sourcePath = sourcePrefix.length > 0 ? `${sourcePrefix}/${node.name}` : node.name;
      const destPath = edgeName(destPrefix, name);
      if (node.kind === "file") {
        const size = Math.max(0, node.size);
        const sourceRelative = atTop ? "" : sourcePath.slice(rootName.length + 1);
        files.push({ path: destPath, sourcePath, rootIndex, sourceRelative, name, size });
        totalBytes += size;
        if (atTop) {
          topLevel.push({ name, path: destPath, sourceName: node.name, kind: "file" });
        }
        continue;
      }
      folders.push(destPath);
      if (atTop) {
        topLevel.push({ name, path: destPath, sourceName: node.name, kind: "folder" });
      }
      walk(node.children, sourcePath, destPath, false, rootIndex, rootName);
    }
  }

  for (let index = 0; index < tree.length; index += 1) {
    const node = tree[index];
    if (!node) continue;
    walk([node], "", destFolder, true, index, node.name);
  }

  let limit: ImportLimit | null = null;
  for (const file of files) {
    if (file.size > IMPORT_MAX_FILE_MB * MB) {
      limit = { kind: "file", name: file.name };
      break;
    }
  }
  if (limit === null && files.length > IMPORT_MAX_FILES) {
    limit = { kind: "files", count: files.length };
  }
  if (limit === null && totalBytes > IMPORT_MAX_TOTAL_MB * MB) {
    limit = { kind: "total", bytes: totalBytes };
  }

  return {
    destFolder,
    topLevel,
    files,
    folders,
    fileCount: files.length,
    totalBytes,
    skipped,
    limit,
  };
}

function grouped(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function importTargetLabel(destFolder: string): string {
  return destFolder.length === 0 ? "your library" : baseName(destFolder);
}

export function importPillText(count: number, destFolder: string): string {
  return `Copy ${count} ${count === 1 ? "item" : "items"} into ${importTargetLabel(destFolder)}`;
}

export function importLimitText(limit: ImportLimit): string {
  if (limit.kind === "files") {
    return `Too much to copy: ${grouped(limit.count)} files (limit ${grouped(IMPORT_MAX_FILES)})`;
  }
  if (limit.kind === "total") {
    const megabytes = Math.ceil(limit.bytes / MB);
    return `Too much to copy: ${grouped(megabytes)} MB (limit ${IMPORT_MAX_TOTAL_MB} MB)`;
  }
  return `Too much to copy: ${limit.name} is over ${IMPORT_MAX_FILE_MB} MB`;
}

export function importProgressText(done: number, total: number): string {
  return `Copying ${done} of ${total} files…`;
}

export function importDoneText(
  added: number,
  destFolder: string,
  skipped: number,
): string {
  let text = `Added ${added} ${added === 1 ? "file" : "files"} to ${importTargetLabel(destFolder)}.`;
  if (skipped > 0) {
    text += ` Skipped ${skipped} ${skipped === 1 ? "hidden file" : "hidden files"}.`;
  }
  return text;
}

export function importFailedText(
  added: number,
  destFolder: string,
  message: string,
): string {
  return `Added ${added} ${added === 1 ? "file" : "files"} to ${importTargetLabel(destFolder)}. ${message}`;
}
