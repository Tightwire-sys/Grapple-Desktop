type RestartSave = () => Promise<boolean>;

const saves = new Set<RestartSave>();

/** Registers an open editor to save before a restart. Returns the cleanup. */
export function registerRestartSave(save: RestartSave): () => void {
  saves.add(save);
  return () => {
    saves.delete(save);
  };
}

/** Saves every open file and note. False when any save failed or is blocked. */
export async function saveOpenEditorsForRestart(): Promise<boolean> {
  const list = [...saves];
  const results = await Promise.all(
    list.map(async (save) => {
      try {
        return await save();
      } catch {
        return false;
      }
    }),
  );
  return results.every(Boolean);
}
