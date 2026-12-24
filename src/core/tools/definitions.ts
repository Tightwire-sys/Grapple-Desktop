import {
  FILE_DOC_MAX_BYTES,
  RENDER_PAGE_MAX_PX,
  TOOL_LIST_MAX_ENTRIES,
  TOOL_READ_DEFAULT_LINES,
  TOOL_READ_MAX_CHARS,
  TOOL_SEARCH_LINE_MAX,
  TOOL_SEARCH_MAX_FILE_BYTES,
  TOOL_SEARCH_MAX_HITS,
} from "../config";
import type { ToolCallState } from "../types";

export interface ToolDefinition {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

const READ_MAX_CHARS_TEXT = new Intl.NumberFormat("en-US").format(TOOL_READ_MAX_CHARS);
const SEARCH_MAX_MB_TEXT = String(TOOL_SEARCH_MAX_FILE_BYTES / 1_000_000);
const SEARCH_DOC_MAX_MB_TEXT = String(FILE_DOC_MAX_BYTES / (1024 * 1024));

/** The file and memory tools. Fixed text: this is part of every request. */
export const TOOL_DEFINITIONS: readonly ToolDefinition[] = Object.freeze([
  {
    name: "list_files",
    description:
      `List the files and folders in one project folder. Don't use this to find text inside files; use search_files. Lists at most ${TOOL_LIST_MAX_ENTRIES} entries.`,
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "A folder relative to the project root. Omit for the project root.",
        },
      },
      required: [],
    },
  },
  {
    name: "read_file",
    description:
      `Read lines from a text file in the project, ${TOOL_READ_DEFAULT_LINES} lines at a time by default. Don't use this to look for a word across files; use search_files. Returns at most ${TOOL_READ_DEFAULT_LINES} lines and ${READ_MAX_CHARS_TEXT} characters per call; long lines are not cut. For PDF and Word files, use start_page and end_page.`,
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "A text file relative to the project root.",
        },
        start_line: {
          type: "integer",
          description: "First line to read, counting from 1.",
        },
        end_line: {
          type: "integer",
          description: "Last line to read, inclusive.",
        },
        start_page: {
          type: "integer",
          description: "First page to read, counting from 1, for PDF and Word files only.",
        },
        end_page: {
          type: "integer",
          description: "Last page to read, inclusive, for PDF and Word files only.",
        },
      },
      required: ["path"],
    },
  },
  {
    name: "create_file",
    description:
      "Create a new text file in the project. Don't use this to change a file that exists; use edit_file. The person sees and approves each change before it's saved.",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "The new file's path relative to the project root.",
        },
        content: {
          type: "string",
          description: "The full text of the new file.",
        },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "create_document",
    description:
      "Make a Word document (.docx) or a PDF (.pdf) in the project from Markdown. The path's ending picks the format; make only the format the person asked for, and Word if they didn't say. Grapple keeps your Markdown inside the document, so read_file on it later returns that Markdown, and edit_file or replace_file on the document's own path changes it. Supported: headings, paragraphs, bold, italic, inline code, links, bullet and numbered lists, block quotes, code blocks, tables and horizontal rules. The person sees and approves each change before it's saved.",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description:
            "The new document's path relative to the project root, ending in .docx or .pdf.",
        },
        content: {
          type: "string",
          description: "The document's text in Markdown",
        },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "edit_file",
    description:
      "Replace old_text with new_text in a text file; old_text must match exactly once. Don't use this to make a new file; use create_file. On a Word document or PDF that Grapple made, this changes its Markdown and rebuilds it. The person sees and approves each change before it's saved.",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "A text file relative to the project root.",
        },
        old_text: {
          type: "string",
          description: "The exact text to replace; it must occur exactly once.",
        },
        new_text: {
          type: "string",
          description: "The text that replaces old_text.",
        },
      },
      required: ["path", "old_text", "new_text"],
    },
  },
  {
    name: "update_about",
    description:
      "Replace this folder's about.md: the instructions Grapple sends at the start of every chat in this folder. For a small change, use edit_file on about.md. Don't use this for facts about the person; use remember. The person sees and approves each change before it's saved.",
    input_schema: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description: "The full new text of about.md.",
        },
      },
      required: ["content"],
    },
  },
  {
    name: "remember",
    description:
      "Save one short, lasting fact about the person to Grapple memory. Use it only when they ask you to remember something, or state a lasting preference. Use save_note for anything longer, or something tied to a topic, such as a project's decisions, a recipe or a person's preferences on one subject. The person sees and approves each change before it's saved. All saved facts are sent with every chat; nothing is dropped automatically. The person can view, edit and delete facts in the Memory tab.",
    input_schema: {
      type: "object",
      properties: {
        fact: {
          type: "string",
          description: "One short fact about the person.",
        },
      },
      required: ["fact"],
    },
  },
  {
    name: "recall",
    description:
      "Look up notes in Grapple memory by search. Returns the matching notes with their full text. Use recall when the person's message touches a note in the index, before answering.",
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "What to look for in the notes.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "save_note",
    description:
      "Save a titled note to Grapple memory with keywords. Use it for anything longer than one short fact, or something tied to a topic, such as a project's decisions, a recipe or a person's preferences on one subject. Creates a note, or replaces the note with that exact title. The person sees and approves each change before it's saved.",
    input_schema: {
      type: "object",
      properties: {
        title: {
          type: "string",
          description: "The note's title. Saving with the same title replaces that note.",
        },
        keywords: {
          type: "string",
          description: "Comma-separated keywords for finding the note.",
        },
        body: {
          type: "string",
          description: "The note's full text in Markdown.",
        },
      },
      required: ["title", "keywords", "body"],
    },
  },
  {
    name: "create_theme",
    description:
      "Make a Grapple color theme and switch to it. Use it only when the person asks for a theme or a new look for Grapple. A theme has a dark and a light set of colors. Use the name of a theme the person made to replace it. Aim for a contrast of at least 7 for text, and 4.5 for textMuted, textFaint, accent, good, warning and error, against background, panel and card. The person sees and approves the theme before it's saved.",
    input_schema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "A short name for the theme.",
        },
        font: {
          type: "string",
          enum: ["figtree", "plex", "system"],
          description: "The app font. figtree is the default look.",
        },
        dark: {
          type: "string",
          description:
            'The dark colors as "key #rrggbb" pairs separated by commas. Give all 11 keys: background (window), panel, card, line (borders), text, textMuted, textFaint, accent, good, warning, error. Example: background #' +
            "10161b, panel #" +
            "182127",
        },
        light: {
          type: "string",
          description:
            "The light colors, written the same way with the same 11 keys.",
        },
      },
      required: ["name", "dark", "light"],
    },
  },
  {
    name: "save_skill",
    description:
      "Save a skill: instructions that you and other models can follow in later chats. Use it only when the person asks you to make or change a skill. To change one, read it with load_skill first, then send the whole new text under the same name. Don't use this for facts about the person (remember) or notes (save_note). The person sees and approves the full text before it's saved.",
    input_schema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Lowercase words joined by hyphens, such as meeting-notes.",
        },
        description: {
          type: "string",
          description: "One or two sentences: what the skill does and when to use it.",
        },
        instructions: {
          type: "string",
          description: "The full instructions in Markdown.",
        },
      },
      required: ["name", "description", "instructions"],
    },
  },
  {
    name: "search_files",
    description:
      `Find lines in the project's text, PDF and Word files. Give a few key words: any of them can match, and the files that fit best come first. Set regex to true to use a regular expression instead, checked one line at a time, with files in path order. Don't use this to read a whole file; use read_file. Returns at most ${TOOL_SEARCH_MAX_HITS} matching lines, each cut to ${TOOL_SEARCH_LINE_MAX} characters, and skips files over ${SEARCH_MAX_MB_TEXT} MB. PDF and Word files can be up to ${SEARCH_DOC_MAX_MB_TEXT} MB, and their results show a page, such as p3, instead of a line number.`,
    input_schema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "The words to look for, or a regular expression when regex is true; case doesn't matter.",
        },
        path: {
          type: "string",
          description: "A folder relative to the project root. Omit to search everything.",
        },
        glob: {
          type: "string",
          description: "A filename pattern such as *.md or notes-*.txt, matched against the file name only.",
        },
        regex: {
          type: "boolean",
          description: "Set to true to treat query as a regular expression.",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "replace_file",
    description:
      "Replace the whole text of an existing file in the project. Don't use this for a small change; use edit_file. On a Word document or PDF that Grapple made, this changes its Markdown and rebuilds it. The person sees and approves each change before it's saved.",
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "A text file relative to the project root.",
        },
        content: {
          type: "string",
          description: "The full new text of the file.",
        },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "render_page",
    description: `Look at one page of a PDF, or at an image file, as a picture. Use it to check layout, formatting, charts or scanned pages; use read_file for the text. Pages are rendered at most ${RENDER_PAGE_MAX_PX} pixels on the long side.`,
    input_schema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "A PDF or image file relative to the project root.",
        },
        page: {
          type: "integer",
          description: "The page to look at, counting from 1. PDF files only; defaults to 1.",
        },
      },
      required: ["path"],
    },
  },
]);

