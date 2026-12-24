import { invoke } from "@tauri-apps/api/core";
import type {
  McpImportCandidate,
  McpListResponse,
  McpSaveInput,
  McpToolReply,
} from "../core/mcp";

export type { McpImportCandidate, McpListResponse };

export interface McpServerReady {
  ok: boolean;
  signature?: string;
  error?: string;
}

export interface McpCallResponse {
  ok: boolean;
  reply?: McpToolReply & { structuredContent?: unknown; isError?: boolean };
  error?: string;
}

export interface McpImportResult {
  list: McpListResponse;
}

export function mcpList(): Promise<McpListResponse> {
  return invoke<McpListResponse>("mcp_list");
}

export function mcpSaveServer(input: McpSaveInput): Promise<McpListResponse> {
  return invoke<McpListResponse>("mcp_save_server", { input });
}

export function mcpToggleServer(id: string, on: boolean): Promise<McpListResponse> {
  return invoke<McpListResponse>("mcp_toggle_server", { id, on });
}

export function mcpToggleTool(
  id: string,
  tool: string,
  on: boolean,
): Promise<McpListResponse> {
  return invoke<McpListResponse>("mcp_toggle_tool", { id, tool, on });
}

export function mcpRemoveServer(id: string): Promise<McpListResponse> {
  return invoke<McpListResponse>("mcp_remove_server", { id });
}

export function mcpCheckServer(id: string): Promise<McpListResponse> {
  return invoke<McpListResponse>("mcp_check_server", { id });
}

export function mcpServerReady(serverId: string, tool: string): Promise<McpServerReady> {
  return invoke<McpServerReady>("mcp_server_ready", { serverId, tool });
}

export function mcpCall(input: {
  callId: string;
  serverId: string;
  tool: string;
  arguments: Record<string, unknown>;
  timeoutMs: number;
}): Promise<McpCallResponse> {
  return invoke<McpCallResponse>("mcp_call", {
    request: {
      callId: input.callId,
      serverId: input.serverId,
      tool: input.tool,
      arguments: input.arguments,
      timeoutMs: input.timeoutMs,
    },
  });
}

export function mcpCancelCall(callId: string): Promise<void> {
  return invoke<void>("mcp_cancel_call", { callId });
}

export function mcpImportCandidates(): Promise<{ candidates: McpImportCandidate[] }> {
  return invoke<{ candidates: McpImportCandidate[] }>("mcp_import_candidates");
}

export function mcpImportServers(importIds: string[]): Promise<McpImportResult> {
  return invoke<McpImportResult>("mcp_import_servers", { importIds });
}

export function mcpSignIn(
  id: string,
  clientId?: string,
  clientSecret?: string,
): Promise<McpListResponse> {
  return invoke<McpListResponse>("mcp_sign_in", {
    id,
    clientId: clientId ?? null,
    clientSecret: clientSecret ?? null,
  });
}

export function mcpCancelSignIn(id: string): Promise<void> {
  return invoke<void>("mcp_cancel_sign_in", { id });
}

export function mcpSignOut(id: string): Promise<McpListResponse> {
  return invoke<McpListResponse>("mcp_sign_out", { id });
}

export type { McpImportCandidate as McpCandidate };
