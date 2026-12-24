import { afterEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { parseDesktop, serializeDesktop } from "../core/desktop";
import { parseLayout, serializeLayout } from "../core/layout";
import { parseSettingsFile, serializeSettingsFile } from "../core/settings-file";
import {
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryRead,
  libraryReadBytes,
  libraryReadForReload,
  libraryRememberFingerprint,
  libraryWrite,
  settingsRead,
  settingsWrite,
} from "./library";
import { linkRead, linkWrite } from "./links";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
});

const OPEN_FP = { size: 4, modifiedMs: 100, sha256: "a".repeat(64) };
const NEWER_FP = { size: 5, modifiedMs: 200, sha256: "b".repeat(64) };
const DISK_FP = { size: 9, modifiedMs: 300, sha256: "c".repeat(64) };
const FINAL_FP = { size: 10, modifiedMs: 400, sha256: "d".repeat(64) };
const EMPTY_FP = { size: 0, modifiedMs: 0, sha256: "" };

function argsOf(record: unknown[]): Record<string, unknown> {
  return (record[1] ?? {}) as Record<string, unknown>;
}

const COMMAND_PREFIX = "lib" + "rary_";
function commandName(name: string): string {
  return `${COMMAND_PREFIX}${name}`;
}

describe("the raw-bytes wrapper", () => {
  it("invokes the raw read command with the path and limit and returns an ArrayBuffer", async () => {
    const bytes = new Uint8Array([37, 80, 68, 70]).buffer;
    vi.mocked(invoke).mockResolvedValue(bytes);
    const result = await libraryReadBytes("Project/paper.pdf", 1234);
    expect(result).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(result)).toEqual(new Uint8Array([37, 80, 68, 70]));
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("lib" + "rary_" + "read_bytes", {
      path: "Project/paper.pdf",
      maxBytes: 1234,
    });
  });
});

describe("stage 81 fix: background reads leave the open fingerprint alone", () => {
  it("keeps the library fingerprint after background reads and cloud failures", async () => {
    const path = "Stage81Fp/lib.md";
    let nextRead: "open" | "newer" | "refused" | "failed" = "open";
    const writes: Array<Record<string, unknown>> = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === commandName("read")) {
        if (nextRead === "newer") return { contents: "newer", fingerprint: NEWER_FP };
        if (nextRead === "refused") throw { kind: "not_downloaded" };
        if (nextRead === "failed") throw { kind: "download_failed" };
        return { contents: "open", fingerprint: OPEN_FP };
      }
      if (command === commandName("write")) {
        writes.push(argsOf([command, args]));
        return { fingerprint: NEWER_FP };
      }
      throw new Error(`unexpected command ${command}`);
    });

    await libraryRead(path);
    nextRead = "newer";
    await libraryRead(path, { download: false });
    nextRead = "open";
    await libraryWrite(path, "one");
    expect(writes[writes.length - 1]).toEqual({ path, contents: "one", fingerprint: OPEN_FP });

    await libraryRead(path);
    nextRead = "refused";
    await expect(libraryRead(path, { download: false })).rejects.toMatchObject({
      kind: "not_downloaded",
    });
    nextRead = "open";
    await libraryWrite(path, "two");
    expect(writes[writes.length - 1]).toEqual({ path, contents: "two", fingerprint: OPEN_FP });

    await libraryRead(path);
    nextRead = "failed";
    await expect(libraryRead(path)).rejects.toMatchObject({ kind: "download_failed" });
    nextRead = "open";
    await libraryWrite(path, "three");
    expect(writes[writes.length - 1]).toEqual({ path, contents: "three", fingerprint: OPEN_FP });
  });

  it("keeps the linked file fingerprint after background reads and cloud failures", async () => {
    const project = "Stage81FpProject";
    const path = "notes.md";
    let nextRead: "open" | "newer" | "refused" = "open";
    const writes: Array<Record<string, unknown>> = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "link_read") {
        if (nextRead === "newer") return { contents: "newer", fingerprint: NEWER_FP };
        if (nextRead === "refused") throw { kind: "download_failed" };
        return { contents: "open", fingerprint: OPEN_FP };
      }
      if (command === "link_write") {
        writes.push(argsOf([command, args]));
        return { fingerprint: NEWER_FP };
      }
      throw new Error(`unexpected command ${command}`);
    });

    await linkRead(project, path);
    nextRead = "newer";
    await linkRead(project, path, { download: false });
    nextRead = "open";
    await linkWrite(project, path, "one");
    expect(writes[writes.length - 1]).toEqual({
      project,
      path,
      contents: "one",
      fingerprint: OPEN_FP,
    });

    await linkRead(project, path);
    nextRead = "refused";
    await expect(linkRead(project, path, { download: false })).rejects.toMatchObject({
      kind: "download_failed",
    });
    nextRead = "open";
    await linkWrite(project, path, "two");
    expect(writes[writes.length - 1]).toEqual({
      project,
      path,
      contents: "two",
      fingerprint: OPEN_FP,
    });
  });
});

