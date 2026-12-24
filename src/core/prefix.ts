import { threadPath } from "./chat-file";
import type { ChatFile } from "./chat-file";
import { stableHash } from "./hash";
import { toolNamesFor } from "./tools/definitions";
import type { Conversation, Receipt, ReceiptPrefix } from "./types";

/** What the sent prefix contained on one call. */
export function prefixForConversation(conversation: Conversation, tools: boolean): ReceiptPrefix {
  const memory =
    conversation.memoryOff === true
      ? "off"
      : conversation.memory !== undefined
        ? "on"
        : "none";
  return {
    memory,
    memoryHash: memory === "on" && conversation.memory ? stableHash(conversation.memory.text) : null,
    aboutHash: conversation.about ? stableHash(conversation.about.text) : null,
    tools: tools
      ? toolNamesFor(conversation.tools?.vision === true, {
          helper: conversation.helper === true,
          delegate: conversation.tools?.delegate === true,
          skills: conversation.skills !== undefined,
          ...(conversation.mcp === undefined
            ? {}
            : { mcp: conversation.mcp.definitions }),
        })
      : [],
    ...(tools
      ? {
          skillsHash: conversation.skills
            ? stableHash(conversation.skills.text)
            : null,
          mcpHash: conversation.mcp ? conversation.mcp.hash : null,
        }
      : {}),
  };
}

/** Plain reasons the provider could not reuse its cached prefix. */
export function prefixChangeReasons(
  previous?: ReceiptPrefix,
  current?: ReceiptPrefix,
): string[] {
  if (previous === undefined || current === undefined) return [];
  const reasons: string[] = [];
  if (previous.memory === "off" && current.memory !== "off") {
    reasons.push("memory turned on");
  } else if (previous.memory !== "off" && current.memory === "off") {
    reasons.push("memory turned off");
  } else if (previous.memory !== "off" && current.memory !== "off") {
    if (previous.memoryHash !== current.memoryHash) reasons.push("memory changed");
  }
  if (
    previous.aboutHash !== undefined &&
    current.aboutHash !== undefined &&
    previous.aboutHash !== current.aboutHash
  ) {
    reasons.push("folder instructions changed");
  }
  const before = previous.tools;
  const after = current.tools;
  if (before.length > 0 && after.length === 0) {
    reasons.push("tools turned off");
  } else if (before.length === 0 && after.length > 0) {
    reasons.push("tools turned on");
  } else if (
    before.length > 0 &&
    after.length > 0 &&
    (before.length !== after.length || before.some((name, at) => name !== after[at]))
  ) {
    reasons.push("tools changed");
  }
  if (
    previous.skillsHash !== undefined &&
    current.skillsHash !== undefined &&
    previous.skillsHash !== current.skillsHash
  ) {
    reasons.push("skills changed");
  }
  if (
    previous.mcpHash !== undefined &&
    current.mcpHash !== undefined &&
    previous.mcpHash !== current.mcpHash &&
    !reasons.includes("tools changed")
  ) {
    reasons.push("tools changed");
  }
  return reasons;
}

/** The receipt sent just before this one on the same thread path. */
function previousReceiptFor(chat: ChatFile, receiptId: string): Receipt | null {
  const receipt = chat.receipts[receiptId];
  if (!receipt) return null;
  const threadId = receipt.threadId ?? chat.threads[0]?.id;
  if (threadId === undefined) return null;
  const path = threadPath(chat, threadId);
  const index = path.findIndex((message) => message.receiptId === receiptId);
  if (index === -1) return null;
  for (let at = index - 1; at >= 0; at -= 1) {
    const message = path[at];
    if (message?.role !== "assistant" || !message.receiptId) continue;
    const previous = chat.receipts[message.receiptId];
    if (previous) return previous;
  }
  return null;
}

export function prefixReasonsForReceipt(chat: ChatFile, receiptId: string): string[] {
  const current = chat.receipts[receiptId];
  if (!current) return [];
  const previous = previousReceiptFor(chat, receiptId);
  return prefixChangeReasons(previous?.prefix, current.prefix);
}
