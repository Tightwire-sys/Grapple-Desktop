import React from "react";
import ReactDOM from "react-dom/client";
import App from "../../src/ui/App";
import { ReplyDepsProvider } from "../../src/ui/reply-deps";
import type { ReplyDeps } from "../../src/core/run-reply";
import type { SendEvent, SendRequest } from "../../src/core/providers/send-events";
import "@fontsource/figtree/latin-400.css";
import "@fontsource/figtree/latin-500.css";
import "@fontsource/figtree/latin-600.css";
import "@fontsource/figtree/latin-700.css";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "katex/dist/katex.min.css";
import "../../src/ui/styles/tokens.css";
import "../../src/ui/styles/readout.css";
import { installMockIpc } from "./mock-ipc";
import type { PaneMode } from "./mock-ipc";
import { markStartupPlayedForTest } from "../../src/ui/pixels/StartupOverlay";

const params = new URLSearchParams(window.location.search);
const panesParam = params.get("panes");
const panes: PaneMode = panesParam === "min" || panesParam === "max" ? panesParam : "default";
installMockIpc({ panes });
markStartupPlayedForTest();

const encoder = new TextEncoder();
const DOC_MARKDOWN = [
  "# Sleep and memory: study guide",
  "",
  "Three questions carry the whole review.",
  "",
].join("\n");

function anthropicStream(text: string): string {
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_LAYOUT","usage":{"input_tokens":10}}}\n\n',
    'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":${JSON.stringify(text)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function toolStream(name: string, input: unknown): string {
  const json = JSON.stringify(input);
  return [
    'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_LAYOUT","usage":{"input_tokens":10}}}\n\n',
    `event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"toolu_LAYOUT","name":${JSON.stringify(name)},"input":{}}}\n\n`,
    `event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":${JSON.stringify(json)}}}\n\n`,
    'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":4}}\n\n',
    'event: message_stop\ndata: {"type":"message_stop"}\n\n',
  ].join("");
}

function lastMessageText(body: string): string {
  try {
    const parsed = JSON.parse(body) as {
      messages?: Array<{ content?: unknown }>;
    };
    const last = parsed.messages?.[parsed.messages.length - 1];
    if (last === undefined) return "";
    if (typeof last.content === "string") return last.content;
    if (Array.isArray(last.content)) {
      return last.content
        .map((part) =>
          typeof part === "object" && part !== null && "text" in part &&
          typeof (part as { text?: unknown }).text === "string"
            ? (part as { text: string }).text
            : "",
        )
        .join("\n");
    }
  } catch {
    // Not JSON; treat it as no prompt.
  }
  return "";
}

const layoutDeps: ReplyDeps = {
  now: () => new Date().toISOString(),
  sleep: async () => {},
  newId: () => crypto.randomUUID(),
  send: async (request: SendRequest, onEvent: (event: SendEvent) => void) => {
    onEvent({ type: "request", url: request.url, headers: request.headers, body: request.body });
    onEvent({ type: "head", status: 200, requestId: "req_LAYOUT" });
    const last = lastMessageText(request.body);
    if (last.includes("Hold it open")) {
      const opening = [
        'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_HOLD","usage":{"input_tokens":10}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Working"}}\n\n',
      ].join("");
      onEvent({ type: "chunk", bytes: encoder.encode(opening) });
      await new Promise<void>((resolve) => {
        (window as unknown as { __releaseLayoutSend?: () => void }).__releaseLayoutSend = resolve;
      });
      onEvent({ type: "end" });
      return;
    }
    const wantsPdf = last.includes("as a PDF");
    const wantsDocument = !wantsPdf && last.includes("Make a study guide document");
    const wantsSkill = last.includes("Make a skill card");
    const wantsMcp = last.includes("Use the issue tool");
    const body = wantsPdf
      ? toolStream("create_document", {
          path: "sleep-guide.pdf",
          content: DOC_MARKDOWN,
        })
      : wantsDocument
        ? toolStream("create_document", {
            path: "sleep-guide.docx",
            content: DOC_MARKDOWN,
          })
        : wantsMcp
          ? toolStream("mcp__issues__create_issue", {
              title: "Contact form drops attachments",
              labels: ["bug", "website"],
              body: "Files over 5 MB disappear without a message.\nSeen in Safari and Chrome.\n" +
                "This description keeps going so the card has a long scrolling input with every line kept exactly as the tool would see it. ".repeat(12),
            })
        : wantsSkill
          ? toolStream("save_skill", {
              name: "long-trip-packing",
              description:
                "Makes a packing list from a trip's length, weather and plans, and keeps it short. Use when someone asks what to pack for a long journey with several stops.",
              instructions: Array.from(
                { length: 450 },
                (_, index) =>
                  index === 0
                    ? `${index + 1}. ${"Pack one small thing for the trip and check the weather. ".repeat(5)}`
                    : `${index + 1}. Pack light and check the weather.`,
              ).join("\n"),
            })
          : anthropicStream("Done.");
    onEvent({ type: "chunk", bytes: encoder.encode(body) });
    onEvent({ type: "end" });
  },
};

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ReplyDepsProvider deps={layoutDeps}>
      <App />
    </ReplyDepsProvider>
  </React.StrictMode>,
);
