import { parseProfiles, serializeProfiles } from "../core/profiles";
import type { ProfilesFile, ProfileUpdates } from "../core/profiles";
import { profileUpdatesOf } from "../core/profiles";
import { profilesRead, profilesWrite } from "../ipc/library";

let chain: Promise<void> = Promise.resolve();

/** Reads the newest profiles.json, or null when it is missing or unreadable. */
function readNewest(): Promise<ProfilesFile | null> {
  const run = chain.then(async () => {
    try {
      return parseProfiles(await profilesRead());
    } catch {
      return null;
    }
  });
  chain = run.then(
    () => {},
    () => {},
  );
  return run;
}

/**
 * Applies a change to the newest profiles.json and writes it, one write at a time.
 * The change may be async; the chain stays held so no other write interleaves.
 */
export function updateProfilesFile(
  change: (file: ProfilesFile) => ProfilesFile | null | Promise<ProfilesFile | null>,
): Promise<ProfilesFile | null> {
  const run = chain.then(async () => {
    let current: ProfilesFile | null = null;
    try {
      current = parseProfiles(await profilesRead());
    } catch {
      current = null;
    }
    if (current === null) return null;
    const next = await change(current);
    if (next === null) return null;
    await profilesWrite(serializeProfiles(next));
    return next;
  });
  chain = run.then(
    () => {},
    () => {},
  );
  return run;
}

export async function readProfilesFile(): Promise<ProfilesFile | null> {
  return readNewest();
}

/** Saves one update setting at the app level, keeping every other field. */
export function updateProfileUpdates(
  patch: Partial<ProfileUpdates>,
): Promise<ProfilesFile | null> {
  return updateProfilesFile((latest) => ({
    ...latest,
    updates: { ...profileUpdatesOf(latest), ...patch },
  }));
}
