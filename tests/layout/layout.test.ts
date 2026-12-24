import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import type { Browser, BrowserContext } from "playwright";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";
import {
  LAYOUT_AUDIT_WORKERS,
  SIZES,
  PANES,
  THEMES,
  STATES,
  MAIN_STATES,
  THEMED_SETTINGS_STATES,
  openHarness,
  setTheme,
  reachState,
  cleanupState,
  auditNow,
  longNameProblems,
  trashNameProblems,
  tabProblems,
  chatScrollGapProblems,
  replyHoverProblems,
  newTabRowProblems,
  newTabDraftProblems,
  configureStates,
} from "./states";

let server: ViteDevServer;
let browser: Browser;
let baseUrl = "";

beforeAll(async () => {
  const executable = chromium.executablePath();
  if (!existsSync(executable)) {
    throw new Error("Run: npx playwright install chromium");
  }
  try {
    browser = await chromium.launch({ headless: true });
  } catch {
    throw new Error("Run: npx playwright install chromium");
  }
  server = await createServer({
    root: process.cwd(),
    configFile: false,
    plugins: [react()],
    logLevel: "error",
    server: {
      host: "127.0.0.1",
      port: 0,
      strictPort: false,
      watch: { ignored: ["**/src-tauri/target/**"] },
    },
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === "string") {
    throw new Error("Vite did not report a port");
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
  configureStates(baseUrl);
});

afterAll(async () => {
  await browser?.close();
  await server?.close();
});

describe("stage 64 fix round: the layout audit", () => {
  it("reports no problems across every size, theme, pane setting and state", async () => {
    const problems: string[] = [];
    let checked = 0;
    const combinations = SIZES.flatMap((size) => PANES.map((panes) => ({ size, panes })));
    let next = 0;
    async function worker(): Promise<void> {
      for (;;) {
        const index = next;
        next += 1;
        const combination = combinations[index];
        if (combination === undefined) return;
        const { size, panes } = combination;
        const context: BrowserContext = await browser.newContext({
          viewport: { width: size.width, height: size.height },
          deviceScaleFactor: 1,
          reducedMotion: "reduce",
        });
        try {
          const page = await context.newPage();
          const record = async (
            theme: "dark" | "light",
            state: (typeof STATES)[number],
          ): Promise<void> => {
            const found = [...(await auditNow(page)), ...(await longNameProblems(page))];
            checked += 1;
            for (const problem of found) {
              problems.push(
                `${size.width}×${size.height} ${panes} ${theme} ${state}: ${problem.rule} — ${problem.where} — ${problem.detail}`,
              );
            }
            if (state === "Home, Trash with a 120-character name") {
              for (const problem of await trashNameProblems(page)) {
                problems.push(
                  `${size.width}×${size.height} ${panes} ${theme} ${state}: ${problem.rule} — ${problem.where} — ${problem.detail}`,
                );
              }
            }
            if (state === "Twelve tabs, with long names") {
              for (const problem of await tabProblems(page)) {
                problems.push(
                  `${size.width}×${size.height} ${panes} ${theme} ${state}: ${problem.rule} — ${problem.where} — ${problem.detail}`,
                );
              }
            }
            if (state === "Chat scroll after a short reply") {
              for (const problem of await chatScrollGapProblems(page)) {
                problems.push(
                  `${size.width}×${size.height} ${panes} ${theme} ${state}: ${problem.rule} — ${problem.where} — ${problem.detail}`,
                );
              }
            }
            if (state === "Reply under the pointer") {
              for (const problem of await replyHoverProblems(page)) {
                problems.push(
                  `${size.width}×${size.height} ${panes} ${theme} ${state}: ${problem.rule} — ${problem.where} — ${problem.detail}`,
                );
              }
            }
          };
          const setupTheme = async (wanted: "dark" | "light"): Promise<void> => {
            await page.evaluate((theme) => {
              document.documentElement.dataset.theme = theme;
            }, wanted);
            await page.evaluate(() => document.fonts.ready);
          };
          await openHarness(page, panes);
          for (const state of MAIN_STATES) {
            await reachState(page, state, panes, "dark");
            await record("dark", state);
            if (!THEMED_SETTINGS_STATES.has(state)) {
              await setupTheme("light");
              await record("light", state);
              await setupTheme("dark");
            }
            await cleanupState(page, state);
          }
          await setTheme(page, "light");
          for (const state of MAIN_STATES) {
            if (!THEMED_SETTINGS_STATES.has(state)) continue;
            await reachState(page, state, panes, "light");
            await record("light", state);
            await cleanupState(page, state);
          }
          await reachState(page, "Onboarding step 1", panes, "dark");
          await record("dark", "Onboarding step 1");
          await setupTheme("light");
          await record("light", "Onboarding step 1");
          await setupTheme("dark");
          await reachState(
            page,
            'Onboarding step 2, with Ollama missing and "Other providers" open',
            panes,
            "dark",
          );
          await record(
            "dark",
            'Onboarding step 2, with Ollama missing and "Other providers" open',
          );
          await setupTheme("light");
          await record(
            "light",
            'Onboarding step 2, with Ollama missing and "Other providers" open',
          );
        } finally {
          await context.close();
        }
      }
    }
    await Promise.all(
      Array.from({ length: LAYOUT_AUDIT_WORKERS }, () => worker()),
    );
    expect(checked).toBe(SIZES.length * PANES.length * THEMES.length * STATES.length);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("stage 73 fix round 2: long names slide linearly", () => {
  it("slides every seeded long name linearly on hover", async () => {
    const context: BrowserContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
    });
    const problems: string[] = [];
    let checked = 0;
    try {
      const page = await context.newPage();
      await openHarness(page, "default");
      const states: Array<(typeof STATES)[number]> = [
        "Home, root",
        "Home, long-named folder",
        "Home, Trash with a 120-character name",
        "New tab, focused with 11 chat tabs",
        "Twelve tabs, with long names",
        "Tooled chat, all steps open",
        "File open in the right pane",
        "Linked folder with long files",
        "Receipt with attachments, narrow pane",
        "Prompt box with three file cards and an image",
      ];
      for (const state of states) {
        await reachState(page, state, "default", "dark");
        const handles = await page.$$(".rd-ovf");
        for (const handle of handles) {
          const info = await handle.evaluate((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width <= 1 || rect.height <= 1) return null;
            const style = getComputedStyle(el);
            if (style.display === "none" || style.visibility === "hidden") return null;
            const text = (el.textContent ?? "").trim();
            if (text.length < 80) return null;
            return { text };
          });
          if (info === null) continue;
          const host = (
            await handle.evaluateHandle(
              (el) =>
                el.closest(
                  ".rd-row, .rd-frow, .rd-gitem, .rd-tile, .t-icon, .rd-tab, .rd-note-row, .rd-attach, .t-chat-head",
                ) ?? el,
            )
          ).asElement();
          if (host === null) continue;
          await host.hover();
          await handle.evaluate(async (el) => {
            for (let index = 0; index < 20 && el.getAttribute("data-ovf") !== "true"; index += 1) {
              await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            }
          });
          const result = await handle.evaluate((el) => {
            const inner = el.querySelector<HTMLElement>(".rd-ovf-in");
            const style = inner === null ? null : getComputedStyle(inner);
            return {
              ovf: el.getAttribute("data-ovf"),
              name: style?.animationName ?? "",
              timing: style?.animationTimingFunction ?? "",
            };
          });
          checked += 1;
          if (result.ovf !== "true") {
            problems.push(`${state}: "${info.text.slice(0, 40)}" has data-ovf=${result.ovf}`);
          }
          if (result.name !== "rd-ovf-even") {
            problems.push(
              `${state}: "${info.text.slice(0, 40)}" hover animation-name is "${result.name}"`,
            );
          }
          if (result.timing !== "linear") {
            problems.push(
              `${state}: "${info.text.slice(0, 40)}" hover timing is "${result.timing}"`,
            );
          }
        }
        await cleanupState(page, state);
      }
    } finally {
      await context.close();
    }
    expect(checked).toBeGreaterThan(0);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

describe("stage 86 fix round: the Remove confirm sits above Settings", () => {
  it("puts the confirm's Remove button at the center of its own hit area", async () => {
    const context: BrowserContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await openHarness(page, "default");
      await reachState(page, "MCP server open, with long names", "default", "dark");
      await page.evaluate(() => {
        const button = [
          ...document.querySelectorAll<HTMLElement>(".rd-sbody[data-page='mcp'] button"),
        ].find((item) => item.textContent?.trim() === "Remove");
        if (!button) throw new Error("Missing Remove button");
        button.click();
      });
      await page.waitForFunction(() => Boolean(document.querySelector(".confirm-card")));
      const result = await page.evaluate(() => {
        const button = [
          ...document.querySelectorAll<HTMLElement>(".confirm-card button"),
        ].find((item) => item.textContent?.trim() === "Remove");
        if (!button) return { ok: false, where: "missing confirm Remove button" };
        const rect = button.getBoundingClientRect();
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return {
          ok: hit === button || button.contains(hit),
          where: hit === null ? "null" : `${hit.tagName}.${hit.className}`,
        };
      });
      expect(result.ok, result.where).toBe(true);
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector(".confirm-card"));
    } finally {
      await context.close();
    }
  });
});

describe("stage 82 fix round: the New tab page", () => {
  it("keeps Throw on the same row as + at box widths 670 to 690 px", async () => {
    const context: BrowserContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await openHarness(page, "default");
      const model = await page.evaluate(
        () =>
          document
            .querySelector<HTMLElement>(".tab-panel:not([hidden]) .rd-newtab .t-model")
            ?.textContent?.trim() ?? "",
      );
      expect(model).toContain("Claude Haiku 5.5");
      const effort = await page.evaluate(
        () =>
          document
            .querySelector<HTMLElement>(
              ".tab-panel:not([hidden]) .rd-newtab .rd-effort-level",
            )
            ?.textContent?.trim() ?? "",
      );
      expect(effort).toBe("Default");
      const problems = await newTabRowProblems(page);
      expect(problems, problems.join("\n")).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it("loads a saved New tab draft without moving focus into the box", async () => {
    const context: BrowserContext = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 1,
      reducedMotion: "reduce",
    });
    try {
      const page = await context.newPage();
      await openHarness(page, "default", { newTabDraft: "Saved New tab draft" });
      await page.waitForFunction(() => {
        const editor = document.querySelector<HTMLElement>(
          '.tab-panel:not([hidden]) .rd-newtab .t-composer-input',
        );
        return editor?.textContent?.includes("Saved New tab draft") ?? false;
      });
      const problems = await newTabDraftProblems(page);
      expect(problems, problems.join("\n")).toEqual([]);
    } finally {
      await context.close();
    }
  });
});
