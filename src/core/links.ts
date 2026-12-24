export type LinkMode = "read" | "edit";

/** A project's linked folder as the webview sees it: no absolute path. */
export interface LinkedFolder {
  name: string;
  mode: LinkMode;
  exists: boolean;
}

interface ParsedLinkedPath {
  name: string;
  rest: string;
  /** Normalized model path: `@Name` at the link root, `@Name/rest` inside. */
  path: string;
}

export const LINK_READ_ONLY_ERROR =
  "This linked folder is read only. Ask the person to allow edits.";
export const LINK_UNAVAILABLE_ERROR = "This linked folder is not available.";

/** Parse a model path of the form `@Name` or `@Name/path`. Hidden parts are refused. */
export function parseLinkedPath(raw: string): ParsedLinkedPath | null {
  if (!raw.startsWith("@") || raw.length < 2 || raw.includes("\\") || raw.includes("\0")) {
    return null;
  }
  const body = raw.slice(1);
  const slash = body.indexOf("/");
  const name = slash === -1 ? body : body.slice(0, slash);
  if (name.length === 0 || name.startsWith(".")) return null;
  let rest = slash === -1 ? "" : body.slice(slash + 1);
  if (rest.endsWith("/")) rest = rest.slice(0, -1);
  if (rest.length > 0) {
    if (rest.startsWith("/")) return null;
    for (const part of rest.split("/")) {
      if (part.length === 0 || part === "." || part === ".." || part.startsWith(".")) {
        return null;
      }
    }
  }
  return { name, rest, path: rest.length > 0 ? `@${name}/${rest}` : `@${name}` };
}

export function isLinkedToolPath(path: string): boolean {
  return path.startsWith("@");
}

/** The linked folder's name for a model path, or null when it isn't a valid `@` path. */
export function linkedFolderName(path: string): string | null {
  return parseLinkedPath(path)?.name ?? null;
}

/** A folder or file name inside a project may not start with `@` or `.`, or hold a path separator. */
export function validLibraryName(name: string): boolean {
  return (
    name.length > 0 &&
    !name.startsWith("@") &&
    !name.startsWith(".") &&
    !/[/\\:*?"<>|]/.test(name) &&
    !/[\u0000-\u001f\u007f]/.test(name)
  );
}

/** The Allow card's header for a write inside a linked folder. */
export function linkedWriteTitle(toolName: string, folderName: string): string {
  if (toolName === "edit_file") return `Edit in ${folderName} (linked)`;
  if (toolName === "create_file") return `Create in ${folderName} (linked)`;
  if (toolName === "replace_file") return `Replace in ${folderName} (linked)`;
  if (toolName === "create_document") return `Make a document in ${folderName} (linked)`;
  return `Change in ${folderName} (linked)`;
}

/** The system text's one line for a linked folder. */
export function linkedFolderGuideLine(link: LinkedFolder): string {
  if (!link.exists) {
    return `Linked folder @${link.name} (not found): this folder is unavailable.`;
  }
  if (link.mode === "edit") {
    return `Linked folder @${link.name} (can edit): files outside the project that you can list, read, search and change.`;
  }
  return `Linked folder @${link.name} (read only): files outside the project that you can list, read and search.`;
}
