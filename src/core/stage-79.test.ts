import { describe, expect, it } from "vitest";
import {
  VOICE_LIVE_INTERVAL_MS,
  VOICE_LIVE_MIN_AUDIO_S,
  VOICE_LIVE_QUIET_TAIL_S,
  VOICE_LIVE_SLOW_MS,
  VOICE_LIVE_STRETCH_MAX_S,
  VOICE_LIVE_STRETCH_MIN_S,
} from "./config";
import {
  createLiveDictation,
  livePassDone,
  livePassFailed,
  liveTick,
} from "./voice-live";
import type { LiveAudio } from "./voice-live";

const loud: LiveAudio = { silent: false, quietTail: false };
const quietTail: LiveAudio = { silent: false, quietTail: true };
const silent: LiveAudio = { silent: true, quietTail: false };

describe("stage 79: live dictation rules", () => {
  it("keeps its likely limits in config and starts a pass only when the rules allow", () => {
    expect(VOICE_LIVE_INTERVAL_MS).toBe(1000);
    expect(VOICE_LIVE_MIN_AUDIO_S).toBe(1);
    expect(VOICE_LIVE_STRETCH_MAX_S).toBe(15);
    expect(VOICE_LIVE_STRETCH_MIN_S).toBe(6);
    expect(VOICE_LIVE_QUIET_TAIL_S).toBe(0.6);
    expect(VOICE_LIVE_SLOW_MS).toBe(2500);

    const initial = createLiveDictation();
    expect(liveTick(initial, 0, 0.5, loud).pass).toBeNull();
    expect(liveTick(initial, 500, 1.0, silent).pass).toBeNull();

    const first = liveTick(initial, 0, 1.0, loud);
    expect(first.pass).toEqual({ from: 0, to: 1, endsStretch: false });

    // A running pass blocks another one.
    expect(liveTick(first.state, 5000, 5, loud).pass).toBeNull();

    const done = livePassDone(first.state, 1200, "Hello there");
    // Time since the last pass started is under 1 second.
    expect(liveTick(done, 500, 3.0, loud).pass).toBeNull();
    // Less than 1 second of new audio has come in.
    expect(liveTick(done, 1500, 1.5, loud).pass).toBeNull();
    // Both conditions are met now.
    const second = liveTick(done, 1500, 2.0, loud);
    expect(second.pass).toEqual({ from: 0, to: 2, endsStretch: false });

    // A silent stretch starts no pass until sound arrives.
    const quietStart = createLiveDictation();
    expect(liveTick(quietStart, 1000, 1.0, silent).pass).toBeNull();
    expect(liveTick(quietStart, 2000, 2.0, loud).pass).toEqual({
      from: 0,
      to: 2,
      endsStretch: false,
    });
  });

  it("settles words that two passes agree on, ignoring capitals and punctuation", () => {
    let result = liveTick(createLiveDictation(), 0, 1.0, loud);
    let state = livePassDone(result.state, 500, "[BLANK_AUDIO]\nhello, world");
    expect(state.full).toBe("hello, world");
    expect(state.settled).toBe("");
    expect(state.tail).toBe("hello, world");

    result = liveTick(state, 1100, 2.1, loud);
    expect(result.pass).not.toBeNull();
    state = livePassDone(result.state, 1600, "Hello world");
    expect(state.settled).toBe("Hello world");
    expect(state.tail).toBe("");
    expect(state.full).toBe("Hello world");

    result = liveTick(state, 2200, 3.2, loud);
    state = livePassDone(result.state, 2700, "Hello world again");
    expect(state.settled).toBe("Hello world");
    expect(state.tail).toBe("again");
    expect(state.full).toBe("Hello world again");

    result = liveTick(state, 3300, 4.3, loud);
    state = livePassDone(result.state, 3800, "hello WORLD, again!");
    expect(state.settled).toBe("hello WORLD, again!");
    expect(state.tail).toBe("");
  });

  it("replaces only the current stretch and keeps earlier stretches", () => {
    let result = liveTick(createLiveDictation(), 0, 15, loud);
    expect(result.pass).toEqual({ from: 0, to: 15, endsStretch: true });
    let state = livePassDone(result.state, 500, "First sentence.");
    expect(state.settled).toBe("First sentence.");
    expect(state.tail).toBe("");
    expect(state.full).toBe("First sentence.");

    result = liveTick(state, 1100, 16, loud);
    expect(result.pass).toEqual({ from: 15, to: 16, endsStretch: false });
    state = livePassDone(result.state, 1600, "alpha");
    expect(state.full).toBe("First sentence. alpha");
    expect(state.settled).toBe("First sentence.");
    expect(state.tail).toBe("alpha");

    result = liveTick(state, 2200, 17.2, loud);
    state = livePassDone(result.state, 2700, "beta gamma");
    expect(state.full).toBe("First sentence. beta gamma");
    expect(state.settled).toBe("First sentence.");
    expect(state.tail).toBe("beta gamma");

    result = liveTick(state, 3300, 18.4, loud);
    state = livePassDone(result.state, 3800, "beta delta");
    expect(state.full).toBe("First sentence. beta delta");
    expect(state.settled).toBe("First sentence. beta");
    expect(state.tail).toBe("delta");
  });

  it("ends a stretch at 6 seconds with a quiet tail, or at 15 seconds", () => {
    let result = liveTick(createLiveDictation(), 0, 5.9, quietTail);
    expect(result.pass).toEqual({ from: 0, to: 5.9, endsStretch: false });
    let state = livePassDone(result.state, 400, "one");
    result = liveTick(state, 1100, 7.1, quietTail);
    expect(result.pass).toEqual({ from: 0, to: 7.1, endsStretch: true });

    const notQuiet = liveTick(
      livePassDone(result.state, 1600, "one"),
      2200,
      8.3,
      loud,
    );
    expect(notQuiet.pass).toEqual({ from: 7.1, to: 8.3, endsStretch: false });

    const maxed = liveTick(createLiveDictation(), 0, 15, loud);
    expect(maxed.pass).toEqual({ from: 0, to: 15, endsStretch: true });
  });

  it("handles a long recording with several stretches", () => {
    let state = createLiveDictation();
    const ends: boolean[] = [];
    const froms: number[] = [];
    let time = 0;
    for (const [audio, text] of [
      [6, "one"],
      [12, "two"],
      [18, "three."],
    ] as const) {
      const result = liveTick(state, time + 6000, audio, quietTail);
      expect(result.pass).not.toBeNull();
      ends.push(result.pass!.endsStretch);
      froms.push(result.pass!.from);
      state = livePassDone(result.state, time + 6400, text);
      time += 6400;
    }
    expect(froms).toEqual([0, 6, 12]);
    expect(ends).toEqual([true, true, true]);
    expect(state.settled).toBe("one two three.");
    expect(state.tail).toBe("");
    expect(state.full).toBe("one two three.");

    const next = liveTick(state, time + 1100, 19, loud);
    expect(next.pass).toEqual({ from: 18, to: 19, endsStretch: false });
    state = livePassDone(next.state, time + 1600, "four");
    expect(state.settled).toBe("one two three.");
    expect(state.tail).toBe("four");
    expect(state.full).toBe("one two three. four");
  });

  it("stops live words after a pass takes over 2.5 seconds or fails, keeping what was shown", () => {
    let result = liveTick(createLiveDictation(), 0, 1, loud);
    let state = livePassDone(result.state, 500, "Hello there");

    result = liveTick(state, 1000, 2, loud);
    state = livePassDone(result.state, 3501, "Too slow");
    expect(state.ended).toBe(true);
    expect(state.running).toBe(false);
    expect(state.full).toBe("Hello there");
    expect(state.tail).toBe("Hello there");
    expect(liveTick(state, 5000, 6, loud).pass).toBeNull();

    const fastStart = liveTick(createLiveDictation(), 0, 1, loud);
    const fastDone = livePassDone(fastStart.state, 500, "Hello");
    const fast = liveTick(fastDone, 1000, 2, loud);
    const onTime = livePassDone(fast.state, 3500, "Hello there");
    expect(onTime.ended).toBe(false);
    expect(onTime.full).toBe("Hello there");

    let failedStart = liveTick(createLiveDictation(), 0, 1, loud);
    let failed = livePassDone(failedStart.state, 500, "Keep me");
    failedStart = liveTick(failed, 1100, 2, loud);
    failed = livePassFailed(failedStart.state);
    expect(failed.ended).toBe(true);
    expect(failed.running).toBe(false);
    expect(failed.full).toBe("Keep me");
    expect(failed.tail).toBe("Keep me");
    expect(liveTick(failed, 5000, 6, loud).pass).toBeNull();
  });

  it("cleans every pass's text with cleanTranscript", () => {
    let result = liveTick(createLiveDictation(), 0, 1, loud);
    let state = livePassDone(result.state, 500, "[BLANK_AUDIO]\n  Hello there  \n(silence)");
    expect(state.full).toBe("Hello there");
    expect(state.tail).toBe("Hello there");

    result = liveTick(state, 1100, 2, loud);
    state = livePassDone(result.state, 1600, "(wind)\nHello there");
    expect(state.settled).toBe("Hello there");
    expect(state.tail).toBe("");
  });
});
