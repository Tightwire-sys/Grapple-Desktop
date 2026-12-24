import { HELPER_MAX_PER_REPLY, HELPER_MAX_STEPS, MCP_CALL_TIMEOUT_MS, SEARCH_ENGINE_DEFAULT, TOOL_NUDGE_EVERY } from "./config";
import type { SearchChoice, SearchEngine } from "./config";
import { helperCallFromUpdate, prepareHelper } from "./helpers/run-helper";
import type { HelperOutcome, HelperReplyOptions, HelperUpdate } from "./helpers/run-helper";
import { canUseTools } from "./tools/availability";
import { runAnthropic } from "./providers/anthropic-run";
import type { StreamEvent } from "./providers/anthropic-stream";
import { runDeepSeek } from "./providers/deepseek-run";
import { runOpenAI } from "./providers/openai-run";
import { runDemo } from "./providers/demo";
import { runOllama } from "./providers/ollama-run";
import { runOpenRouter } from "./providers/openrouter-run";
import type { SendEvent, SendRequest } from "./providers/send-events";
import { copyHelper } from "./chat-panel";
import { base64ToBytes } from "./images";
import { estimateTokens, foldFact } from "./memory";
import { mergeReceipts, receiptCall } from "./receipt";
import {
  commitPreparedCreateTheme,
  commitPreparedRemember,
  commitPreparedSaveNote,
  commitPreparedSaveSkill,
  commitPreparedWrite,
  deniedResult,
  executeFetchPageTool,
  executeLoadSkillTool,
  executeOwnSearchTool,
  executeReadTool,
  moveFailedResult,
  prepareCreateThemeTool,
  prepareRememberTool,
  prepareSaveNoteTool,
  prepareSaveSkillTool,
  prepareWriteTool,
} from "./tools/execute";
import type { PreparedWrite, ToolHost, ToolResult } from "./tools/execute";
import { stableHash } from "./hash";
import { formatError, parseResult } from "./tools/envelope";
import { cleanedRecord, cleaningQualifies, cleanText } from "./clean";
import { RESEARCH_LIMIT_CALL_MESSAGE } from "./research/texts";
import { resolveToolPath } from "./tools/paths";
import { isMcpInputObject, mcpResultToToolResult } from "./mcp";
import { isLinkedToolPath } from "./links";
import { inputStepFor, upsertStep } from "./trajectory";
import { mergeSources, pageName, webPlan, WEB_SEARCH_STEP_NAME } from "./web-search";
import type {
  CitationMark,
  Conversation,
  Message,
  Receipt,
  ReceiptStep,
  ToolCall,
  ToolCallView,
  ToolRound,
  ToolRoundView,
  WaitOutcome,
  WebFetchInfo,
  WebSearchInfo,
  WebSource,
} from "./types";
import type { WebSourceItem } from "./providers/anthropic-stream";
import { isRecord } from "./is-record";

export interface ReplyDeps {
  now: () => string;
  sleep: (ms: number) => Promise<void>;
  newId: () => string;
  send: (request: SendRequest, onEvent: (event: SendEvent) => void) => Promise<void>;
  /** File tools' bridge to the app, present when a tool-enabled send runs. */
  tools?: ToolHost;
  isCancelled?: () => boolean;
  /** Notified synchronously when the reply is stopped or fails. */
  subscribeCancel?: (listener: () => void) => () => void;
  /** Settings → Helpers and its routing catalog for this reply. */
  helpers?: HelperReplyOptions;
  /** Settings → Web search engine for OpenRouter searches on this reply. */
  searchEngine?: SearchEngine;
  /** Settings → Web search choice, including own-key engines. */
  searchChoice?: SearchChoice;
  /** True when the chosen own-key engine's key is saved in the keychain. */
  ownSearchKey?: boolean;
  /** Asked before each model call after the first; false allows one last call. */
  mayContinue?: () => boolean;
  /** Called after each finished model call in a tool loop, for spending limits. */
  onCallReceipt?: (receipt: Receipt) => void;
  onStep?: (step: ReceiptStep) => void;
}

export type { HelperUpdate } from "./helpers/run-helper";

const MISSING_PAGE_IMAGE_TEXT = "The page image is no longer available.";

function hasStoredToolImages(messages: Message[]): boolean {
  return messages.some((message) =>
    message.rounds?.some((round) =>
      round.calls.some(
        (call) =>
          call.name === "render_page" &&
          (call.images?.length ?? 0) > 0 &&
          (call.result.images?.length ?? 0) === 0,
      ),
    ),
  );
}

async function hydrateToolImages(
  conversation: Conversation,
  host: ToolHost | undefined,
): Promise<Conversation> {
  if (!hasStoredToolImages(conversation.messages)) return conversation;
  const project = host?.project ?? "";
  const messages: Message[] = [];
  for (const message of conversation.messages) {
    if (
      message.rounds === undefined ||
      !message.rounds.some((round) =>
        round.calls.some(
          (call) =>
            call.name === "render_page" &&
            (call.images?.length ?? 0) > 0 &&
            (call.result.images?.length ?? 0) === 0,
        ),
      )
    ) {
      messages.push(message);
      continue;
    }
    const rounds = [];
    for (const round of message.rounds) {
      const calls = [];
      for (const call of round.calls) {
        const needs =
          call.name === "render_page" &&
          (call.images?.length ?? 0) > 0 &&
          (call.result.images?.length ?? 0) === 0;
        if (!needs) {
          calls.push(call);
          continue;
        }
        let rehydrated =
          call.result.content.includes(MISSING_PAGE_IMAGE_TEXT)
            ? call.result
            : {
                ...call.result,
                content: call.result.content.length === 0
                  ? MISSING_PAGE_IMAGE_TEXT
                  : `${call.result.content}\n${MISSING_PAGE_IMAGE_TEXT}`,
              };
        if (host?.renderPage !== undefined) {
          const rawPath = typeof call.input.path === "string" ? call.input.path : null;
          const rawPage = call.input.page;
          const page =
            typeof rawPage === "number" && Number.isInteger(rawPage) && rawPage > 0
              ? rawPage
              : 1;
          if (rawPath !== null) {
            try {
              const resolved = resolveToolPath(project, rawPath);
              const rendered = await host.renderPage(resolved, page);
              rehydrated = {
                ...call.result,
                images: [{ mediaType: rendered.mediaType, base64: rendered.base64 }],
              };
            } catch {
              // The file is gone or the page cannot be rendered; use the text instead.
            }
          }
        }
        calls.push({ ...call, result: rehydrated });
      }
      rounds.push({ ...round, calls });
    }
    messages.push({ ...message, rounds });
  }
  return { ...conversation, messages };
}

