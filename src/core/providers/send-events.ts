/** The wire shape of `send` on the Rust side, minus the key Rust adds. */
export interface SendRequest {
  sendId: string;
  provider: string;
  url: string;
  headers: [string, string][];
  body: string;
  connectTimeoutMs: number;
  idleTimeoutMs: number;
}

/** Mirrors `SendEvent` in src-tauri/src/send.rs. Chunk bytes are converted by src/ipc/send.ts. */
export type SendEvent =
  | { type: "request"; url: string; headers: [string, string][]; body: string }
  | { type: "head"; status: number; requestId: string | null }
  | { type: "chunk"; bytes: Uint8Array }
  | { type: "end" }
  | { type: "error"; error: { kind: string; message: string } };
