import {
  SKILL_DESCRIPTION_MAX,
  SKILL_FILE,
  SKILL_INSTRUCTIONS_MAX,
  SKILL_LIST_MAX_PATHS,
  SKILL_NAME_MAX,
} from "./config";
import { estimateTokens } from "./memory";
import { slugifyTitle, uniqueSlug } from "./notes";
import type { FileFingerprint } from "./sync";
import type { ConversationSkill, ConversationSkills } from "./types";

export const SKILL_HEADER =
  "Skills the person has added. When a request fits one, load it with load_skill before you start, then follow it. If a message starts with / and a skill's name, the person is asking for that skill.";
export const SKILL_SCRIPTS_NOTE =
  "Grapple can't run scripts or commands. Do what you can without them, and tell the person what you skipped.";

export interface RawSkillEntry {
  folder: string;
  text: string;
  files: readonly string[];
  cloud?: boolean;
  fingerprint?: FileFingerprint | null;
}

export type SkillProblem = "icloud" | "duplicate" | "no-description";

export interface ParsedSkill {
  name: string;
  description: string;
  body: string;
}

export interface SkillInfo extends ParsedSkill {
  folder: string;
  text: string;
  files: string[];
  cloud: boolean;
  /** True when the profile's settings file lists this folder as off. */
  off: boolean;
  problem?: SkillProblem;
  /** Effective on state: usable and not in the off list. */
  on: boolean;
  scripts: boolean;
  fingerprint?: FileFingerprint | null;
}

interface FrontMatterField {
  key: string;
  value: string;
  rawLines: string[];
}

function normalizeNewlines(text: string): string {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function foldOneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function stripIndent(lines: string[]): string[] {
  const nonEmpty = lines.filter((line) => line.trim().length > 0);
  const indent =
    nonEmpty.length === 0
      ? 0
      : Math.min(
          ...nonEmpty.map((line) => {
            const match = /^[ \t]*/.exec(line);
            return match?.[0].length ?? 0;
          }),
        );
  return lines.map((line) => line.slice(Math.min(indent, line.length)));
}

function blockValue(indicator: string, lines: string[]): string {
  const stripped = stripIndent(lines);
  if (indicator.startsWith("|")) {
    const value = stripped.join("\n");
    return indicator.includes("+") ? value : value.replace(/\n+$/, "");
  }
  let value = "";
  for (const line of stripped) {
    if (line.length === 0) {
      value = value.replace(/ $/, "");
      value += "\n";
      continue;
    }
    if (value.length > 0 && !value.endsWith("\n")) value += " ";
    value += line;
  }
  return indicator.includes("+") ? value : value.replace(/\n+$/, "");
}

function quotedValue(raw: string): string {
  if (raw.startsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "string") return parsed;
    } catch {
      // Not strict JSON: fall back to simple unescaping below.
    }
    const inner = raw.replace(/^"/, "").replace(/"$/, "");
    return inner.replace(/\\(["\\ntr])/g, (_match, char: string) => {
      if (char === "n") return "\n";
      if (char === "t") return "\t";
      if (char === "r") return "\r";
      return char;
    });
  }
  if (raw.startsWith("'")) {
    return raw.replace(/^'/, "").replace(/'$/, "").replace(/''/g, "'");
  }
  return raw;
}

function parseFrontMatter(lines: string[]): FrontMatterField[] {
  const fields: FrontMatterField[] = [];
  let current: FrontMatterField | null = null;
  let currentLines: string[] = [];
  const flush = (): void => {
    if (current === null) return;
    fields.push({ ...current, rawLines: [...currentLines] });
    current = null;
    currentLines = [];
  };
  for (const line of lines) {
    if (!/^[ \t]/.test(line)) {
      const match = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line);
      if (match !== null) {
        flush();
        current = { key: match[1]!, value: match[2] ?? "", rawLines: [] };
        currentLines = [line];
        continue;
      }
    }
    if (current !== null) {
      currentLines.push(line);
    }
  }
  flush();

  for (const field of fields) {
    const extra = field.rawLines.slice(1);
    const trimmed = field.value.trim();
    if (/^[|>][+-]?$/.test(trimmed)) {
      field.value = blockValue(trimmed, extra);
      continue;
    }
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
    ) {
      field.value = quotedValue(trimmed);
      continue;
    }
    const continuation = extra.map((line) => line.trim()).filter((line) => line.length > 0);
    field.value = [trimmed, ...continuation].join(" ");
  }
  return fields;
}

function frontMatterOf(lines: string[]): { fields: FrontMatterField[]; bodyStart: number } {
  if (lines[0]?.trim() !== "---") return { fields: [], bodyStart: 0 };
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.trim() === "---") {
      return {
        fields: parseFrontMatter(lines.slice(1, index)),
        bodyStart: index + 1,
      };
    }
  }
  return { fields: [], bodyStart: 0 };
}

