type EnvelopeStatus = "ok" | "truncated" | "error";

interface EnvelopeInput {
  status: EnvelopeStatus;
  meta?: string;
  code?: string;
  reason?: string;
  hint?: string;
  headers?: Record<string, string>;
  payload?: string;
}

interface ParsedResult {
  status: EnvelopeStatus;
  headers: Record<string, string>;
  meta?: string;
  code?: string;
  reason?: string;
  hint?: string;
  payload: string;
  hasSeparator: boolean;
  legacy: boolean;
}

function isStatus(value: string | undefined): value is EnvelopeStatus {
  return value === "ok" || value === "truncated" || value === "error";
}

/** A tool result as plain text: header lines, a `---` line, then the payload. */
export function formatResult(input: EnvelopeInput): string {
  const lines = [`status: ${input.status}`];
  if (input.status === "error") {
    if (input.code !== undefined) lines.push(`code: ${input.code}`);
    if (input.reason !== undefined) lines.push(`reason: ${input.reason}`);
    if (input.hint !== undefined) lines.push(`hint: ${input.hint}`);
    for (const [key, value] of Object.entries(input.headers ?? {})) {
      if (key === "status" || key === "code" || key === "reason" || key === "hint") continue;
      lines.push(`${key}: ${value}`);
    }
    return lines.join("\n");
  }
  if (input.meta !== undefined) lines.push(`meta: ${input.meta}`);
  for (const [key, value] of Object.entries(input.headers ?? {})) {
    if (key === "status" || key === "meta") continue;
    lines.push(`${key}: ${value}`);
  }
  return `${lines.join("\n")}\n---\n${input.payload ?? ""}`;
}

export function formatError(code: string, reason: string, hint?: string): string {
  return formatResult({
    status: "error",
    code,
    reason,
    ...(hint === undefined ? {} : { hint }),
  });
}

const HEADER_LINE = /^([A-Za-z][A-Za-z0-9_-]*): ?(.*)$/;

/** Reads an envelope; an old plain-string result comes back as legacy text. */
export function parseResult(content: string): ParsedResult {
  if (!content.startsWith("status: ")) {
    return {
      status: "ok",
      headers: {},
      payload: content,
      hasSeparator: false,
      legacy: true,
    };
  }
  let headerText = content;
  let payload = "";
  let hasSeparator = false;
  const separator = content.indexOf("\n---\n");
  if (separator !== -1) {
    headerText = content.slice(0, separator);
    payload = content.slice(separator + 5);
    hasSeparator = true;
  } else if (content.endsWith("\n---")) {
    headerText = content.slice(0, -4);
    hasSeparator = true;
  }
  const headers: Record<string, string> = {};
  let current: string | null = null;
  for (const line of headerText.split("\n")) {
    const match = HEADER_LINE.exec(line);
    if (match !== null && (current === null || line.startsWith(`${match[1]}:`))) {
      const key = match[1]!;
      headers[key] = match[2] ?? "";
      current = key;
    } else if (current !== null) {
      headers[current] = `${headers[current] ?? ""}\n${line}`;
    }
  }
  const status = isStatus(headers.status) ? headers.status : "ok";
  const { status: _status, ...rest } = headers;
  return {
    status,
    headers: rest,
    ...(rest.meta === undefined ? {} : { meta: rest.meta }),
    ...(rest.code === undefined ? {} : { code: rest.code }),
    ...(rest.reason === undefined ? {} : { reason: rest.reason }),
    ...(rest.hint === undefined ? {} : { hint: rest.hint }),
    payload,
    hasSeparator,
    legacy: false,
  };
}
