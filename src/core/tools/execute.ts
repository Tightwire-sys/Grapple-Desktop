import {
  CHATS_FOLDER,
  SKILLS_DIR,
  SKILL_FILE,
  THEMES_MAX,
  TOOL_CREATE_MAX_FOLDERS,
  TOOL_DOWNLOAD_WAIT_MS,
  TOOL_EDIT_SHOW_MATCHES,
  TOOL_LIST_MAX_ENTRIES,
  TOOL_READ_DEFAULT_LINES,
  TOOL_READ_MAX_CHARS,
  TOOL_SEARCH_LINE_MAX,
  TOOL_SEARCH_REGEX_MAX_CHARS,
} from "../config";
import {
  TOOL_NOT_DOWNLOADED_HINT,
  TOOL_NOT_DOWNLOADED_REASON,
  isDownloadError,
  isDownloadErrorKind,
} from "../cloud";
import {
  parseThemeUndo,
  themeFromToolInput,
  themeModeWarnings,
  themeWarningText,
  undoTheme,
} from "../themes";
import type { Theme, ThemeCollection, ThemeModeWarning, ThemeUndoPayload } from "../themes";
import {
  MEMORY_FACT_TOO_LONG,
  addFact,
  normalizeFact,
  parseMemory,
} from "../memory";
import {
  noteFilePath,
  normalizeKeywords,
  parseNote,
  uniqueSlug,
  writeNote,
} from "../notes";
import type { Note } from "../notes";
import {
  buildSkills,
  parseSkillUndo,
  skillInstructionsText,
  validateSkillInput,
  writeSkillFile,
} from "../skills";
import type { RawSkillEntry, SkillUndoPayload } from "../skills";
import type { FileFingerprint } from "../sync";
import type { ConversationSkills } from "../types";
import {
  formatRecallResults,
  searchNotes,
  tokenize,
} from "../recall";
import {
  DOCUMENT_FROM_SOURCE_LINE,
  DOCUMENT_STALE_SOURCE_LINE,
} from "../documents/embedded";
import {
  documentFormat,
  readMarker,
  sourcePathFor,
  stripMarkerLine,
} from "../documents/source";
import type { DocumentFormat } from "../documents/source";
import { base64ToBytes, bytesToBase64 } from "../images";
import { baseName, parentOf } from "../paths";
import type { McpToolReply } from "../mcp";
import type {
  OwnSearchResponse,
  ToolBuild,
  ToolCallState,
  ToolDiff,
  ToolImage,
  ToolResult,
  WebFetchInfo,
  WebFetchResponse,
  WebSearchInfo,
  WebSource,
} from "../types";
import type { OwnSearchEngine } from "../config";
import { OWN_SEARCH_ENGINES } from "../config";
import { isAllowedWebUrl } from "../web-search";
import { capPageText, readablePageRaw } from "../readable";
import { cleanedRecord, cleaningQualifies, cleanText } from "../clean";
import { estimateTokens } from "../memory";
import { formatOwnSearchLines, ownSearchErrorText, parseOwnSearchResults } from "../own-search";
import { computeToolDiff } from "./diff";
import {
  LINK_READ_ONLY_ERROR,
  LINK_UNAVAILABLE_ERROR,
  parseLinkedPath,
} from "../links";
import type { LinkedFolder } from "../links";
import { formatError, formatResult, parseResult } from "./envelope";
import { formatSearchResult } from "./search";
import type { ToolSearchResponse } from "./search";
import {
  TOOL_DOC_HINT,
  isChatToolPath,
  isToolDocumentPath,
  isToolRenderImagePath,
  isToolRenderPdfPath,
  isToolTextPath,
  normalizeToolPath,
  resolveToolPath,
} from "./paths";
import { compareText } from "../compare-text";

export type { ToolResult } from "../types";

export type ToolPermissionDecision = "allow" | "deny" | "allow-chat";

export interface ToolPermissionRequest {
  callId: string;
  name: string;
  input: Record<string, unknown>;
  path: string;
  diff: ToolDiff;
  mcp?: { serverId: string; server: string; tool: string; signature: string; host?: string };
}

interface ToolHostEntry {
  name: string;
  kind: "folder" | "chat" | "about" | "other";
}

/** What core needs from the app to run the file tools. */
export interface ToolHost {
  list(dir: string): Promise<ToolHostEntry[]>;
  read(path: string): Promise<string>;
  write(path: string, contents: string): Promise<void>;
  /** Makes one folder, one level at a time, for create_file and create_document tools. */
  createFolder?: (path: string) => Promise<void>;
  trash(path: string): Promise<string>;
  undoPut(id: string, text: string): Promise<void>;
  undoGet(id: string): Promise<string>;
  permission(request: ToolPermissionRequest): Promise<ToolPermissionDecision>;
  autoAllowsWrites?: () => boolean;
  /** The profile's memory.md, read and written whole; remember uses these. */
  memoryRead?: () => Promise<string>;
  memoryWrite?: (contents: string) => Promise<void>;
  /** The profile's note files under .grapple/notes; recall and save_note use these. */
  notesList?: () => Promise<ReadonlyArray<{ slug: string; text: string }>>;
  notesRead?: (slug: string) => Promise<string>;
  notesWrite?: (slug: string, contents: string) => Promise<void>;
  notesTrash?: (slug: string) => Promise<string>;
  /** Today's date as YYYY-MM-DD for a note's front matter. */
  today?: () => string;
  /** Rust walks and matches text and document files for search_files. */
  search?: (
    root: string,
    path: string,
    query: string,
    glob?: string,
    options?: { regex: boolean; words: string[] },
  ) => Promise<ToolSearchResponse>;
  /** The app reads PDF and Word text through pdf.js and jszip. */
  readDocument?: (path: string) => Promise<{ pages: string[]; noPageBreaks?: boolean }>;
  /** The app reads a document's exact bytes. */
  readBytes?: (path: string) => Promise<Uint8Array>;
  /** Metadata-only cloud check, used to time downloads but not local reads. */
  cloud?: (path: string) => Promise<boolean>;
  /** The app reads the hidden Markdown source a Grapple document carries. */
  readDocumentSource?: (
    path: string,
    bytes: Uint8Array,
  ) => Promise<{ source: string; fresh: boolean } | null>;
  /** The app builds a Word or PDF document from Markdown through core's parser and parts. */
  buildDocument?: (
    format: "docx" | "pdf",
    source: string,
    title: string,
  ) => Promise<Uint8Array>;
  /** The app writes binary file bytes through Rust's byte writer. */
  writeBytes?: (path: string, bytes: Uint8Array) => Promise<void>;
  /** The app renders one PDF page or image for render_page, when the model can see. */
  renderPage?: (
    path: string,
    page: number,
  ) => Promise<{
    mediaType: string;
    base64: string;
    width: number;
    height: number;
    pages: number;
  }>;
  /** The project's linked folders, with their modes and whether each folder exists. */
  links?: () => Promise<readonly LinkedFolder[]>;
  /** Tests may pass project on the host; the run loop passes the conversation's project. */
  project?: string;
  /** True while the next write will move a Chats chat into its own folder. */
  movePending?: () => boolean;
  /** True for a Chats chat that doesn't have its own project folder yet. */
  looseChat?: () => boolean;
  /** A chat in Chats may move into its own top-level folder on its first allowed write. */
  beforeCommitWrite?: (
    prepared: PreparedWrite,
  ) => Promise<
    | { ok: true; moved?: boolean; folder?: string; noteFolder?: string }
    | { ok: false; reason: string }
  >;
  /** Rust downloads and extracts a page for fetch_page. */
  webFetch?: (url: string) => Promise<WebFetchResponse>;
  /** Rust runs an own-key search for web_search. */
  ownSearch?: (engine: OwnSearchEngine, query: string) => Promise<OwnSearchResponse>;
  /** The profile's saved theme collection and accent; create_theme uses these. */
  themeState?: () => Promise<{ current: string; own: Theme[]; accent: string }>;
  /** Saves the collection and sets the accent, then applies the theme. */
  themeSave?: (state: ThemeCollection, accent: string) => Promise<void>;
  /** A new Grapple-owned theme id. */
  themeId?: () => string;
  /** The profile's skills, refreshed from disk for each send. */
  skillsList?: () => Promise<readonly RawSkillEntry[]>;
  /** Folder names the profile's settings file records as off. */
  skillsOff?: () => readonly string[] | Promise<readonly string[]>;
  skillsReadFile?: (folder: string, path: string) => Promise<string>;
  skillsWrite?: (
    folder: string,
    contents: string,
    fingerprint?: FileFingerprint | null,
  ) => Promise<{ conflict?: string } | void>;
  skillsTrash?: (folder: string) => Promise<string>;
  /** Called after save_skill writes a skill, so the folder is on. */
  skillsEnable?: (folder: string) => void | Promise<void>;
  /** Rust checks the server is on and its command was accepted; returns its current signature. */
  mcpReady?: (
    serverId: string,
    toolName: string,
  ) => Promise<{ ok: true; signature: string } | { ok: false; error: string }>;
  /** Rust runs one allowed MCP tool call. */
  mcpCall?: (request: {
    callId: string;
    serverId: string;
    serverName: string;
    toolName: string;
    input: Record<string, unknown>;
    timeoutMs: number;
  }) => Promise<{ ok: true; reply: McpToolReply } | { ok: false; error: string }>;
  /** Rust sends notifications/cancelled for a call the person stopped. */
  mcpCancel?: (callId: string) => void;
}

interface ReadToolOutcome {
  result: ToolResult;
  state: ToolCallState;
  error: boolean;
  fetch?: WebFetchInfo;
  webSearch?: WebSearchInfo;
  sources?: WebSource[];
}

type EnvelopeErrorCode =
  | "PATH_OUTSIDE"
  | "CHAT_FILE"
  | "NOT_TEXT"
  | "NOT_FOUND"
  | "EXISTS"
  | "NO_MATCH"
  | "AMBIGUOUS_MATCH"
  | "BAD_RANGE"
  | "TOO_LONG"
  | "DUPLICATE"
  | "MEMORY_OFF"
  | "DENIED"
  | "MOVE_FAILED"
  | "EMPTY_QUERY"
  | "BAD_PATTERN"
  | "NOT_DOWNLOADED"
  | "INTERNAL";

function errorResult(
  code: EnvelopeErrorCode,
  reason: string,
  hint?: string,
): { ok: false; result: ToolResult } {
  return {
    ok: false,
    result: {
      content: formatError(code, reason, hint),
      isError: true,
    },
  };
}