export const TOOL_NAMES = TOOL_DEFINITIONS.map((tool) => tool.name);

export const FETCH_PAGE_DEFINITION: ToolDefinition = Object.freeze({
  name: "fetch_page",
  description:
    "Open a web page and read its main text. Use it for a link the person gave you or one a search returned.",
  input_schema: {
    type: "object",
    properties: {
      url: {
        type: "string",
        description: "The http or https link to open.",
      },
    },
    required: ["url"],
  },
});

export const LOAD_SKILL_DEFINITION: ToolDefinition = Object.freeze({
  name: "load_skill",
  description:
    "Read one of the person's skills: its instructions, or a file inside it. Use it when a request fits a skill in the list, before you start. Skills can't give you new abilities: you can't run scripts or commands.",
  input_schema: {
    type: "object",
    properties: {
      name: {
        type: "string",
        description: "A skill's name from the list.",
      },
      file: {
        type: "string",
        description: "A path inside the skill, for a file its instructions mention.",
      },
      start_line: {
        type: "integer",
        description: "Where to go on when a result was cut, counting from 1.",
      },
    },
    required: ["name"],
  },
});

const WEB_SEARCH_DEFINITION: ToolDefinition = Object.freeze({
  name: "web_search",
  description:
    "Search the web. Returns titles, links and short snippets. Open a result with fetch_page to read it.",
  input_schema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "What to search for.",
      },
    },
    required: ["query"],
  },
});

