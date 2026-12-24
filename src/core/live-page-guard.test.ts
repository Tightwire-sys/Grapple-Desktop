import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

function guardScript(): string {
  const source = readFileSync("src-tauri/src/live_page.rs", "utf8");
  const start = source.indexOf('const GUARD_SCRIPT: &str = r#"');
  if (start === -1) throw new Error("No GUARD_SCRIPT");
  const bodyStart = start + 'const GUARD_SCRIPT: &str = r#"'.length;
  const end = source.indexOf('"#;', bodyStart);
  if (end === -1) throw new Error("GUARD_SCRIPT has no end");
  return source.slice(bodyStart, end);
}

function runGuard(topIsSelf: boolean) {
  const listeners: string[] = [];
  const windowObject: Record<string, unknown> = {
    document: { baseURI: "page://live/tok/p/page.html" },
    addEventListener: (name: string) => {
      listeners.push(name);
    },
  };
  windowObject.top = topIsSelf ? windowObject : { postMessage: () => {} };
  windowObject.parent = windowObject.top;
  const context: Record<string, unknown> = {
    window: windowObject,
    document: windowObject.document,
    URL,
    parent: windowObject.parent,
    addEventListener: windowObject.addEventListener,
  };
  runInNewContext(guardScript(), context);
  return { windowObject, listeners };
}

describe("stage 88: the page guard script's storage", () => {
  it("contains the PM's storage polyfill, first comment line aside", () => {
    const reference = readFileSync(
      "docs/prototypes/live-pages/storage.js",
      "utf8",
    )
      .split("\n")
      .slice(1)
      .join("\n");
    expect(guardScript().includes(reference)).toBe(true);
  });

  it("gives the page's frame in-memory localStorage and session storage", () => {
    const { windowObject, listeners } = runGuard(false);
    const storage = windowObject.localStorage as Record<string, unknown> & {
      getItem(key: string): string | null;
      setItem(key: string, value: unknown): void;
      removeItem(key: string): void;
      clear(): void;
      key(index: number): string | null;
      length: number;
    };
    expect(storage.getItem("missing")).toBeNull();
    storage.setItem("n", 5);
    expect(storage.getItem("n")).toBe("5");
    storage.setItem("flag", true);
    expect(storage.flag).toBe("true");
    storage.byProperty = "value";
    expect(storage.getItem("byProperty")).toBe("value");
    expect("byProperty" in storage).toBe(true);
    expect(Object.keys(storage)).toContain("byProperty");
    expect(storage.length).toBe(3);
    expect(storage.key(0)).toBe("n");
    expect(storage.key(9)).toBeNull();
    delete storage.flag;
    expect("flag" in storage).toBe(false);
    storage.removeItem("n");
    expect(storage.getItem("n")).toBeNull();
    storage.clear();
    expect(storage.length).toBe(0);
    expect(storage.key(0)).toBeNull();

    const sessionKey = "session" + "Storage";
    const session = windowObject[sessionKey] as typeof storage;
    storage.setItem("only-local", "1");
    expect(session.getItem("only-local")).toBeNull();
    expect(listeners).toEqual(expect.arrayContaining(["click", "keydown"]));
  });

  it("leaves the top wrapper's storage alone and stops there", () => {
    const { windowObject, listeners } = runGuard(true);
    expect(windowObject.localStorage).toBeUndefined();
    expect(windowObject["session" + "Storage"]).toBeUndefined();
    expect(listeners).toEqual([]);
  });
});