export function moveFailedResult(reason: string): ToolResult {
  return {
    content: formatError(
      "MOVE_FAILED",
      reason,
      "Nothing was deleted. Check the library and try again.",
    ),
    isError: true,
  };
}

function pathInsideSkill(raw: string): boolean {
  if (raw.length === 0 || raw.includes("\0") || raw.includes("\\")) return false;
  if (raw.startsWith("/")) return false;
  const parts = raw.split("/");
  return parts.every(
    (part) => part.length > 0 && part !== "." && part !== ".." && !part.startsWith("."),
  );
}

export async function executeLoadSkillTool(
  input: Record<string, unknown>,
  skills: ConversationSkills | undefined,
  host: ToolHost,
): Promise<ReadToolOutcome> {
  const name = textOf(input, "name");
  const available = (skills?.skills ?? []).filter((skill) => skill.on);
  const nameList = [...available].map((skill) => skill.name).sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  if (name === null || name.trim().length === 0) {
    return readError(
      "NOT_FOUND",
      "No skill name was given.",
      nameList.length === 0
        ? "No skills are on."
        : `Skills that are on: ${nameList.join(", ")}.`,
    );
  }
  const trimmedName = name.trim();
  const found = available.find((skill) => skill.name === trimmedName);
  if (found === undefined) {
    const exists = (skills?.skills ?? []).find((skill) => skill.name === trimmedName);
    if (exists !== undefined) {
      return readError(
        "DENIED",
        `The skill "${trimmedName}" is off.`,
        "Ask the person to turn it on in Settings > Skills.",
      );
    }
    return readError(
      "NOT_FOUND",
      `No skill named "${trimmedName}".`,
      nameList.length === 0
        ? "No skills are on."
        : `Skills that are on: ${nameList.join(", ")}.`,
    );
  }
  const rawFile = input.file;
  let file: string | null = null;
  if (rawFile !== undefined) {
    if (typeof rawFile !== "string" || !pathInsideSkill(rawFile)) {
      return readError(
        "PATH_OUTSIDE",
        "Paths stay inside the skill.",
        "Use a path inside this skill.",
      );
    }
    file = rawFile;
  }
  let text: string;
  if (file === null || file === SKILL_FILE) {
    text = skillInstructionsText({
      body: found.body,
      files: found.files,
      scripts: found.scripts,
    });
  } else {
    if (!found.files.includes(file)) {
      const listed =
        found.files.length > 0
          ? `Files in this skill: ${found.files.join(", ")}.`
          : "This skill has no other files.";
      return readError(
        "NOT_FOUND",
        `No file "${file}" in skill "${found.name}".`,
        listed,
      );
    }
    if (host.skillsReadFile === undefined) {
      return readError("INTERNAL", "Skills aren't available.");
    }
    try {
      text = await host.skillsReadFile(found.folder, file);
    } catch (error: unknown) {
      const value =
        typeof error === "object" && error !== null
          ? (error as { kind?: unknown; message?: unknown })
          : {};
      const kind = typeof value.kind === "string" ? value.kind : "";
      const message = typeof value.message === "string" ? value.message : "";
      if (kind === "not_text" || /isn't text|not text/i.test(message)) {
        return readError("NOT_TEXT", "That file isn't text.");
      }
      if (isDownloadError(error)) return notDownloadedOutcome();
      if (kind === "too_large") return readError("TOO_LONG", "That file is too large.");
      return readError("NOT_FOUND", `No file "${file}" in skill "${found.name}".`);
    }
  }
  const spans = lineSpans(text);
  const total = spans.length;
  const startValue = integerParam(input.start_line);
  if (startValue === null) {
    return readError(
      "BAD_RANGE",
      `${found.name} has ${total} lines.`,
      `Ask for lines inside 1-${total}.`,
    );
  }
  const start = startValue ?? 1;
  if (start < 1 || start > total) {
    return readError(
      "BAD_RANGE",
      `${found.name} has ${total} lines.`,
      `Ask for lines inside 1-${total}.`,
    );
  }
  const requestedEnd = Math.min(total, start + TOOL_READ_DEFAULT_LINES - 1);
  let payload = "";
  let lastIncluded = start - 1;
  let charCapped = false;
  for (let index = start - 1; index < requestedEnd; index += 1) {
    const line = spans[index]?.text ?? "";
    const separator = payload.length === 0 ? 0 : 1;
    if (payload.length + separator + line.length > TOOL_READ_MAX_CHARS) {
      charCapped = true;
      if (payload.length === 0) {
        payload = line.slice(0, TOOL_READ_MAX_CHARS);
        lastIncluded = index + 1;
      }
      break;
    }
    payload += `${separator === 0 ? "" : "\n"}${line}`;
    lastIncluded = index + 1;
  }
  const truncated = lastIncluded < total || charCapped;
  return {
    result: {
      content: formatResult({
        status: truncated ? "truncated" : "ok",
        meta: `lines=${start}-${lastIncluded}/${total}`,
        ...(truncated
          ? { headers: { hint: `Ask for start_line=${lastIncluded + 1} to read the next lines.` } }
          : {}),
        payload,
      }),
      isError: false,
    },
    state: "done",
    error: false,
  };
}

export interface PreparedSaveSkill {
  ok: true;
  kind: "save_skill";
  name: "save_skill";
  skillName: string;
  description: string;
  instructions: string;
  folder: string;
  content: string;
  previousText: string;
  replacing: boolean;
  fingerprint: FileFingerprint | null;
  modelPath: string;
  diff: ToolDiff;
}

type PrepareSaveSkillOutcome = PreparedSaveSkill | { ok: false; result: ToolResult };

export async function prepareSaveSkillTool(
  input: Record<string, unknown>,
  host: ToolHost,
): Promise<PrepareSaveSkillOutcome> {
  if (host.skillsList === undefined || host.skillsWrite === undefined) {
    return internalError("Skills aren't available.");
  }
  let raw: readonly RawSkillEntry[];
  try {
    raw = await host.skillsList();
  } catch {
    return internalError("Couldn't read skills.");
  }
  let off: readonly string[] = [];
  try {
    off = (await host.skillsOff?.()) ?? [];
  } catch {
    off = [];
  }
  const skills = buildSkills(raw, off);
  const rawName = typeof input.name === "string" ? input.name : "";
  const matches = skills.filter((skill) => skill.name === rawName);
  if (matches.length > 1) {
    return errorResult(
      "DENIED",
      `Two skills share the name "${rawName}".`,
      "Rename or remove one of them in Settings > Skills, then ask again.",
    );
  }
  const existing = matches[0];
  if (existing !== undefined) {
    if (existing.problem === "icloud") {
      return errorResult(
        "DENIED",
        `The skill "${existing.name}" is still in iCloud, not on this Mac yet.`,
        "Open it once in Finder or Settings > Skills so iCloud downloads it, then ask again.",
      );
    }
    if (existing.problem === "no-description") {
      return errorResult(
        "DENIED",
        `The skill "${existing.name}" has no description in its SKILL.md.`,
        "Add a description to SKILL.md, then ask again.",
      );
    }
    if (existing.problem === "duplicate") {
      return errorResult(
        "DENIED",
        `Two skills share the name "${existing.name}".`,
        "Rename or remove one of them in Settings > Skills, then ask again.",
      );
    }
    if (existing.off || !existing.on) {
      return errorResult(
        "DENIED",
        `The skill "${existing.name}" is off.`,
        "Ask the person to turn it on in Settings > Skills before you change it.",
      );
    }
  }
  const checked = validateSkillInput(
    {
      name: input.name,
      description: input.description,
      instructions: input.instructions,
    },
    existing !== undefined,
  );
  if (!checked.ok) return internalError(checked.error);
  const { name, description, instructions } = checked.value;
  const folder =
    existing !== undefined
      ? existing.folder
      : uniqueSlug(name, raw.map((entry) => entry.folder));
  const content = writeSkillFile({
    name,
    description,
    instructions,
    ...(existing === undefined ? {} : { previousText: existing.text }),
  });
  const modelPath = `${SKILLS_DIR}/${folder}/${SKILL_FILE}`;
  const diff = computeToolDiff(
    modelPath,
    existing === undefined ? null : existing.text,
    content,
  );
  return {
    ok: true,
    kind: "save_skill",
    name: "save_skill",
    skillName: name,
    description,
    instructions,
    folder,
    content,
    previousText: existing?.text ?? "",
    replacing: existing !== undefined,
    fingerprint: existing?.fingerprint ?? null,
    modelPath,
    diff,
  };
}

export async function commitPreparedSaveSkill(
  prepared: PreparedSaveSkill,
  host: ToolHost,
  undoId: string | null,
): Promise<{ result: ToolResult; state: ToolCallState; undoId?: string }> {
  if (host.skillsWrite === undefined) {
    return { result: internalError("Skills aren't available.").result, state: "error" };
  }
  const changedError = () =>
    errorResult(
      "INTERNAL",
      "That file changed since the diff was shown. Ask again to see the new diff.",
    ).result;
  let result: { conflict?: string } | void;
  try {
    result = await host.skillsWrite(
      prepared.folder,
      prepared.content,
      prepared.fingerprint,
    );
  } catch (error: unknown) {
    const message = errorMessageOf(error);
    if (message.includes("changed since the diff was shown")) {
      return { result: changedError(), state: "error" };
    }
    return { result: internalError("Couldn't save that skill.").result, state: "error" };
  }
  if (result !== undefined && result.conflict !== undefined) {
    return { result: changedError(), state: "error" };
  }
  let undoAvailable = false;
  if (undoId !== null) {
    const payload: SkillUndoPayload = {
      kind: "skill",
      folder: prepared.folder,
      name: prepared.skillName,
      previous: prepared.previousText,
      written: prepared.content,
      isNew: !prepared.replacing,
    };
    try {
      await host.undoPut(undoId, JSON.stringify(payload));
      undoAvailable = true;
    } catch {
      // The skill is saved; only Undo is unavailable.
    }
  }
  if (host.skillsEnable !== undefined) {
    try {
      await host.skillsEnable(prepared.folder);
    } catch {
      // The save still succeeded.
    }
  }
  return {
    result: {
      content: formatResult({
        status: "ok",
        payload: `Saved skill: ${prepared.skillName}`,
      }),
      isError: false,
    },
    state: "done",
    ...(undoAvailable && undoId !== null ? { undoId } : {}),
  };
}

export { parseSkillUndo };

export function deniedResult(): ToolResult {
  return {
    content: formatError(
      "DENIED",
      "The person denied this change.",
      "Ask them before trying again.",
    ),
    isError: true,
  };
}

function pathError(): { ok: false; result: ToolResult } {
  return errorResult("PATH_OUTSIDE", "Paths stay inside this project.", "Use a path relative to the project root.");
}

