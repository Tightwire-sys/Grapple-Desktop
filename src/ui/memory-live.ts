import { useSyncExternalStore } from "react";

/** One revision counter so every open Memory tab re-reads after any memory write. */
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

export function bumpMemory(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

export function useMemoryRevision(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
