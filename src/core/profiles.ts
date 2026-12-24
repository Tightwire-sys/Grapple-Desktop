import { isRecord } from "./is-record";

/**
 * `profiles.json`: the app-level list of profile libraries. Each profile
 * points at its own root folder; API keys stay in the Keychain, shared.
 * Pure: ids and time come from the caller.
 */

export interface Profile {
  id: string;
  name: string;
  avatar: string;
  root: string;
}

export interface ProfileUpdates {
  auto: boolean;
  lastCheckedAt: number | null;
}

export interface ProfilesFile {
  version: 1;
  active: string;
  profiles: Profile[];
  /** The last startup intro shown, app-level so it never repeats twice in a row. */
  lastIntro?: string;
  /** Update settings for the whole app, not one profile. */
  updates?: ProfileUpdates;
}

const DEFAULT_UPDATES: ProfileUpdates = { auto: true, lastCheckedAt: null };

function parseUpdates(value: unknown): ProfileUpdates | undefined {
  if (!isRecord(value)) return undefined;
  const hasAuto = typeof value.auto === "boolean";
  const raw = value.lastCheckedAt;
  const hasLast =
    raw === null || (typeof raw === "number" && Number.isFinite(raw) && raw > 0);
  if (!hasAuto && !hasLast) return undefined;
  return {
    auto: hasAuto ? (value.auto as boolean) : true,
    lastCheckedAt: hasLast ? (raw as number | null) : null,
  };
}

/** The saved update settings, or on and never checked when missing or bad. */
export function profileUpdatesOf(file: ProfilesFile): ProfileUpdates {
  const updates = file.updates;
  return {
    auto: typeof updates?.auto === "boolean" ? updates.auto : DEFAULT_UPDATES.auto,
    lastCheckedAt:
      typeof updates?.lastCheckedAt === "number" &&
      Number.isFinite(updates.lastCheckedAt) &&
      updates.lastCheckedAt > 0
        ? updates.lastCheckedAt
        : null,
  };
}

const DEFAULT_PROFILE_ID = "personal";
export const DEFAULT_AVATAR_ID = "grapple_hookling";
export const PERSONAL_NAME = "Personal";

function parseProfile(value: unknown): Profile | null {
  if (!isRecord(value)) return null;
  const { id, name, avatar, root } = value;
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    typeof name !== "string" ||
    name.length === 0 ||
    typeof avatar !== "string" ||
    avatar.length === 0 ||
    typeof root !== "string" ||
    root.length === 0
  ) {
    return null;
  }
  return { id, name, avatar, root };
}

/** Never throws. Garbage or an incomplete file gives null. */
export function parseProfiles(text: string): ProfilesFile | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value) || value.version !== 1 || typeof value.active !== "string") return null;
  if (!Array.isArray(value.profiles) || value.profiles.length === 0) return null;
  const profiles: Profile[] = [];
  const ids = new Set<string>();
  for (const entry of value.profiles) {
    const profile = parseProfile(entry);
    if (!profile || ids.has(profile.id)) return null;
    ids.add(profile.id);
    profiles.push(profile);
  }
  const active = ids.has(value.active) ? value.active : (profiles[0]?.id ?? "");
  const lastIntro =
    typeof value.lastIntro === "string" && value.lastIntro.trim().length > 0
      ? value.lastIntro
      : undefined;
  const updates = parseUpdates(value.updates);
  return {
    version: 1,
    active,
    profiles,
    ...(lastIntro === undefined ? {} : { lastIntro }),
    ...(updates === undefined ? {} : { updates }),
  };
}

export function serializeProfiles(file: ProfilesFile): string {
  const lastIntro = file.lastIntro;
  const updates = parseUpdates(file.updates);
  return `${JSON.stringify(
    {
      version: 1,
      active: file.active,
      ...(typeof lastIntro === "string" && lastIntro.trim().length > 0 ? { lastIntro } : {}),
      ...(updates === undefined ? {} : { updates }),
      profiles: file.profiles.map((profile) => ({
        id: profile.id,
        name: profile.name,
        avatar: profile.avatar,
        root: profile.root,
      })),
    },
    null,
    2,
  )}\n`;
}

export function firstProfile(defaultRoot: string, id: string = DEFAULT_PROFILE_ID): ProfilesFile {
  return {
    version: 1,
    active: id,
    profiles: [{ id, name: PERSONAL_NAME, avatar: DEFAULT_AVATAR_ID, root: defaultRoot }],
  };
}

export function addProfile(file: ProfilesFile, profile: Profile): ProfilesFile {
  return { ...file, profiles: [...file.profiles, profile] };
}

export function updateProfile(
  file: ProfilesFile,
  id: string,
  change: Partial<Pick<Profile, "name" | "avatar" | "root">>,
): ProfilesFile {
  return {
    ...file,
    profiles: file.profiles.map((profile) =>
      profile.id === id
        ? {
            ...profile,
            ...(change.name === undefined ? {} : { name: change.name }),
            ...(change.avatar === undefined ? {} : { avatar: change.avatar }),
            ...(change.root === undefined ? {} : { root: change.root }),
          }
        : profile,
    ),
  };
}

/** Removes an inactive profile. The last profile and the active one stay; null refuses. */
export function removeProfile(file: ProfilesFile, id: string): ProfilesFile | null {
  if (id === file.active) return null;
  if (!file.profiles.some((profile) => profile.id === id)) return null;
  const profiles = file.profiles.filter((profile) => profile.id !== id);
  if (profiles.length === 0) return null;
  return { ...file, profiles };
}

/** Characters a file system rejects in a folder name. */
const INVALID_FOLDER_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;

function cleanFolderName(name: string): string {
  return name
    .replace(INVALID_FOLDER_CHARS, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/, "");
}

/** The default root for a new profile: `<Documents>/Grapple-<Name>`. */
export function suggestRoot(documentsDir: string, name: string): string {
  const base = documentsDir.replace(/[\\/]+$/, "");
  const cleaned = cleanFolderName(name);
  return cleaned.length === 0 ? `${base}/Grapple` : `${base}/Grapple-${cleaned}`;
}

/** `/Users/me/...` and `/home/me/...` read as `~/...`. */
export function shortPath(path: string): string {
  return path.replace(/^\/Users\/[^/]+/, "~").replace(/^\/home\/[^/]+/, "~");
}

/** The Documents folder for a root under Documents, else the root's parent. */
export function documentsDirForRoot(root: string): string {
  const match = /^(.*\/Documents)\/[^/]+$/.exec(root);
  if (match?.[1]) return match[1];
  const index = root.lastIndexOf("/");
  return index <= 0 ? root : root.slice(0, index);
}
