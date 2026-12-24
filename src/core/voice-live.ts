import {
  VOICE_LIVE_INTERVAL_MS,
  VOICE_LIVE_MIN_AUDIO_S,
  VOICE_LIVE_SLOW_MS,
  VOICE_LIVE_STRETCH_MAX_S,
  VOICE_LIVE_STRETCH_MIN_S,
} from "./config";
import { cleanTranscript } from "./voice";

export interface LiveAudio {
  /** The current stretch has no sound above the silence threshold. */
  silent: boolean;
  /** The last 0.6 seconds are quiet. */
  quietTail: boolean;
}

export interface LivePass {
  /** Audio position in seconds where the stretch started. */
  from: number;
  /** Audio position in seconds where this pass ends. */
  to: number;
  /** True when this pass's words are settled and the next stretch begins at `to`. */
  endsStretch: boolean;
}

export interface LiveDictationState {
  stretchStart: number;
  lastPassEnd: number;
  lastPassStartMs: number | null;
  running: boolean;
  ended: boolean;
  done: string;
  current: string;
  previous: string | null;
  settled: string;
  tail: string;
  full: string;
  passEndsStretch: boolean;
}

function joinText(left: string, right: string): string {
  if (left.length === 0) return right;
  if (right.length === 0) return left;
  return `${left} ${right}`;
}

function words(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

function normalized(word: string): string {
  return word.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function agreedWords(previous: string, current: string[]): number {
  const before = words(previous).map(normalized);
  const after = current.map(normalized);
  const max = Math.min(before.length, after.length);
  let count = 0;
  while (count < max && before[count] === after[count]) count += 1;
  return count;
}

export function createLiveDictation(): LiveDictationState {
  return {
    stretchStart: 0,
    lastPassEnd: 0,
    lastPassStartMs: null,
    running: false,
    ended: false,
    done: "",
    current: "",
    previous: null,
    settled: "",
    tail: "",
    full: "",
    passEndsStretch: false,
  };
}

export function liveTick(
  state: LiveDictationState,
  nowMs: number,
  audioSeconds: number,
  audio: LiveAudio,
): { state: LiveDictationState; pass: LivePass | null } {
  if (state.ended || state.running) return { state, pass: null };
  if (
    state.lastPassStartMs !== null &&
    nowMs - state.lastPassStartMs < VOICE_LIVE_INTERVAL_MS
  ) {
    return { state, pass: null };
  }
  if (audioSeconds - state.lastPassEnd < VOICE_LIVE_MIN_AUDIO_S) {
    return { state, pass: null };
  }
  if (audio.silent) return { state, pass: null };
  const elapsed = audioSeconds - state.stretchStart;
  if (elapsed <= 0) return { state, pass: null };
  const endsStretch =
    elapsed >= VOICE_LIVE_STRETCH_MAX_S ||
    (elapsed >= VOICE_LIVE_STRETCH_MIN_S && audio.quietTail);
  const pass: LivePass = {
    from: state.stretchStart,
    to: audioSeconds,
    endsStretch,
  };
  return {
    state: {
      ...state,
      lastPassStartMs: nowMs,
      lastPassEnd: audioSeconds,
      running: true,
      passEndsStretch: endsStretch,
    },
    pass,
  };
}

export function livePassDone(
  state: LiveDictationState,
  nowMs: number,
  text: string,
): LiveDictationState {
  if (!state.running) return state;
  const slow =
    state.lastPassStartMs !== null &&
    nowMs - state.lastPassStartMs > VOICE_LIVE_SLOW_MS;
  if (slow) return { ...state, running: false, ended: true };

  const cleaned = cleanTranscript(text);
  if (state.passEndsStretch) {
    const done = joinText(state.done, cleaned);
    return {
      ...state,
      running: false,
      passEndsStretch: false,
      done,
      current: "",
      previous: null,
      settled: done,
      tail: "",
      full: done,
      stretchStart: state.lastPassEnd,
    };
  }

  const list = words(cleaned);
  const agreed = state.previous === null ? 0 : agreedWords(state.previous, list);
  const settledPart = list.slice(0, agreed).join(" ");
  const tail = list.slice(agreed).join(" ");
  return {
    ...state,
    running: false,
    passEndsStretch: false,
    previous: cleaned,
    current: cleaned,
    settled: joinText(state.done, settledPart),
    tail,
    full: joinText(state.done, cleaned),
  };
}

export function livePassFailed(state: LiveDictationState): LiveDictationState {
  return { ...state, running: false, ended: true, passEndsStretch: false };
}
