import type { SkillInfo } from "./skills";

export type SlashCommandId =
  | "new"
  | "thread"
  | "tab"
  | "model"
  | "files"
  | "compact"
  | "export"
  | "search"
  | "settings";

export interface SlashCommand {
  id: SlashCommandId;
  name: string;
  about: string;
  key: string;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  { id: "new", name: "new", about: "New chat", key: "⌘N" },
  { id: "thread", name: "thread", about: "New thread from the last reply", key: "" },
  { id: "tab", name: "tab", about: "New tab", key: "⌘T" },
  { id: "model", name: "model", about: "Choose a model", key: "" },
  { id: "files", name: "files", about: "Add files", key: "⇧⌘A" },
  { id: "compact", name: "compact", about: "Summarize earlier messages", key: "" },
  { id: "export", name: "export", about: "Save this chat as a web page", key: "⇧⌘E" },
  { id: "search", name: "search", about: "Search chats", key: "⌘K" },
  { id: "settings", name: "settings", about: "Open Settings", key: "⌘," },
];

/** The visible text a Markdown prompt shows: Lexical escapes `_`, `*` and `~`. */
function visiblePromptText(text: string): string {
  return text.replace(/\\([!-/:-@[-`{-~])/g, "$1");
}

/** The text after / when the whole prompt is / and then no spaces, or null. */
export function slashQuery(text: string): string | null {
  const match = /^\/(\S*)$/.exec(visiblePromptText(text));
  return match === null ? null : (match[1] ?? "");
}

function words(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
}

function rank(query: string, name: string, about?: string): number | null {
  const needle = query.toLowerCase();
  if (needle.length === 0) return 0;
  if (name.toLowerCase().startsWith(needle)) return 0;
  if (words(name).some((word) => word.startsWith(needle))) return 1;
  if (about !== undefined && words(about).some((word) => word.startsWith(needle))) return 1;
  return null;
}

function ranked<T>(
  items: readonly T[],
  query: string,
  nameOf: (item: T) => string,
  aboutOf: (item: T) => string | undefined,
): T[] {
  const first: T[] = [];
  const later: T[] = [];
  for (const item of items) {
    const value = rank(query, nameOf(item), aboutOf(item));
    if (value === 0) first.push(item);
    else if (value === 1) later.push(item);
  }
  return [...first, ...later];
}

export function matchCommands(query: string): SlashCommand[] {
  return ranked(SLASH_COMMANDS, query, (command) => command.name, (command) => command.about);
}

export function matchSkills(query: string, skills: readonly SkillInfo[]): SkillInfo[] {
  const sorted = skills
    .filter((skill) => skill.on)
    .sort(
      (left, right) =>
        left.name.localeCompare(right.name) ||
        (left.folder < right.folder ? -1 : left.folder > right.folder ? 1 : 0),
    );
  return ranked(sorted, query, (skill) => skill.name, () => undefined);
}