function chatError(): { ok: false; result: ToolResult } {
  return errorResult("CHAT_FILE", "Chats aren't open to tools.", "Work with notes and text files instead.");
}

function textError(): { ok: false; result: ToolResult } {
  return errorResult("NOT_TEXT", "Only text files can be used with tools.", TOOL_DOC_HINT);
}

function notFoundError(): { ok: false; result: ToolResult } {
  return errorResult("NOT_FOUND", "That file doesn't exist.", "Call list_files to see what's there.");
}

function internalError(reason: string): { ok: false; result: ToolResult } {
  return errorResult("INTERNAL", reason);
}

function notDownloadedResult(): { ok: false; result: ToolResult } {
  return errorResult(
    "NOT_DOWNLOADED",
    TOOL_NOT_DOWNLOADED_REASON,
    TOOL_NOT_DOWNLOADED_HINT,
  );
}

type WaitResult<T> =
  | { ok: true; value: T }
  | { ok: false; kind: "timeout" | "download" };

/** Waits up to TOOL_DOWNLOAD_WAIT_MS only when the named file isn't on this Mac yet. */
async function waitForFile<T>(
  host: ToolHost,
  path: string,
  task: () => Promise<T>,
): Promise<WaitResult<T>> {
  let cloud = false;
  if (host.cloud !== undefined) {
    try {
      cloud = await host.cloud(path);
    } catch {
      cloud = false;
    }
  }
  const run = task().then(
    (value): WaitResult<T> => ({ ok: true, value }),
    (error: unknown): WaitResult<T> => {
      if (isDownloadError(error)) return { ok: false, kind: "download" };
      throw error;
    },
  );
  if (!cloud) return run;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run,
      new Promise<WaitResult<T>>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, kind: "timeout" }), TOOL_DOWNLOAD_WAIT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function pathOf(input: Record<string, unknown>): string | null {
  return typeof input.path === "string" ? input.path : null;
}

function textOf(input: Record<string, unknown>, key: string): string | null {
  return typeof input[key] === "string" ? (input[key] as string) : null;
}

async function linkedFolders(host: ToolHost): Promise<readonly LinkedFolder[]> {
  if (host.links === undefined) return [];
  try {
    return await host.links();
  } catch {
    return [];
  }
}

async function linkedFolderFor(
  host: ToolHost,
  name: string,
): Promise<LinkedFolder | null> {
  return (await linkedFolders(host)).find((link) => link.name === name) ?? null;
}

function linkedUnavailableError(): { ok: false; result: ToolResult } {
  return errorResult("NOT_FOUND", LINK_UNAVAILABLE_ERROR, "This linked folder is gone or moved.");
}

function linkedReadOnlyError(): { ok: false; result: ToolResult } {
  return errorResult("DENIED", LINK_READ_ONLY_ERROR);
}

async function checkLinkedRead(
  rawPath: string,
  host: ToolHost,
): Promise<{ ok: false; result: ToolResult } | null> {
  if (!rawPath.startsWith("@")) return null;
  const parsed = parseLinkedPath(rawPath);
  if (parsed === null) return pathError();
  const link = await linkedFolderFor(host, parsed.name);
  if (link === null) return pathError();
  if (!link.exists) return linkedUnavailableError();
  return null;
}

async function checkLinkedWrite(
  rawPath: string,
  host: ToolHost,
): Promise<{ ok: false; result: ToolResult } | null> {
  if (!rawPath.startsWith("@")) return null;
  const parsed = parseLinkedPath(rawPath);
  if (parsed === null) return pathError();
  const link = await linkedFolderFor(host, parsed.name);
  if (link === null) return pathError();
  if (!link.exists) return linkedUnavailableError();
  if (link.mode === "read") return linkedReadOnlyError();
  return null;
}

function inChatsFolder(project: string, dir: string): boolean {
  const root = project.length > 0 ? `${project}/${CHATS_FOLDER}` : CHATS_FOLDER;
  return dir === root || dir.startsWith(`${root}/`);
}

function checkReadablePath(
  project: string,
  path: string,
  allowDocuments = false,
): { ok: true; resolved: string } | { ok: false; result: ToolResult } {
  let resolved: string;
  try {
    resolved = resolveToolPath(project, path);
  } catch {
    const error = pathError();
    return { ok: false, result: error.result };
  }
  if (isChatToolPath(resolved)) {
    const error = chatError();
    return { ok: false, result: error.result };
  }
  if (!isToolTextPath(resolved) && !(allowDocuments && isToolDocumentPath(resolved))) {
    const error = textError();
    return { ok: false, result: error.result };
  }
  return { ok: true, resolved };
}

function readError(outcome: EnvelopeErrorCode, reason: string, hint?: string): ReadToolOutcome {
  return {
    result: { content: formatError(outcome, reason, hint), isError: true },
    state: "error",
    error: true,
  };
}

function notDownloadedOutcome(): ReadToolOutcome {
  return readError("NOT_DOWNLOADED", TOOL_NOT_DOWNLOADED_REASON, TOOL_NOT_DOWNLOADED_HINT);
}

interface LineSpan {
  text: string;
}

function lineSpans(text: string): LineSpan[] {
  if (text.length === 0) return [{ text: "" }];
  const spans: LineSpan[] = [];
  let start = 0;
  while (start < text.length) {
    const newline = text.indexOf("\n", start);
    const end = newline === -1 ? text.length : newline;
    spans.push({ text: text.slice(start, end) });
    start = newline === -1 ? text.length : newline + 1;
  }
  return spans;
}

function badRange(rawPath: string, total: number): ReadToolOutcome {
  return readError(
    "BAD_RANGE",
    `${rawPath} has ${total} lines.`,
    `Ask for lines inside 1-${total}.`,
  );
}

function integerParam(value: unknown): number | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value === "number" && Number.isInteger(value)) return value;
  return null;
}

