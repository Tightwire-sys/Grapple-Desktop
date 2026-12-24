import { threadName } from "../chat-file";
import { cacheSessionFor } from "../cache";
import { HELPER_RESULT_MAX_CHARS, SEARCH_ENGINE_DEFAULT } from "../config";
import { describeErrorFor } from "../errors";
import { maxOutputTokensFor } from "../model-limits";
import { createReplySession } from "../reply-session";
import { RESEARCH_HELPER_SYSTEM_TEXT } from "../research/texts";
import type { ReplyDeps } from "../run-reply";
import { canUseTools, canUseWebSearch } from "../tools/availability";
import type { ToolCatalog } from "../tools/availability";
import { formatError } from "../tools/envelope";
import { stepVerb } from "../tools/steps";
import { canSeeImages } from "../vision";
import { webPlan } from "../web-search";
import type { VisionCatalog } from "../vision";
import type {
  Conversation,
  HelperCallInfo,
  HelperRowState,
  Message,
  ModelRef,
  Receipt,
  ToolRound,
  ToolRoundView,
  ToolResult,
} from "../types";
import { chooseHelperModel } from "./route";
import type { HelperRoute } from "./route";

interface HelperCatalog extends ToolCatalog, VisionCatalog {
  openRouterModels?: ReadonlyArray<{
    id: string;
    supportedParameters?: readonly string[] | null;
    inputModalities?: readonly string[] | null;
    maxCompletionTokens?: number | null;
    contextLength?: number | null;
  }>;
}

export interface HelperReplyOptions {
  on: boolean;
  models: readonly ModelRef[];
  catalog?: HelperCatalog;
  onUpdate?: (update: HelperUpdate) => void;
}

export interface HelperUpdate {
  callId: string;
  threadId: string;
  name: string;
  task: string;
  taskMessageId: string;
  replyMessageId: string;
  model: ModelRef;
  route: HelperRoute;
  state: HelperRowState;
  steps: number;
  lastVerb?: string;
  text: string;
  rounds: ToolRound[];
  startedAt: string;
  updatedAt: string;
  receipt?: Receipt;
  error?: { kind: string; message: string };
}

export interface HelperOutcome {
  state: HelperRowState;
  result: ToolResult;
  update: HelperUpdate;
  /** The helper took its last call because mayContinue said no. */
  limitStopped?: true;
}

export interface ResearchHelperOptions {
  question: string;
  partQuestion: string;
  date: string;
}

interface HelperInput {
  callId: string;
  task: string;
  asked?: string;
  parent: Conversation;
  deps: ReplyDeps;
  web: boolean;
  /** Deep research's web-only helper: fixed system text and one research user message. */
  research?: ResearchHelperOptions;
}

interface PreparedHelper {
  initial: HelperUpdate;
  call: HelperCallInfo;
  run(onUpdate?: (update: HelperUpdate) => void): Promise<HelperOutcome>;
}

function routeInfo(route: HelperRoute): HelperCallInfo["route"] {
  return {
    reason: route.reason,
    ...(route.asked === undefined ? {} : { asked: route.asked }),
  };
}

function withRoute(receipt: Receipt, route: HelperRoute): Receipt {
  if (receipt.route !== undefined) return receipt;
  return { ...receipt, route: routeInfo(route) };
}

function helperCallInfo(update: HelperUpdate): HelperCallInfo {
  return {
    threadId: update.threadId,
    model: { ...update.model },
    route: routeInfo(update.route),
    state: update.state,
    steps: update.steps,
    ...(update.state === "running" && update.lastVerb !== undefined
      ? { lastVerb: update.lastVerb }
      : {}),
  };
}

function storedRounds(rounds: readonly ToolRoundView[]): ToolRound[] {
  return rounds.map((round) => ({
    text: round.text,
    calls: round.calls.map((call) => ({
      id: call.id,
      name: call.name,
      input: { ...call.input },
      ...(call.rawArguments === undefined ? {} : { rawArguments: call.rawArguments }),
      result: {
        content: call.result.content,
        isError: call.result.isError,
        ...(call.result.images === undefined || call.result.images.length === 0
          ? {}
          : { images: call.result.images.map((image) => ({ ...image })) }),
      },
      state: call.state === "pending" ? "denied" : call.state,
      ...(call.undoId === undefined ? {} : { undoId: call.undoId }),
      ...(call.images === undefined || call.images.length === 0
        ? {}
        : { images: call.images.map((image) => ({ ...image })) }),
      ...(call.cleaned === undefined
        ? {}
        : {
            cleaned: {
              original: call.cleaned.original,
              originalTokens: call.cleaned.originalTokens,
              ...(call.cleaned.uncleanedTokens === undefined
                ? {}
                : { uncleanedTokens: call.cleaned.uncleanedTokens }),
              sentTokens: call.cleaned.sentTokens,
              ...(call.cleaned.cut === true ? { cut: true as const } : {}),
            },
          }),
    })),
  }));
}