export const DELEGATE_BASE_DESCRIPTION =
  "Hand a self-contained task to a helper that starts with no memory of this chat. It can list, read and search files in this folder and search the web if you set web to true, but it can't change anything. Only its final message comes back to you. Use it for research you can split into separate parts, up to 4 helpers per reply. Write the task so it stands alone.";

export const DELEGATE_NO_WEB_DESCRIPTION =
  "Hand a self-contained task to a helper that starts with no memory of this chat. It can list, read and search files in this folder, but it can't change anything. Only its final message comes back to you. Use it for research you can split into separate parts, up to 4 helpers per reply. Write the task so it stands alone.";

const HELPER_READ_ONLY = new Set([
  "list_files",
  "read_file",
  "search_files",
  "render_page",
  "fetch_page",
  "web_search",
]);

export function delegateDefinition(
  usableModelIds: readonly string[] = [],
  web = false,
): ToolDefinition {
  const suffix =
    usableModelIds.length > 0
      ? ` Helper models you may pick: ${usableModelIds.join(", ")}. If you don't pick, the first is used.`
      : "";
  return {
    name: "delegate",
    description: `${web ? DELEGATE_BASE_DESCRIPTION : DELEGATE_NO_WEB_DESCRIPTION}${suffix}`,
    input_schema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "The self-contained task for the helper.",
        },
        model: {
          type: "string",
          description: "A helper model id from the list, if you want a particular one.",
        },
        ...(web
          ? {
              web: {
                type: "boolean",
                description:
                  "Set to true only if the task needs to search the web. Each search costs money.",
              },
            }
          : {}),
      },
      required: ["task"],
    },
  };
}

interface ToolOptions {
  /** A helper's own read-only loop: no write tools and no delegate. */
  helper?: boolean;
  /** Offer delegate last among the function tools. */
  delegate?: boolean;
  /** Usable helper model ids for the delegate description. */
  helperModels?: readonly string[];
  /** True when the main reply's model can search the web. */
  web?: boolean;
  /** Memory is off in this chat: no memory tools are sent. */
  memoryOff?: boolean;
  /** False sends only the web client tools (when Web is on without Tools). */
  files?: boolean;
  /** Send fetch_page. */
  fetchPage?: boolean;
  /** Send the client web_search tool for an own-key search engine. */
  ownSearch?: boolean;
  /** Offer load_skill when at least one skill is on. */
  skills?: boolean;
  /** MCP server tools, appended after all of Grapple's own tools. */
  mcp?: readonly ToolDefinition[];
}

