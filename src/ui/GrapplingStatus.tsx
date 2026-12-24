import { useState } from "react";
import { modelLabel } from "../core/config";
import { formatByteSize } from "../core/format-bytes";
import type { ModelRef } from "../core/types";
import Scene from "./brand/ScenePlayer";
import type { SceneClock } from "./brand/ScenePlayer";
import {
  FRAME_MS,
  sceneChipState,
  sceneStillChipState,
} from "./brand/scene";
import type { SceneName } from "./brand/scene";

export interface StatusStats {
  provider:
    | "demo"
    | "anthropic"
    | "openai"
    | "deepseek"
    | "openrouter"
    | "ollama"
    | "ollama-cloud"
    | null;
  requestBytes?: number | null;
  headMs?: number | null;
  inputTokens?: number | null;
  cacheReadTokens?: number | null;
  cacheWriteTokens?: number | null;
  wordCount?: number | null;
}

interface Step {
  label: string;
  figure: string;
  /** A step that is finished even when it is the last one shown. */
  done?: boolean;
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

function formatTimer(ms: number): string {
  const tenths = Math.floor(ms / 100);
  const minutes = Math.floor(tenths / 600);
  const seconds = Math.floor((tenths % 600) / 10);
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${tenths % 10}`;
}

function words(count: number): string {
  return `${count} ${count === 1 ? "word" : "words"} so far`;
}

/** Only figures that came from a real event get a row. Nothing is estimated. */
function statusSteps(stats: StatusStats): Step[] {
  const steps: Step[] = [];
  if (stats.provider === "demo") {
    steps.push({ label: "Built on this computer", figure: "", done: true });
  }
  if (
    stats.provider === "anthropic" ||
    stats.provider === "openai" ||
    stats.provider === "deepseek" ||
    stats.provider === "openrouter" ||
    stats.provider === "ollama" ||
    stats.provider === "ollama-cloud"
  ) {
    if (stats.requestBytes !== null && stats.requestBytes !== undefined) {
      steps.push({ label: "Sent request", figure: formatByteSize(stats.requestBytes, false) });
    }
    if (stats.headMs !== null && stats.headMs !== undefined) {
      steps.push({ label: "Connected", figure: formatSeconds(stats.headMs) });
    }
    if (stats.inputTokens !== null && stats.inputTokens !== undefined) {
      const hasCache =
        (stats.cacheReadTokens !== null && stats.cacheReadTokens !== undefined) ||
        (stats.cacheWriteTokens !== null && stats.cacheWriteTokens !== undefined);
      const cache = hasCache ? ` · ${stats.cacheReadTokens ?? 0} cached` : "";
      steps.push({
        label: "Read your prompt",
        figure: `${stats.inputTokens} tok in${cache}`,
      });
    }
  }
  if (stats.wordCount !== null && stats.wordCount !== undefined && stats.wordCount > 0) {
    steps.push({ label: "Writing", figure: words(stats.wordCount) });
  }
  return steps;
}

/**
 * The "grappling" status card: the throw scene catches the model chip, then the
 * real steps of this call. The live region still reads exactly
 * "Grappling <model>…". statusRetry plays only when a call is really retried.
 */
export default function GrapplingStatus({
  model,
  retrying = false,
  waiting = false,
  showChip = true,
  clock,
  stats = { provider: null },
}: {
  model: ModelRef | null;
  retrying?: boolean;
  waiting?: boolean;
  showChip?: boolean;
  clock?: SceneClock;
  stats?: StatusStats;
}) {
  const [frameIndex, setFrameIndex] = useState<number | null>(0);
  const [elapsed, setElapsed] = useState<number | null>(0);
  const sceneName: SceneName = showChip
    ? retrying
      ? "statusRetry"
      : "statusCatch"
    : "status";
  const chip = waiting
    ? { lit: false, jolt: false }
    : frameIndex === null
      ? sceneStillChipState()
      : sceneChipState(sceneName, frameIndex);
  const chipClass = [
    "rd-chip",
    "model-chip",
    chip.lit ? "chip-lit" : "",
    chip.jolt ? "chip-jolt" : "",
  ]
    .filter((name) => name.length > 0)
    .join(" ");
  const steps = statusSteps(stats);

  return model ? (
    <div>
      <div
        className="rd-status"
        data-testid="status-card"
        aria-live="polite"
        data-waiting={waiting ? "" : undefined}
      >
        <span className="t-sr">
          {waiting
            ? "Waiting for you to allow or deny a change."
            : `Grappling ${modelLabel(model)}…`}
        </span>
        <span data-testid="grappling-animation">
          <Scene
            key={sceneName}
            name={sceneName}
            clock={clock}
            still={waiting}
            onFrame={setFrameIndex}
            onElapsed={setElapsed}
          />
        </span>
        <span className="rd-status-word">{waiting ? "Waiting for you" : "Grappling"}</span>
        {showChip ? (
          <span className={chipClass} data-testid="model-chip" aria-hidden="true">
            {modelLabel(model)}
          </span>
        ) : null}
        <span className="rd-cursor" aria-hidden="true" />
        {waiting ? <span className="rd-wait-why">Allow or Deny below</span> : null}
        <span className="t-grow" />
        <span className="t-fig" data-testid="status-timer">
          {formatTimer(elapsed ?? (frameIndex ?? 0) * FRAME_MS)}
        </span>
      </div>
      {steps.length > 0 ? (
        <ul className="t-steps t-fig" data-testid="status-steps">
          {steps.map((step, index) => {
            const current = !step.done && index === steps.length - 1;
            return (
              <li key={step.label}>
                <span className={`${current ? "now" : "ok"} status-mark`} aria-hidden="true">
                  {current ? "›" : "✓"}
                </span>
                <span>{step.label}</span>
                {step.figure ? <span>{step.figure}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  ) : null;
}
