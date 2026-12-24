import { invoke } from "@tauri-apps/api/core";

export function keyStatus(provider: string): Promise<boolean> {
  return invoke<boolean>("key_status", { provider });
}

export function saveKey(provider: string, key: string): Promise<void> {
  return invoke<void>("save_key", { provider, key });
}

export function deleteKey(provider: string): Promise<void> {
  return invoke<void>("delete_key", { provider });
}
