import { useEffect, useRef, useState } from "react";
import {
  VOICE_LIVE_QUIET_TAIL_S,
  VOICE_LIVE_TICK_MS,
  VOICE_MAX_SECONDS,
  VOICE_SAMPLE_RATE,
} from "../../core/config";
import type { WhisperModelId } from "../../core/config";
import { describeError } from "../../core/errors";
import {
  VOICE_MIC_DENIED,
  cleanTranscript,
  encodeVoiceSamples,
  voiceIsBlocked,
  voiceIsSilent,
  voiceLimitText,
  voicePercent,
} from "../../core/voice";
import {
  createLiveDictation,
  livePassDone,
  livePassFailed,
  liveTick,
} from "../../core/voice-live";
import type { LiveDictationState } from "../../core/voice-live";
import {
  whisperDownload,
  whisperDownloadCancel,
  whisperModels,
  whisperSetModel,
  whisperTranscribe,
} from "../../ipc/voice";
import { loadVoiceModel } from "../prefs";
import { startVoiceCapture } from "./voice-capture";
import type { VoiceCapture } from "./voice-capture";

type VoicePhase = "idle" | "downloading" | "recording" | "transcribing";
export type VoiceProblem = "nothing-sent" | "check-last-words" | "try-again";

interface VoiceController {
  phase: VoicePhase;
  modelId: WhisperModelId;
  /** The failure or limit sentence shown in the mic button's title until the next press. */
  message: string | null;
  /** Whether the chosen model is downloaded; null until the check finishes. */
  available: boolean | null;
  progress: number;
  level: number;
  recording: boolean;
  transcribing: boolean;
  downloading: boolean;
  sendAfter: boolean;
  problem: VoiceProblem | null;
  pressMic: () => Promise<void>;
  stopAndSend: () => void;
  waitToSend: () => void;
  cancelSend: () => void;
  cancelDictation: () => void;
  clearProblem: () => void;
  handleUserEdit: () => void;
}

interface UseVoiceOptions {
  onLive?: (text: string, tail: string) => void;
  onFinal?: (text: string) => void;
  onSendReady?: () => void;
  onFreezeLive?: () => void;
  active?: boolean;
  chatKey?: string;
  disabled?: boolean;
}

function errorSentence(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const value = error as { kind?: unknown; message?: unknown };
    if (value.kind === "voice" && typeof value.message === "string" && value.message) {
      return value.message;
    }
    if (typeof value.kind === "string") {
      return describeError(value.kind, typeof value.message === "string" ? value.message : "");
    }
  }
  return "Voice hit a problem. Try again.";
}

function denied(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError";
}

