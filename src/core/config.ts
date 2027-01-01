import pkg from "../../package.json";
import type { ModelRef, ProviderId } from "./types";

export const APP_VERSION = pkg.version;

export const ANTHROPIC_API_URL = "https://api.anthropic.com/v1/messages";
export const ANTHROPIC_VERSION = "2026-10-21";

export const ANTHROPIC_MODELS = [
  { id: "claude-opus-5-6", label: "Claude Opus 5.6" },
  { id: "claude-sonnet-5-6", label: "Claude Sonnet 5.6" },
  { id: "claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5" },
] as const;

export const DEEPSEEK_CHAT_URL = "https://api.deepseek.com/chat/completions";
export const DEEPSEEK_PRICING_URL = "https://api-docs.deepseek.com/quick_start/pricing";

export const OPENAI_RESPONSES_URL = "https://api.openai.com/v1/responses";
export const OPENAI_PRICING_URL = "https://platform.openai.com/docs/pricing";

/** Where to add credits for a provider with a balance. */
export const CREDITS_URL = {
  openrouter: "https://openrouter.ai/settings/credits",
  deepseek: "https://platform.deepseek.com/top_up",
} as const;

/** Updates: the release pages, and when Grapple checks. */
export const UPDATE_RELEASES_URL = "https://github.com/Tightwire-sys/Grapple-Desktop/releases";
export const UPDATE_LAUNCH_DELAY_MS = 10_000;
export const UPDATE_CHECK_TICK_MS = 60 * 60 * 1000;
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