function editDistance(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (current[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

function cutLine(line: string): string {
  return line.length > TOOL_SEARCH_LINE_MAX
    ? `${line.slice(0, TOOL_SEARCH_LINE_MAX)}…`
    : line;
}

function numberedLine(lineNumber: number, text: string): string {
  return `  ${lineNumber}: ${cutLine(text)}`;
}

function closestMatchHint(fileText: string, oldText: string): string {
  const limited = fileText.slice(0, TOOL_READ_MAX_CHARS);
  const lines = limited.split("\n");
  const target = (oldText.split("\n").find((line) => line.trim().length > 0) ?? "").trim();
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < lines.length; index += 1) {
    const distance = editDistance((lines[index] ?? "").trim(), target);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  const start = Math.max(0, bestIndex - 2);
  const end = Math.min(lines.length - 1, bestIndex + 2);
  const context = lines.slice(start, end + 1).join("\n");
  const closest = numberedLine(bestIndex + 1, lines[bestIndex] ?? "");
  return `Closest match at line ${bestIndex + 1}:\n${context}\n${closest}\nCopy the exact text, including spaces.`;
}

interface Occurrence {
  line: number;
  text: string;
}

function occurrenceDetails(text: string, needle: string): Occurrence[] {
  const out: Occurrence[] = [];
  if (needle.length === 0) return out;
  let at = text.indexOf(needle);
  while (at !== -1) {
    const lineStart = text.lastIndexOf("\n", at - 1) + 1;
    const lineEnd = text.indexOf("\n", at);
    out.push({
      line: 1 + (text.slice(0, at).match(/\n/g)?.length ?? 0),
      text: text.slice(lineStart, lineEnd === -1 ? text.length : lineEnd),
    });
    at = text.indexOf(needle, at + needle.length);
  }
  return out;
}

interface DocTextResult {
  pages: string[];
  noPageBreaks?: boolean;
}

async function readDocumentOutcome(
  rawPath: string,
  resolved: string,
  input: Record<string, unknown>,
  host: ToolHost,
): Promise<ReadToolOutcome> {
  if (host.readDocument === undefined) {
    return readError("INTERNAL", "Document reading isn't available.");
  }
  let doc: DocTextResult;
  try {
    const waited = await waitForFile(host, resolved, () => host.readDocument!(resolved));
    if (!waited.ok) return notDownloadedOutcome();
    doc = waited.value;
  } catch (error: unknown) {
    const kind =
      typeof error === "object" && error !== null && "kind" in error
        ? (error as { kind?: unknown }).kind
        : null;
    if (isDownloadErrorKind(kind)) return notDownloadedOutcome();
    if (kind === "too_large") {
      return readError("TOO_LONG", "That file is too large.");
    }
    return readError("NOT_FOUND", "That file doesn't exist.", "Call list_files to see what's there.");
  }
  const total = doc.pages.length;
  const startValue = integerParam(input.start_page);
  const endValue = integerParam(input.end_page);
  if (startValue === null || endValue === null) {
    return readError("BAD_RANGE", `${rawPath} has ${total} pages.`, `Ask for pages inside 1-${total}.`);
  }
  const start = startValue ?? 1;
  const end = endValue ?? total;
  if (start < 1 || end < 1 || start > total || end < start) {
    return readError("BAD_RANGE", `${rawPath} has ${total} pages.`, `Ask for pages inside 1-${total}.`);
  }
  const requestedEnd = Math.min(end, total);
  if (
    isToolRenderPdfPath(resolved) &&
    doc.pages.every((page) => page.trim().length === 0)
  ) {
    const hint =
      host.renderPage !== undefined
        ? "This PDF has no text layer. Use render_page to look at a page."
        : "This PDF has no text layer, and this model can't see images.";
    return {
      result: {
        content: formatResult({
          status: "ok",
          meta: `pages=${start}-${requestedEnd}/${total}`,
          headers: { hint },
          payload: "",
        }),
        isError: false,
      },
      state: "done",
      error: false,
    };
  }
  const noBreaks = isToolDocumentPath(resolved) &&
    resolved.toLowerCase().endsWith(".docx") &&
    doc.pages.length === 1 &&
    doc.noPageBreaks === true;
  let payload = "";
  let lastIncluded = start - 1;
  let capStopped = false;
  for (let index = start - 1; index < requestedEnd; index += 1) {
    const pageNumber = index + 1;
    const suffix =
      noBreaks && total === 1 ? " (Word didn't save page breaks)" : "";
    const block = `--- page ${pageNumber} of ${total}${suffix} ---\n${doc.pages[index] ?? ""}`;
    const separator = payload.length === 0 ? 0 : 1;
    if (payload.length + separator + block.length > TOOL_READ_MAX_CHARS) {
      capStopped = true;
      if (payload.length === 0) {
        payload = block;
        lastIncluded = pageNumber;
      }
      break;
    }
    payload += `${separator === 0 ? "" : "\n"}${block}`;
    lastIncluded = pageNumber;
  }
  const truncated = lastIncluded < total || capStopped;
  const headers =
    capStopped && lastIncluded < total
      ? { hint: `Ask for start_page=${lastIncluded + 1} to read the next pages.` }
      : undefined;
  return {
    result: {
      content: formatResult({
        status: truncated ? "truncated" : "ok",
        meta: `pages=${start}-${lastIncluded}/${total}`,
        ...(headers === undefined ? {} : { headers }),
        payload,
      }),
      isError: false,
    },
    state: "done",
    error: false,
  };
}

async function renderPageOutcome(
  rawPath: string,
  resolved: string,
  input: Record<string, unknown>,
  host: ToolHost,
): Promise<ReadToolOutcome> {
  if (resolved.toLowerCase().endsWith(".docx")) {
    return readError(
      "NOT_TEXT",
      "Only PDF and image files can be rendered.",
      "Word pages can't be rendered yet. Use read_file for the text.",
    );
  }
  if (!isToolRenderPdfPath(resolved) && !isToolRenderImagePath(resolved)) {
    return readError(
      "NOT_TEXT",
      "Only PDF and image files can be rendered.",
      "Use read_file for text files.",
    );
  }
  const pageValue = integerParam(input.page);
  if (pageValue === null) {
    return readError("BAD_RANGE", "The page must be a whole number.", "Ask for a page from 1 on.");
  }
  const page = pageValue ?? 1;
  if (page < 1) {
    return readError("BAD_RANGE", "The page must be a whole number.", "Ask for a page from 1 on.");
  }
  if (host.renderPage === undefined) {
    return readError("INTERNAL", "Page rendering isn't available.");
  }
  let rendered: {
    mediaType: string;
    base64: string;
    width: number;
    height: number;
    pages: number;
  };
  try {
    const waited = await waitForFile(host, resolved, () => host.renderPage!(resolved, page));
    if (!waited.ok) return notDownloadedOutcome();
    rendered = waited.value;
  } catch (error: unknown) {
    const value =
      typeof error === "object" && error !== null
        ? (error as { kind?: unknown; pages?: unknown })
        : {};
    if (isDownloadErrorKind(value.kind)) return notDownloadedOutcome();
    if (value.kind === "too_large") {
      return readError("TOO_LONG", "That file is too large to render.");
    }
    if (value.kind === "bad_range" && typeof value.pages === "number") {
      return readError(
        "BAD_RANGE",
        `${rawPath} has ${value.pages} pages.`,
        `Ask for a page inside 1-${value.pages}.`,
      );
    }
    return readError("INTERNAL", "Couldn't render that page.");
  }
  if (page > rendered.pages) {
    return readError(
      "BAD_RANGE",
      `${rawPath} has ${rendered.pages} pages.`,
      `Ask for a page inside 1-${rendered.pages}.`,
    );
  }
  const images: ToolImage[] = [{ mediaType: rendered.mediaType, base64: rendered.base64 }];
  return {
    result: {
      content: formatResult({
        status: "ok",
        meta: `path=${rawPath} page=${page} pages=${rendered.pages} pixels=${rendered.width}x${rendered.height}`,
        payload: `Page ${page} of ${rendered.pages} is attached as an image.`,
      }),
      isError: false,
      images,
    },
    state: "done",
    error: false,
  };
}

export async function executeReadTool(
  name: string,
  input: Record<string, unknown>,
  project: string,
  host: ToolHost,
  memoryOff = false,
): Promise<ReadToolOutcome> {
  if (name === "list_files") {
    const rawPath = input.path;
    if (rawPath !== undefined && typeof rawPath !== "string") {
      return readError("PATH_OUTSIDE", "Paths stay inside this project.", "Use a path relative to the project root.");
    }
    const folded = typeof rawPath === "string" ? normalizeToolPath(rawPath) : "";
    const listPath = folded === "." || folded === "./" ? "" : folded;
    let dir = project;
    let linkedDir = false;
    if (listPath.length > 0) {
      if (listPath.startsWith("@")) {
        const linked = await checkLinkedRead(listPath, host);
        if (linked !== null) return { result: linked.result, state: "error", error: true };
        linkedDir = true;
      }
      try {
        dir = resolveToolPath(project, listPath);
      } catch {
        return readError("PATH_OUTSIDE", "Paths stay inside this project.", "Use a path relative to the project root.");
      }
      if (isChatToolPath(dir)) {
        return readError("CHAT_FILE", "Chats aren't open to tools.", "Work with notes and text files instead.");
      }
    }
    try {
      const entries = await host.list(dir);
      const hideChats = !linkedDir && inChatsFolder(project, dir);
      const visible = entries.filter(
        (entry) => !entry.name.startsWith(".") && !(hideChats && isChatToolPath(entry.name)),
      );
      const folders = visible
        .filter((entry) => entry.kind === "folder")
        .map((entry) => `${entry.name}/`)
        .sort(compareText);
      const files = visible
        .filter((entry) => entry.kind !== "folder")
        .map((entry) => entry.name)
        .sort(compareText);
      const atRoot = listPath.length === 0;
      const linkLines = atRoot && project !== CHATS_FOLDER
        ? (await linkedFolders(host)).map((link) =>
            link.exists === false
              ? `@${link.name}/ (linked, not found)`
              : link.mode === "edit"
                ? `@${link.name}/ (linked, can edit)`
                : `@${link.name}/ (linked, read only)`,
          )
        : [];
      const names = [...folders, ...files, ...linkLines];
      const total = names.length;
      const shown = names.slice(0, TOOL_LIST_MAX_ENTRIES);
      const truncated = total > TOOL_LIST_MAX_ENTRIES;
      const loose = host.looseChat?.() === true || project === CHATS_FOLDER;
      const payload =
        total === 0 && atRoot && loose
          ? "(no files: this chat isn't in a project folder yet. Creating a file makes a new folder for this chat and moves the chat into it.)"
          : truncated
            ? `${shown.join("\n")}\n(+${total - TOOL_LIST_MAX_ENTRIES} more; pass a deeper path to narrow)`
            : shown.join("\n");
      return {
        result: {
          content: formatResult({
            status: truncated ? "truncated" : "ok",
            meta: `entries=${Math.min(total, TOOL_LIST_MAX_ENTRIES)}/${total}`,
            payload,
          }),
          isError: false,
        },
        state: "done",
        error: false,
      };
    } catch {
      return readError("NOT_FOUND", "That file doesn't exist.", "Call list_files to see what's there.");
    }
  }

  if (name === "read_file") {
    const inputPath = pathOf(input);
    if (inputPath === null) {
      return readError("PATH_OUTSIDE", "Paths stay inside this project.", "Use a path relative to the project root.");
    }
    const rawPath = normalizeToolPath(inputPath);
    const linked = await checkLinkedRead(rawPath, host);
    if (linked !== null) return { result: linked.result, state: "error", error: true };
    const checked = checkReadablePath(project, rawPath, true);
    if (!checked.ok) {
      return { result: checked.result, state: "error", error: true };
    }
    if (isToolDocumentPath(checked.resolved)) {
      let source: { source: string; fresh: boolean } | null = null;
      if (host.readBytes !== undefined && host.readDocumentSource !== undefined) {
        try {
          const waited = await waitForFile(host, checked.resolved, () =>
            host.readBytes!(checked.resolved),
          );
          if (!waited.ok) return notDownloadedOutcome();
          source = await host.readDocumentSource(checked.resolved, waited.value);
        } catch (error: unknown) {
          if (isDownloadError(error)) return notDownloadedOutcome();
          source = null;
        }
      }
      if (source !== null && source.fresh) {
        return {
          result: {
            content: formatResult({
              status: "ok",
              payload: `${DOCUMENT_FROM_SOURCE_LINE}\n\n${source.source}`,
            }),
            isError: false,
          },
          state: "done",
          error: false,
        };
      }
      const outcome = await readDocumentOutcome(rawPath, checked.resolved, input, host);
      if (source === null || outcome.result.isError) return outcome;
      const parsed = parseResult(outcome.result.content);
      return {
        ...outcome,
        result: {
          ...outcome.result,
          content: formatResult({
            status: parsed.status === "error" ? "ok" : parsed.status,
            ...(parsed.meta === undefined ? {} : { meta: parsed.meta }),
            ...(parsed.hint === undefined ? {} : { headers: { hint: parsed.hint } }),
            payload: `${DOCUMENT_STALE_SOURCE_LINE}\n\n${parsed.payload}`,
          }),
        },
      };
    }
    let text: string;
    try {
      const waited = await waitForFile(host, checked.resolved, () =>
        host.read(checked.resolved),
      );
      if (!waited.ok) return notDownloadedOutcome();
      text = waited.value;
    } catch (error: unknown) {
      if (isDownloadError(error)) return notDownloadedOutcome();
      return readError("NOT_FOUND", "That file doesn't exist.", "Call list_files to see what's there.");
    }
    const spans = lineSpans(text);
    const total = spans.length;
    const startValue = integerParam(input.start_line);
    const endValue = integerParam(input.end_line);
    if (startValue === null || endValue === null) return badRange(rawPath, total);
    const start = startValue ?? 1;
    const end = endValue ?? start + TOOL_READ_DEFAULT_LINES - 1;
    if (start < 1 || end < 1 || start > total || end < start) {
      return badRange(rawPath, total);
    }
    const requestedEnd = Math.min(end, start + TOOL_READ_DEFAULT_LINES - 1, total);
    let payload = "";
    let lastIncluded = start - 1;
    let charCapped = false;
    for (let index = start - 1; index < requestedEnd; index += 1) {
      const line = spans[index]?.text ?? "";
      const separator = payload.length === 0 ? 0 : 1;
      if (payload.length + separator + line.length > TOOL_READ_MAX_CHARS) {
        charCapped = true;
        if (payload.length === 0) {
          payload = line.slice(0, TOOL_READ_MAX_CHARS);
          lastIncluded = index + 1;
        }
        break;
      }
      payload += `${separator === 0 ? "" : "\n"}${line}`;
      lastIncluded = index + 1;
    }
    const truncated = lastIncluded < total || charCapped;
    return {
      result: {
        content: formatResult({
          status: truncated ? "truncated" : "ok",
          meta: `lines=${start}-${lastIncluded}/${total}`,
          payload,
        }),
        isError: false,
      },
      state: "done",
      error: false,
    };
  }

  if (name === "render_page") {
    const rawPath = pathOf(input);
    if (rawPath === null) {
      return readError("PATH_OUTSIDE", "Paths stay inside this project.", "Use a path relative to the project root.");
    }
    const linked = await checkLinkedRead(rawPath, host);
    if (linked !== null) return { result: linked.result, state: "error", error: true };
    let resolved: string;
    try {
      resolved = resolveToolPath(project, rawPath);
    } catch {
      return readError("PATH_OUTSIDE", "Paths stay inside this project.", "Use a path relative to the project root.");
    }
    if (isChatToolPath(resolved)) {
      return readError("CHAT_FILE", "Chats aren't open to tools.", "Work with notes and text files instead.");
    }
    return renderPageOutcome(rawPath, resolved, input, host);
  }

  if (name === "recall") {
    if (memoryOff) return readError("MEMORY_OFF", MEMORY_OFF_ERROR);
    const query = textOf(input, "query");
    if (query === null || query.trim().length === 0) {
      return readError("EMPTY_QUERY", "The query is empty.");
    }
    if (host.notesList === undefined) {
      return readError("INTERNAL", "Notes aren't available.");
    }
    let files: ReadonlyArray<{ slug: string; text: string }>;
    try {
      files = await host.notesList();
    } catch {
      return readError("INTERNAL", "Couldn't read notes.");
    }
    const notes: Note[] = files.map((file) => parseNote(file.text, file.slug));
    const matches = searchNotes(query, notes);
    return {
      result: {
        content: formatResult({
          status: "ok",
          meta: `matches=${matches.length} titles=${JSON.stringify(matches.map((match) => match.title))}`,
          payload: formatRecallResults(matches),
        }),
        isError: false,
      },
      state: "done",
      error: false,
    };
  }

  if (name === "search_files") {
    const query = textOf(input, "query");
    if (query === null || query.trim().length === 0) {
      return readError("EMPTY_QUERY", "The query is empty.");
    }
    const regex = input.regex === true;
    const badPattern = () =>
      readError(
        "BAD_PATTERN",
        "That pattern isn't valid.",
        "Lookarounds and backreferences aren't supported. Fix the pattern, or search for plain words.",
      );
    if (regex && Array.from(query).length > TOOL_SEARCH_REGEX_MAX_CHARS) {
      return badPattern();
    }
    const globRaw = input.glob;
    if (globRaw !== undefined && typeof globRaw !== "string") {
      return readError("EMPTY_QUERY", "The filename pattern is empty.");
    }
    const glob = typeof globRaw === "string" && globRaw.length > 0 ? globRaw : undefined;
    const rawPath = input.path;
    if (rawPath !== undefined && typeof rawPath !== "string") {
      return readError("PATH_OUTSIDE", "Paths stay inside this project.", "Use a path relative to the project root.");
    }
    const foldedPath = typeof rawPath === "string" ? normalizeToolPath(rawPath) : "";
    const searchPath = foldedPath === "." || foldedPath === "./" ? "" : foldedPath;
    if (searchPath.length > 0) {
      const linked = await checkLinkedRead(searchPath, host);
      if (linked !== null) return { result: linked.result, state: "error", error: true };
      let resolved: string;
      try {
        resolved = resolveToolPath(project, searchPath);
      } catch {
        return readError("PATH_OUTSIDE", "Paths stay inside this project.", "Use a path relative to the project root.");
      }
      if (isChatToolPath(resolved)) {
        return readError("CHAT_FILE", "Chats aren't open to tools.", "Work with notes and text files instead.");
      }
    }
    if (host.search === undefined) {
      return readError("INTERNAL", "Search isn't available.");
    }
    const words = regex ? [] : [...new Set(tokenize(query))];
    let response: ToolSearchResponse;
    try {
      response = await host.search(project, searchPath, query, glob, { regex, words });
    } catch (error: unknown) {
      const kind =
        typeof error === "object" && error !== null && "kind" in error
          ? (error as { kind?: unknown }).kind
          : null;
      if (kind === "bad_pattern") return badPattern();
      return readError("NOT_FOUND", "That file doesn't exist.", "Call list_files to see what's there.");
    }
    return {
      result: { content: formatSearchResult(response), isError: false },
      state: "done",
      error: false,
    };
  }

  return readError("INTERNAL", "That tool isn't available.");
}

export interface PreparedWrite {
  ok: true;
  name: string;
  modelPath: string;
  resolvedPath: string;
  content: string;
  previousText: string | null;
  storeUndo: boolean;
  isCreate: boolean;
  diff: ToolDiff;
  build?: ToolBuild;
  /** True when the primary write is document bytes, not text. */
  document?: boolean;
  /** The document bytes before an update, for undo. */
  previousBytes?: Uint8Array;
  /** A stage 66/68 sidecar .md to adopt as source and move to the Trash. */
  adoptSidecar?: { path: string; source: string };
  /** Replace a document with no fresh source: warn on the Allow card. */
  replaceWarning?: boolean;
  /** Parent folder names relative to the project root, for making missing folders after Allow. */
  folderSegments?: string[];
}

interface DocumentUndoPayload {
  kind: "document";
  bytesBase64: string;
  sidecarPath?: string;
  sidecarTrash?: string;
}

export async function restoreDocumentUndo(
  stored: string,
  docPath: string,
  actions: {
    putBytes: (path: string, bytes: Uint8Array) => Promise<void>;
    untrash?: (trashName: string, path: string) => Promise<void>;
  },
): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    throw new Error("Not a document undo copy.");
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { kind?: unknown }).kind !== "document" ||
    typeof (parsed as { bytesBase64?: unknown }).bytesBase64 !== "string"
  ) {
    throw new Error("Not a document undo copy.");
  }
  const payload = parsed as DocumentUndoPayload;
  await actions.putBytes(docPath, base64ToBytes(payload.bytesBase64));
  if (payload.sidecarPath !== undefined && payload.sidecarTrash !== undefined) {
    if (actions.untrash === undefined) throw new Error("The sidecar couldn't be restored.");
    await actions.untrash(payload.sidecarTrash, payload.sidecarPath);
  }
}

