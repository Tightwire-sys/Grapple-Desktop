import { useSyncExternalStore } from "react";
import {
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_TICK_MS,
  UPDATE_LAUNCH_DELAY_MS,
} from "../core/config";
import { profileUpdatesOf } from "../core/profiles";
import { isUpdateState } from "../core/updates";
import type { UpdateState } from "../core/updates";
import { isTauri } from "../ipc/platform";
import { updateCheck, updateState } from "../ipc/updates";
import { readProfilesFile, updateProfileUpdates } from "./profile-file";

export interface UpdatesSnapshot {
  state: UpdateState;
  auto: boolean;
  lastCheckedAt: number | null;
  justChecked: boolean;
}

const INITIAL: UpdatesSnapshot = {
  state: { state: "idle" },
  auto: true,
  lastCheckedAt: null,
  justChecked: false,
};

let snapshot: UpdatesSnapshot = { ...INITIAL };
const listeners = new Set<() => void>();
let initialized = false;
let checkInFlight = false;
let checkManual = false;
let stopLoop: (() => void) | null = null;

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function update(patch: Partial<UpdatesSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUpdates(): UpdatesSnapshot {
  return useSyncExternalStore(
    subscribe,
    () => snapshot,
    () => snapshot,
  );
}

/** Reads the app's saved switch and last check time, and the state Rust holds. Runs once. */
export async function loadUpdates(): Promise<void> {
  if (initialized) return;
  initialized = true;
  let auto = INITIAL.auto;
  let lastCheckedAt = INITIAL.lastCheckedAt;
  try {
    const file = await readProfilesFile();
    if (file !== null) {
      const saved = profileUpdatesOf(file);
      auto = saved.auto;
      lastCheckedAt = saved.lastCheckedAt;
    }
  } catch {
    // Keep the defaults: on and never checked.
  }
  update({ auto, lastCheckedAt, justChecked: false });
  if (!isTauri()) return;
  try {
    const current = await updateState();
    if (!checkInFlight && isUpdateState(current)) update({ state: current });
  } catch {
    // Keep the idle state; the next check will report a failure if there is one.
  }
}

function finishCheck(next: UpdateState): void {
  if (!checkInFlight) {
    update({ state: next });
    return;
  }
  checkInFlight = false;
  const manual = checkManual;
  checkManual = false;
  const now = Date.now();
  const checked = next.state === "idle" || next.state === "ready";
  if (checked) void updateProfileUpdates({ lastCheckedAt: now });
  update({
    state: next,
    ...(checked ? { lastCheckedAt: now } : {}),
    justChecked: manual && next.state === "idle",
  });
}

async function runCheck(manual: boolean): Promise<void> {
  if (!isTauri()) return;
  const current = snapshot.state.state;
  if (current === "dev" || current === "ready" || checkInFlight) return;
  checkInFlight = true;
  checkManual = manual;
  update({ state: { state: "checking" }, justChecked: false });
  try {
    const returned = await updateCheck((next) => {
      if (!isUpdateState(next)) return;
      if (next.state === "checking" || next.state === "downloading") {
        update({ state: next });
      } else {
        finishCheck(next);
      }
    });
    if (!isUpdateState(returned)) {
      if (checkInFlight) finishCheck({ state: "failed" });
      return;
    }
    if (returned.state === "checking" || returned.state === "downloading") {
      return;
    }
    finishCheck(returned);
  } catch {
    if (checkInFlight) finishCheck({ state: "failed" });
  }
}

/** The Check now button. */
export function checkForUpdates(): Promise<void> {
  return runCheck(true);
}

export function setUpdateAuto(auto: boolean): void {
  void updateProfileUpdates({ auto });
  update({ auto, justChecked: false });
}

async function autoCheck(): Promise<void> {
  if (!snapshot.auto) return;
  const kind = snapshot.state.state;
  if (
    kind === "dev" ||
    kind === "ready" ||
    kind === "cant_install" ||
    kind === "checking" ||
    kind === "downloading"
  ) {
    return;
  }
  if (checkInFlight) return;
  const last = snapshot.lastCheckedAt;
  if (last !== null && Date.now() - last < UPDATE_CHECK_INTERVAL_MS) return;
  await runCheck(false);
}

/** Starts the update timers. Returns the cleanup. */
export function startUpdateLoop(): () => void {
  void loadUpdates();
  if (!isTauri()) return () => {};
  let interval: ReturnType<typeof setInterval> | null = null;
  const launchTimer = setTimeout(() => {
    void autoCheck();
    interval = setInterval(() => {
      void autoCheck();
    }, UPDATE_CHECK_TICK_MS);
  }, UPDATE_LAUNCH_DELAY_MS);
  const stop = (): void => {
    clearTimeout(launchTimer);
    if (interval !== null) clearInterval(interval);
    if (stopLoop === stop) stopLoop = null;
  };
  stopLoop = stop;
  return stop;
}

export function resetUpdatesForTests(): void {
  stopLoop?.();
  stopLoop = null;
  initialized = false;
  checkInFlight = false;
  checkManual = false;
  snapshot = { ...INITIAL };
}
