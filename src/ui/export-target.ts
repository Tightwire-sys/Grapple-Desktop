import type { ChatFile } from "../core/chat-file";

export interface ExportChatRequest {
  path?: string | null;
  chat?: ChatFile;
  threadId?: string;
  title?: string;
}
