import { RESEARCH_PARALLEL } from "../config";
import { prepareHelper, type ResearchHelperOptions } from "../helpers/run-helper";
import type { HelperOutcome, HelperUpdate } from "../helpers/run-helper";
import type { ReplyDeps } from "../run-reply";
import { researchHelperUserText } from "./texts";
import { normalizeSourceUrl } from "./sources";
import type { ResearchSpend } from "./spend";
import type { Conversation, ProviderId } from "../types";

export interface ResearchHelperPart {
  id: string;
  question: string;
}

export interface RunResearchPartsInput {
  parent: Conversation;
  question: string;
  date: string;
  parts: readonly ResearchHelperPart[];
  deps: ReplyDeps;
  spend: ResearchSpend;
  pages: Set<string>;
  maxPages: number;
  maxParallel?: number;
  onPartStart?: (partId: string, prepared: ReturnType<typeof prepareHelper>) => void;
  onPartUpdate?: (partId: string, update: HelperUpdate) => void;
  onPartEnd?: (partId: string, outcome: HelperOutcome) => void;
  mayStart?: () => boolean;
}

export interface RunResearchPartsResult {
  outcomes: Map<string, HelperOutcome>;
  skipped: string[];
}

/** Run research helpers three at a time in plan order, with one shared spending tracker. */
export async function runResearchParts(
  input: RunResearchPartsInput,
): Promise<RunResearchPartsResult> {
  const outcomes = new Map<string, HelperOutcome>();
  const skipped: string[] = [];
  const parts = input.parts;
  const limit = Math.max(1, input.maxParallel ?? RESEARCH_PARALLEL);
  const webFetch = input.deps.tools?.webFetch;
  const wrappedDeps: ReplyDeps = {
    ...input.deps,
    tools:
      input.deps.tools === undefined
        ? undefined
        : {
            ...input.deps.tools,
            ...(webFetch === undefined
              ? {}
              : {
                  webFetch: async (url: string) => {
                    if (input.pages.size >= input.maxPages) {
                      input.spend.setPagesAtLimit();
                      throw new Error("This research reached its page limit.");
                    }
                    const response = await webFetch(url);
                    if (response.status >= 200 && response.status < 300) {
                      input.pages.add(normalizeSourceUrl(response.url));
                      if (input.pages.size >= input.maxPages) input.spend.setPagesAtLimit();
                    }
                    return response;
                  },
                }),
          },
  };
  let cursor = 0;

  async function worker(): Promise<void> {
    for (;;) {
      if (wrappedDeps.isCancelled?.() === true) return;
      if (input.mayStart !== undefined && !input.mayStart()) return;
      if (input.pages.size >= input.maxPages) {
        input.spend.setPagesAtLimit();
        return;
      }
      if (!input.spend.canContinue()) return;
      const index = cursor;
      cursor += 1;
      if (index >= parts.length) return;
      const part = parts[index]!;
      const researchOptions: ResearchHelperOptions = {
        question: input.question,
        partQuestion: part.question,
        date: input.date,
      };
      const task = researchHelperUserText({
        date: input.date,
        question: input.question,
        part: part.question,
      });
      let limitStopped = false;
      const helperDeps: ReplyDeps = {
        ...wrappedDeps,
        mayContinue: () => {
          if (wrappedDeps.isCancelled?.() === true) return false;
          const allowed = input.spend.canContinue();
          if (!allowed) limitStopped = true;
          return allowed;
        },
        onCallReceipt: (receipt) => {
          input.spend.addCall(part.id, receipt);
          wrappedDeps.onCallReceipt?.(receipt);
        },
      };
      const prepared = prepareHelper({
        callId: `research-${part.id}`,
        task,
        parent: input.parent,
        deps: helperDeps,
        web: true,
        research: researchOptions,
      });
      input.onPartStart?.(part.id, prepared);
      input.spend.setRunning(part.id, true);
      let outcome: HelperOutcome;
      try {
        outcome = await prepared.run((update) => input.onPartUpdate?.(part.id, update));
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        const now = input.deps.now();
        const update: HelperUpdate = {
          ...prepared.initial,
          state: "error",
          text: "",
          rounds: [],
          startedAt: prepared.initial.startedAt,
          updatedAt: now,
          error: { kind: "internal", message },
        };
        outcome = {
          state: "error",
          result: { content: message, isError: true },
          update,
        };
      }
      input.spend.setRunning(part.id, false);
      if (outcome.state === "done" && limitStopped) {
        outcome = { ...outcome, limitStopped: true };
      }
      outcomes.set(part.id, outcome);
      input.onPartEnd?.(part.id, outcome);
    }
  }

  const workers = Math.min(limit, Math.max(1, parts.length));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  for (const part of parts) {
    if (!outcomes.has(part.id)) skipped.push(part.id);
  }
  return { outcomes, skipped };
}

export type { ProviderId };