/** Parse the name and description from SKILL.md, ignoring every other field. */
export function parseSkill(text: string, folder: string): ParsedSkill {
  const normalized = normalizeNewlines(text);
  const lines = normalized.split("\n");
  const { fields, bodyStart } = frontMatterOf(lines);
  const body = bodyStart === 0 ? normalized : lines.slice(bodyStart).join("\n");
  const nameField = fields.find((field) => field.key === "name");
  const descriptionField = fields.find((field) => field.key === "description");
  const parsedName = nameField === undefined ? "" : foldOneLine(nameField.value).slice(0, SKILL_NAME_MAX);
  const description =
    descriptionField === undefined
      ? ""
      : foldOneLine(descriptionField.value).slice(0, SKILL_DESCRIPTION_MAX);
  return {
    name: parsedName.length > 0 ? parsedName : folder,
    description,
    body,
  };
}

export function isSkillNameValid(name: string): boolean {
  return (
    name.length >= 1 &&
    name.length <= SKILL_NAME_MAX &&
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)
  );
}

export function hasScripts(files: readonly string[]): boolean {
  return files.some(
    (file) =>
      file.startsWith("scripts/") ||
      /\.(py|sh|bash|zsh|fish|js|mjs|cjs|ts|rb|pl|ps1|bat|cmd)$/i.test(file),
  );
}

export function buildSkills(
  rawEntries: readonly RawSkillEntry[],
  offFolders: readonly string[],
): SkillInfo[] {
  const sorted = [...rawEntries].sort((left, right) =>
    left.folder < right.folder ? -1 : left.folder > right.folder ? 1 : 0,
  );
  const seenNames = new Set<string>();
  const off = new Set(offFolders);
  const out: SkillInfo[] = [];
  for (const raw of sorted) {
    const cloud = raw.cloud === true;
    const parsed = cloud
      ? { name: raw.folder, description: "", body: "" }
      : parseSkill(raw.text, raw.folder);
    const duplicate = seenNames.has(parsed.name);
    seenNames.add(parsed.name);
    const problem: SkillProblem | undefined = duplicate
      ? "duplicate"
      : cloud
        ? "icloud"
        : parsed.description.length === 0
          ? "no-description"
          : undefined;
    const storedOff = off.has(raw.folder);
    const files = [...raw.files];
    out.push({
      folder: raw.folder,
      name: parsed.name,
      description: parsed.description,
      body: parsed.body,
      text: raw.text,
      files,
      cloud,
      off: storedOff,
      ...(problem === undefined ? {} : { problem }),
      on: problem === undefined && !storedOff,
      scripts: hasScripts(files),
      ...(raw.fingerprint === undefined ? {} : { fingerprint: raw.fingerprint }),
    });
  }
  out.sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      (left.folder < right.folder ? -1 : left.folder > right.folder ? 1 : 0),
  );
  return out;
}

export function skillsListTextFor(skills: readonly SkillInfo[]): string {
  const ordered = [...skills].sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      (left.folder < right.folder ? -1 : left.folder > right.folder ? 1 : 0),
  );
  return [
    SKILL_HEADER,
    ...ordered.map((skill) => `- ${skill.name}: ${skill.description}`),
  ].join("\n");
}

/** The exact skills list sent in the system text, or null when none are on. */
export function skillsListText(skills: readonly SkillInfo[]): string | null {
  const on = skills.filter((skill) => skill.on);
  if (on.length === 0) return null;
  return skillsListTextFor(on);
}

export function skillListTokens(skills: readonly SkillInfo[]): number {
  const text = skillsListText(skills);
  return text === null ? estimateTokens(SKILL_HEADER) : estimateTokens(text);
}

export function skillFolderFor(name: string): string {
  return slugifyTitle(name);
}

export function uniqueSkillFolder(name: string, existing: Iterable<string>): string {
  return uniqueSlug(skillFolderFor(name), existing);
}

export function buildConversationSkills(
  skills: readonly SkillInfo[],
): ConversationSkills | undefined {
  const candidates = skills.filter(
    (skill) => !skill.off && (skill.problem === undefined || skill.problem === "icloud"),
  );
  if (candidates.length === 0) return undefined;
  const listed = candidates.filter((skill) => skill.problem === undefined);
  if (listed.length === 0) return undefined;
  const cloud = candidates.filter((skill) => skill.problem === "icloud").length;
  const text = skillsListTextFor(listed);
  const conversationSkills: ConversationSkill[] = skills.map((skill) => ({
    folder: skill.folder,
    name: skill.name,
    description: skill.description,
    body: skill.body,
    text: skill.text,
    files: [...skill.files],
    scripts: skill.scripts,
    on: skill.on,
    ...(skill.problem === undefined ? {} : { problem: skill.problem }),
  }));
  return { listed: listed.length, cloud, text, skills: conversationSkills };
}

export interface SkillInput {
  name: unknown;
  description: unknown;
  instructions: unknown;
}

export interface ValidatedSkillInput {
  name: string;
  description: string;
  instructions: string;
}

