import type { HelperRowState, ToolCallView } from "../types";
import { WEB_SEARCH_STEP_NAME, pageName, searchErrorText } from "../web-search";
import { parseResult } from "./envelope";

type StepGroup =
  | { kind: "group"; calls: ToolCallView[] }
  | { kind: "pending"; call: ToolCallView };

/** Split a round's calls into groups of consecutive non-pending calls, with pending bands in place. */
export function groupCalls(calls: readonly ToolCallView[]): StepGroup[] {
  const out: StepGroup[] = [];
  let current: ToolCallView[] = [];
  const flush = (): void => {
    if (current.length === 0) return;
    out.push({ kind: "group", calls: current });
    current = [];
  };
  for (const call of calls) {
    if (call.state === "pending") {
      flush();
      out.push({ kind: "pending", call });
    } else {
      current.push(call);
    }
  }
  flush();
  return out;
}

const READ_TOOLS = new Set([
  "list_files",
  "read_file",
  "search_files",
  "render_page",
  "recall",
  "load_skill",
  "fetch_page",
]);

export function stepsLabel(calls: readonly ToolCallView[]): string {
  if (calls.length > 0 && calls.every((call) => call.mcp !== undefined)) {
    return "Used a server";
  }
  if (calls.length > 0 && calls.every((call) => call.name === "load_skill")) {
    return "Used a skill";
  }
  if (calls.length > 0 && calls.every((call) => call.name === "delegate")) {
    return "Sent helpers";
  }
  if (calls.length > 0 && calls.every((call) => call.name === WEB_SEARCH_STEP_NAME)) {
    return "Searched the web";
  }
  return calls.every(
    (call) => call.name === WEB_SEARCH_STEP_NAME || READ_TOOLS.has(call.name),
  )
    ? "Looked around"
    : "Made changes";
}

export function stepCountText(value: number | readonly ToolCallView[]): string {
  if (typeof value === "number") {
    return `${value} ${value === 1 ? "step" : "steps"}`;
  }
  if (value.length > 0 && value.every((call) => call.name === "delegate")) {
    return `${value.length} ${value.length === 1 ? "helper" : "helpers"}`;
  }
  return stepCountText(value.length);
}

export function helperStateText(helper: {
  state: HelperRowState;
  steps: number;
  lastVerb?: string;
}): string {
  if (helper.state === "running") {
    const steps = `${helper.steps} ${helper.steps === 1 ? "step" : "steps"}`;
    return `${steps} · ${helper.lastVerb ?? "thinking"}`;
  }
  if (helper.state === "done") {
    return `done, ${helper.steps} ${helper.steps === 1 ? "step" : "steps"}`;
  }
  if (helper.state === "stopped") return "stopped";
  return "failed";
}

export function searchCountText(count: number): string {
  return `${count} ${count === 1 ? "search" : "searches"}`;
}