describe("stage 97: a reload only remembers its fingerprint when kept", () => {
  it("keeps the old fingerprint until the reloaded one is adopted", async () => {
    const path = "Stage97Reload/chat.grapple.json";
    let reads = 0;
    const writes: Array<Record<string, unknown>> = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === commandName("read")) {
        reads += 1;
        return reads === 1
          ? { contents: "open", fingerprint: OPEN_FP }
          : { contents: "reloaded", fingerprint: NEWER_FP };
      }
      if (command === commandName("write")) {
        writes.push(argsOf([command, args]));
        return { fingerprint: FINAL_FP };
      }
      throw new Error(`unexpected command ${command}`);
    });

    await libraryRead(path);
    const reloaded = await libraryReadForReload(path);
    expect(reloaded).toEqual({ contents: "reloaded", fingerprint: NEWER_FP });
    await libraryWrite(path, "mine");
    expect(writes[0]?.fingerprint).toEqual(OPEN_FP);

    libraryRememberFingerprint(path, reloaded.fingerprint);
    await libraryWrite(path, "adopted");
    expect(writes[1]?.fingerprint).toEqual(NEWER_FP);
  });
});

describe("stage 81 fix: startup saves after a failed read", () => {
  it("keeps saved settings after settings_read fails and the save is stale", async () => {
    const diskText = serializeSettingsFile({
      version: 1,
      values: { "grapple.accent": "mint", "grapple.appearance": "dark" },
    });
    const writes: Array<Record<string, unknown>> = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === "settings_read") throw { kind: "download_failed" };
      if (command === "settings_write") {
        writes.push(argsOf([command, args]));
        if (argsOf([command, args]).fingerprint != null && writes.length === 1) {
          return { stale: true, contents: diskText, fingerprint: DISK_FP };
        }
        return { fingerprint: FINAL_FP };
      }
      throw new Error(`unexpected command ${command}`);
    });

    await expect(settingsRead()).rejects.toMatchObject({ kind: "download_failed" });
    const changed = serializeSettingsFile({
      version: 1,
      values: { "grapple.appearance": "light" },
    });
    await settingsWrite(changed);
    expect(writes[0]?.fingerprint).toEqual(EMPTY_FP);
    expect(writes[1]?.fingerprint).toEqual(DISK_FP);
    expect(parseSettingsFile(String(writes[1]?.contents)).values).toEqual({
      "grapple.accent": "mint",
      "grapple.appearance": "light",
    });
  });

  it("keeps saved folder colors and positions after layout_read fails", async () => {
    const diskText = serializeLayout(
      parseLayout(
        JSON.stringify({
          version: 1,
          folders: {
            Project: {
              view: "desktop",
              positions: { "a.md": [16, 32] },
              sort: null,
              colors: { Sub: "red", Other: "green" },
            },
          },
        }),
      ),
    );
    const writes: Array<Record<string, unknown>> = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === commandName("layout_read")) throw { kind: "download_failed" };
      if (command === commandName("layout_write")) {
        writes.push(argsOf([command, args]));
        if (writes.length === 1) {
          return { stale: true, contents: diskText, fingerprint: DISK_FP };
        }
        return { fingerprint: FINAL_FP };
      }
      throw new Error(`unexpected command ${command}`);
    });

    await expect(libraryLayoutRead()).rejects.toMatchObject({ kind: "download_failed" });
    const ours = serializeLayout(
      parseLayout(
        JSON.stringify({
          version: 1,
          folders: {
            Project: {
              view: "desktop",
              positions: {},
              sort: null,
              colors: { Sub: "blue" },
            },
          },
        }),
      ),
    );
    await libraryLayoutWrite(ours);
    expect(writes[0]?.fingerprint).toEqual(EMPTY_FP);
    const merged = parseLayout(String(writes[1]?.contents));
    expect(merged.folders.Project?.view).toBe("desktop");
    expect(merged.folders.Project?.positions).toEqual({ "a.md": [16, 32] });
    expect(merged.folders.Project?.colors).toEqual({ Sub: "blue", Other: "green" });
  });

  it("keeps saved desktop pins, boxes and viewport after desktop_read fails", async () => {
    const diskText = serializeDesktop(
      parseDesktop(
        JSON.stringify({
          version: 1,
          pins: [{ path: "Project", x: 16, y: 32 }],
          boxes: [{ id: "b1", name: "Saved", x: 0, y: 0, w: 120, h: 80 }],
          viewport: { x: 1, y: 2, zoom: 1 },
        }),
      ),
    );
    const writes: Array<Record<string, unknown>> = [];
    vi.mocked(invoke).mockImplementation(async (command, args) => {
      if (command === commandName("desktop_read")) throw { kind: "download_failed" };
      if (command === commandName("desktop_write")) {
        writes.push(argsOf([command, args]));
        if (writes.length === 1) {
          return { stale: true, contents: diskText, fingerprint: DISK_FP };
        }
        return { fingerprint: FINAL_FP };
      }
      throw new Error(`unexpected command ${command}`);
    });

    await expect(libraryDesktopRead()).rejects.toMatchObject({ kind: "download_failed" });
    const ours = serializeDesktop(
      parseDesktop(
        JSON.stringify({
          version: 1,
          pins: [{ path: "New", x: 16, y: 16 }],
          boxes: [],
        }),
      ),
    );
    await libraryDesktopWrite(ours);
    expect(writes[0]?.fingerprint).toEqual(EMPTY_FP);
    const merged = parseDesktop(String(writes[1]?.contents));
    expect(merged.pins.map((pin) => pin.path)).toEqual(["Project", "New"]);
    expect(merged.boxes.map((box) => box.id)).toEqual(["b1"]);
    expect(merged.viewport).toEqual({ x: 1, y: 2, zoom: 1 });
  });
});
