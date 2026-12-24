import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./platform";

interface SetupStatus {
  needed: boolean;
  saveProfiles: boolean;
}

interface SetupFolder {
  existing: boolean;
  chats: number;
}

export function getSetupStatus(): Promise<SetupStatus> {
  if (!isTauri()) {
    return Promise.reject({ kind: "no_app", message: "This page is open outside the Grapple app." });
  }
  return invoke<SetupStatus>("setup_status");
}

export function setupCheckFolder(root: string): Promise<SetupFolder> {
  if (!isTauri()) {
    return Promise.reject({ kind: "no_app", message: "This page is open outside the Grapple app." });
  }
  return invoke<SetupFolder>("setup_check_folder", { root });
}

export function setupPrepareFolder(root: string): Promise<SetupFolder> {
  if (!isTauri()) {
    return Promise.reject({ kind: "no_app", message: "This page is open outside the Grapple app." });
  }
  return invoke<SetupFolder>("setup_prepare_folder", { root });
}
