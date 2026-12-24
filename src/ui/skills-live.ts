import { useSyncExternalStore } from "react";
import { loadSkillsOff, saveSkillsOff } from "./prefs";

/** One revision counter so open Settings > Skills reloads after a skill is saved or changed. */
let revision = 0;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot(): number {
  return revision;
}

export function bumpSkills(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

/** A skill saved by save_skill is always on, even if its folder was in the off list. */
export function enableSavedSkill(folder: string): void {
  const off = loadSkillsOff();
  if (off.includes(folder)) saveSkillsOff(off.filter((item) => item !== folder));
  bumpSkills();
}

export function useSkillsRevision(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