export function validateSkillInput(
  input: SkillInput,
  existingName = false,
): { ok: true; value: ValidatedSkillInput } | { ok: false; error: string } {
  if (typeof input.name !== "string") {
    return { ok: false, error: "The skill name must be text." };
  }
  const name = input.name;
  if (!existingName && !isSkillNameValid(name)) {
    return {
      ok: false,
      error:
        "The skill name must be 1 to 64 lowercase letters, numbers and single hyphens, such as meeting-notes.",
    };
  }
  if (existingName && (name.length === 0 || name.includes("\n") || name.includes("\r"))) {
    return { ok: false, error: "The skill name must be one line." };
  }
  if (typeof input.description !== "string") {
    return { ok: false, error: "The description must be text." };
  }
  const description = input.description.trim();
  if (description.length === 0) {
    return { ok: false, error: "A skill needs a description." };
  }
  if (/[\r\n]/.test(description)) {
    return { ok: false, error: "The description must be one line." };
  }
  if (description.length > SKILL_DESCRIPTION_MAX) {
    return {
      ok: false,
      error: `Keep the description under ${SKILL_DESCRIPTION_MAX} characters.`,
    };
  }
  if (typeof input.instructions !== "string") {
    return { ok: false, error: "The instructions must be text." };
  }
  if (input.instructions.trim().length === 0) {
    return { ok: false, error: "The instructions can't be empty." };
  }
  if (input.instructions.length > SKILL_INSTRUCTIONS_MAX) {
    return {
      ok: false,
      error: `Keep the instructions under ${SKILL_INSTRUCTIONS_MAX.toLocaleString("en-US")} characters.`,
    };
  }
  return { ok: true, value: { name, description, instructions: input.instructions } };
}

function rawFrontMatterChunks(previousText: string | undefined): Array<{ key: string; lines: string[] }> {
  if (previousText === undefined) return [];
  const lines = normalizeNewlines(previousText).split("\n");
  if (lines[0]?.trim() !== "---") return [];
  const end = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (end === -1) return [];
  const body = lines.slice(1, end);
  const chunks: Array<{ key: string; lines: string[] }> = [];
  let current: { key: string; lines: string[] } | null = null;
  for (const line of body) {
    if (!/^[ \t]/.test(line)) {
      const match = /^([A-Za-z0-9_-]+)[ \t]*:/.exec(line);
      if (match !== null) {
        current = { key: match[1]!, lines: [line] };
        chunks.push(current);
        continue;
      }
    }
    if (current !== null) current.lines.push(line);
  }
  return chunks;
}

/** Write SKILL.md bytes, keeping other front matter fields when changing a skill. */
export function writeSkillFile(input: {
  name: string;
  description: string;
  instructions: string;
  previousText?: string;
}): string {
  const chunks = rawFrontMatterChunks(input.previousText);
  const nameLine = `name: ${input.name}`;
  const descriptionLine = `description: ${JSON.stringify(input.description)}`;
  let hasName = false;
  let hasDescription = false;
  const out: string[] = [];
  for (const chunk of chunks) {
    if (chunk.key === "name") {
      hasName = true;
      out.push(nameLine);
    } else if (chunk.key === "description") {
      hasDescription = true;
      out.push(descriptionLine);
    } else {
      out.push(...chunk.lines);
    }
  }
  if (!hasName) out.unshift(nameLine);
  if (!hasDescription) {
    const at = out.indexOf(nameLine);
    out.splice(at === -1 ? 0 : at + 1, 0, descriptionLine);
  }
  return ["---", ...out, "---", input.instructions].join("\n");
}

export interface SkillUndoPayload {
  kind: "skill";
  folder: string;
  name: string;
  previous: string;
  written: string;
  isNew: boolean;
}

export function parseSkillUndo(text: string): SkillUndoPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { kind?: unknown }).kind !== "skill" ||
    typeof (parsed as { folder?: unknown }).folder !== "string" ||
    typeof (parsed as { name?: unknown }).name !== "string" ||
    typeof (parsed as { previous?: unknown }).previous !== "string" ||
    typeof (parsed as { written?: unknown }).written !== "string" ||
    typeof (parsed as { isNew?: unknown }).isNew !== "boolean"
  ) {
    return null;
  }
  return parsed as SkillUndoPayload;
}

/** Other files shown in a load_skill result: at most SKILL_LIST_MAX_PATHS paths then a count. */
export function skillFilesBlock(files: readonly string[]): string {
  if (files.length === 0) return "";
  const shown = files.slice(0, SKILL_LIST_MAX_PATHS);
  const rest = files.length - shown.length;
  const lines = ["Other files:", ...shown.map((file) => `- ${file}`)];
  if (rest > 0) lines.push(`(+${rest} more ${rest === 1 ? "file" : "files"})`);
  return lines.join("\n");
}

export function skillInstructionsText(skill: {
  body: string;
  files: readonly string[];
  scripts: boolean;
}): string {
  const parts = [skill.body.trimEnd()];
  const filesBlock = skillFilesBlock(skill.files);
  if (filesBlock.length > 0) parts.push(filesBlock);
  if (skill.scripts) parts.push(SKILL_SCRIPTS_NOTE);
  return parts.filter((part) => part.length > 0).join("\n\n");
}

export { SKILL_FILE };