const MEMORY_TOOLS = new Set(["remember", "recall", "save_note"]);

/** The definitions actually sent: render_page only for models that see images. */
export function toolsFor(
  vision: boolean,
  options: ToolOptions = {},
): readonly ToolDefinition[] {
  const base = (vision
    ? TOOL_DEFINITIONS
    : TOOL_DEFINITIONS.filter((tool) => tool.name !== "render_page")
  ).filter((tool) => options.memoryOff !== true || !MEMORY_TOOLS.has(tool.name));
  const selected =
    options.files === false
      ? []
      : options.helper === true
        ? base.filter((tool) => HELPER_READ_ONLY.has(tool.name))
        : base;
  const webTools: ToolDefinition[] = [];
  if (options.fetchPage === true) webTools.push(FETCH_PAGE_DEFINITION);
  if (options.ownSearch === true) webTools.push(WEB_SEARCH_DEFINITION);
  if (options.skills === true && options.helper !== true) {
    webTools.push(LOAD_SKILL_DEFINITION);
  }
  const mcpTools = options.mcp === undefined ? [] : [...options.mcp];
  if (options.delegate === true && options.helper !== true && options.files !== false) {
    return [
      ...selected,
      ...webTools,
      delegateDefinition(options.helperModels ?? [], options.web === true),
      ...mcpTools,
    ];
  }
  return [...selected, ...webTools, ...mcpTools];
}

export function toolNamesFor(vision: boolean, options: ToolOptions = {}): string[] {
  return toolsFor(vision, options).map((tool) => tool.name);
}

export const TOOL_STATES: readonly ToolCallState[] = ["done", "denied", "error", "undone"];

function hasToolOptions(options: ToolOptions): boolean {
  return (
    options.helper === true ||
    options.delegate === true ||
    options.web === true ||
    options.memoryOff === true ||
    options.files === false ||
    options.fetchPage === true ||
    options.ownSearch === true ||
    options.skills === true ||
    (options.mcp !== undefined && options.mcp.length > 0)
  );
}

function anthropicList(vision: boolean, options: ToolOptions = {}) {
  return toolsFor(vision, options).map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema,
  }));
}

function functionList(vision: boolean, options: ToolOptions = {}) {
  return toolsFor(vision, options).map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.input_schema,
    },
  }));
}

const ANTHROPIC_PLAIN = anthropicList(false);
const ANTHROPIC_VISION = anthropicList(true);
const FUNCTION_PLAIN = functionList(false);
const FUNCTION_VISION = functionList(true);

export function anthropicTools(
  vision = false,
  options: ToolOptions = {},
): typeof ANTHROPIC_VISION {
  if (!hasToolOptions(options)) return vision ? ANTHROPIC_VISION : ANTHROPIC_PLAIN;
  return anthropicList(vision, options);
}

function openaiList(vision: boolean, options: ToolOptions = {}) {
  return toolsFor(vision, options).map((tool) => ({
    type: "function" as const,
    name: tool.name,
    description: tool.description,
    parameters: tool.input_schema,
    strict: false as const,
  }));
}

/** OpenAI Responses API function tools, with strict false so schemas are not rewritten. */
export function openaiTools(
  vision = false,
  options: ToolOptions = {},
): ReturnType<typeof openaiList> {
  return openaiList(vision, options);
}

export function openRouterTools(
  vision = false,
  options: ToolOptions = {},
): typeof FUNCTION_VISION {
  if (!hasToolOptions(options)) return vision ? FUNCTION_VISION : FUNCTION_PLAIN;
  return functionList(vision, options);
}

/** Ollama's top-level tools field, byte-identical to OpenRouter's function list. */
export function ollamaTools(
  vision = false,
  options: ToolOptions = {},
): typeof FUNCTION_VISION {
  return openRouterTools(vision, options);
}

/** DeepSeek's top-level tools field, byte-identical to OpenRouter's function list. */
export function deepseekTools(
  vision = false,
  options: ToolOptions = {},
): typeof FUNCTION_VISION {
  return openRouterTools(vision, options);
}