function documentTitle(docName: string, format: DocumentFormat): string {
  return docName.slice(0, -(format.length + 1));
}

async function buildDocumentBytes(
  host: ToolHost,
  format: DocumentFormat,
  source: string,
  docName: string,
): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; result: ToolResult }> {
  const failed = () =>
    internalError(`Couldn't build ${docName} from this source.`).result;
  if (host.buildDocument === undefined) return { ok: false, result: failed() };
  try {
    return { ok: true, bytes: await host.buildDocument(format, source, documentTitle(docName, format)) };
  } catch {
    return { ok: false, result: failed() };
  }
}

async function readDocumentBytes(
  host: ToolHost,
  resolvedPath: string,
): Promise<
  | { ok: true; bytes: Uint8Array; source: { source: string; fresh: boolean } | null }
  | { ok: false; result: ToolResult }
> {
  if (host.readBytes === undefined) {
    return { ok: false, result: internalError("Document reading isn't available.").result };
  }
  let bytes: Uint8Array;
  try {
    const waited = await waitForFile(host, resolvedPath, () => host.readBytes!(resolvedPath));
    if (!waited.ok) return notDownloadedResult();
    bytes = waited.value;
  } catch (error: unknown) {
    if (isDownloadError(error)) return notDownloadedResult();
    return { ok: false, result: notFoundError().result };
  }
  let source: { source: string; fresh: boolean } | null = null;
  if (host.readDocumentSource !== undefined) {
    try {
      source = await host.readDocumentSource(resolvedPath, bytes);
    } catch {
      source = null;
    }
  }
  return { ok: true, bytes, source };
}

async function findLegacySidecar(
  host: ToolHost,
  docPath: string,
  docName: string,
): Promise<{ path: string; source: string } | null> {
  const sidecarPath = sourcePathFor(docPath);
  const dir = parentOf(docPath);
  try {
    const entries = await host.list(dir);
    if (!entries.some((entry) => entry.name === baseName(sidecarPath))) return null;
    const text = await host.read(sidecarPath);
    if (readMarker(text) !== docName) return null;
    return { path: sidecarPath, source: stripMarkerLine(text) };
  } catch {
    return null;
  }
}

type PrepareWriteOutcome = PreparedWrite | { ok: false; result: ToolResult };

function applyTextEdit(
  previousText: string,
  oldText: string,
  newText: string,
  rawPath: string,
): { ok: true; content: string } | { ok: false; result: ToolResult } {
  let first = -1;
  let last = -1;
  if (oldText.length > 0) {
    first = previousText.indexOf(oldText);
    last = previousText.lastIndexOf(oldText);
  }
  if (first === -1) {
    return {
      ok: false,
      result: errorResult(
        "NO_MATCH",
        `old_text wasn't found in ${rawPath}.`,
        closestMatchHint(previousText, oldText),
      ).result,
    };
  }
  const occurrences = occurrenceDetails(previousText, oldText);
  const lineNumbers = occurrences.map((occurrence) => occurrence.line);
  if (occurrences.length > 1 || first !== last) {
    const shown = occurrences
      .slice(0, TOOL_EDIT_SHOW_MATCHES)
      .map((occurrence) => numberedLine(occurrence.line, occurrence.text));
    const hint = [
      ...shown,
      "Add 2 or 3 surrounding lines to old_text so it matches once.",
    ].join("\n");
    return {
      ok: false,
      result: errorResult(
        "AMBIGUOUS_MATCH",
        `old_text matched ${lineNumbers.length} places in ${rawPath} (lines ${lineNumbers.join(", ")}).`,
        hint,
      ).result,
    };
  }
  return {
    ok: true,
    content: previousText.slice(0, first) + newText + previousText.slice(first + oldText.length),
  };
}

function isMissingFolderError(error: unknown): boolean {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown; message?: unknown };
    if (value.kind === "not_found") return true;
    if (
      typeof value.message === "string" &&
      /no such file or directory|no such folder|os error 2/i.test(value.message)
    ) {
      return true;
    }
  }
  return (
    error instanceof Error &&
    /no such file or directory|no such folder|os error 2/i.test(error.message)
  );
}

function folderListingFailure(error: unknown): { ok: false; result: ToolResult } {
  const message = errorMessageOf(error);
  return {
    ok: false,
    result: errorResult(
      "INTERNAL",
      message.length > 0 ? message : "Couldn't list that folder.",
    ).result,
  };
}

function fileInPathError(name: string): { ok: false; result: ToolResult } {
  return {
    ok: false,
    result: errorResult(
      "NOT_FOUND",
      `${name} is a file, so it can't hold other files.`,
    ).result,
  };
}

function folderSegmentsFor(rawPath: string): string[] {
  if (rawPath.startsWith("@")) return [];
  const dir = parentOf(rawPath);
  return dir.length === 0 ? [] : dir.split("/");
}