function dispatchReply(
  conversation: Conversation,
  deps: ReplyDeps,
): AsyncGenerator<StreamEvent, Receipt, void> {
  const vision = conversation.tools?.vision === true;
  if (conversation.model.provider === "demo") {
    return runDemo({
      conversation,
      ids: { receiptId: deps.newId(), messageId: deps.newId() },
      now: deps.now,
      sleep: deps.sleep,
      ...(deps.onStep === undefined ? {} : { onStep: deps.onStep }),
    });
  }

  const web = conversation.tools?.web === true;

  if (conversation.model.provider === "openrouter") {
    if ((conversation.tools?.files === true && deps.tools !== undefined) || web) {
      return runToolLoop(conversation, deps, "openrouter");
    }
    return runOpenRouter({
      conversation,
      ids: { receiptId: deps.newId(), sendId: deps.newId() },
      now: deps.now,
      send: deps.send,
      vision,
      ...(deps.helpers?.catalog === undefined ? {} : { catalog: deps.helpers.catalog }),
      ...(deps.searchEngine === undefined ? {} : { searchEngine: deps.searchEngine }),
      ...(deps.onStep === undefined ? {} : { onStep: deps.onStep }),
    });
  }

  if (conversation.model.provider === "deepseek") {
    if ((conversation.tools?.files === true && deps.tools !== undefined) || web) {
      return runToolLoop(conversation, deps, "deepseek");
    }
    return runDeepSeek({
      conversation,
      ids: { receiptId: deps.newId(), sendId: deps.newId() },
      now: deps.now,
      send: deps.send,
      vision,
      ...(deps.helpers?.catalog === undefined ? {} : { catalog: deps.helpers.catalog }),
      ...(deps.onStep === undefined ? {} : { onStep: deps.onStep }),
    });
  }

  if (conversation.model.provider === "openai") {
    if ((conversation.tools?.files === true && deps.tools !== undefined) || web) {
      return runToolLoop(conversation, deps, "openai");
    }
    return runOpenAI({
      conversation,
      ids: { receiptId: deps.newId(), sendId: deps.newId() },
      now: deps.now,
      send: deps.send,
      vision,
      ...(deps.helpers?.catalog === undefined ? {} : { catalog: deps.helpers.catalog }),
      ...(deps.onStep === undefined ? {} : { onStep: deps.onStep }),
    });
  }

  if (
    conversation.model.provider === "ollama" ||
    conversation.model.provider === "ollama-cloud"
  ) {
    if ((conversation.tools?.files === true && deps.tools !== undefined) || web) {
      return runToolLoop(conversation, deps, conversation.model.provider);
    }
    return runOllama({
      conversation,
      ids: { receiptId: deps.newId(), sendId: deps.newId() },
      now: deps.now,
      send: deps.send,
      vision,
      ...(deps.helpers?.catalog === undefined ? {} : { catalog: deps.helpers.catalog }),
      ...(deps.onStep === undefined ? {} : { onStep: deps.onStep }),
    });
  }

  if ((conversation.tools?.files === true && deps.tools !== undefined) || web) {
    return runToolLoop(conversation, deps, "anthropic");
  }

  return runAnthropic({
    conversation,
    ids: { receiptId: deps.newId(), sendId: deps.newId() },
    now: deps.now,
    send: deps.send,
    vision,
    ...(deps.helpers?.catalog === undefined ? {} : { catalog: deps.helpers.catalog }),
    ...(deps.onStep === undefined ? {} : { onStep: deps.onStep }),
  });
}

export async function* runReply(
  conversation: Conversation,
  deps: ReplyDeps,
): AsyncGenerator<StreamEvent, Receipt, void> {
  const hydrated = await hydrateToolImages(conversation, deps.tools);
  return yield* dispatchReply(hydrated, deps);
}

/** 32 lowercase hex characters for Rust's undo file name. */
function undoIdFor(raw: string): string {
  if (/^[0-9a-f]{32}$/.test(raw)) return raw;
  return stableHash(raw);
}

function viewRounds(rounds: ToolRound[]): ToolRoundView[] {
  return rounds.map((round) => ({
    text: round.text,
    calls: round.calls.map((call) => {
      const helper = copyHelper(call.helper);
      return {
        ...call,
        result: { ...call.result },
        ...(helper === undefined ? {} : { helper }),
      };
    }),
  }));
}

function cloneViews(rounds: ToolRoundView[]): ToolRoundView[] {
  return rounds.map((round) => ({
    text: round.text,
    calls: round.calls.map((call) => {
      const helper = copyHelper(call.helper);
      return {
        ...call,
        result: { ...call.result },
        ...(helper === undefined ? {} : { helper }),
        ...(call.diff === undefined
          ? {}
          : { diff: { ...call.diff, lines: call.diff.lines.map((line) => ({ ...line })) } }),
      };
    }),
  }));
}

