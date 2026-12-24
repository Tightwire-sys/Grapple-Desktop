import { invoke } from "@tauri-apps/api/core";
import type { RawSkillEntry } from "../core/skills";
import type { FileFingerprint, SyncRead, SyncWriteResult } from "./library";

export type SkillEntry = RawSkillEntry;

export interface FoundSkills {
  root: string;
  skills: SkillEntry[];
}

export interface SkillCopyResult {
  folder: string;
  dest: string;
  ok: boolean;
  error?: string;
}

function skillKey(folder: string, file: string): string {
  return `.grapple/skills/${folder}/${file}`;
}

const fingerprints = new Map<string, FileFingerprint>();

export function skillsList(): Promise<SkillEntry[]> {
  return invoke<SkillEntry[]>("skills_list");
}

export async function skillsRead(
  folder: string,
  file = "SKILL.md",
): Promise<SyncRead> {
  const raw = await invoke<SyncRead | string>("skills_read", { folder, file });
  if (typeof raw === "string") {
    return {
      contents: raw,
      fingerprint: { size: 0, modifiedMs: 0, sha256: "" },
    };
  }
  fingerprints.set(skillKey(folder, file), raw.fingerprint);
  return raw;
}

export async function skillsWrite(
  folder: string,
  contents: string,
  fingerprint?: FileFingerprint | null,
): Promise<SyncWriteResult | void> {
  const key = skillKey(folder, "SKILL.md");
  const expected = fingerprint ?? fingerprints.get(key);
  const raw = await invoke<SyncWriteResult | void>("skills_write", {
    folder,
    contents,
    ...(expected === undefined || expected === null ? {} : { fingerprint: expected }),
  });
  if (raw && typeof raw === "object") {
    if (raw.conflict !== undefined) {
      fingerprints.delete(key);
    } else if (raw.fingerprint !== undefined) {
      fingerprints.set(key, raw.fingerprint);
    }
  }
  return raw;
}

export function skillsTrash(folder: string): Promise<string> {
  return invoke<string>("skills_trash", { folder });
}

export function skillsShowInFinder(folder: string): Promise<void> {
  return invoke<void>("skills_show_in_finder", { folder });
}

export function skillsFindClaude(): Promise<FoundSkills> {
  return invoke<FoundSkills>("skills_find_claude");
}

export function skillsPickFolder(): Promise<FoundSkills | null> {
  return invoke<FoundSkills | null>("skills_pick_folder");
}

export function skillsCopy(
  items: Array<{ source: string; dest: string }>,
): Promise<SkillCopyResult[]> {
  return invoke<SkillCopyResult[]>("skills_copy", { items });
}