export function tokenEstimateText(tokens: number): string {
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k tokens`;
  }
  return `${tokens} ${tokens === 1 ? "token" : "tokens"}`;
}

export function stepFlagText(calls: readonly ToolCallView[]): string {
  const denied = calls.filter((call) => call.state === "denied").length;
  const failed = calls.filter((call) => call.state === "error").length;
  const parts: string[] = [];
  if (denied > 0) parts.push(`${denied} denied`);
  if (failed > 0) parts.push(`${failed} failed`);
  return parts.join(", ");
}

const VERBS: Record<string, string> = {
  list_files: "list",
  read_file: "read",
  search_files: "search",
  render_page: "view",
  create_file: "create",
  create_document: "create",
  edit_file: "edit",
  update_about: "edit",
  replace_file: "replace",
  remember: "remember",
  recall: "recall",
  save_note: "save",
  create_theme: "make",
  save_skill: "make",
  load_skill: "read",
  delegate: "delegate",
  fetch_page: "Read",
  [WEB_SEARCH_STEP_NAME]: "search",
};

export function stepVerb(name: string, mcp = name.startsWith("mcp__")): string {
  if (mcp) return "run";
  return VERBS[name] ?? name;
}

/** The path a tool call names, as the chat has always shown it. */
export function toolPath(call: Pick<ToolCallView, "name" | "input" | "fetch">): string {
  if (call.name === "update_about") return "about.md";
  if (call.name === "remember") return "remember";
  if (call.name === "recall") {
    const query = call.input.query;
    return typeof query === "string" && query.length > 0 ? query : "notes";
  }
  if (call.name === "save_note") {
    const title = call.input.title;
    return typeof title === "string" && title.length > 0 ? title : "note";
  }
  if (call.name === "save_skill") {
    const name = call.input.name;
    return typeof name === "string" && name.length > 0 ? name : "skill";
  }
  if (call.name === "load_skill") {
    const file = call.input.file;
    if (typeof file === "string" && file.length > 0) return file;
    const name = call.input.name;
    return typeof name === "string" && name.length > 0 ? name : "skill";
  }
  if (call.name === WEB_SEARCH_STEP_NAME) {
    const query = call.input.query;
    return typeof query === "string" && query.length > 0 ? query : "the web";
  }
  if (call.name === "fetch_page") {
    const url =
      call.fetch?.url ??
      (typeof call.input.url === "string" ? call.input.url : "");
    return url.length > 0 ? pageName(url) : "a link";
  }
  if (call.name === "search_files") {
    const query = call.input.query;
    return typeof query === "string" && query.length > 0 ? query : "search";
  }
  const path = call.input.path;
  return typeof path === "string" && path.length > 0 ? path : ".";
}

export function stepName(
  call: Pick<ToolCallView, "name" | "input" | "fetch" | "mcp">,
): string {
  if (call.mcp !== undefined) return `${call.mcp.tool} from ${call.mcp.server}`;
  if (call.name === "list_files") {
    const path = call.input.path;
    return typeof path === "string" && path.length > 0 && path !== "." ? path : "this folder";
  }
  if (call.name === "search_files") {
    const query = typeof call.input.query === "string" ? call.input.query : "";
    return `"${query}"`;
  }
  if (call.name === "render_page") {
    const path = typeof call.input.path === "string" && call.input.path.length > 0 ? call.input.path : "";
    const page =
      typeof call.input.page === "number" &&
      Number.isInteger(call.input.page) &&
      call.input.page > 0
        ? call.input.page
        : 1;
    return `${path}, page ${page}`;
  }
  if (call.name === "update_about") return "about.md";
  if (call.name === "remember") return "memory";
  if (call.name === "recall") return toolPath(call);
  if (call.name === "save_note") return toolPath(call);
  if (call.name === "create_theme") {
    const name = typeof call.input.name === "string" ? call.input.name.trim() : "";
    return name.length > 0 ? name : "theme";
  }
  if (call.name === "save_skill" || call.name === "load_skill") return toolPath(call);
  if (call.name === "delegate") {
    const task = typeof call.input.task === "string" ? call.input.task : "";
    const first = task.split(/\r?\n/, 1)[0] ?? "";
    return first.length > 0 ? first : "helper";
  }
  if (call.name === WEB_SEARCH_STEP_NAME) {
    const query = typeof call.input.query === "string" ? call.input.query : "";
    return query.length > 0 ? query : "searched the web";
  }
  if (call.name === "fetch_page") {
    const url =
      call.fetch?.url ??
      (typeof call.input.url === "string" ? call.input.url : "");
    return url.length > 0 ? pageName(url) : "a link";
  }
  return toolPath(call);
}

const META_ENTRIES = /entries=(\d+)\/(\d+)/;
const META_HITS = /hits=(\d+)/;

export function stepState(call: ToolCallView): string {
  if (call.name === WEB_SEARCH_STEP_NAME) {
    const errorCode =
      typeof call.input.errorCode === "string" && call.input.errorCode.length > 0
        ? call.input.errorCode
        : call.state === "error" && call.result.content.length > 0
          ? call.result.content
          : null;
    if (errorCode !== null) return searchErrorText(errorCode);
    if (typeof call.input.results === "number") {
      return `${call.input.results} ${call.input.results === 1 ? "result" : "results"}`;
    }
    if (typeof call.input.searches === "number") {
      return `${call.input.searches} ${call.input.searches === 1 ? "search" : "searches"}`;
    }
    return "searched";
  }
  if (call.state === "error") {
    const parsed = parseResult(call.result.content);
    if (parsed.status === "error" && parsed.reason !== undefined) return parsed.reason;
    return call.result.content;
  }
  if (call.state === "denied") return "denied";
  if (call.state === "undone") return "undone";
  if (call.mcp !== undefined) return "done";
  const parsed = parseResult(call.result.content);
  if (call.name === "list_files" && call.state === "done") {
    const match = META_ENTRIES.exec(parsed.meta ?? "");
    if (match) {
      const total = Number(match[2]);
      return total === 0 ? "empty" : `${total} ${total === 1 ? "item" : "items"}`;
    }
  }
  if (call.name === "search_files" && call.state === "done") {
    const match = META_HITS.exec(parsed.meta ?? "");
    if (match) {
      const counts = Number(match[1]);
      if (counts === 0) return "no matches";
      const plus = parsed.status === "truncated" ? "+" : "";
      return `${counts}${plus} ${counts === 1 ? "match" : "matches"}`;
    }
  }
  if (call.name === "recall") {
    const match = /matches=(\d+)/.exec(parsed.meta ?? "");
    if (match) {
      const count = Number(match[1]);
      if (count === 0) return "no match";
      return `${count} ${count === 1 ? "match" : "matches"}`;
    }
    return "looked";
  }
  if (call.name === "read_file" || call.name === "load_skill") return "read";
  if (call.name === "fetch_page") {
    return call.fetch === undefined ? "read" : tokenEstimateText(call.fetch.tokens);
  }
  if (call.name === "render_page") return "seen";
  if (call.name === "remember") return "Remembered";
  if (call.name === "save_note") return "Saved";
  if (call.name === "create_theme") return "Saved";
  if (call.name === "save_skill") return "Saved";
  if (call.name === "create_file" || call.name === "create_document") return "created";
  if (call.name === "edit_file" || call.name === "update_about") return "edited";
  if (call.name === "replace_file") return "replaced";
  return "read";
}

const PENDING_TITLES: Record<string, string> = {
  create_file: "Create a file?",
  create_document: "Make a document?",
  edit_file: "Edit a file?",
  replace_file: "Replace a file?",
  update_about: "Change the folder instructions?",
  remember: "Remember this?",
  save_note: "Save this note?",
  create_theme: "Add this theme?",
  save_skill: "Add this skill?",
};

export function pendingWriteTitle(name: string): string {
  if (name.startsWith("mcp__")) return "Run this tool?";
  return PENDING_TITLES[name] ?? "Save a change?";
}

export function pendingWriteCount(call: ToolCallView): string | null {
  if (call.name === "remember") return null;
  if (call.diff === undefined) return null;
  if (call.name === "create_file" || call.name === "create_document") {
    return `${call.diff.additions} lines`;
  }
  return `+${call.diff.additions} −${call.diff.deletions}`;
}

/** Titles a recall call matched, for its quiet step line. */
export function recallStep(call: Pick<ToolCallView, "result">): {
  titles: string[];
  noMatch: boolean;
} {
  const parsed = parseResult(call.result.content);
  const meta = parsed.meta ?? "";
  const matches = /matches=(\d+)/.exec(meta);
  if (matches && Number(matches[1]) === 0) return { titles: [], noMatch: true };
  const encoded = /titles=(\[.*\])/.exec(meta);
  if (encoded) {
    try {
      const titles = JSON.parse(encoded[1]!) as unknown;
      if (Array.isArray(titles)) {
        const strings = titles.filter((title): title is string => typeof title === "string");
        return { titles: strings, noMatch: strings.length === 0 };
      }
    } catch {
      // Fall through to the payload.
    }
  }
  const lines = parsed.payload.split("\n");
  const titles: string[] = [];
  for (let index = 0; index < lines.length - 1; index += 1) {
    if ((lines[index + 1] ?? "").startsWith("Keywords:")) {
      const title = lines[index]?.trim() ?? "";
      if (title.length > 0) titles.push(title);
    }
  }
  return { titles, noMatch: titles.length === 0 };
}

/** Count content lines, where a trailing newline does not add a line. */
export function countLines(text: string): number {
  if (text.length === 0) return 0;
  const trimmed = text.endsWith("\n") ? text.slice(0, -1) : text;
  return trimmed.split("\n").length;
}