function asInput(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function toolPathFor(name: string, input: Record<string, unknown>): string | undefined {
  if (name === "delegate") {
    const task = typeof input.task === "string" ? input.task : "";
    const first = task.split(/\r?\n/, 1)[0] ?? "";
    return first.length > 0 ? first : undefined;
  }
  if (name === "update_about") return "about.md";
  if (name === "remember") {
    const fact = typeof input.fact === "string" ? foldFact(input.fact) : "";
    return fact.length > 0 ? fact : undefined;
  }
  if (name === "save_note") {
    const title = typeof input.title === "string" ? input.title.trim() : "";
    return title.length > 0 ? title : undefined;
  }
  if (name === "create_theme") {
    const themeName = typeof input.name === "string" ? input.name.trim() : "";
    return themeName.length > 0 ? themeName : undefined;
  }
  if (name === "save_skill") {
    const skillName = typeof input.name === "string" ? input.name.trim() : "";
    return skillName.length > 0 ? skillName : undefined;
  }
  if (name === "load_skill") {
    const skillName = typeof input.name === "string" ? input.name.trim() : "";
    const file = typeof input.file === "string" ? input.file : "";
    return file.length > 0 ? `${skillName}/${file}` : skillName || undefined;
  }
  if (name === "recall") {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    return query.length > 0 ? query : undefined;
  }
  if (name === WEB_SEARCH_STEP_NAME) {
    const query = typeof input.query === "string" ? input.query.trim() : "";
    return query.length > 0 ? query : "the web";
  }
  if (name === "fetch_page") {
    const url = typeof input.url === "string" ? input.url.trim() : "";
    return url.length > 0 ? pageName(url) : undefined;
  }
  const path = input.path;
  return typeof path === "string" && path.length > 0 ? path : undefined;
}

async function* runToolLoop(
  conversation: Conversation,
  deps: ReplyDeps,
  provider: "anthropic" | "openai" | "deepseek" | "openrouter" | "ollama" | "ollama-cloud",
): AsyncGenerator<StreamEvent, Receipt, void> {
  const host = deps.tools;
  const helperMode = conversation.helper === true;
  const filesOn = conversation.tools?.files === true && host !== undefined;
  const skillsOn = conversation.skills !== undefined && !helperMode;
  const webOn = conversation.tools?.web === true;
  if (!filesOn && !webOn) throw new Error("Tools need a host.");
  const searchChoice: SearchChoice =
    deps.searchChoice ?? deps.searchEngine ?? SEARCH_ENGINE_DEFAULT;
  const plan = webPlan(searchChoice, webOn, deps.ownSearchKey === true, provider);
  const ownEngine = plan.own;
  const ownSearchOn = ownEngine !== null;
  const fetchPageOn = plan.fetchPage;
  const providerSearchOn = plan.providerSearch;
  const catalog = deps.helpers?.catalog ?? {};
  const delegateOn =
    !helperMode &&
    filesOn &&
    deps.helpers?.on === true &&
    canUseTools(conversation.model, catalog).canUse;
  const helperModelIds = delegateOn
    ? (deps.helpers?.models ?? [])
        .filter((model) => canUseTools(model, catalog).canUse)
        .map((model) => model.id)
    : [];
  const constVision = conversation.tools?.vision === true;
  const readHost: ToolHost | undefined =
    host === undefined
      ? undefined
      : constVision
        ? host
        : {
            ...host,
            renderPage: undefined,
          };
  const projectNow = (): string => host?.project ?? "";
  const receiptId = deps.newId();
  const callReceipts: Receipt[] = [];
  const rounds: ToolRound[] = [];
  const rawRoundContents: Array<unknown[] | null> = [];
  const replySources: WebSource[] = [];
  let lastCallCitations: CitationMark[] = [];
  let reasoning = "";
  let totalCalls = 0;
  let helpersUsed = 0;
  let limitCallSent = false;
  let roundIndex = 0;
  let replySteps: ReceiptStep[] = [];
  let ollamaId = 0;
  const nextToolId = (): string => `ollama-${++ollamaId}`;
  const recordStep = (step: ReceiptStep): void => {
    replySteps = upsertStep(replySteps, step);
    deps.onStep?.(step);
  };
  const finishLoop = (receipts: Receipt[]): Receipt => ({
    ...mergeReceipts(receipts),
    steps: replySteps.map((step) => ({ ...step })),
    ...(replySources.length === 0
      ? {}
      : { sources: replySources.map((source) => ({ ...source })) }),
    ...(lastCallCitations.length === 0
      ? {}
      : { citations: lastCallCitations.map((mark) => ({ ...mark })) }),
  });
  const recordTool = (
    parsed: { id: string; name: string },
    input: Record<string, unknown>,
    startedAt: string,
    finishedAt: string,
    state: ToolCall["state"],
    result?: ToolResult,
    extra?: { fetch?: WebFetchInfo; webSearch?: WebSearchInfo },
  ): void => {
    const path = toolPathFor(parsed.name, input);
    const parsedResult = result === undefined ? null : parseResult(result.content);
    const reason =
      parsedResult !== null && parsedResult.status === "error"
        ? parsedResult.reason
        : undefined;
    const page =
      typeof input.page === "number" && Number.isInteger(input.page) && input.page > 0
        ? input.page
        : undefined;
    recordStep({
      kind: "tool",
      callId: parsed.id,
      name: parsed.name,
      ...(path === undefined ? {} : { path }),
      ...(parsed.name === "render_page" && page !== undefined ? { page } : {}),
      ...(reason === undefined ? {} : { reason }),
      startedAt,
      finishedAt,
      state,
      ...(extra?.fetch === undefined ? {} : { fetch: extra.fetch }),
      ...(extra?.webSearch === undefined ? {} : { webSearch: extra.webSearch }),
    });
  };

  recordStep(inputStepFor(conversation, deps.now()));
  const usedSearchIds = new Set<string>();

  for (;;) {
    if (deps.isCancelled?.() === true && callReceipts.length > 0) {
      return finishLoop(callReceipts);
    }
    const stepLimit = helperMode && totalCalls >= HELPER_MAX_STEPS && !limitCallSent;
    const budgetLimit =
      roundIndex > 0 &&
      deps.mayContinue !== undefined &&
      deps.mayContinue() === false;
    const finalNoTools = (stepLimit || budgetLimit) && !limitCallSent;
    let limitMessage: Message | null = null;
    if (finalNoTools) {
      limitCallSent = true;
      limitMessage = {
        id: deps.newId(),
        role: "user",
        text: RESEARCH_LIMIT_CALL_MESSAGE,
        createdAt: deps.now(),
      };
    }
    const replayProvider = provider === "anthropic" || provider === "openai";
    const replay =
      replayProvider && rawRoundContents.some((blocks) => blocks !== null)
        ? rounds.map((_, index) => rawRoundContents[index] ?? null)
        : undefined;
    const synthetic: Message | null =
      roundIndex === 0
        ? null
        : {
            id: `pending-${roundIndex}`,
            role: "assistant",
            text: "",
            createdAt: deps.now(),
            ...(reasoning.length === 0 ? {} : { reasoning }),
            ...(replay === undefined
              ? {}
              : provider === "openai"
                ? { openaiReplay: replay }
                : { anthropicReplay: replay }),
            rounds: rounds.map((round) => ({
              text: round.text,
              calls: round.calls.map((call) => ({
                ...call,
                input: { ...call.input },
                result: { ...call.result },
              })),
            })),
          };
    const baseMessages =
      synthetic === null ? conversation.messages : [...conversation.messages, synthetic];
    const callConversation: Conversation = {
      ...conversation,
      tools: { ...(conversation.tools ?? {}), delegate: delegateOn },
      messages: limitMessage === null ? baseMessages : [...baseMessages, limitMessage],
    };
    const sendId = deps.newId();
    const keepToolsAtLimit = finalNoTools && provider === "anthropic";
    const allowTools = !finalNoTools || keepToolsAtLimit;
    const callTools = filesOn && allowTools;
    const callFetch = fetchPageOn && allowTools;
    const callOwn = ownSearchOn && allowTools;
    const callWeb = providerSearchOn && allowTools;
    const openRouterEngine: SearchEngine | undefined =
      deps.searchChoice !== undefined && !deps.searchChoice.startsWith("own:")
        ? (deps.searchChoice as SearchEngine)
        : deps.searchEngine;
    const callOptions = {
      conversation: callConversation,
      ids: { receiptId, sendId },
      now: deps.now,
      send: deps.send,
      initialSteps: [] as ReceiptStep[],
      callIndex: roundIndex,
      onStep: recordStep,
      vision: constVision,
      ...(deps.helpers?.catalog === undefined ? {} : { catalog: deps.helpers.catalog }),
      helper: helperMode,
      delegate: delegateOn && callTools,
      helperModels: helperModelIds,
    };
    const generator =
      provider === "anthropic"
        ? runAnthropic({
            ...callOptions,
            tools: callTools,
            webSearch: callWeb,
            fetchPage: callFetch,
            ownSearch: callOwn,
            ...(keepToolsAtLimit ? { toolChoiceNone: true } : {}),
          })
        : provider === "openai"
          ? runOpenAI({
              ...callOptions,
              tools: callTools,
              webSearch: callWeb,
              fetchPage: callFetch,
              ownSearch: callOwn,
            })
          : provider === "deepseek"
            ? runDeepSeek({
                ...callOptions,
                tools: callTools,
                fetchPage: callFetch,
                ownSearch: callOwn,
              })
            : provider === "openrouter"
              ? runOpenRouter({
                  ...callOptions,
                  tools: callTools,
                  webSearch: callWeb,
                  fetchPage: callFetch,
                  ownSearch: callOwn,
                  ...(openRouterEngine === undefined ? {} : { searchEngine: openRouterEngine }),
                })
              : runOllama({
                  ...callOptions,
                  tools: callTools,
                  fetchPage: callFetch,
                  ownSearch: callOwn,
                  nextToolId,
                });

    let callText = "";
    let callCitations: CitationMark[] = [];
    let callRawContent: unknown[] | null = null;
    const searchCalls = new Map<
      string,
      { call: ToolCall; startedAt: string; finishedAt: string }
    >();
    const searchOrder: string[] = [];
    const searchUnique = new Map<string, string>();
    const uniqueSearchId = (rawId: string): string => {
      const key = rawId.length === 0 ? `web-search-${roundIndex + 1}` : rawId;
      const known = searchUnique.get(key);
      if (known !== undefined) return known;
      let candidate = key;
      let suffix = roundIndex + 2;
      while (usedSearchIds.has(candidate)) {
        candidate = `${key}-${suffix}`;
        suffix += 1;
      }
      usedSearchIds.add(candidate);
      searchUnique.set(key, candidate);
      return candidate;
    };
    const handleSearch = (event: Extract<StreamEvent, { type: "search" }>): void => {
      const id = uniqueSearchId(event.id);
      let entry = searchCalls.get(id);
      const at = deps.now();
      if (!entry) {
        entry = {
          call: {
            id,
            name: WEB_SEARCH_STEP_NAME,
            input: {},
            result: { content: "", isError: false },
            state: "done",
          },
          startedAt: at,
          finishedAt: at,
        };
        searchCalls.set(id, entry);
        searchOrder.push(id);
      }
      const call = entry.call;
      if (typeof event.query === "string" && event.query.length > 0) {
        call.input.query = event.query;
      }
      if (typeof event.results === "number") {
        call.input.results = event.results;
        call.result = {
          content: `${event.results} ${event.results === 1 ? "result" : "results"}`,
          isError: false,
        };
      }
      if (typeof event.searches === "number") call.input.searches = event.searches;
      if (typeof event.errorCode === "string" && event.errorCode.length > 0) {
        call.input.errorCode = event.errorCode;
        call.state = "error";
        call.result = { content: event.errorCode, isError: true };
      }
      if (event.done === true) entry.finishedAt = at;
      const query = typeof call.input.query === "string" ? call.input.query : undefined;
      const reason = typeof call.input.errorCode === "string" ? call.input.errorCode : undefined;
      recordStep({
        kind: "tool",
        callId: call.id,
        name: WEB_SEARCH_STEP_NAME,
        ...(query === undefined ? {} : { path: query }),
        ...(reason === undefined ? {} : { reason }),
        startedAt: entry.startedAt,
        finishedAt: entry.finishedAt,
        state: call.state === "error" ? "error" : "done",
      });
    };
    const handleSources = (items: WebSourceItem[]): void => {
      const merged = mergeSources(
        replySources,
        items.map((item) => ({
          url: item.url,
          ...(item.title === undefined ? {} : { title: item.title }),
          ...(item.citedText === undefined ? {} : { citedText: item.citedText }),
        })),
      );
      replySources.length = 0;
      replySources.push(...merged.sources);
      items.forEach((item, index) => {
        if (typeof item.at === "number") {
          callCitations.push({ at: item.at, source: merged.numbers[index]! });
        }
      });
    };
    const parsedCalls: Array<{
      id: string;
      name: string;
      input: Record<string, unknown>;
      inputIsObject: boolean;
      rawArguments?: string;
    }> = [];
    let callReceipt: Receipt | null = null;
    for (;;) {
      const next = await generator.next();
      if (next.done) {
        callReceipt = next.value;
        break;
      }
      const event = next.value;
      if (event.type === "tool_call") {
        parsedCalls.push({
          id: event.id,
          name: event.name,
          input: asInput(event.input),
          inputIsObject: isMcpInputObject(event.input),
          ...(event.rawArguments === undefined ? {} : { rawArguments: event.rawArguments }),
        });
        continue;
      }
      if (event.type === "search") {
        handleSearch(event);
        continue;
      }
      if (event.type === "web_sources") {
        handleSources(event.items);
        continue;
      }
      if (event.type === "assistant_content") {
        callRawContent = event.blocks;
        continue;
      }
      if (event.type === "text") callText += event.text;
      if (event.type === "reasoning") reasoning += event.text;
      yield event;
    }
    if (
      webOn &&
      callReceipt.usage !== undefined &&
      callReceipt.usage.webSearchRequests === undefined
    ) {
      callReceipt = {
        ...callReceipt,
        usage: { ...callReceipt.usage, webSearchRequests: 0 },
      };
    }
    callReceipts.push(callReceipt);
    deps.onCallReceipt?.(callReceipt);
    yield { type: "call_done", call: receiptCall(callReceipt) };
    lastCallCitations = callCitations;
    const searchList = searchOrder.map((id) => searchCalls.get(id)!.call);
    const cloneSearchCalls = (): ToolCall[] =>
      searchList.map((call) => ({
        ...call,
        input: { ...call.input },
        result: { ...call.result },
      }));
    const finalWithSearches = function* (): Generator<StreamEvent> {
      if (searchList.length > 0) {
        const finalRound: ToolRound = { text: "", calls: cloneSearchCalls() };
        rounds.push(finalRound);
        yield { type: "tool_round", rounds: cloneViews(viewRounds(rounds)), keepText: true };
      }
      return finishLoop(callReceipts);
    };

    if (finalNoTools) {
      return yield* finalWithSearches();
    }
    if (deps.isCancelled?.() === true) {
      return yield* finalWithSearches();
    }
    if (
      callReceipt.response.error !== undefined ||
      callReceipt.response.stopReason === "max_tokens" ||
      callReceipt.response.stopReason === "length" ||
      callReceipt.response.toolCallDropped === true
    ) {
      return yield* finalWithSearches();
    }
    if (callReceipt.response.stopReason === "pause_turn") {
      const pauseRound: ToolRound = { text: callText, calls: cloneSearchCalls() };
      rounds.push(pauseRound);
      rawRoundContents.push(callRawContent);
      yield { type: "tool_round", rounds: cloneViews(viewRounds(rounds)) };
      if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
      roundIndex += 1;
      continue;
    }
    if (parsedCalls.length === 0) {
      return yield* finalWithSearches();
    }

    const round: ToolRound = { text: callText, calls: cloneSearchCalls() };
    rounds.push(round);
    rawRoundContents.push(callRawContent);
    const views = viewRounds(rounds);
    const viewRound = views[rounds.length - 1]!;

    const emitRounds = function* (): Generator<StreamEvent> {
      yield { type: "tool_round", rounds: cloneViews(views) };
    };
    const countCall = function* (): Generator<StreamEvent> {
      totalCalls += 1;
      if (!helperMode && totalCalls % TOOL_NUDGE_EVERY === 0) {
        yield { type: "nudge", count: totalCalls };
      }
    };
    const helperEntries: Array<{
      parsed: { id: string; name: string; input: Record<string, unknown>; rawArguments?: string };
      input: Record<string, unknown>;
      callSlot: number;
      viewSlot: number;
      startedAt: string;
      lastKey: string;
      done: boolean;
      outcome?: HelperOutcome;
    }> = [];
    let helperWake: (() => void) | null = null;
    let pendingHelperUpdates = false;
    const notifyHelperChange = (): void => {
      const wake = helperWake;
      helperWake = null;
      wake?.();
    };

    for (const parsed of parsedCalls) {
      if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
      const inputRecord = asInput(parsed.input);
      const baseCall: Omit<ToolCall, "result" | "state"> = {
        id: parsed.id,
        name: parsed.name,
        input: inputRecord,
        ...(parsed.rawArguments === undefined ? {} : { rawArguments: parsed.rawArguments }),
      };
      if (
        !filesOn &&
        webOn &&
        parsed.name !== "fetch_page" &&
        parsed.name !== "web_search" &&
        parsed.name !== WEB_SEARCH_STEP_NAME
      ) {
        const startedAt = deps.now();
        const unavailable: ToolResult = {
          content: formatError("INTERNAL", "That tool isn't available."),
          isError: true,
        };
        const stored: ToolCall = { ...baseCall, result: unavailable, state: "error" };
        round.calls.push(stored);
        viewRound.calls.push({ ...stored, result: { ...stored.result } });
        recordTool(parsed, inputRecord, startedAt, startedAt, "error", unavailable);
        yield* emitRounds();
        yield* countCall();
        continue;
      }
      if (!host) {
        const startedAt = deps.now();
        const failed: ToolResult = {
          content: formatError("INTERNAL", "That tool isn't available."),
          isError: true,
        };
        const stored: ToolCall = {
          ...baseCall,
          result: failed,
          state: "error",
        };
        round.calls.push(stored);
        viewRound.calls.push({ ...stored, result: { ...stored.result } });
        recordTool(parsed, inputRecord, startedAt, startedAt, "error", failed);
        yield* emitRounds();
        yield* countCall();
        continue;
      }

      if (parsed.name === "fetch_page" && fetchPageOn) {
        const startedAt = deps.now();
        const outcome = await executeFetchPageTool(inputRecord, host);
        const finishedAt = deps.now();
        const { cleaned: fetchCleaned, ...fetchResult } = outcome.result;
        const stored: ToolCall = {
          ...baseCall,
          result: fetchResult,
          state: outcome.state,
          ...(fetchCleaned === undefined ? {} : { cleaned: fetchCleaned }),
          ...(outcome.fetch === undefined ? {} : { fetch: outcome.fetch }),
        };
        round.calls.push(stored);
        viewRound.calls.push({ ...stored, result: { ...stored.result } });
        recordTool(
          parsed,
          inputRecord,
          startedAt,
          finishedAt,
          outcome.state,
          outcome.result,
          outcome.fetch === undefined ? undefined : { fetch: outcome.fetch },
        );
        yield* emitRounds();
        yield* countCall();
        continue;
      }

      if (parsed.name === "web_search" && ownSearchOn && ownEngine !== null) {
        const startedAt = deps.now();
        const outcome = await executeOwnSearchTool(ownEngine, inputRecord, host);
        const finishedAt = deps.now();
        if (outcome.sources !== undefined && outcome.sources.length > 0) {
          const merged = mergeSources(replySources, outcome.sources);
          replySources.length = 0;
          replySources.push(...merged.sources);
        }
        const callInput =
          outcome.webSearch === undefined
            ? inputRecord
            : { ...inputRecord, results: outcome.webSearch.results };
        const callBase = { ...baseCall, input: callInput };
        const stored: ToolCall = {
          ...callBase,
          result: outcome.result,
          state: outcome.state,
          ...(outcome.webSearch === undefined ? {} : { webSearch: outcome.webSearch }),
        };
        round.calls.push(stored);
        viewRound.calls.push({ ...stored, result: { ...stored.result } });
        recordTool(
          parsed,
          callInput,
          startedAt,
          finishedAt,
          outcome.state,
          outcome.result,
          outcome.webSearch === undefined ? undefined : { webSearch: outcome.webSearch },
        );
        yield* emitRounds();
        yield* countCall();
        continue;
      }

      if (parsed.name === "load_skill" && skillsOn) {
        const startedAt = deps.now();
        const outcome = await executeLoadSkillTool(
          inputRecord,
          conversation.skills,
          host,
        );
        const finishedAt = deps.now();
        const stored: ToolCall = {
          ...baseCall,
          result: outcome.result,
          state: outcome.state,
        };
        round.calls.push(stored);
        viewRound.calls.push({ ...stored, result: { ...stored.result } });
        recordTool(parsed, inputRecord, startedAt, finishedAt, outcome.state, outcome.result);
        yield* emitRounds();
        yield* countCall();
        continue;
      }

      const mcpTarget =
        filesOn && !helperMode && conversation.mcp !== undefined
          ? conversation.mcp.sent.find((item) => item.modelName === parsed.name)
          : undefined;
      if (mcpTarget !== undefined) {
        const startedAt = deps.now();
        const mcpMeta = {
          serverId: mcpTarget.serverId,
          server: mcpTarget.serverName,
          tool: mcpTarget.toolName,
          ...(mcpTarget.host === undefined ? {} : { host: mcpTarget.host }),
        };
        if (!parsed.inputIsObject || !isMcpInputObject(inputRecord)) {
          const failed: ToolResult = {
            content: formatError(
              "INTERNAL",
              "The input must be an object.",
              "Call this tool with a JSON object of its fields.",
            ),
            isError: true,
          };
          const stored: ToolCall = { ...baseCall, result: failed, state: "error", mcp: mcpMeta };
          round.calls.push(stored);
          viewRound.calls.push({ ...stored, result: { ...stored.result } });
          recordTool(parsed, inputRecord, startedAt, deps.now(), "error", failed);
          yield* emitRounds();
          yield* countCall();
          continue;
        }
        if (host.mcpReady === undefined || host.mcpCall === undefined) {
          const failed: ToolResult = {
            content: formatError("INTERNAL", "That tool isn't available."),
            isError: true,
          };
          const stored: ToolCall = { ...baseCall, result: failed, state: "error", mcp: mcpMeta };
          round.calls.push(stored);
          viewRound.calls.push({ ...stored, result: { ...stored.result } });
          recordTool(parsed, inputRecord, startedAt, deps.now(), "error", failed);
          yield* emitRounds();
          yield* countCall();
          continue;
        }
        let ready: { ok: true; signature: string } | { ok: false; error: string };
        try {
          ready = await host.mcpReady(mcpTarget.serverId, mcpTarget.toolName);
        } catch {
          ready = { ok: false, error: "That server isn't available." };
        }
        if (!ready.ok) {
          const failed: ToolResult = { content: formatError("INTERNAL", ready.error), isError: true };
          const stored: ToolCall = { ...baseCall, result: failed, state: "error", mcp: mcpMeta };
          round.calls.push(stored);
          viewRound.calls.push({ ...stored, result: { ...stored.result } });
          recordTool(parsed, inputRecord, startedAt, deps.now(), "error", failed);
          yield* emitRounds();
          yield* countCall();
          continue;
        }
        const mcpMetaWithSignature = { ...mcpMeta, signature: ready.signature };
        const pendingView: ToolCallView = {
          ...baseCall,
          mcp: mcpMetaWithSignature,
          result: { content: "", isError: false },
          state: "pending",
        };
        const waitStart = deps.now();
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitStart,
          outcome: "stopped",
        });
        recordTool(parsed, inputRecord, waitStart, waitStart, "denied");
        viewRound.calls.push(pendingView);
        yield* emitRounds();
        const decision = await host.permission({
          callId: parsed.id,
          name: parsed.name,
          input: inputRecord,
          path: "",
          diff: { lines: [], additions: 0, deletions: 0 },
          mcp: mcpMetaWithSignature,
        });
        const waitEnd = deps.now();
        const stoppedWaiting = deps.isCancelled?.() === true;
        const outcome: WaitOutcome =
          decision === "deny"
            ? stoppedWaiting
              ? "stopped"
              : "denied"
            : decision === "allow-chat"
              ? "allowed-for-chat"
              : "allowed";
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitEnd,
          outcome,
        });
        if (decision === "deny") {
          const denied = deniedResult();
          const stored: ToolCall = {
            ...baseCall,
            mcp: mcpMetaWithSignature,
            result: denied,
            state: "denied",
          };
          round.calls.push(stored);
          viewRound.calls[viewRound.calls.length - 1] = { ...stored, result: { ...stored.result } };
          recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied", denied);
          yield* emitRounds();
          yield* countCall();
          if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
          continue;
        }
        recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied");
        const callStart = deps.now();
        let unsubCancel: (() => void) | undefined;
        let resolveCancel: (() => void) | undefined;
        const cancelPromise = new Promise<"cancelled">((resolve) => {
          resolveCancel = () => resolve("cancelled");
          if (deps.isCancelled?.() === true) {
            resolve("cancelled");
            return;
          }
          unsubCancel = deps.subscribeCancel?.(() => resolve("cancelled"));
        });
        const callPromise = host.mcpCall({
          callId: parsed.id,
          serverId: mcpTarget.serverId,
          serverName: mcpTarget.serverName,
          toolName: mcpTarget.toolName,
          input: inputRecord,
          timeoutMs: MCP_CALL_TIMEOUT_MS,
        });
        const raced = await Promise.race([
          callPromise.then((value) => ({ kind: "reply" as const, value })),
          cancelPromise.then(() => ({ kind: "cancelled" as const })),
        ]);
        unsubCancel?.();
        if (raced.kind === "cancelled") {
          host.mcpCancel?.(parsed.id);
          void callPromise.catch(() => {});
          void resolveCancel;
          const stoppedResult: ToolResult = {
            content: formatError("DENIED", "Stopped.", "The person stopped this reply."),
            isError: true,
          };
          const stored: ToolCall = {
            ...baseCall,
            mcp: mcpMetaWithSignature,
            result: stoppedResult,
            state: "denied",
          };
          round.calls.push(stored);
          viewRound.calls[viewRound.calls.length - 1] = {
            ...stored,
            result: { ...stored.result },
          };
          recordTool(parsed, inputRecord, callStart, deps.now(), "denied", stoppedResult);
          yield* emitRounds();
          yield* countCall();
          return finishLoop(callReceipts);
        }
        const outcomeCall = raced.value;
        const finishedAt = deps.now();
        let result: ToolResult;
        if (outcomeCall.ok) {
          result = mcpResultToToolResult(outcomeCall.reply, constVision);
        } else {
          const originalContent = formatError("MCP_ERROR", outcomeCall.error);
          const cleanedMessage = cleanText(outcomeCall.error);
          const cleanedContent = formatError("MCP_ERROR", cleanedMessage);
          result = cleaningQualifies(originalContent, cleanedContent)
            ? {
                content: cleanedContent,
                isError: true,
                cleaned: cleanedRecord(
                  originalContent,
                  cleanedContent,
                  estimateTokens(originalContent),
                ),
              }
            : { content: originalContent, isError: true };
        }
        const state = result.isError ? "error" : "done";
        const { cleaned: mcpCleaned, ...mcpResult } = result;
        const stored: ToolCall = {
          ...baseCall,
          mcp: mcpMetaWithSignature,
          result: mcpResult,
          state,
          ...(mcpCleaned === undefined ? {} : { cleaned: mcpCleaned }),
          ...(result.images === undefined || result.images.length === 0
            ? {}
            : {
                images: result.images.map((image) => ({
                  mediaType: image.mediaType,
                  bytes: base64ToBytes(image.base64).length,
                })),
              }),
        };
        round.calls.push(stored);
        viewRound.calls[viewRound.calls.length - 1] = {
          ...stored,
          result: { ...stored.result },
        };
        recordTool(parsed, inputRecord, callStart, finishedAt, state, result);
        yield* emitRounds();
        yield* countCall();
        if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
        continue;
      }

      if (
        parsed.name === "list_files" ||
        parsed.name === "read_file" ||
        parsed.name === "search_files" ||
        parsed.name === "recall" ||
        (parsed.name === "render_page" && constVision)
      ) {
        const startedAt = deps.now();
        const outcome = await executeReadTool(
          parsed.name,
          inputRecord,
          projectNow(),
          readHost ?? host,
          conversation.memoryOff === true,
        );
        const finishedAt = deps.now();
        const stored: ToolCall = {
          ...baseCall,
          result: outcome.result,
          state: outcome.state,
          ...(outcome.result.images === undefined || outcome.result.images.length === 0
            ? {}
            : {
                images: outcome.result.images.map((image) => ({
                  mediaType: image.mediaType,
                  bytes: base64ToBytes(image.base64).length,
                })),
              }),
        };
        round.calls.push(stored);
        viewRound.calls.push({ ...stored, result: { ...stored.result } });
        recordTool(parsed, inputRecord, startedAt, finishedAt, outcome.state, outcome.result);
        yield* emitRounds();
        yield* countCall();
        continue;
      }

      if (parsed.name === "delegate" && delegateOn) {
        const startedAt = deps.now();
        const task = typeof inputRecord.task === "string" ? inputRecord.task : "";
        const asked =
          typeof inputRecord.model === "string" && inputRecord.model.length > 0
            ? inputRecord.model
            : undefined;
        if (helpersUsed >= HELPER_MAX_PER_REPLY) {
          const failed: ToolResult = {
            content: formatError(
              "HELPER_LIMIT",
              "This reply already used 4 helpers. Do the rest yourself.",
            ),
            isError: true,
          };
          const stored: ToolCall = { ...baseCall, result: failed, state: "error" };
          round.calls.push(stored);
          viewRound.calls.push({ ...stored, result: { ...stored.result } });
          recordTool(parsed, inputRecord, startedAt, startedAt, "error", failed);
          yield* emitRounds();
          yield* countCall();
          continue;
        }
        helpersUsed += 1;
        const prepared = prepareHelper({
          callId: parsed.id,
          task,
          ...(asked === undefined ? {} : { asked }),
          parent: conversation,
          deps,
          web: webOn && inputRecord.web === true,
        });
        const initialCall: ToolCall = {
          ...baseCall,
          result: { content: "", isError: false },
          state: "done",
          helper: prepared.call,
        };
        const callSlot = round.calls.length;
        const viewSlot = viewRound.calls.length;
        round.calls.push(initialCall);
        viewRound.calls.push({
          ...initialCall,
          result: { ...initialCall.result },
          helper: {
            ...prepared.call,
            model: { ...prepared.call.model },
            route: { ...prepared.call.route },
          },
        });
        const entry = {
          parsed,
          input: inputRecord,
          callSlot,
          viewSlot,
          startedAt,
          lastKey: `${prepared.call.state}:${prepared.call.steps}:${prepared.call.lastVerb ?? ""}`,
          done: false,
        } as (typeof helperEntries)[number];
        const onHelperUpdate = (update: HelperUpdate): void => {
          const helper = helperCallFromUpdate(update);
          const stored = round.calls[callSlot];
          if (stored !== undefined) {
            round.calls[callSlot] = { ...stored, helper };
          }
          const view = viewRound.calls[viewSlot];
          if (view !== undefined) {
            viewRound.calls[viewSlot] = {
              ...view,
              helper: {
                ...helper,
                model: { ...helper.model },
                route: { ...helper.route },
              },
            };
          }
          deps.helpers?.onUpdate?.(update);
          const key = `${helper.state}:${helper.steps}:${helper.lastVerb ?? ""}`;
          if (key !== entry.lastKey) {
            entry.lastKey = key;
            pendingHelperUpdates = true;
            notifyHelperChange();
          }
        };
        void prepared.run(onHelperUpdate).then((outcome) => {
          const stored = round.calls[callSlot];
          if (stored !== undefined) {
            round.calls[callSlot] = {
              ...stored,
              result: { ...outcome.result },
              state: outcome.result.isError ? "error" : "done",
              helper: helperCallFromUpdate(outcome.update),
            };
          }
          const view = viewRound.calls[viewSlot];
          if (view !== undefined) {
            const helper = helperCallFromUpdate(outcome.update);
            viewRound.calls[viewSlot] = {
              ...view,
              result: { ...outcome.result },
              state: outcome.result.isError ? "error" : "done",
              helper: { ...helper, model: { ...helper.model }, route: { ...helper.route } },
            };
          }
          recordTool(
            parsed,
            inputRecord,
            startedAt,
            deps.now(),
            outcome.result.isError ? "error" : "done",
            outcome.result,
          );
          entry.outcome = outcome;
          entry.done = true;
          pendingHelperUpdates = true;
          notifyHelperChange();
          return outcome;
        });
        helperEntries.push(entry);
        yield* countCall();
        continue;
      }

      if (parsed.name === "remember") {
        const prepareStart = deps.now();
        const prepared = await prepareRememberTool(
          inputRecord,
          host,
          conversation.memoryOff === true,
        );
        const prepareEnd = deps.now();
        if (!prepared.ok) {
          const stored: ToolCall = { ...baseCall, result: prepared.result, state: "error" };
          round.calls.push(stored);
          viewRound.calls.push({ ...stored, result: { ...stored.result } });
          recordTool(parsed, inputRecord, prepareStart, prepareEnd, "error", prepared.result);
          yield* emitRounds();
          yield* countCall();
          continue;
        }

        const pendingView: ToolCallView = {
          ...baseCall,
          result: { content: "", isError: false },
          state: "pending",
        };
        const auto = host.autoAllowsWrites?.() === true;
        let decision: "allow" | "deny" | "allow-chat" = auto ? "allow-chat" : "allow";
        let waitEnd = prepareEnd;
        if (!auto) {
          const waitStart = deps.now();
          recordStep({
            kind: "wait",
            callId: parsed.id,
            startedAt: waitStart,
            finishedAt: waitStart,
            outcome: "stopped",
          });
          recordTool(parsed, inputRecord, waitStart, waitStart, "denied");
          viewRound.calls.push(pendingView);
          yield* emitRounds();
          decision = await host.permission({
            callId: parsed.id,
            name: parsed.name,
            input: inputRecord,
            path: prepared.modelPath,
            diff: { lines: [], additions: 0, deletions: 0 },
          });
          waitEnd = deps.now();
          const stopped = deps.isCancelled?.() === true;
          const outcome: WaitOutcome =
            decision === "deny"
              ? stopped
                ? "stopped"
                : "denied"
              : decision === "allow-chat"
                ? "allowed-for-chat"
                : "allowed";
          recordStep({
            kind: "wait",
            callId: parsed.id,
            startedAt: waitStart,
            finishedAt: waitEnd,
            outcome,
          });
          if (decision !== "deny") recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied");
        }

        if (decision === "deny") {
          const denied = deniedResult();
          const stored: ToolCall = {
            ...baseCall,
            result: denied,
            state: "denied",
          };
          round.calls.push(stored);
          if (auto) viewRound.calls.push({ ...stored, result: { ...stored.result } });
          else viewRound.calls[viewRound.calls.length - 1] = { ...stored, result: { ...stored.result } };
          recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied", denied);
          yield* emitRounds();
          yield* countCall();
          if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
          continue;
        }

        const commitStart = deps.now();
        const committed = await commitPreparedRemember(prepared, host);
        const commitEnd = deps.now();
        const stored: ToolCall = {
          ...baseCall,
          result: committed.result,
          state: committed.state,
        };
        round.calls.push(stored);
        const finalView: ToolCallView = { ...stored, result: { ...stored.result } };
        if (auto) viewRound.calls.push(finalView);
        else viewRound.calls[viewRound.calls.length - 1] = finalView;
        recordTool(parsed, inputRecord, commitStart, commitEnd, committed.state, committed.result);
        yield* emitRounds();
        yield* countCall();
        if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
        continue;
      }

      if (parsed.name === "save_note") {
        const prepareStart = deps.now();
        const prepared = await prepareSaveNoteTool(
          inputRecord,
          host,
          conversation.memoryOff === true,
        );
        const prepareEnd = deps.now();
        if (!prepared.ok) {
          const stored: ToolCall = { ...baseCall, result: prepared.result, state: "error" };
          round.calls.push(stored);
          viewRound.calls.push({ ...stored, result: { ...stored.result } });
          recordTool(parsed, inputRecord, prepareStart, prepareEnd, "error", prepared.result);
          yield* emitRounds();
          yield* countCall();
          continue;
        }
        const pendingView: ToolCallView = {
          ...baseCall,
          result: { content: "", isError: false },
          state: "pending",
          diff: prepared.diff,
        };
        const waitStart = deps.now();
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitStart,
          outcome: "stopped",
        });
        recordTool(parsed, inputRecord, waitStart, waitStart, "denied");
        viewRound.calls.push(pendingView);
        yield* emitRounds();
        // "Allow writes in this chat" never covers save_note; it always asks.
        const decision = await host.permission({
          callId: parsed.id,
          name: parsed.name,
          input: inputRecord,
          path: prepared.modelPath,
          diff: prepared.diff,
        });
        const waitEnd = deps.now();
        const stopped = deps.isCancelled?.() === true;
        const outcome: WaitOutcome =
          decision === "deny"
            ? stopped
              ? "stopped"
              : "denied"
            : decision === "allow-chat"
              ? "allowed-for-chat"
              : "allowed";
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitEnd,
          outcome,
        });
        if (decision === "deny") {
          const denied = deniedResult();
          const stored: ToolCall = { ...baseCall, result: denied, state: "denied" };
          round.calls.push(stored);
          viewRound.calls[viewRound.calls.length - 1] = { ...stored, result: { ...stored.result } };
          recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied", denied);
          yield* emitRounds();
          yield* countCall();
          if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
          continue;
        }
        recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied");
        const commitStart = deps.now();
        const undoId = undoIdFor(deps.newId());
        const committed = await commitPreparedSaveNote(prepared, host, undoId);
        const commitEnd = deps.now();
        const stored: ToolCall = {
          ...baseCall,
          result: committed.result,
          state: committed.state,
          ...(committed.undoId === undefined ? {} : { undoId: committed.undoId }),
        };
        round.calls.push(stored);
        const finalView: ToolCallView = { ...stored, result: { ...stored.result } };
        viewRound.calls[viewRound.calls.length - 1] = finalView;
        recordTool(parsed, inputRecord, commitStart, commitEnd, committed.state, committed.result);
        yield* emitRounds();
        yield* countCall();
        if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
        continue;
      }

      if (parsed.name === "create_theme") {
        const prepareStart = deps.now();
        const prepared = await prepareCreateThemeTool(inputRecord, host);
        const prepareEnd = deps.now();
        if (!prepared.ok) {
          const stored: ToolCall = { ...baseCall, result: prepared.result, state: "error" };
          round.calls.push(stored);
          viewRound.calls.push({ ...stored, result: { ...stored.result } });
          recordTool(parsed, inputRecord, prepareStart, prepareEnd, "error", prepared.result);
          yield* emitRounds();
          yield* countCall();
          continue;
        }
        const pendingView: ToolCallView = {
          ...baseCall,
          result: { content: "", isError: false },
          state: "pending",
          theme: prepared.theme,
          themeReplace: prepared.replacing,
        };
        const waitStart = deps.now();
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitStart,
          outcome: "stopped",
        });
        recordTool(parsed, inputRecord, waitStart, waitStart, "denied");
        viewRound.calls.push(pendingView);
        yield* emitRounds();
        // "Allow writes in this chat" never covers create_theme; it always asks.
        const decision = await host.permission({
          callId: parsed.id,
          name: parsed.name,
          input: inputRecord,
          path: prepared.modelPath,
          diff: { lines: [], additions: 0, deletions: 0 },
        });
        const waitEnd = deps.now();
        const stopped = deps.isCancelled?.() === true;
        const outcome: WaitOutcome =
          decision === "deny"
            ? stopped
              ? "stopped"
              : "denied"
            : decision === "allow-chat"
              ? "allowed-for-chat"
              : "allowed";
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitEnd,
          outcome,
        });
        if (decision === "deny") {
          const denied = deniedResult();
          const stored: ToolCall = { ...baseCall, result: denied, state: "denied" };
          round.calls.push(stored);
          viewRound.calls[viewRound.calls.length - 1] = { ...stored, result: { ...stored.result } };
          recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied", denied);
          yield* emitRounds();
          yield* countCall();
          if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
          continue;
        }
        recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied");
        const commitStart = deps.now();
        const undoId = undoIdFor(deps.newId());
        const committed = await commitPreparedCreateTheme(prepared, host, undoId);
        const commitEnd = deps.now();
        const stored: ToolCall = {
          ...baseCall,
          result: committed.result,
          state: committed.state,
          ...(committed.undoId === undefined ? {} : { undoId: committed.undoId }),
        };
        round.calls.push(stored);
        const finalView: ToolCallView = { ...stored, result: { ...stored.result } };
        viewRound.calls[viewRound.calls.length - 1] = finalView;
        recordTool(parsed, inputRecord, commitStart, commitEnd, committed.state, committed.result);
        yield* emitRounds();
        yield* countCall();
        if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
        continue;
      }

      if (parsed.name === "save_skill") {
        const prepareStart = deps.now();
        const prepared = await prepareSaveSkillTool(inputRecord, host);
        const prepareEnd = deps.now();
        if (!prepared.ok) {
          const stored: ToolCall = { ...baseCall, result: prepared.result, state: "error" };
          round.calls.push(stored);
          viewRound.calls.push({ ...stored, result: { ...stored.result } });
          recordTool(parsed, inputRecord, prepareStart, prepareEnd, "error", prepared.result);
          yield* emitRounds();
          yield* countCall();
          continue;
        }
        const pendingView: ToolCallView = {
          ...baseCall,
          result: { content: "", isError: false },
          state: "pending",
          diff: prepared.diff,
          skill: {
            name: prepared.skillName,
            description: prepared.description,
            fullText: prepared.content,
            replacing: prepared.replacing,
          },
        };
        const waitStart = deps.now();
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitStart,
          outcome: "stopped",
        });
        recordTool(parsed, inputRecord, waitStart, waitStart, "denied");
        viewRound.calls.push(pendingView);
        yield* emitRounds();
        // save_skill always asks; "Allow writes in this chat" never covers it.
        const decision = await host.permission({
          callId: parsed.id,
          name: parsed.name,
          input: inputRecord,
          path: prepared.modelPath,
          diff: prepared.diff,
        });
        const waitEnd = deps.now();
        const stopped = deps.isCancelled?.() === true;
        const outcome: WaitOutcome =
          decision === "deny"
            ? stopped
              ? "stopped"
              : "denied"
            : decision === "allow-chat"
              ? "allowed-for-chat"
              : "allowed";
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitEnd,
          outcome,
        });
        if (decision === "deny") {
          const denied = deniedResult();
          const stored: ToolCall = { ...baseCall, result: denied, state: "denied" };
          round.calls.push(stored);
          viewRound.calls[viewRound.calls.length - 1] = { ...stored, result: { ...stored.result } };
          recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied", denied);
          yield* emitRounds();
          yield* countCall();
          if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
          continue;
        }
        recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied");
        const commitStart = deps.now();
        const undoId = undoIdFor(deps.newId());
        const committed = await commitPreparedSaveSkill(prepared, host, undoId);
        const commitEnd = deps.now();
        const stored: ToolCall = {
          ...baseCall,
          result: committed.result,
          state: committed.state,
          ...(committed.undoId === undefined ? {} : { undoId: committed.undoId }),
        };
        round.calls.push(stored);
        const finalView: ToolCallView = { ...stored, result: { ...stored.result } };
        viewRound.calls[viewRound.calls.length - 1] = finalView;
        recordTool(parsed, inputRecord, commitStart, commitEnd, committed.state, committed.result);
        yield* emitRounds();
        yield* countCall();
        if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
        continue;
      }

      if (
        parsed.name !== "create_file" &&
        parsed.name !== "create_document" &&
        parsed.name !== "edit_file" &&
        parsed.name !== "update_about" &&
        parsed.name !== "replace_file"
      ) {
        const startedAt = deps.now();
        const finishedAt = deps.now();
        const stored: ToolCall = {
          ...baseCall,
          result: { content: formatError("INTERNAL", "That tool isn't available."), isError: true },
          state: "error",
        };
        round.calls.push(stored);
        viewRound.calls.push({ ...stored, result: { ...stored.result } });
        recordTool(parsed, inputRecord, startedAt, finishedAt, "error", stored.result);
        yield* emitRounds();
        yield* countCall();
        continue;
      }

      const prepareStart = deps.now();
      const prepared = await prepareWriteTool(parsed.name, inputRecord, projectNow(), host);
      const prepareEnd = deps.now();
      if (!prepared.ok) {
        const stored: ToolCall = { ...baseCall, result: prepared.result, state: "error" };
        round.calls.push(stored);
        viewRound.calls.push({ ...stored, result: { ...stored.result } });
        recordTool(parsed, inputRecord, prepareStart, prepareEnd, "error", prepared.result);
        yield* emitRounds();
        yield* countCall();
        continue;
      }

      const pendingView: ToolCallView = {
        ...baseCall,
        result: { content: "", isError: false },
        state: "pending",
        diff: prepared.diff,
        ...(prepared.build === undefined ? {} : { build: prepared.build }),
        ...(prepared.replaceWarning === true ? { replaceWarning: true } : {}),
        ...(prepared.adoptSidecar === undefined
          ? {}
          : { movesToTrash: prepared.adoptSidecar.path }),
      };

      const auto =
        host.autoAllowsWrites?.() === true &&
        host.movePending?.() !== true &&
        !isLinkedToolPath(prepared.resolvedPath);
      let decision: "allow" | "deny" | "allow-chat" = auto ? "allow-chat" : "allow";
      let waitEnd = prepareEnd;
      if (!auto) {
        const waitStart = deps.now();
        // A stop settles the receipt before the permission promise resumes: record
        // where the wait and denied call stand so the stopped receipt's timeline is whole.
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitStart,
          outcome: "stopped",
        });
        recordTool(parsed, inputRecord, waitStart, waitStart, "denied");
        viewRound.calls.push(pendingView);
        yield* emitRounds();
        decision = await host.permission({
          callId: parsed.id,
          name: parsed.name,
          input: inputRecord,
          path: prepared.modelPath,
          diff: prepared.diff,
        });
        waitEnd = deps.now();
        const stopped = deps.isCancelled?.() === true;
        const outcome: WaitOutcome =
          decision === "deny"
            ? stopped
              ? "stopped"
              : "denied"
            : decision === "allow-chat"
              ? "allowed-for-chat"
              : "allowed";
        recordStep({
          kind: "wait",
          callId: parsed.id,
          startedAt: waitStart,
          finishedAt: waitEnd,
          outcome,
        });
        if (decision !== "deny") recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied");
      }

      if (decision === "deny") {
        const denied = deniedResult();
        const stored: ToolCall = {
          ...baseCall,
          result: denied,
          state: "denied",
        };
        round.calls.push(stored);
        if (auto) viewRound.calls.push({ ...stored, result: { ...stored.result } });
        else viewRound.calls[viewRound.calls.length - 1] = { ...stored, result: { ...stored.result } };
        recordTool(parsed, inputRecord, waitEnd, waitEnd, "denied", denied);
        yield* emitRounds();
        yield* countCall();
        if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
        continue;
      }

      let moved = false;
      let movedFolder: string | undefined;
      let movedNoteFolder: string | undefined;
      if (host.beforeCommitWrite !== undefined) {
        const move = await host.beforeCommitWrite(prepared as PreparedWrite);
        if (!move.ok) {
          const failed = moveFailedResult(move.reason);
          const stored: ToolCall = {
            ...baseCall,
            result: failed,
            state: "error",
          };
          round.calls.push(stored);
          const failedView: ToolCallView = { ...stored, result: { ...stored.result } };
          if (auto) viewRound.calls.push(failedView);
          else viewRound.calls[viewRound.calls.length - 1] = failedView;
          recordTool(parsed, inputRecord, deps.now(), deps.now(), "error", failed);
          yield* emitRounds();
          yield* countCall();
          if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
          continue;
        }
        moved = move.moved === true;
        movedFolder = move.folder;
        movedNoteFolder = move.noteFolder ?? move.folder;
      }
      const commitStart = deps.now();
      const undoId = prepared.storeUndo ? undoIdFor(deps.newId()) : null;
      const movedNote =
        moved && movedNoteFolder !== undefined
          ? `This chat now has its own folder, "${movedNoteFolder}". Paths start inside it.`
          : undefined;
      const committed = await commitPreparedWrite(
        prepared,
        host,
        undoId,
        "INTERNAL",
        movedNote,
        moved ? "The chat moved into its new folder, but the file wasn't saved." : undefined,
      );
      const commitEnd = deps.now();
      const stored: ToolCall = {
        ...baseCall,
        result: committed.result,
        state: committed.state,
        ...(committed.undoId === undefined ? {} : { undoId: committed.undoId }),
        ...(moved && movedFolder !== undefined ? { movedTo: movedFolder } : {}),
      };
      round.calls.push(stored);
      const finalView: ToolCallView = { ...stored, result: { ...stored.result } };
      if (auto) viewRound.calls.push(finalView);
      else viewRound.calls[viewRound.calls.length - 1] = finalView;
      recordTool(parsed, inputRecord, commitStart, commitEnd, committed.state, committed.result);
      yield* emitRounds();
      yield* countCall();
      if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
    }

    if (helperEntries.length > 0) {
      yield* emitRounds();
      for (;;) {
        if (pendingHelperUpdates) {
          pendingHelperUpdates = false;
          yield* emitRounds();
        }
        if (helperEntries.every((entry) => entry.done)) break;
        await new Promise<void>((resolve) => {
          helperWake = resolve;
        });
      }
      if (pendingHelperUpdates) {
        pendingHelperUpdates = false;
        yield* emitRounds();
      }
      if (deps.isCancelled?.() === true) return finishLoop(callReceipts);
    }

    roundIndex += 1;
  }
}
