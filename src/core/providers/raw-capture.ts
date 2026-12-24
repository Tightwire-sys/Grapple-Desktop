import { RECEIPT_RAW_MAX_BYTES } from "../config";

interface RawCapture {
  /** Add response bytes; anything past the cap is dropped and marks it truncated. */
  push(bytes: Uint8Array): void;
  /** The kept bytes decoded as UTF-8. */
  text(): string;
  truncated: boolean;
  reset(): void;
}

/** Keeps the first RECEIPT_RAW_MAX_BYTES response bytes for a failed call's receipt. */
export function createRawCapture(maxBytes: number = RECEIPT_RAW_MAX_BYTES): RawCapture {
  let chunks: Uint8Array[] = [];
  let kept = 0;
  let truncated = false;

  return {
    push(bytes: Uint8Array): void {
      if (bytes.length === 0) return;
      const room = maxBytes - kept;
      if (room <= 0) {
        truncated = true;
        return;
      }
      if (bytes.length > room) {
        chunks.push(bytes.slice(0, room));
        kept += room;
        truncated = true;
        return;
      }
      chunks.push(bytes);
      kept += bytes.length;
    },
    text(): string {
      if (chunks.length === 0) return "";
      const all = new Uint8Array(kept);
      let at = 0;
      for (const chunk of chunks) {
        all.set(chunk, at);
        at += chunk.length;
      }
      return new TextDecoder("utf-8").decode(all);
    },
    get truncated(): boolean {
      return truncated;
    },
    reset(): void {
      chunks = [];
      kept = 0;
      truncated = false;
    },
  };
}