export function useVoice(options: UseVoiceOptions): VoiceController {
  const [phase, setPhaseState] = useState<VoicePhase>("idle");
  const [modelId, setModelId] = useState<WhisperModelId>(() => loadVoiceModel());
  const [message, setMessage] = useState<string | null>(null);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [progress, setProgress] = useState(0);
  const [level, setLevel] = useState(0);
  const [sendAfter, setSendAfterState] = useState(false);
  const [problem, setProblemState] = useState<VoiceProblem | null>(null);
  const mounted = useRef(true);
  const capture = useRef<VoiceCapture | null>(null);
  const modelRef = useRef<WhisperModelId>(modelId);
  const downloading = useRef(false);
  const phaseRef = useRef<VoicePhase>("idle");
  const sendAfterRef = useRef(false);
  const problemRef = useRef<VoiceProblem | null>(null);
  const sessionRef = useRef(0);
  const recordingRef = useRef(false);
  const liveRef = useRef<LiveDictationState>(createLiveDictation());
  const liveWordsRef = useRef(false);
  const tickRef = useRef<number | null>(null);
  const runningPassRef = useRef<Promise<void> | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  modelRef.current = modelId;

  function setPhase(next: VoicePhase): void {
    phaseRef.current = next;
    setPhaseState(next);
  }

  function setSendAfter(value: boolean): void {
    sendAfterRef.current = value;
    setSendAfterState(value);
  }

  function setProblem(next: VoiceProblem | null): void {
    problemRef.current = next;
    setProblemState(next);
  }

  function stopTicker(): void {
    if (tickRef.current !== null) {
      window.clearInterval(tickRef.current);
      tickRef.current = null;
    }
  }

  function startTicker(): void {
    stopTicker();
    tickRef.current = window.setInterval(runLiveTick, VOICE_LIVE_TICK_MS);
  }

  function dropDictation(): void {
    sessionRef.current += 1;
    stopTicker();
    recordingRef.current = false;
    if (capture.current) {
      capture.current.cancel();
      capture.current = null;
    }
    runningPassRef.current = null;
    liveRef.current = createLiveDictation();
    liveWordsRef.current = false;
    setLevel(0);
    setSendAfter(false);
    setProblem(null);
    setPhase("idle");
    optionsRef.current.onFreezeLive?.();
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sessionRef.current += 1;
      stopTicker();
      recordingRef.current = false;
      capture.current?.cancel();
      capture.current = null;
      if (downloading.current) {
        void whisperDownloadCancel(modelRef.current).catch(() => {});
      }
    };
  }, []);

  const previousScope = useRef({
    active: options.active !== false,
    chatKey: options.chatKey,
  });
  useEffect(() => {
    const previous = previousScope.current;
    const current = { active: options.active !== false, chatKey: options.chatKey };
    previousScope.current = current;
    const changed =
      previous.chatKey !== current.chatKey ||
      (previous.active && !current.active);
    if (changed) dropDictation();
  }, [options.active, options.chatKey]);

  useEffect(() => {
    let cancelled = false;
    void whisperModels().then(
      (models) => {
        if (cancelled || !mounted.current) return;
        setAvailable(models.includes(modelId));
      },
      () => {
        if (cancelled || !mounted.current) return;
        setAvailable(false);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [modelId]);

  async function transcribeFinal(encoded: string, limitMessage: string | null): Promise<void> {
    const session = ++sessionRef.current;
    setPhase("transcribing");
    setLevel(0);
    setMessage(limitMessage);
    const running = runningPassRef.current;
    if (running !== null) {
      try {
        await running;
      } catch {
        // The pass's own error path already handled it.
      }
    }
    if (!mounted.current || sessionRef.current !== session) return;
    try {
      const text = await whisperTranscribe(encoded);
      if (!mounted.current || sessionRef.current !== session) return;
      const cleaned = cleanTranscript(text);
      const waiting = sendAfterRef.current;
      optionsRef.current.onFinal?.(cleaned);
      liveWordsRef.current = false;
      setSendAfter(false);
      setPhase("idle");
      setMessage(limitMessage);
      if (waiting) optionsRef.current.onSendReady?.();
    } catch (error: unknown) {
      if (!mounted.current || sessionRef.current !== session) return;
      const waiting = sendAfterRef.current;
      const hadLive = liveWordsRef.current;
      optionsRef.current.onFreezeLive?.();
      liveWordsRef.current = false;
      setSendAfter(false);
      setPhase("idle");
      setMessage(errorSentence(error));
      if (waiting) setProblem("nothing-sent");
      else if (hadLive) setProblem("check-last-words");
      else setProblem("try-again");
    }
  }

  function handleSamples(samples: Float32Array, hitLimit: boolean): void {
    capture.current = null;
    stopTicker();
    recordingRef.current = false;
    setLevel(0);
    const waiting = sendAfterRef.current;
    if (voiceIsSilent(samples)) {
      if (voiceIsBlocked(samples)) {
        setSendAfter(false);
        setPhase("idle");
        setMessage(
          hitLimit ? `${voiceLimitText()} ${VOICE_MIC_DENIED}` : VOICE_MIC_DENIED,
        );
        if (waiting) {
          optionsRef.current.onFreezeLive?.();
          setProblem("nothing-sent");
        } else {
          setProblem(null);
        }
        return;
      }
      setMessage(hitLimit ? voiceLimitText() : null);
      setSendAfter(false);
      setPhase("idle");
      setProblem(null);
      optionsRef.current.onFinal?.("");
      liveWordsRef.current = false;
      if (waiting) optionsRef.current.onSendReady?.();
      return;
    }
    const limitMessage = hitLimit ? voiceLimitText() : null;
    void transcribeFinal(encodeVoiceSamples(samples), limitMessage);
  }

  async function startRecording(): Promise<void> {
    try {
      const active = await startVoiceCapture({
        maxSamples: VOICE_MAX_SECONDS * VOICE_SAMPLE_RATE,
        onLevel: (value) => {
          if (mounted.current) setLevel(value);
        },
        onSamples: handleSamples,
      });
      if (!mounted.current) {
        active.cancel();
        return;
      }
      capture.current = active;
      sessionRef.current += 1;
      recordingRef.current = true;
      liveRef.current = createLiveDictation();
      liveWordsRef.current = false;
      runningPassRef.current = null;
      setPhase("recording");
      setMessage(null);
      setProgress(0);
      startTicker();
    } catch (error: unknown) {
      if (!mounted.current) return;
      setPhase("idle");
      setMessage(denied(error) ? VOICE_MIC_DENIED : "Grapple couldn't start recording. Try again.");
      setProblem(null);
    }
  }

  function stopRecording(): void {
    if (phaseRef.current !== "recording") return;
    stopTicker();
    const active = capture.current;
    capture.current = null;
    if (!active) return;
    active.stop();
  }

  function stopAndSend(): void {
    if (phaseRef.current !== "recording") return;
    setSendAfter(true);
    stopRecording();
  }

  function waitToSend(): void {
    if (phaseRef.current !== "transcribing") return;
    if (sendAfterRef.current) return;
    setSendAfter(true);
  }

  function cancelSend(): void {
    if (!sendAfterRef.current) return;
    setSendAfter(false);
  }

  function clearProblem(): void {
    if (problemRef.current === null) return;
    setProblem(null);
  }

  function handleUserEdit(): void {
    sessionRef.current += 1;
    stopTicker();
    recordingRef.current = false;
    if (capture.current) {
      capture.current.cancel();
      capture.current = null;
    }
    runningPassRef.current = null;
    liveRef.current = createLiveDictation();
    liveWordsRef.current = false;
    setLevel(0);
    setSendAfter(false);
    setProblem(null);
    setPhase("idle");
  }

  function runLiveTick(): void {
    const active = capture.current;
    if (!active || !recordingRef.current || phaseRef.current !== "recording") return;
    if (runningPassRef.current !== null) return;
    const state = liveRef.current;
    if (state.ended) {
      stopTicker();
      return;
    }
    const count = active.sampleCount();
    const audioSeconds = count / VOICE_SAMPLE_RATE;
    const stretchStartSample = Math.round(state.stretchStart * VOICE_SAMPLE_RATE);
    const silent = voiceIsSilent(active.samplesSince(stretchStartSample));
    const tailStart = Math.max(
      0,
      count - Math.round(VOICE_LIVE_QUIET_TAIL_S * VOICE_SAMPLE_RATE),
    );
    const quietTail = voiceIsSilent(active.samplesSince(tailStart));
    const result = liveTick(state, Date.now(), audioSeconds, { silent, quietTail });
    liveRef.current = result.state;
    if (result.pass === null) return;
    const pass = result.pass;
    const from = Math.round(pass.from * VOICE_SAMPLE_RATE);
    const to = Math.round(pass.to * VOICE_SAMPLE_RATE);
    const samples = active.samplesSince(from).subarray(0, Math.max(0, to - from));
    if (samples.length === 0) {
      liveRef.current = livePassFailed(liveRef.current);
      stopTicker();
      return;
    }
    const encoded = encodeVoiceSamples(samples);
    const session = sessionRef.current;
    const task: { promise: Promise<void> | null } = { promise: null };
    task.promise = (async () => {
      try {
        const raw = await whisperTranscribe(encoded);
        if (
          !mounted.current ||
          sessionRef.current !== session ||
          !recordingRef.current
        ) {
          return;
        }
        const next = livePassDone(liveRef.current, Date.now(), raw);
        liveRef.current = next;
        if (next.ended) {
          stopTicker();
          return;
        }
        liveWordsRef.current = next.full.length > 0;
        optionsRef.current.onLive?.(next.full, next.tail);
      } catch {
        if (
          !mounted.current ||
          sessionRef.current !== session ||
          !recordingRef.current
        ) {
          return;
        }
        liveRef.current = livePassFailed(liveRef.current);
        stopTicker();
      } finally {
        if (task.promise !== null && runningPassRef.current === task.promise) {
          runningPassRef.current = null;
        }
      }
    })();
    runningPassRef.current = task.promise;
  }

  async function downloadFor(chosen: WhisperModelId): Promise<void> {
    setPhase("downloading");
    setProgress(0);
    setMessage(null);
    setProblem(null);
    downloading.current = true;
    try {
      await whisperDownload(chosen, (value) => {
        if (mounted.current) setProgress(voicePercent(value.received, value.total));
      });
      downloading.current = false;
      if (!mounted.current) return;
      await whisperSetModel(chosen);
      if (!mounted.current) return;
      setAvailable(true);
      await startRecording();
    } catch (error: unknown) {
      downloading.current = false;
      if (!mounted.current) return;
      if (typeof error === "object" && error !== null && (error as { kind?: unknown }).kind === "cancelled") {
        setPhase("idle");
        setMessage(null);
        return;
      }
      setAvailable(false);
      setPhase("idle");
      setMessage(errorSentence(error));
      setProblem(null);
    }
  }

  async function pressMic(): Promise<void> {
    if (optionsRef.current.disabled) return;
    if (phaseRef.current === "recording") {
      clearProblem();
      stopRecording();
      return;
    }
    if (phaseRef.current === "transcribing" || phaseRef.current === "downloading") return;
    clearProblem();
    const chosen = loadVoiceModel();
    modelRef.current = chosen;
    setModelId(chosen);
    setMessage(null);
    setProgress(0);
    try {
      const models = await whisperModels();
      if (!mounted.current) return;
      const hasModel = models.includes(chosen);
      setAvailable(hasModel);
      if (!hasModel) {
        await downloadFor(chosen);
        return;
      }
      await whisperSetModel(chosen);
      if (!mounted.current) return;
      await startRecording();
    } catch (error: unknown) {
      if (!mounted.current) return;
      setPhase("idle");
      setMessage(errorSentence(error));
    }
  }

  return {
    phase,
    modelId,
    message,
    available,
    progress,
    level,
    recording: phase === "recording",
    transcribing: phase === "transcribing",
    downloading: phase === "downloading",
    sendAfter,
    problem,
    pressMic,
    stopAndSend,
    waitToSend,
    cancelSend,
    cancelDictation: dropDictation,
    clearProblem,
    handleUserEdit,
  };
}
