import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "./platform";

export function openRouterSignIn(timeoutMs: number): Promise<void> {
  if (!isTauri()) {
    return Promise.reject({ kind: "no_app", message: "This page is open outside the Grapple app." });
  }
  return invoke<void>("openrouter_sign_in", { timeoutMs });
}

export function cancelOpenRouterSignIn(): Promise<void> {
  return invoke<void>("openrouter_sign_in_cancel");
}

export function openOpenRouterKeys(): Promise<void> {
  return invoke<void>("open_openrouter_keys");
}

export function openRouterModels(): Promise<string> {
  if (!isTauri()) {
    return Promise.reject({ kind: "no_app", message: "This page is open outside the Grapple app." });
  }
  return invoke<string>("openrouter_models");
}