export const DEEPSEEK_MODELS = [
  { id: "deepseek-flash", label: "DeepSeek Flash" },
  { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro" },
] as const;

export const OPENAI_MODELS = [
  { id: "gpt-6.3-astra", label: "GPT-6.3 Astra" },
  { id: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra" },
  { id: "gpt-6-luna", label: "GPT-6 Luna" },
] as const;

/** The model Setup starts with for each provider, in the order Setup checks them. */
export const SETUP_START_MODELS = {
  anthropic: "claude-sonnet-5-6",
  openrouter: "deepseek/deepseek-v4.1-flash",
  openai: "gpt-6.2-sol",
  deepseek: "deepseek-flash",
} as const;

/** Used when a model's own maximum output is unknown. */
export const DEFAULT_MAX_TOKENS = 16_384;
/** The floor when Grapple leaves room for the answer in a model's context size. */
export const MIN_OUTPUT_TOKENS = 1_024;
/** Claude direct and DeepSeek models listed in this file have this context size. */
export const CLAUDE_CONTEXT_WINDOW = 1_000_000;
export const DEEPSEEK_CONTEXT_WINDOW = 1_000_000;
export const OPENAI_CONTEXT_WINDOW = 1_050_000;
export const OPENAI_MAX_OUTPUT_TOKENS = 128_000;

/** HTML export: refuse pages over 50 MB. */
export const EXPORT_MAX_BYTES = 50 * 1024 * 1024;

/** Stage 90: cleaned tool results, long chats and savings. */
export const CLEAN_MIN_SAVED_TOKENS = 50;
export const CLEAN_MIN_SAVED_FRACTION = 0.05;
export const CLEAN_ORIGINAL_MAX_CHARS = 100_000;
export const SUMMARY_TRIGGER_FRACTION = 0.8;
export const SUMMARY_KEEP_FRACTION = 0.2;
export const SUMMARY_KEEP_UNKNOWN_TOKENS = 40_000;
export const SUMMARY_MAX_OUTPUT_TOKENS = 8_000;
export const SUMMARY_PART_FRACTION = 0.6;
export const SUMMARY_MAX_PARTS = 5;
export const SUMMARY_MIN_TOKENS = 1_000;
export const SUMMARY_TARGET_FRACTION = 0.5;
export const SUMMARY_TARGET_MAX_TOKENS = 4_000;

/**
 * Claude's maximum output per model, from
 * https://platform.claude.com/docs/en/about-claude/models/overview (read 2026-12-15):
 * Claude Opus 5.5, Claude Sonnet 5.5 and Claude Haiku 5.5 all list "Max output: 128K tokens".
 */
export const CLAUDE_MAX_OUTPUT_TOKENS: Record<string, number> = {
  "claude-opus-5-6": 128_000,
  "claude-sonnet-5-6": 128_000,
  "claude-opus-5-5": 128_000,
  "claude-sonnet-5-5": 128_000,
  "claude-haiku-5-5": 128_000,
};

/** File tools: text extensions, read truncation, and the nudge interval. */
export const TOOL_TEXT_EXTENSIONS = [
  ".md",
  ".markdown",
  ".mdx",
  ".txt",
  ".text",
  ".json",
  ".jsonc",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".css",
  ".scss",
  ".less",
  ".html",
  ".htm",
  ".xml",
  ".svg",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".csv",
  ".tsv",
  ".py",
  ".rb",
  ".go",
  ".rs",
  ".java",
  ".kt",
  ".kts",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".cs",
  ".php",
  ".swift",
  ".sh",
  ".bash",
  ".zsh",
  ".fish",
  ".ps1",
  ".sql",
  ".graphql",
  ".gql",
  ".proto",
  ".tex",
  ".log",
  ".diff",
  ".patch",
] as const;
export const TOOL_DOC_EXTENSIONS = [".pdf", ".docx"] as const;
export const TOOL_RENDER_IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp"] as const;
export const TOOL_READ_MAX_CHARS = 100_000;
export const TOOL_READ_DEFAULT_LINES = 500;
export const TOOL_LIST_MAX_ENTRIES = 200;
export const TOOL_SEARCH_MAX_FILE_BYTES = 1_000_000;
export const TOOL_SEARCH_SCAN_MAX = 500;
export const LINK_SEARCH_MAX_FILES = 5000;
export const TOOL_SEARCH_MAX_HITS = 25;
export const TOOL_SEARCH_LINE_MAX = 160;
export const TOOL_SEARCH_FILE_HITS = 5;
export const TOOL_SEARCH_REGEX_MAX_CHARS = 1000;
export const TOOL_SEARCH_PREFIX_MIN = 3;
/** How long one search spends reading new PDF and Word files, and their text memory cap. */
export const TOOL_SEARCH_DOC_TIME_MS = 10_000;
export const TOOL_SEARCH_DOC_MEMORY_BYTES = 64 * 1024 * 1024;
export const TOOL_EDIT_SHOW_MATCHES = 5;
/** create_file and create_document may make this many new folders for one path. */
export const TOOL_CREATE_MAX_FOLDERS = 5;
export const TOOL_NUDGE_EVERY = 15;
export const TOOLS_DEFAULT_ON = true;
/** How long a send waits for the model catalog before sending without tools. */
export const TOOL_CATALOG_WAIT_MS = 5000;
/** Files iCloud moved off this Mac: slow note, failure message and tool wait. */
export const CLOUD_SLOW_MS = 10_000;
export const CLOUD_FAIL_MS = 120_000;
export const TOOL_DOWNLOAD_WAIT_MS = 30_000;
export const TOOL_DIFF_MAX_LINES = 400;
export const RENDER_PAGE_MAX_PX = 1568;

/** Skills: the format's caps and the prompt limits. */
export const SKILLS_DIR = ".grapple/skills";
export const SKILL_FILE = "SKILL.md";
export const SKILL_NAME_MAX = 64;
export const SKILL_DESCRIPTION_MAX = 1024;
export const SKILL_INSTRUCTIONS_MAX = 50_000;
export const SKILL_LIST_MAX_PATHS = 50;

/** MCP servers on this Mac (stage 86). Mirrored in src-tauri/src/mcp.rs. */
export const MCP_VERSION = "2026-07-28";
export const MCP_LEGACY_VERSION = "2025-11-25";
export const MCP_START_TIMEOUT_MS = 60_000;
export const MCP_CALL_TIMEOUT_MS = 300_000;
export const MCP_DISCOVER_TIMEOUT_MS = 5_000;
export const MCP_STOP_WAIT_MS = 2_000;
export const MCP_LIST_MAX_PAGES = 20;
export const MCP_LIST_MAX_TOOLS = 500;
export const MCP_LINE_MAX_BYTES = 16 * 1024 * 1024;
export const MCP_BAD_LINES_MAX = 100;
export const MCP_LOG_MAX_LINES = 200;
export const MCP_DEFINITION_MAX_CHARS = 20_000;
export const MCP_TOOL_NAME_MAX = 64;
export const MCP_MAX_IMAGES = 4;
export const MCP_NAME_MAX = 40;

/** Helpers (subagents): default on, 4 per reply, 20 steps each, result cap. */
export const HELPERS_DEFAULT_ON = true;
export const HELPER_MAX_PER_REPLY = 4;
export const HELPER_MAX_STEPS = 20;
export const HELPER_RESULT_MAX_CHARS = 12_000;

/** Deep research (stage 92). */
export const RESEARCH_MAX_QUESTIONS = 6;
export const RESEARCH_QUESTION_MAX_CHARS = 300;
export const RESEARCH_PARALLEL = 3;
export const RESEARCH_LIMITS_CENTS = [50, 100, 200, 500] as const;
export const RESEARCH_LIMIT_DEFAULT_CENTS = 100;
export const RESEARCH_MAX_PAGES = 60;
export const RESEARCH_MAX_PAGES_NO_PRICE = 40;
export const RESEARCH_PLAN_MAX_TOKENS = 4_000;
export const RESEARCH_REPORT_MAX_TOKENS = 16_000;
export const RESEARCH_REPORT_ESTIMATE_INPUT_TOKENS = 2_000;

/** Chat naming: input part cap, output token cap and title length cap. */
export const NAMING_INPUT_MAX_CHARS = 4000;
export const NAMING_MAX_TOKENS = 64;
/** Naming cap when the model's reasoning cannot be turned off. */
export const NAMING_REASONING_MAX_TOKENS = 1024;
export const NAMING_TITLE_MAX = 60;

/** Highlight to ask: the longest passage an aside sends, in characters, and the answer cap. */
export const ASIDE_QUOTE_MAX_CHARS = 2000;
export const ASIDE_MAX_OUTPUT_TOKENS = 150;
/** OpenAI's models always think first, so a side answer needs room for that. */
export const ASIDE_OPENAI_MAX_OUTPUT_TOKENS = 1024;
/** The ask card's textarea grows up to this many lines, then scrolls. */
export const ASK_INPUT_MAX_LINES = 4;

/** Highlight to quote: the most passages a draft can quote at once. */
export const QUOTE_MAX = 5;

/** Web search: on by default, with the two providers' prices and limits. */
export const WEB_SEARCH_DEFAULT_ON = true;
export const ANTHROPIC_WEB_SEARCH_USD = 0.01;
export const OPENAI_WEB_SEARCH_USD = 0.01;
export const WEB_SEARCH_MAX_RESULTS = 5;
export const WEB_SEARCH_MAX_USES = 5;

/** OpenRouter web search engines and their fixed prices, checked 2026-12-17. */
export type SearchEngine = "exa" | "parallel" | "perplexity" | "firecrawl";
export const SEARCH_ENGINE_DEFAULT: SearchEngine = "exa";
export const OPENROUTER_SEARCH_ENGINES: Record<SearchEngine, {
  label: string; usdPerSearch: number; usdPerResult: number; mode?: string; sub: string;
}> = {
  exa: { label: "Exa", usdPerSearch: 0.007, usdPerResult: 0, sub: "Good all-round results. The default." },
  parallel: { label: "Parallel", usdPerSearch: 0.001, usdPerResult: 0, mode: "fast", sub: "The cheapest, using its Fast mode. Results can be thinner." },
  perplexity: { label: "Perplexity", usdPerSearch: 0.005, usdPerResult: 0, sub: "Perplexity's own web index." },
  firecrawl: { label: "Firecrawl", usdPerSearch: 0.005, usdPerResult: 0.0125, sub: "Reads whole pages. $0.005 a search plus $0.0125 per result, so about ten times Exa." },
};

/**
 * Own-key search engines (stage 75). Pricing pages checked 2026-12-21:
 * Brave, https://brave.com/search/api/ (Search: $5 per 1,000 requests, $5 free credits every month);
 * Tavily, https://tavily.com/pricing (Researcher: 1,000 API credits a month, no card);
 * Exa, https://exa.ai/pricing (Starter: $10 free credits every month, no card).
 */
export type OwnSearchEngine = "brave" | "tavily" | "exa";
export type SearchChoice = SearchEngine | `own:${OwnSearchEngine}`;
export const OWN_SEARCH_ENGINES: Record<OwnSearchEngine, {
  label: string;
  planName: string;
  sub: string;
  keyPageUrl: string;
  apiUrl: string;
}> = {
  brave: {
    label: "Brave Search",
    planName: "Brave",
    sub: "Prepaid at $5 per 1,000 searches, with $5 in free credits each month.",
    keyPageUrl: "https://api-dashboard.search.brave.com/app/keys",
    apiUrl: "https://api.search.brave.com/res/v1/web/search",
  },
  tavily: {
    label: "Tavily",
    planName: "Tavily",
    sub: "A free plan includes 1,000 credits a month, no card needed.",
    keyPageUrl: "https://app.tavily.com/home",
    apiUrl: "https://api.tavily.com/search",
  },
  exa: {
    label: "Exa",
    planName: "Exa",
    sub: "Starter includes $10 in free credits every month, no card needed.",
    keyPageUrl: "https://dashboard.exa.ai/api-keys",
    apiUrl: "https://api.exa.ai/search",
  },
};
export const OWN_SEARCH_MAX_RESULTS = 5;

export const FETCH_PAGE_MAX_TOKENS = 8000;

/** KaTeX limits for rendered replies. */
export const MATH_MAX_EXPAND = 1000;
export const MATH_MAX_SIZE = 10;

/** The old date-line prefix; stored messages with it still replay byte for byte. */
export const NOW_LINE_PREFIX = "Now: ";
/** The date line stored on each new user message and sent before its text. */
export const NOW_LINE_OPEN = "[Local time from Grapple, not written by the person: ";
export const NOW_LINE_CLOSE = "]";

/** A streamed delta flush also runs after this long without an animation frame. */
export const STREAM_FLUSH_MS = 50;

/** How long a copy button shows Copied before returning to Copy. */
export const COPY_FEEDBACK_MS = 1500;

/** Chat selection: edge zone and the fastest per-frame scroll. */
export const CHAT_SELECT_EDGE_PX = 28;
export const CHAT_SELECT_SCROLL_MAX_PX = 24;

/** Folder instructions (about.md) are sent only when under this estimate; never cut. */
export const ABOUT_MAX_TOKENS = 4000;

/** Memory: pushed while under the budget; one short fact per line. */
export const MEMORY_TOKEN_BUDGET = 1000;
export const MEMORY_CHARS_PER_TOKEN = 4;
export const MEMORY_FACT_MAX_CHARS = 280;
export const MEMORY_UNDO_MS = 10_000;

/** Recall notes: index budget, search result caps, BM25 weights and stop words. */
export const NOTES_INDEX_TOKEN_BUDGET = 1500;
export const RECALL_MAX_RESULTS = 3;
export const RECALL_MAX_TOKENS = 4000;
export const RECALL_BM25_K1 = 1.2;
export const RECALL_BM25_B = 0.75;
export const RECALL_TITLE_WEIGHT = 3;
export const RECALL_KEYWORDS_WEIGHT = 2;
export const RECALL_BODY_WEIGHT = 1;
export const RECALL_STOP_WORDS = [
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "do", "for", "from",
  "has", "have", "he", "her", "his", "i", "in", "is", "it", "its", "me", "my",
  "not", "of", "on", "or", "our", "she", "so", "that", "the", "their", "them",
  "they", "this", "to", "was", "we", "were", "what", "when", "where", "which",
  "who", "why", "will", "with", "would", "you", "your",
] as const;

/** Long names scroll into view on hover at this speed (px per second). */
export const OVF_SPEED_PX_S = 40;
/** Section 69's even slide moves for 35% of each loop, so the duration is shift / (0.35 × speed). */
export const OVF_SLIDE_FACTOR = 0.35;

/** File and folder drops into the library (stage 71). */
export const IMPORT_MAX_FILES = 2000;
export const IMPORT_MAX_TOTAL_MB = 500;
export const IMPORT_MAX_FILE_MB = 100;
/** How long the over-limit pill stays after a drop. */
export const IMPORT_PILL_MS = 4000;

/** The largest original image Grapple accepts on attach. */
export const ATTACH_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** The largest file Grapple accepts on attach. */
export const ATTACH_FILE_MAX_BYTES = 20 * 1024 * 1024;
/** At most this many images and files on one message. */
export const ATTACH_MAX_PER_MESSAGE = 10;
/** Text and code extensions Grapple can attach as text. */
export const ATTACH_TEXT_EXTENSIONS = [
  ".txt",
  ".md",
  ".csv",
  ".tsv",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".html",
  ".css",
  ".js",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".h",
  ".cpp",
  ".swift",
  ".sh",
  ".sql",
  ".tex",
] as const;
/** A single attached file's extracted text is refused over this estimate. */
export const ATTACH_TEXT_MAX_TOKENS = 100_000;
/** Longer PDFs go to Claude as text instead of a document block. */
export const ANTHROPIC_PDF_MAX_PAGES = 100;
/** Estimated visual tokens per page for a PDF sent to Claude as a document block */
export const ANTHROPIC_PDF_PAGE_IMAGE_TOKENS = 1_600;

/**
 * Claude's vision tiers, from
 * https://platform.claude.com/docs/en/build-with-claude/vision (read 2026-12-15):
 * "Claude 4.7 and later models" use the high-resolution tier; all other models use standard.
 * An unlisted model is treated as high-resolution so Grapple never shrinks below what it accepts.
 */
export const CLAUDE_VISION_TIERS = {
  standard: { maxEdge: 1568, maxTokens: 1568 },
  high: { maxEdge: 2576, maxTokens: 4784 },
} as const;
export const CLAUDE_HIGH_RES_MODELS = [
  "claude-opus-5-6",
  "claude-sonnet-5-6",
  "claude-opus-5-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
  "claude-opus-5",
  "claude-sonnet-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
] as const;
export const CLAUDE_STANDARD_MODELS = [
  "claude-haiku-4-5-20251001",
  "claude-haiku-4-5",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
  "claude-opus-4-5-20251101",
  "claude-opus-4-5",
] as const;
/** In a Claude request with more than this many images, each side is capped at 3,000 px. */
export const CLAUDE_MANY_IMAGES_COUNT = 20;
export const CLAUDE_MANY_IMAGES_EDGE = 3000;

interface ImageFitLimits {
  maxBytes: number;
  maxLongEdge?: number;
}

/**
 * Each provider's image limits at send time, from the stage 34 review (2026-12-15):
 * Claude, https://platform.claude.com/docs/en/build-with-claude/vision;
 * OpenRouter, https://openrouter.ai/docs/guides/overview/multimodal/image-understanding
 * (no smaller global input limit is published there, so 2048 px stands).
 */
export const IMAGE_FIT: Record<ProviderId, ImageFitLimits | null> = {
  anthropic: { maxBytes: 10 * 1024 * 1024 },
  openai: { maxLongEdge: 2048, maxBytes: 10 * 1024 * 1024 },
  openrouter: { maxLongEdge: 2048, maxBytes: 10 * 1024 * 1024 },
  deepseek: null,
  ollama: null,
  "ollama-cloud": null,
  demo: null,
};

/** Prompt caching: gaps under these are normal block boundaries, not misses. */
export const CACHE_MIN_TOKENS = 1024;
export const CACHE_MIN_FRACTION = 0.1;
export const CACHE_TTL_MINUTES = 5;
export const OPENAI_CACHE_TTL_MINUTES = 30;

export const CONNECT_TIMEOUT_MS = 15000;
export const IDLE_TIMEOUT_MS = 60000;
/** After send resolves, wait this long for the channel's own terminal event. */
export const STREAM_END_GRACE_MS = 10000;

/** Layout changes (pan, zoom, box drags) are written this long after the last one. */
export const LAYOUT_SAVE_MS = 300;

/** A profile's settings.json is written this long after the last change. */
export const SETTINGS_WRITE_DEBOUNCE_MS = 300;
export const CHAT_TEXT_SIZES = ["smaller", "small", "default", "large", "larger"] as const;
export type ChatTextSize = (typeof CHAT_TEXT_SIZES)[number];
export const CHAT_TEXT_DEFAULT: ChatTextSize = "default";

/** Shareable themes: one file's size cap, name length cap and own-theme cap. */
export const THEME_FILE_MAX_BYTES = 32 * 1024;
export const THEME_NAME_MAX = 40;
export const THEMES_MAX = 24;
/** create_theme's hard readability floors: Text pairs, and every other pair. */
export const THEME_TEXT_MIN_CONTRAST = 4.5;
export const THEME_COLOR_MIN_CONTRAST = 3;

export const OPENROUTER_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

/** A sign-in waits this long for the browser to come back. */
export const OPENROUTER_SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000;
/** The model list is refreshed in the picker when it is older than this. */
export const OPENROUTER_MODELS_MAX_AGE_MS = 60 * 60 * 1000;
/** The picker never renders more than this many OpenRouter rows at once. */
export const PICKER_MAX_ROWS = 200;
/** Each picker group shows this many rows, then "Show all N". */
export const PICKER_GROUP_ROWS = 5;

export const OLLAMA_LOCAL_BASE = "http://127.0.0.1:11434";
export const OLLAMA_CLOUD_BASE = "https://ollama.com";
export const OLLAMA_PRICING_URL = "https://ollama.com/pricing";

/** A big local model can load for minutes before it writes its first byte. */
export const OLLAMA_LOCAL_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
/** A local model list changes often; a cloud list changes slowly. */
export const OLLAMA_MODELS_MAX_AGE_MS = {
  local: 60 * 1000,
  cloud: 60 * 60 * 1000,
} as const;

export const DEMO_MODEL = "grapple-demo";
export const DEMO_URL = "demo://grapple/v1/messages";
export const DEMO_CHUNK_DELAY_MS = 120;

/** No model is picked for a new chat until the user picks one or has a connected last model. */
export const DEFAULT_PROVIDER_MODEL: ModelRef | null = null;

/** The first-launch Ollama probe waits this long. */
export const SETUP_OLLAMA_PROBE_MS = 1500;

/** A failed call keeps at most this many response bytes on its receipt. */
export const RECEIPT_RAW_MAX_BYTES = 2_000_000;

/** The folder that holds chats with no project of their own. */
export const CHATS_FOLDER = "Chats";

/** How many top-row tabs stay open; opening another closes the least recently used idle one. */
export const MAX_OPEN_TABS = 12;

/** Home's desktop/file-viewer divider: default share, smallest side, arrow step, stored key. */
export const HOME_SPLIT_DEFAULT = 60;
export const HOME_SPLIT_MIN_W = 280;
export const HOME_SPLIT_STEP = 2;
export const HOME_SPLIT_KEY = "grapple.home.split.v1";

/** Migration places pins on this many columns of the 16px slot grid. */
export const HOME_MIGRATION_COLUMNS = 6;

/** At most this many chat files are read at once for their facts. */
export const CHAT_FACTS_CONCURRENCY = 4;
/** Search all chats (stage 83): debounce, preview count, cap and snippet cut. */
export const CHAT_SEARCH_DEBOUNCE_MS = 120;
export const CHAT_SEARCH_PREVIEW_MESSAGES = 3;
export const CHAT_SEARCH_MAX_CHATS = 50;
export const CHAT_SEARCH_SNIPPET_LEAD = 60;
export const CHAT_SEARCH_SNIPPET_CONTEXT = 36;

/** The fixed three-pane workspace. The chat is never narrower than CHAT_MIN_W. */
export const PANE_LEFT_W = 260;
export const PANE_LEFT_MIN = 200;
export const PANE_LEFT_MAX = 380;
export const PANE_RIGHT_W = 356;
export const PANE_RIGHT_MIN = 260;
export const PANE_RIGHT_MAX = 440;
export const CHAT_MIN_W = 360;
/** The workspace's outer edge and the gap between cards (also the resize handle's width). */
export const WORK_PAD = 8;
export const WORK_GAP = 8;
/** Space above a newly sent message when the thread scrolls it into view. */
export const CHAT_SEND_TOP_GAP_PX = 16;
/** "↓ latest" shows once this share of the visible thread (at least CHAT_JUMP_SHOW_PX) is below. */
export const CHAT_JUMP_SHOW_PX = 240;
export const CHAT_JUMP_SHOW_FRACTION = 0.5;
/** A thread within this many pixels of the bottom counts as at the bottom. */
export const CHAT_BOTTOM_SLACK_PX = 1;
/** How long the send spacer takes to settle to 0 when a reply finishes. */
export const CHAT_SPACER_SETTLE_MS = 220;
/** Collapsed, the right pane becomes this rail. */
export const PANE_RAIL_W = 28;
/** The file tab's own right-pane width and limits. */
export const PANE_FILE_W = 520;
export const PANE_FILE_MIN = 360;
export const PANE_FILE_MAX = 760;
/** Quiet time after the last edit before the file pane saves. */
export const FILE_SAVE_DEBOUNCE_MS = 600;
/** Saved drafts: debounce, count cap and byte cap per profile. */
export const DRAFT_SAVE_DEBOUNCE_MS = 300;
export const DRAFTS_MAX_COUNT = 200;
export const DRAFTS_MAX_BYTES = 4 * 1024 * 1024;
/** How often the app polls open chats and files for outside changes. */
export const SYNC_POLL_MS = 2000;
/** Files larger than this show a plain panel instead of being read. */
export const FILE_VIEW_MAX_BYTES = 2 * 1024 * 1024;
/** Linked style sheets in an HTML preview: at most this many files, each up to this size. */
export const HTML_PREVIEW_MAX_SHEETS = 20;
export const HTML_PREVIEW_SHEET_MAX_BYTES = 512 * 1024;
/** Live HTML pages: the wait before a restart and how long a link note may be. */
export const LIVE_PAGE_RESTART_MS = 1_000;
export const LIVE_PAGE_LINK_MAX = 72;
/** Longest web link Grapple will open in the default browser. */
export const LINK_MAX_CHARS = 2048;
/** Where feedback emails go. Mirrored as FEEDBACK_ADDRESS in src-tauri/src/links.rs. */
export const FEEDBACK_ADDRESS = "team@tightwiresystems.com";
/** Largest document (PDF, Word) and image the file pane will read. */
export const FILE_DOC_MAX_BYTES = 50 * 1024 * 1024;
export const FILE_IMAGE_MAX_BYTES = 20 * 1024 * 1024;
/** Delay before a document relayouts after the pane width changes. */
export const DOC_RELAYOUT_MS = 150;

/** Thread map geometry (stage 31). */
export const THREAD_MAP_ROW_PX = 34;
export const THREAD_MAP_LANE_PX = 26;
export const THREAD_MAP_DIAG_PX = 16;
/** Thread map persistent names show when the pane has this much room (stage 37). */
export const THREAD_MAP_LABEL_MIN_PX = 64;
export const THREAD_MAP_LABEL_MAX_PX = 220;
export const THREAD_MAP_LABEL_GAP_PX = 4;
export const THREAD_MAP_PAD_PX = 12;

/** Voice memo models, pinned from Hugging Face's whisper.cpp file pages (read 2026-12-15). */
export const WHISPER_DOWNLOAD_BASE =
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";
export const WHISPER_MODELS = [
  {
    id: "base",
    file: "ggml-base.bin",
    bytes: 147_951_465,
    sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
  },
  {
    id: "small",
    file: "ggml-small.bin",
    bytes: 487_601_967,
    sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
  },
] as const;
export type WhisperModelId = (typeof WHISPER_MODELS)[number]["id"];
export const WHISPER_DEFAULT_MODEL: WhisperModelId = "base";
export const VOICE_MAX_SECONDS = 300;
export const VOICE_SAMPLE_RATE = 16_000;
export const VOICE_LEVEL_THRESHOLDS = [0.005, 0.015, 0.03, 0.06, 0.12] as const;
export const VOICE_SILENCE_PEAK = 0.001;
/** Live dictation (stage 79): pass timing, stretch breaks and the slow-pass cutoff. */
export const VOICE_LIVE_INTERVAL_MS = 1000;
export const VOICE_LIVE_MIN_AUDIO_S = 1;
export const VOICE_LIVE_STRETCH_MAX_S = 15;
export const VOICE_LIVE_STRETCH_MIN_S = 6;
export const VOICE_LIVE_QUIET_TAIL_S = 0.6;
export const VOICE_LIVE_SLOW_MS = 2500;
export const VOICE_LIVE_TICK_MS = 250;

/** Word documents: US Letter in twips, 1-inch margins, Aptos with Calibri fallback. */
export const DOCX_PAGE_WIDTH_TWIPS = 12240;
export const DOCX_PAGE_HEIGHT_TWIPS = 15840;
export const DOCX_PAGE_MARGIN_TWIPS = 1440;
export const DOCX_FONT = "Aptos";
export const DOCX_FONT_FALLBACK = "Calibri";

/** PDF documents: system fonts with CJK fallbacks and the Typst text sizes. */
export const PDF_FONTS = [
  "Helvetica Neue",
  "Apple SD Gothic Neo",
  "PingFang SC",
  "Hiragino Sans",
] as const;
export const PDF_MONO_FONTS = ["Menlo", "Apple SD Gothic Neo"] as const;
export const PDF_FONT_SIZE_PT = 11;
export const PDF_MONO_SIZE_PT = 9.5;

/** Desktop tiles and boxes drop their names below this zoom, so the view stays calm. */
export const ZOOM_LABELS_MIN = 0.35;

/** How long a collapsed folder must be held under a drag before it opens. */
export const DRAG_EXPAND_MS = 600;
/** How long a move/trash undo bar stays up. */
export const UNDO_BAR_MS = 8000;

/** The Trashed items disappear for good after this many days. */
export const TRASH_RETENTION_DAYS = 30;
/** How often the running app cleans the Trash. */
export const TRASH_PURGE_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** The New tab's hanging pixel chain: owner's 15 links; stage 64 retuned the feel. */
export const CHAIN_LINKS = 15;
export const CHAIN_GRAVITY = 1.9;
export const CHAIN_PIXEL_SCALE = 2;
export const CHAIN_SEGMENT_LEN = 6.5;
export const CHAIN_DAMPING = 0.982;
export const CHAIN_ITERATIONS = 12;
export const CHAIN_MIN_FLANK_W = 110;
export const CHAIN_ANCHOR_AT = 0.52;
export const CHAIN_FLICK = 3.2;
export const CHAIN_RELEASE_KEEP = 0.55;
export const CHAIN_EASE_OUT_MS = 220;

/** The startup logo assembly plays 92 frames in this long, once per launch. */
export const STARTUP_ANIM_MS = 2000;
/** No pool intro may play longer than this. */
export const STARTUP_MAX_MS = 3000;
/** Under reduced motion the final frame holds this long. */
export const STARTUP_STILL_MS = 600;
/** The startup art draws at 2x its 136×56 grid. */
export const STARTUP_SCALE = 2;
/** The splash byline turns on once the intro passes this share of its run. */
export const SPLASH_BY_AT = 0.7;
/** Desktop objects draw at 2x (64px), empty states at 2x. */
export const DESKTOP_SPRITE_SCALE = 2;
export const EMPTY_STATE_SCALE = 2;

interface ModelChoice {
  model: ModelRef;
  label: string;
}

/** Direct Claude and DeepSeek choices. Demo mode left the app in stage 38. */
export const MODEL_CHOICES: ModelChoice[] = [
  ...ANTHROPIC_MODELS.map((model) => ({
    model: { provider: "anthropic" as const, id: model.id },
    label: model.label,
  })),
  ...OPENAI_MODELS.map((model) => ({
    model: { provider: "openai" as const, id: model.id },
    label: model.label,
  })),
  ...DEEPSEEK_MODELS.map((model) => ({
    model: { provider: "deepseek" as const, id: model.id },
    label: model.label,
  })),
];

/** The human label for a model, falling back to its id. */
export function modelLabel(model: ModelRef): string {
  if (model.provider === "demo") return "Demo";
  return (
    MODEL_CHOICES.find(
      (choice) => choice.model.provider === model.provider && choice.model.id === model.id,
    )?.label ?? model.id
  );
}