async function listCreateParent(
  rawPath: string,
  resolvedPath: string,
  project: string,
  host: ToolHost,
): Promise<
  | { ok: true; entries: ToolHostEntry[]; missingFolders: number }
  | { ok: false; result: ToolResult }
> {
  if (resolvedPath.startsWith("@")) {
    const parsed = parseLinkedPath(rawPath);
    if (parsed === null) return pathError();
    const folder = parentOf(parsed.rest);
    const segments = folder.length === 0 ? [] : folder.split("/");
    let current = `@${parsed.name}`;
    let entries: ToolHostEntry[] = [];
    for (let index = 0; ; index += 1) {
      try {
        entries = await host.list(current);
      } catch (error: unknown) {
        if (isMissingFolderError(error)) {
          return {
            ok: false,
            result: errorResult(
              "NOT_FOUND",
              `The folder ${current} doesn't exist in the linked folder. Use a folder that's there.`,
            ).result,
          };
        }
        return folderListingFailure(error);
      }
      if (index === segments.length) break;
      const segment = segments[index]!;
      const found = entries.find((entry) => entry.name === segment);
      if (found !== undefined && found.kind !== "folder") return fileInPathError(segment);
      if (found === undefined) {
        const missing = `${current}/${segments.slice(index).join("/")}`;
        return {
          ok: false,
          result: errorResult(
            "NOT_FOUND",
            `The folder ${missing} doesn't exist in the linked folder. Use a folder that's there.`,
          ).result,
        };
      }
      current = `${current}/${segment}`;
    }
    return { ok: true, entries, missingFolders: 0 };
  }
  const segments = folderSegmentsFor(rawPath);
  let current = project;
  let entries: ToolHostEntry[] = [];
  for (let index = 0; ; index += 1) {
    try {
      entries = await host.list(current);
    } catch (error: unknown) {
      if (isMissingFolderError(error)) {
        return { ok: true, entries: [], missingFolders: segments.length - index };
      }
      return folderListingFailure(error);
    }
    if (index === segments.length) break;
    const segment = segments[index]!;
    const found = entries.find((entry) => entry.name === segment);
    if (found !== undefined && found.kind !== "folder") return fileInPathError(segment);
    if (found === undefined) {
      return { ok: true, entries: [], missingFolders: segments.length - index };
    }
    current = current.length > 0 ? `${current}/${segment}` : segment;
  }
  return { ok: true, entries, missingFolders: 0 };
}

function tooManyNewFolders(): { ok: false; result: ToolResult } {
  return internalError(`A path can make at most ${TOOL_CREATE_MAX_FOLDERS} new folders.`);
}

export async function prepareWriteTool(
  name: string,
  input: Record<string, unknown>,
  project: string,
  host: ToolHost,
): Promise<PrepareWriteOutcome> {
  if (name === "update_about") {
    const content = textOf(input, "content");
    if (content === null) return internalError("Content must be text.");
    let resolvedPath: string;
    try {
      resolvedPath = resolveToolPath(project, "about.md");
    } catch {
      return pathError();
    }
    let previousText = "";
    try {
      const waited = await waitForFile(host, resolvedPath, () => host.read(resolvedPath));
      if (!waited.ok) return notDownloadedResult();
      previousText = waited.value;
    } catch (error: unknown) {
      if (isDownloadError(error)) return notDownloadedResult();
      previousText = "";
    }
    return {
      ok: true,
      name,
      modelPath: "about.md",
      resolvedPath,
      content,
      previousText,
      storeUndo: true,
      isCreate: false,
      diff: computeToolDiff(resolvedPath, previousText, content),
    };
  }

  if (name === "create_document") {
    const rawPath = pathOf(input);
    if (rawPath === null) return pathError();
    const linked = await checkLinkedWrite(rawPath, host);
    if (linked !== null) return linked;
    if (documentFormat(rawPath) === null) {
      return errorResult(
        "PATH_OUTSIDE",
        "A document's path must end in .docx or .pdf.",
        "Use a path ending in .docx or .pdf.",
      );
    }
    let resolvedPath: string;
    try {
      resolvedPath = resolveToolPath(project, rawPath);
    } catch {
      return pathError();
    }
    if (isChatToolPath(resolvedPath)) {
      const error = chatError();
      return { ok: false, result: error.result };
    }
    const content = textOf(input, "content");
    if (content === null) return internalError("Content must be text.");
    const listed = await listCreateParent(rawPath, resolvedPath, project, host);
    if (!listed.ok) return listed;
    if (listed.missingFolders > TOOL_CREATE_MAX_FOLDERS) return tooManyNewFolders();
    const entries = listed.entries;
    const docName = baseName(resolvedPath);
    if (entries.some((entry) => entry.name === docName)) {
      return errorResult(
        "EXISTS",
        "That file already exists.",
        "Pick another name, or edit the document with edit_file.",
      );
    }
    try {
      const waited = await waitForFile(host, resolvedPath, () => host.read(resolvedPath));
      if (!waited.ok) return notDownloadedResult();
      return errorResult(
        "EXISTS",
        "That file already exists.",
        "Pick another name, or edit the document with edit_file.",
      );
    } catch (error: unknown) {
      if (isDownloadError(error)) return notDownloadedResult();
      // Absent, as the listing said; the read records its missing fingerprint.
    }
    const format = documentFormat(docName);
    if (format === null) return pathError();
    const built = await buildDocumentBytes(host, format, content, docName);
    if (!built.ok) return { ok: false, result: built.result };
    return {
      ok: true,
      name,
      modelPath: rawPath,
      resolvedPath,
      content,
      previousText: null,
      storeUndo: false,
      isCreate: true,
      diff: computeToolDiff(resolvedPath, null, content),
      build: { docPath: resolvedPath, format, bytes: built.bytes },
      document: true,
      folderSegments: folderSegmentsFor(rawPath),
    };
  }

  if (name !== "create_file" && name !== "edit_file" && name !== "replace_file") {
    return internalError("That tool isn't available.");
  }
  const rawPath = pathOf(input);
  if (rawPath === null) return pathError();
  const linked = await checkLinkedWrite(rawPath, host);
  if (linked !== null) return linked;
  const allowDocuments = name === "edit_file" || name === "replace_file";
  const checked = checkReadablePath(project, rawPath, allowDocuments);
  if (!checked.ok) return { ok: false, result: checked.result };
  const resolvedPath = checked.resolved;
  const format = documentFormat(resolvedPath);

  if (format !== null && (name === "edit_file" || name === "replace_file")) {
    const docName = baseName(resolvedPath);
    const doc = await readDocumentBytes(host, resolvedPath);
    if (!doc.ok) return { ok: false, result: doc.result };
    if (name === "replace_file") {
      const content = textOf(input, "content");
      if (content === null) return internalError("Content must be text.");
      let previousSource = "";
      let adoptSidecar: { path: string; source: string } | undefined;
      const fresh = doc.source !== null && doc.source.fresh;
      if (fresh) {
        previousSource = doc.source!.source;
      } else if (doc.source === null) {
        const sidecar = await findLegacySidecar(host, resolvedPath, docName);
        if (sidecar !== null) {
          adoptSidecar = sidecar;
          previousSource = sidecar.source;
        }
      }
      const built = await buildDocumentBytes(host, format, content, docName);
      if (!built.ok) return { ok: false, result: built.result };
      return {
        ok: true,
        name,
        modelPath: rawPath,
        resolvedPath,
        content,
        previousText: previousSource,
        storeUndo: true,
        isCreate: false,
        diff: computeToolDiff(resolvedPath, previousSource, content),
        build: { docPath: resolvedPath, format, bytes: built.bytes },
        document: true,
        previousBytes: doc.bytes,
        ...(adoptSidecar === undefined ? {} : { adoptSidecar }),
        ...(fresh ? {} : { replaceWarning: true }),
      };
    }
    if (doc.source !== null && !doc.source.fresh) {
      return {
        ok: false,
        result: errorResult("NOT_TEXT", DOCUMENT_STALE_SOURCE_LINE).result,
      };
    }
    let previousSource: string;
    let adoptSidecar: { path: string; source: string } | undefined;
    if (doc.source !== null) {
      previousSource = doc.source.source;
    } else {
      const sidecar = await findLegacySidecar(host, resolvedPath, docName);
      if (sidecar === null) {
        return {
          ok: false,
          result: errorResult("NOT_TEXT", DOCUMENT_STALE_SOURCE_LINE).result,
        };
      }
      adoptSidecar = sidecar;
      previousSource = sidecar.source;
    }
    const oldText = textOf(input, "old_text");
    const newText = textOf(input, "new_text");
    if (oldText === null || newText === null) return internalError("Content must be text.");
    const edit = applyTextEdit(previousSource, oldText, newText, rawPath);
    if (!edit.ok) return { ok: false, result: edit.result };
    const built = await buildDocumentBytes(host, format, edit.content, docName);
    if (!built.ok) return { ok: false, result: built.result };
    return {
      ok: true,
      name,
      modelPath: rawPath,
      resolvedPath,
      content: edit.content,
      previousText: previousSource,
      storeUndo: true,
      isCreate: false,
      diff: computeToolDiff(resolvedPath, previousSource, edit.content),
      build: { docPath: resolvedPath, format, bytes: built.bytes },
      document: true,
      previousBytes: doc.bytes,
      ...(adoptSidecar === undefined ? {} : { adoptSidecar }),
    };
  }

  if (name === "create_file") {
    const content = textOf(input, "content");
    if (content === null) return internalError("Content must be text.");
    const listed = await listCreateParent(rawPath, resolvedPath, project, host);
    if (!listed.ok) return listed;
    if (listed.missingFolders > TOOL_CREATE_MAX_FOLDERS) return tooManyNewFolders();
    const entries = listed.entries;
    if (entries.some((entry) => entry.name === baseName(resolvedPath))) {
      return errorResult(
        "EXISTS",
        "That file already exists.",
        "Use edit_file for a small change, or replace_file to rewrite it.",
      );
    }
    try {
      const waited = await waitForFile(host, resolvedPath, () => host.read(resolvedPath));
      if (!waited.ok) return notDownloadedResult();
      return errorResult(
        "EXISTS",
        "That file already exists.",
        "Use edit_file for a small change, or replace_file to rewrite it.",
      );
    } catch (error: unknown) {
      if (isDownloadError(error)) return notDownloadedResult();
      // Absent, as the listing said; the read records its missing fingerprint.
    }
    return {
      ok: true,
      name,
      modelPath: rawPath,
      resolvedPath,
      content,
      previousText: null,
      storeUndo: false,
      isCreate: true,
      diff: computeToolDiff(resolvedPath, null, content),
      folderSegments: folderSegmentsFor(rawPath),
    };
  }

  if (name === "replace_file") {
    const content = textOf(input, "content");
    if (content === null) return internalError("Content must be text.");
    let previousText: string;
    try {
      const waited = await waitForFile(host, resolvedPath, () => host.read(resolvedPath));
      if (!waited.ok) return notDownloadedResult();
      previousText = waited.value;
    } catch (error: unknown) {
      if (isDownloadError(error)) return notDownloadedResult();
      return errorResult(
        "NOT_FOUND",
        "That file doesn't exist.",
        "Use create_file for a new file.",
      );
    }
    return {
      ok: true,
      name,
      modelPath: rawPath,
      resolvedPath,
      content,
      previousText,
      storeUndo: true,
      isCreate: false,
      diff: computeToolDiff(resolvedPath, previousText, content),
    };
  }

  const oldText = textOf(input, "old_text");
  const newText = textOf(input, "new_text");
  if (oldText === null || newText === null) return internalError("Content must be text.");
  let previousText: string;
  try {
    const waited = await waitForFile(host, resolvedPath, () => host.read(resolvedPath));
    if (!waited.ok) return notDownloadedResult();
    previousText = waited.value;
  } catch (error: unknown) {
    if (isDownloadError(error)) return notDownloadedResult();
    return notFoundError();
  }
  const edit = applyTextEdit(previousText, oldText, newText, rawPath);
  if (!edit.ok) return { ok: false, result: edit.result };
  return {
    ok: true,
    name,
    modelPath: rawPath,
    resolvedPath,
    content: edit.content,
    previousText,
    storeUndo: true,
    isCreate: false,
    diff: computeToolDiff(resolvedPath, previousText, edit.content),
  };
}

