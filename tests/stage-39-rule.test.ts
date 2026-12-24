import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const fixtures = join(root, "tests/fixtures");
const FACTS = ["I write in American English.", "My defense is in April 2027."];
const PROMPT =
  "About the person you are helping (from Grapple memory):\n" +
  FACTS.map((fact) => `- ${fact}`).join("\n");

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

function collectReceipts(value: unknown, out: Array<Record<string, unknown>>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectReceipts(item, out);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = value as Record<string, unknown>;
  if (
    record.memory !== undefined &&
    typeof record.request === "object" &&
    record.request !== null &&
    typeof (record.request as { body?: unknown }).body === "string"
  ) {
    out.push(record);
  }
  for (const item of Object.values(record)) collectReceipts(item, out);
}

function sentMemory(receipt: Record<string, unknown>): unknown {
  const memory = receipt.memory as { facts?: unknown; text?: unknown };
  expect(typeof memory.facts, "memory.facts must be a number").toBe("number");
  expect(typeof memory.text, "memory.text must be a string").toBe("string");
  const body = JSON.parse((receipt.request as { body: string }).body) as {
    system?: unknown;
    messages?: Array<{ role?: unknown; content?: unknown }>;
  };
  return typeof body.system === "string"
    ? body.system
    : body.messages?.[0]?.role === "system" && typeof body.messages[0]?.content === "string"
      ? body.messages[0].content
      : null;
}

function assertMemoryMatchesBody(receipt: Record<string, unknown>): void {
  const memory = receipt.memory as { text: string };
  expect(sentMemory(receipt), "a receipt with memory must send it as system or first system message").toBe(
    memory.text,
  );
}

describe("stage 39: memory receipts are honest", () => {
  it("every receipt with memory carries that exact text in its request body", () => {
    const receipts: Array<Record<string, unknown>> = [];
    for (const file of walk(fixtures).filter((path) => path.endsWith(".json"))) {
      let value: unknown;
      try {
        value = JSON.parse(readFileSync(file, "utf8"));
      } catch {
        continue;
      }
      collectReceipts(value, receipts);
    }
    for (const receipt of receipts) assertMemoryMatchesBody(receipt);

    for (const fixture of [
      "anthropic/request-memory.json",
      "openrouter/request-memory.json",
      "ollama/request-memory.json",
    ]) {
      const body = readFileSync(join(fixtures, fixture), "utf8");
      assertMemoryMatchesBody({
        memory: { facts: FACTS.length, text: PROMPT },
        request: { body },
      });
    }
  });
});
