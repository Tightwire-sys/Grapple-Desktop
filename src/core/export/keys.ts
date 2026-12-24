const SK_PATTERN =
  /sk-(?:ant|or|proj)-[A-Za-z0-9_-]{20,}|(?<![A-Za-z0-9_])sk-[A-Za-z0-9_-]{20,}/g;
const GITHUB_PATTERN =
  /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})/g;
const SLACK_PATTERN = /(?<![A-Za-z0-9_])xox[abprs]-[A-Za-z0-9-]{20,}/g;
const AWS_PATTERN = /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g;
const GOOGLE_PATTERN = /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9])/g;
const BEARER_PATTERN = /Bearer [A-Za-z0-9._~+/=-]{20,}/gi;

const PRIVATE_BEGIN = "-----BEGIN ";
const PRIVATE_END = "-----END ";

function isPrivateKeyLabel(label: string): boolean {
  return /^[A-Z0-9 ]*PRIVATE KEY$/.test(label);
}

function hidePrivateKeyBlocks(text: string): { text: string; count: number } {
  if (!text.includes(PRIVATE_BEGIN)) return { text, count: 0 };
  let out = "";
  let pos = 0;
  let search = 0;
  let count = 0;
  const missing = new Set<string>();
  for (;;) {
    const beginAt = text.indexOf(PRIVATE_BEGIN, search);
    if (beginAt === -1) {
      out += text.slice(pos);
      break;
    }
    const labelEnd = text.indexOf("-----", beginAt + PRIVATE_BEGIN.length);
    if (labelEnd === -1) {
      out += text.slice(pos);
      break;
    }
    const label = text.slice(beginAt + PRIVATE_BEGIN.length, labelEnd);
    const headerEnd = labelEnd + 5;
    if (!isPrivateKeyLabel(label)) {
      search = headerEnd;
      continue;
    }
    if (missing.has(label)) {
      search = headerEnd;
      continue;
    }
    const endToken = `${PRIVATE_END}${label}-----`;
    const endAt = text.indexOf(endToken, headerEnd);
    if (endAt === -1) {
      missing.add(label);
      search = headerEnd;
      continue;
    }
    out += `${text.slice(pos, beginAt)}[key hidden]`;
    count += 1;
    pos = endAt + endToken.length;
    search = pos;
  }
  return { text: out, count };
}

function replaceAll(text: string, pattern: RegExp): { text: string; count: number } {
  let count = 0;
  const next = text.replace(pattern, () => {
    count += 1;
    return "[key hidden]";
  });
  return { text: next, count };
}

/** Hide anything that looks like a key, and say how many were hidden. */
export function hideKeys(text: string): { text: string; count: number } {
  let current = text;
  let count = 0;
  const block = hidePrivateKeyBlocks(current);
  current = block.text;
  count += block.count;
  for (const pattern of [
    SK_PATTERN,
    GITHUB_PATTERN,
    SLACK_PATTERN,
    AWS_PATTERN,
    GOOGLE_PATTERN,
    BEARER_PATTERN,
  ]) {
    const next = replaceAll(current, pattern);
    current = next.text;
    count += next.count;
  }
  return { text: current, count };
}