interface PreparedRemember {
  ok: true;
  kind: "remember";
  name: "remember";
  fact: string;
  modelPath: string;
}

type PrepareRememberOutcome = PreparedRemember | { ok: false; result: ToolResult };

const MEMORY_OFF_ERROR = "Memory is off in this chat.";
const ALREADY_REMEMBERED_ERROR = "Already remembered.";

function sameFact(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

export async function prepareRememberTool(
  input: Record<string, unknown>,
  host: ToolHost,
  memoryOff: boolean,
): Promise<PrepareRememberOutcome> {
  if (memoryOff) return errorResult("MEMORY_OFF", MEMORY_OFF_ERROR);
  if (host.memoryRead === undefined || host.memoryWrite === undefined) {
    return internalError("Memory isn't available.");
  }
  const raw = textOf(input, "fact");
  if (raw === null) return internalError("Fact must be text.");
  const checked = normalizeFact(raw);
  if (!checked.ok) {
    if (checked.error === MEMORY_FACT_TOO_LONG) {
      return errorResult("TOO_LONG", "Keep it under 280 characters.");
    }
    return internalError(checked.error);
  }
  if (checked.text.length === 0) return internalError("Add something to remember.");
  let current = "";
  try {
    current = await host.memoryRead();
  } catch {
    return internalError("Couldn't read memory.");
  }
  if (parseMemory(current).facts.some((fact) => sameFact(fact.text, checked.text))) {
    return errorResult("DUPLICATE", ALREADY_REMEMBERED_ERROR);
  }
  return { ok: true, kind: "remember", name: "remember", fact: checked.text, modelPath: "" };
}

export async function commitPreparedRemember(
  prepared: PreparedRemember,
  host: ToolHost,
): Promise<{ result: ToolResult; state: ToolCallState }> {
  if (host.memoryRead === undefined || host.memoryWrite === undefined) {
    return {
      result: internalError("Memory isn't available.").result,
      state: "error",
    };
  }
  try {
    const current = await host.memoryRead();
    if (parseMemory(current).facts.some((fact) => sameFact(fact.text, prepared.fact))) {
      return {
        result: errorResult("DUPLICATE", ALREADY_REMEMBERED_ERROR).result,
        state: "error",
      };
    }
    await host.memoryWrite(addFact(current, prepared.fact));
  } catch {
    return {
      result: internalError("Couldn't save that memory.").result,
      state: "error",
    };
  }
  return {
    result: {
      content: formatResult({ status: "ok", payload: `- ${prepared.fact}` }),
      isError: false,
    },
    state: "done",
  };
}

interface PreparedSaveNote {
  ok: true;
  kind: "save_note";
  name: "save_note";
  title: string;
  keywords: string[];
  slug: string;
  body: string;
  content: string;
  previousText: string;
  isNew: boolean;
  modelPath: string;
  diff: ToolDiff;
}

type PrepareSaveNoteOutcome = PreparedSaveNote | { ok: false; result: ToolResult };

interface NoteUndoPayload {
  kind: "note";
  slug: string;
  previous: string;
  written: string;
  isNew: boolean;
}

export function parseNoteUndo(text: string): NoteUndoPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { kind?: unknown }).kind !== "note" ||
    typeof (parsed as { slug?: unknown }).slug !== "string" ||
    typeof (parsed as { previous?: unknown }).previous !== "string" ||
    typeof (parsed as { written?: unknown }).written !== "string" ||
    typeof (parsed as { isNew?: unknown }).isNew !== "boolean"
  ) {
    return null;
  }
  return parsed as NoteUndoPayload;
}

function keywordInput(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (typeof value === "string") return normalizeKeywords(value);
  if (Array.isArray(value)) {
    return normalizeKeywords(
      value.filter((item): item is string => typeof item === "string"),
    );
  }
  return null;
}

export async function prepareSaveNoteTool(
  input: Record<string, unknown>,
  host: ToolHost,
  memoryOff: boolean,
): Promise<PrepareSaveNoteOutcome> {
  if (memoryOff) return errorResult("MEMORY_OFF", MEMORY_OFF_ERROR);
  if (host.notesList === undefined || host.notesWrite === undefined) {
    return internalError("Notes aren't available.");
  }
  const rawTitle = textOf(input, "title");
  if (rawTitle === null) return internalError("A note needs a title.");
  const title = rawTitle.replace(/\r\n|\r|\n/g, " ").trim();
  if (title.length === 0) return internalError("A note needs a title.");
  const body = textOf(input, "body");
  if (body === null) return internalError("Body must be text.");
  const keywords = keywordInput(input.keywords);
  if (keywords === null) return internalError("Keywords must be text.");
  let files: ReadonlyArray<{ slug: string; text: string }>;
  try {
    files = await host.notesList();
  } catch {
    return internalError("Couldn't read notes.");
  }
  const parsed = files.map((file) => ({
    ...file,
    note: parseNote(file.text, file.slug),
  }));
  const existing = parsed.find((file) => file.note.title === title);
  const slug =
    existing !== undefined
      ? existing.slug
      : uniqueSlug(title, parsed.map((file) => file.slug));
  const updated = host.today?.() ?? existing?.note.updated ?? "";
  const content = writeNote({ title, keywords, updated, body });
  const diff = computeToolDiff(
    noteFilePath(slug),
    existing === undefined ? null : existing.note.body,
    body,
  );
  return {
    ok: true,
    kind: "save_note",
    name: "save_note",
    title,
    keywords,
    slug,
    body,
    content,
    previousText: existing?.text ?? "",
    isNew: existing === undefined,
    modelPath: noteFilePath(slug),
    diff,
  };
}

export async function commitPreparedSaveNote(
  prepared: PreparedSaveNote,
  host: ToolHost,
  undoId: string | null,
): Promise<{ result: ToolResult; state: ToolCallState; undoId?: string }> {
  if (host.notesWrite === undefined) {
    return { result: internalError("Notes aren't available.").result, state: "error" };
  }
  try {
    if (undoId !== null) {
      const payload: NoteUndoPayload = {
        kind: "note",
        slug: prepared.slug,
        previous: prepared.previousText,
        written: prepared.content,
        isNew: prepared.isNew,
      };
      await host.undoPut(undoId, JSON.stringify(payload));
    }
    await host.notesWrite(prepared.slug, prepared.content);
  } catch {
    return { result: internalError("Couldn't save that note.").result, state: "error" };
  }
  return {
    result: {
      content: formatResult({
        status: "ok",
        payload: `Saved note: ${prepared.title}`,
      }),
      isError: false,
    },
    state: "done",
    ...(undoId === null ? {} : { undoId }),
  };
}

export { parseThemeUndo, undoTheme };

export interface PreparedCreateTheme {
  ok: true;
  kind: "create_theme";
  name: "create_theme";
  theme: Theme;
  warnings: ThemeModeWarning[];
  replacing: boolean;
  modelPath: string;
}

type PrepareCreateThemeOutcome = PreparedCreateTheme | { ok: false; result: ToolResult };

export async function prepareCreateThemeTool(
  input: Record<string, unknown>,
  host: ToolHost,
): Promise<PrepareCreateThemeOutcome> {
  if (host.themeState === undefined) return internalError("Themes aren't available.");
  let state: { current: string; own: Theme[]; accent: string };
  try {
    state = await host.themeState();
  } catch {
    return internalError("Couldn't read themes.");
  }
  const checked = themeFromToolInput(input, state.own);
  if (!checked.ok) return internalError(checked.error);
  return {
    ok: true,
    kind: "create_theme",
    name: "create_theme",
    theme: checked.theme,
    warnings: checked.warnings,
    replacing: checked.replacing,
    modelPath: checked.theme.name,
  };
}

export async function commitPreparedCreateTheme(
  prepared: PreparedCreateTheme,
  host: ToolHost,
  undoId: string | null,
): Promise<{ result: ToolResult; state: ToolCallState; undoId?: string }> {
  if (
    host.themeState === undefined ||
    host.themeSave === undefined ||
    host.themeId === undefined
  ) {
    return { result: internalError("Themes aren't available.").result, state: "error" };
  }
  let current: { current: string; own: Theme[]; accent: string };
  try {
    current = await host.themeState();
  } catch {
    return { result: internalError("Couldn't read themes.").result, state: "error" };
  }
  const existing = current.own.find((theme) => theme.name === prepared.theme.name);
  let theme: Theme;
  let own: Theme[];
  let previousTheme: Theme | null = null;
  if (existing !== undefined) {
    previousTheme = existing;
    theme = { ...prepared.theme, id: existing.id };
    own = current.own.map((item) => (item.id === existing.id ? theme : item));
  } else {
    if (current.own.length >= THEMES_MAX) {
      return {
        result: internalError(
          `You have ${THEMES_MAX} themes. Delete one to add another.`,
        ).result,
        state: "error",
      };
    }
    theme = { ...prepared.theme, id: host.themeId() };
    own = [...current.own, theme];
  }
  const nextState: ThemeCollection = { current: theme.id, own };
  try {
    if (undoId !== null) {
      const payload: ThemeUndoPayload = {
        kind: "theme",
        themeId: theme.id,
        saved: theme,
        previousTheme,
        previousCurrent: current.current,
        previousAccent: current.accent,
      };
      await host.undoPut(undoId, JSON.stringify(payload));
    }
    await host.themeSave(nextState, "theme");
  } catch {
    return { result: internalError("Couldn't save that theme.").result, state: "error" };
  }
  const warnings = themeModeWarnings(theme);
  return {
    result: {
      content: formatResult({
        status: "ok",
        payload: [
          `Saved and applied theme: ${theme.name}`,
          ...warnings.map(themeWarningText),
        ].join("\n"),
      }),
      isError: false,
    },
    state: "done",
    ...(undoId === null ? {} : { undoId }),
  };
}

