import { helperGuide, toolsGuide } from "./tools/guide";
import { MCP_GUIDE_LINE } from "./mcp";
import type { Conversation } from "./types";

/** The exact folder instructions prompt for an about.md, or null when empty. */
export function aboutPrompt(text: string): string | null {
  if (text.trim().length === 0) return null;
  return `Instructions for this folder (from about.md):\n\n${text.trimEnd()}`;
}

/** The provider system text: tools guide, skills, memory, then folder instructions. */
export function systemText(
  guide?: string,
  memory?: string,
  about?: string,
  skills?: string,
): string | null {
  const parts: string[] = [];
  if (typeof guide === "string" && guide.length > 0) parts.push(guide);
  if (typeof skills === "string" && skills.length > 0) parts.push(skills);
  if (typeof memory === "string" && memory.length > 0) parts.push(memory);
  if (typeof about === "string" && about.length > 0) parts.push(about);
  return parts.length === 0 ? null : parts.join("\n\n");
}

/** The complete system text for one call: guide when tools are sent, then memory, then about. */
export function conversationSystemText(
  conversation: Conversation,
  toolsSent: boolean,
): string | undefined {
  if (conversation.system !== undefined) {
    return conversation.system.length > 0 ? conversation.system : undefined;
  }
  const toolsOn = toolsSent && conversation.tools?.files === true;
  const baseGuide =
    conversation.helper === true
      ? helperGuide(conversation.tools?.web === true && toolsSent)
      : toolsOn
        ? toolsGuide(
            conversation.projectName ?? "",
            conversation.tools?.vision === true,
            conversation.tools?.delegate === true,
            conversation.links ?? [],
          )
        : undefined;
  const mcpSent =
    toolsOn &&
    conversation.helper !== true &&
    conversation.mcp !== undefined &&
    conversation.mcp.count > 0;
  const guide =
    baseGuide === undefined
      ? undefined
      : mcpSent
        ? `${baseGuide}\n\n${MCP_GUIDE_LINE}`
        : baseGuide;
  const skills =
    toolsOn && conversation.helper !== true ? conversation.skills?.text : undefined;
  return (
    systemText(guide, conversation.memory?.text, conversation.about?.text, skills) ?? undefined
  );
}
