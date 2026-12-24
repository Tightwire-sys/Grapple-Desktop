import { invoke } from "@tauri-apps/api/core";
import type { OwnSearchEngine } from "../core/config";
import type { OwnSearchResponse, WebFetchResponse, WebSearchRequestInfo } from "../core/types";

export function searchKeyStatus(engine: OwnSearchEngine): Promise<boolean> {
  return invoke<boolean>("search_key_status", { engine });
}

export function searchKeySet(engine: OwnSearchEngine, key: string): Promise<void> {
  return invoke<void>("search_key_set", { engine, key });
}

export function searchKeyClear(engine: OwnSearchEngine): Promise<void> {
  return invoke<void>("search_key_clear", { engine });
}

export function webFetch(url: string): Promise<WebFetchResponse> {
  return invoke<WebFetchResponse>("web_fetch", { url });
}

interface WireRequest extends Omit<WebSearchRequestInfo, "headers"> {
  headers: Array<[string, string]>;
}

interface WireSearchResponse {
  status: number;
  body: string;
  request: WireRequest;
}

export async function webSearchOwn(
  engine: OwnSearchEngine,
  query: string,
): Promise<OwnSearchResponse> {
  const raw = await invoke<WireSearchResponse>("web_search_own", { engine, query });
  return {
    status: raw.status,
    body: raw.body,
    request: {
      method: raw.request.method,
      url: raw.request.url,
      headers: Object.fromEntries(raw.request.headers),
      body: raw.request.body,
    },
  };
}