function plainError(content: string): ReadToolOutcome {
  return {
    result: { content, isError: true },
    state: "error",
    error: true,
  };
}

function thrownWebMessage(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown; message?: unknown };
    if (value.kind === "web" && typeof value.message === "string" && value.message.length > 0) {
      return value.message;
    }
  }
  return fallback;
}

export async function executeFetchPageTool(
  input: Record<string, unknown>,
  host: ToolHost,
): Promise<ReadToolOutcome> {
  const url = textOf(input, "url");
  if (url === null || url.trim().length === 0) {
    return plainError("That link isn't a web page Grapple can read.");
  }
  const trimmed = url.trim();
  if (!isAllowedWebUrl(trimmed)) {
    return plainError("That link isn't a web page Grapple can read.");
  }
  if (host.webFetch === undefined) {
    return plainError("Opening links isn't available.");
  }
  let response: WebFetchResponse;
  try {
    response = await host.webFetch(trimmed);
  } catch (error: unknown) {
    return plainError(thrownWebMessage(error, "That page didn't load."));
  }
  if (response.status < 200 || response.status >= 300) {
    return plainError(`That page didn't load (${response.status}).`);
  }
  const page = readablePageRaw(response.body, response.contentType);
  const header = `Title: ${page.title}\nURL: ${response.url}\n\n`;
  const cleanedTitle = cleanText(page.title);
  const cleanedHeader = `Title: ${cleanedTitle}\nURL: ${response.url}\n\n`;
  const cleanedPage = cleanText(page.text, { keepTwoSpaces: true });
  const originalFull = `${header}${page.text}`;
  const cleanedFull = `${cleanedHeader}${cleanedPage}`;
  const rawCapped = capPageText(page.text);
  const cleanedCapped = capPageText(cleanedPage);
  let content = `${header}${rawCapped.text}`;
  let cleaned: ReturnType<typeof cleanedRecord> | undefined;
  if (cleaningQualifies(originalFull, cleanedFull)) {
    content = `${cleanedHeader}${cleanedCapped.text}`;
    cleaned = cleanedRecord(originalFull, content, estimateTokens(`${header}${rawCapped.text}`));
  }
  const cut = (cleaned === undefined ? rawCapped.cut : cleanedCapped.cut) || response.cut;
  const bytes = new TextEncoder().encode(response.body).length;
  const tokens = estimateTokens(content);
  return {
    result: {
      content,
      isError: false,
      ...(cleaned === undefined ? {} : { cleaned }),
    },
    state: "done",
    error: false,
    fetch: {
      url: response.url,
      bytes,
      tokens,
      ...(cut ? { cut: true } : {}),
    },
  };
}

export async function executeOwnSearchTool(
  engine: OwnSearchEngine,
  input: Record<string, unknown>,
  host: ToolHost,
): Promise<ReadToolOutcome> {
  const query = textOf(input, "query");
  if (query === null || query.trim().length === 0) {
    return plainError("The query is empty.");
  }
  const cleanQuery = query.trim();
  if (host.ownSearch === undefined) {
    return plainError("Search isn't available.");
  }
  const label = OWN_SEARCH_ENGINES[engine].label;
  let response: OwnSearchResponse;
  try {
    response = await host.ownSearch(engine, cleanQuery);
  } catch (error: unknown) {
    return plainError(thrownWebMessage(error, `${label} didn't answer.`));
  }
  const metadata: WebSearchInfo = {
    engine,
    query: cleanQuery,
    request: response.request,
    results: 0,
  };
  if (response.status < 200 || response.status >= 300) {
    return {
      ...plainError(ownSearchErrorText(engine, response.status)),
      webSearch: metadata,
    };
  }
  const results = parseOwnSearchResults(engine, response.body);
  metadata.results = results.length;
  const content = formatOwnSearchLines(results) || "No results.";
  return {
    result: { content, isError: false },
    state: "done",
    error: false,
    webSearch: metadata,
    sources: results.map((result) => ({
      url: result.url,
      ...(result.title.length === 0 ? {} : { title: result.title }),
    })),
  };
}

function errorMessageOf(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string"
  ) {
    return (error as { message: string }).message;
  }
  return error instanceof Error ? error.message : "";
}

async function ensureCreateFolders(
  prepared: PreparedWrite,
  host: ToolHost,
): Promise<{ ok: true } | { ok: false; result: ToolResult }> {
  if (prepared.name !== "create_file" && prepared.name !== "create_document") {
    return { ok: true };
  }
  if (prepared.resolvedPath.startsWith("@")) return { ok: true };
  const segments = prepared.folderSegments ?? [];
  if (segments.length === 0) return { ok: true };
  if (host.createFolder === undefined) {
    return { ok: false, result: internalError("Couldn't make that folder.").result };
  }
  const base = host.project ?? "";
  let current = base;
  let entries: ToolHostEntry[];
  try {
    entries = await host.list(current);
  } catch (error: unknown) {
    if (!isMissingFolderError(error)) return folderListingFailure(error);
    entries = [];
  }
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index]!;
    const found = entries.find((entry) => entry.name === segment);
    if (found !== undefined && found.kind !== "folder") return fileInPathError(segment);
    if (found !== undefined) {
      current = current.length > 0 ? `${current}/${segment}` : segment;
      if (index === segments.length - 1) break;
      try {
        entries = await host.list(current);
      } catch (error: unknown) {
        if (!isMissingFolderError(error)) return folderListingFailure(error);
        entries = [];
      }
      continue;
    }
    const missing = segments.slice(index);
    if (missing.length > TOOL_CREATE_MAX_FOLDERS) {
      return tooManyNewFolders();
    }
    for (const part of missing) {
      current = current.length > 0 ? `${current}/${part}` : part;
      try {
        await host.createFolder(current);
      } catch (error: unknown) {
        const message = errorMessageOf(error);
        return {
          ok: false,
          result: internalError(
            message.length > 0 ? message : "Couldn't make that folder.",
          ).result,
        };
      }
    }
    return { ok: true };
  }
  return { ok: true };
}

function resultWithNote(result: ToolResult, note: string | undefined): ToolResult {
  if (note === undefined) return result;
  const line = `note: ${note}`;
  const separator = result.content.indexOf("\n---\n");
  if (separator !== -1) {
    return {
      ...result,
      content: `${result.content.slice(0, separator)}\n${line}${result.content.slice(separator)}`,
    };
  }
  if (result.content.endsWith("\n---")) {
    return {
      ...result,
      content: `${result.content.slice(0, -4)}\n${line}\n---`,
    };
  }
  return { ...result, content: `${result.content}\n${line}` };
}

export async function commitPreparedWrite(
  prepared: PreparedWrite,
  host: ToolHost,
  undoId: string | null,
  failureCode: "INTERNAL" | "MOVE_FAILED" = "INTERNAL",
  note?: string,
  writeFailureReason?: string,
): Promise<{ result: ToolResult; state: ToolCallState; undoId?: string }> {
  const failure = () =>
    failureCode === "MOVE_FAILED"
      ? resultWithNote(moveFailedResult("The move couldn't be finished."), note)
      : resultWithNote(
          writeFailureReason !== undefined
            ? errorResult("INTERNAL", writeFailureReason).result
            : internalError("Couldn't write that file.").result,
          note,
        );
  const folders = await ensureCreateFolders(prepared, host);
  if (!folders.ok) {
    return { result: resultWithNote(folders.result, note), state: "error" };
  }
  let sidecarTrash: string | undefined;
  if (prepared.adoptSidecar !== undefined) {
    try {
      sidecarTrash = await host.trash(prepared.adoptSidecar.path);
    } catch {
      return { result: failure(), state: "error" };
    }
  }
  try {
    if (prepared.storeUndo) {
      const id = undoId ?? "";
      if (prepared.document === true) {
        const payload: DocumentUndoPayload = {
          kind: "document",
          bytesBase64: bytesToBase64(prepared.previousBytes ?? new Uint8Array()),
          ...(prepared.adoptSidecar === undefined
            ? {}
            : {
                sidecarPath: prepared.adoptSidecar.path,
                sidecarTrash: sidecarTrash ?? "",
              }),
        };
        await host.undoPut(id, JSON.stringify(payload));
      } else {
        await host.undoPut(id, prepared.previousText ?? "");
      }
    }
    if (prepared.document === true) {
      if (prepared.build === undefined || host.writeBytes === undefined) {
        throw new Error("No byte writer.");
      }
      await host.writeBytes(prepared.build.docPath, prepared.build.bytes);
    } else {
      await host.write(prepared.resolvedPath, prepared.content);
    }
  } catch (error: unknown) {
    const message = errorMessageOf(error);
    if (message.includes("changed since the diff was shown")) {
      return { result: errorResult("INTERNAL", message).result, state: "error" };
    }
    if (
      prepared.document === true &&
      !prepared.isCreate &&
      prepared.previousBytes !== undefined &&
      host.writeBytes !== undefined
    ) {
      try {
        await host.writeBytes(prepared.resolvedPath, prepared.previousBytes);
      } catch {
        // Keep the new bytes rather than losing the file.
      }
    }
    return { result: failure(), state: "error" };
  }
  const lines = prepared.diff.lines.map((line) => line.text);
  if (prepared.build !== undefined) {
    const size = (prepared.build.bytes.length / 1024).toFixed(1);
    lines.push(`Built ${prepared.build.docPath} (${size} KB)`);
  }
  return {
    result: resultWithNote(
      {
        content: formatResult({
          status: "ok",
          payload: lines.join("\n"),
        }),
        isError: false,
      },
      note,
    ),
    state: "done",
    ...(prepared.storeUndo && undoId !== null ? { undoId } : {}),
  };
}