export function researchCanSearch(
  model: ModelRef,
  catalog: HelperCatalog,
  choice: ReplyDeps["searchChoice"] | ReplyDeps["searchEngine"],
  ownSearchKey: boolean,
): boolean {
  if (!canUseTools(model, catalog).canUse) return false;
  const plan = webPlan(
    choice ?? SEARCH_ENGINE_DEFAULT,
    true,
    ownSearchKey,
    model.provider,
  );
  return plan.providerSearch || plan.own !== null;
}

export function prepareHelper(input: HelperInput): PreparedHelper {
  const options = input.deps.helpers;
  const catalog = options?.catalog ?? {};
  const route = chooseHelperModel({
    ...(input.asked === undefined ? {} : { asked: input.asked }),
    list: options?.models ?? [],
    chatModel: input.parent.model,
    usable: (model) =>
      input.research === undefined
        ? canUseTools(model, catalog).canUse
        : researchCanSearch(
            model,
            catalog,
            input.deps.searchChoice ?? input.deps.searchEngine,
            input.deps.ownSearchKey === true,
          ),
  });
  const helperModel = route.model;
  const model: ModelRef = { provider: helperModel.provider, id: helperModel.id };
  const threadId = `helper-${input.deps.newId()}`;
  const taskMessageId = input.deps.newId();
  const replyMessageId = input.deps.newId();
  const startedAt = input.deps.now();
  const firstLine = input.task.split(/\r?\n/, 1)[0] ?? input.task;
  const name =
    input.research === undefined
      ? threadName(firstLine)
      : threadName(input.research.partQuestion);
  const vision = canSeeImages(model, catalog).canSee;
  const web = input.web && canUseWebSearch(model, catalog).canUse;
  const openRouterEntry = catalog.openRouterModels?.find((entry) => entry.id === model.id);
  const maxOutputTokens =
    model.provider === "openrouter" &&
    typeof openRouterEntry?.maxCompletionTokens === "number" &&
    Number.isFinite(openRouterEntry.maxCompletionTokens) &&
    openRouterEntry.maxCompletionTokens > 0
      ? Math.floor(openRouterEntry.maxCompletionTokens)
      : maxOutputTokensFor(model);
  const taskMessage: Message = {
    id: taskMessageId,
    role: "user",
    text: input.task,
    createdAt: startedAt,
  };
  const helperConversation: Conversation =
    input.research === undefined
      ? {
          id: input.parent.id,
          title: input.parent.title,
          model,
          threadId,
          promptCache: { session: cacheSessionFor(input.parent.id, threadId) },
          tools: { files: true, vision, web },
          helper: true,
          ...(input.parent.projectName === undefined
            ? {}
            : { projectName: input.parent.projectName }),
          ...(input.parent.links === undefined ? {} : { links: input.parent.links }),
          ...(input.parent.memory === undefined ? {} : { memory: input.parent.memory }),
          ...(input.parent.about === undefined ? {} : { about: input.parent.about }),
          ...(input.parent.aboutTooLong === undefined
            ? {}
            : { aboutTooLong: input.parent.aboutTooLong }),
          ...(input.parent.memoryOff === true ? { memoryOff: true } : {}),
          maxOutputTokens,
          messages: [taskMessage],
        }
      : {
          id: input.parent.id,
          title: input.parent.title,
          model,
          threadId,
          promptCache: { session: cacheSessionFor(input.parent.id, threadId) },
          system: RESEARCH_HELPER_SYSTEM_TEXT,
          tools: { files: false, vision: false, web: true },
          helper: true,
          maxOutputTokens,
          messages: [taskMessage],
        };
  const initial: HelperUpdate = {
    callId: input.callId,
    threadId,
    name,
    task: input.task,
    taskMessageId,
    replyMessageId,
    model,
    route,
    state: "running",
    steps: 0,
    text: "",
    rounds: [],
    startedAt,
    updatedAt: startedAt,
  };
  const call = helperCallInfo(initial);

  function run(onUpdate?: (update: HelperUpdate) => void): Promise<HelperOutcome> {
    const deps = input.deps;
    let current: HelperUpdate = initial;
    let finalized = false;
    let stoppedOutcome: HelperOutcome | null = null;
    let cancelResolve: (() => void) | null = null;
    const cancelledSignal = new Promise<void>((resolve) => {
      cancelResolve = resolve;
    });
    let currentText = "";
    let currentRounds: ToolRound[] = [];
    let steps = 0;
    let lastVerb: string | undefined;

    const emit = (patch: Partial<HelperUpdate>): void => {
      if (finalized) return;
      current = {
        ...current,
        ...patch,
        updatedAt: deps.now(),
      };
      onUpdate?.(current);
    };

    const finalize = (
      state: HelperRowState,
      receipt: Receipt,
      result: ToolResult,
      outcomeError?: { kind: string; message: string },
    ): HelperOutcome => {
      if (finalized && stoppedOutcome !== null) return stoppedOutcome;
      finalized = true;
      const routed = withRoute(receipt, route);
      current = {
        ...current,
        state,
        steps,
        text: currentText,
        rounds: currentRounds,
        receipt: routed,
        updatedAt: deps.now(),
        ...(lastVerb === undefined ? {} : { lastVerb }),
        ...(outcomeError === undefined ? {} : { error: outcomeError }),
      };
      if (state !== "running") {
        const { lastVerb: _lastVerb, ...withoutVerb } = current;
        current = withoutVerb;
      }
      onUpdate?.(current);
      return { state, result, update: current };
    };

    const childDeps: ReplyDeps = {
      now: deps.now,
      sleep: deps.sleep,
      newId: deps.newId,
      send: deps.send,
      ...(deps.tools === undefined ? {} : { tools: deps.tools }),
      ...(deps.searchEngine === undefined ? {} : { searchEngine: deps.searchEngine }),
      ...(deps.searchChoice === undefined ? {} : { searchChoice: deps.searchChoice }),
      ...(deps.ownSearchKey === undefined ? {} : { ownSearchKey: deps.ownSearchKey }),
      ...(deps.isCancelled === undefined ? {} : { isCancelled: deps.isCancelled }),
      ...(deps.mayContinue === undefined ? {} : { mayContinue: deps.mayContinue }),
      ...(deps.onCallReceipt === undefined ? {} : { onCallReceipt: deps.onCallReceipt }),
    };
    const session = createReplySession(helperConversation, childDeps);

    const stopChild = (): void => {
      if (finalized) return;
      const receipt = session.stop(deps.now());
      stoppedOutcome = finalize(
        "stopped",
        receipt,
        { content: formatError("HELPER_FAILED", "Stopped."), isError: true },
        { kind: "cancelled", message: "Stopped." },
      );
      const resolve = cancelResolve;
      cancelResolve = null;
      resolve?.();
    };
    const unsubscribe = deps.subscribeCancel?.(stopChild);

    onUpdate?.(current);

    if (deps.isCancelled?.() === true) {
      stopChild();
      unsubscribe?.();
      return Promise.resolve(stoppedOutcome!);
    }

    const consume = (async (): Promise<HelperOutcome> => {
      try {
        for (;;) {
          if (finalized) return stoppedOutcome!;
          if (deps.isCancelled?.() === true) {
            stopChild();
            return stoppedOutcome!;
          }
          const nextPromise = session.next();
          const raced = await Promise.race([
            nextPromise.then(
              (result) => ({ kind: "next" as const, result }),
              (error: unknown) => ({ kind: "throw" as const, error }),
            ),
            cancelledSignal.then(() => ({ kind: "cancel" as const })),
          ]);
          if (raced.kind === "cancel" || finalized) {
            return stoppedOutcome!;
          }
          if (deps.isCancelled?.() === true) {
            stopChild();
            return stoppedOutcome!;
          }
          if (raced.kind === "throw") {
            const receipt = session.fail(raced.error, deps.now());
            const message = raced.error instanceof Error ? raced.error.message : String(raced.error);
            return finalize(
              "error",
              receipt,
              { content: formatError("HELPER_FAILED", message), isError: true },
              { kind: "internal", message },
            );
          }
          const step = raced.result;
          if (step.done) {
            const receipt = step.value;
            if (receipt.response.error !== undefined) {
              const failure = receipt.response.error;
              const message = describeErrorFor(receipt, failure.kind, failure.message);
              return finalize(
                "error",
                receipt,
                { content: formatError("HELPER_FAILED", message), isError: true },
                { kind: failure.kind, message: failure.message },
              );
            }
            const text = currentText;
            if (text.trim().length === 0) {
              return finalize(
                "error",
                withRoute(receipt, route),
                {
                  content: formatError(
                    "HELPER_EMPTY",
                    "The helper returned an empty answer.",
                  ),
                  isError: true,
                },
                { kind: "HELPER_EMPTY", message: "The helper returned an empty answer." },
              );
            }
            const capped =
              text.length > HELPER_RESULT_MAX_CHARS
                ? `${text.slice(0, HELPER_RESULT_MAX_CHARS)}\n(cut: the helper's full answer is in its thread)`
                : text;
            currentText = text;
            return finalize("done", receipt, { content: capped, isError: false });
          }
          const event = step.value;
          if (event.type === "text") {
            currentText += event.text;
            emit({ text: currentText });
          } else if (event.type === "tool_round") {
            if (event.keepText !== true) currentText = "";
            currentRounds = storedRounds(event.rounds);
            steps = currentRounds.reduce((sum, round) => sum + round.calls.length, 0);
            const calls = currentRounds.flatMap((round) => round.calls);
            const last = calls[calls.length - 1];
            lastVerb = last === undefined ? undefined : `${stepVerb(last.name)}ing`;
            emit({
              text: currentText,
              rounds: currentRounds,
              steps,
              ...(lastVerb === undefined ? {} : { lastVerb }),
            });
          }
        }
      } finally {
        unsubscribe?.();
      }
    })();
    return consume;
  }

  return { initial, call, run };
}

export function helperCallFromUpdate(update: HelperUpdate): HelperCallInfo {
  return helperCallInfo(update);
}
