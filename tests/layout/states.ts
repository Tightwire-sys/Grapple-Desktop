import type { Page } from "playwright";
import { installLayoutAudit } from "./audit";
import type { LayoutAuditProblem } from "./audit";
import { LONG_CHAT_TITLE, LONG_FOLDER, LONG_LINK, LONG_MD, LONG_THREAD_NAME } from "./mock-ipc";
import type { PaneMode } from "./mock-ipc";

export const LAYOUT_AUDIT_WORKERS = 3;
export const SIZES = [
  { width: 960, height: 640 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1200 },
] as const;
export const PANES: PaneMode[] = ["default", "min", "max"];
export const THEMES = ["dark", "light"] as const;
export const STATES = [
  "Home, root",
  "Home, long-named folder",
  "Home, folder with a conflict copy",
  "Home, Trash with a 120-character name",
  "New tab, focused with 11 chat tabs",
  "Twelve tabs, with long names",
  "Tooled chat, all steps open",
  "Cleaned tool result row",
  "Cleaned tool result panel open",
  "Summary line",
  "Summary card open",
  "Receipt with savings box",
  "Long-named chat, Threads selected",
  "Long-named chat, Memory",
  "Memory pane with four notes",
  "File open in the right pane",
  "Settings, General",
  "Settings, Models and keys",
  "Settings, Appearance",
  "Effort menu open",
  "Attach menu open",
  "Profile menu open",
  "Failed reply, out of credits",
  "Failed reply, cut off",
  "Chat with a folder-instructions cache miss",
  "Chat tab with one item in the Trash",
  "Pending document, Source",
  "Pending document, Page",
  "Pending PDF document, Page",
  "Slash menu in a chat, with long skills",
  "Slash menu on the New tab page, with long skills",
  "Receipt with attachments, narrow pane",
  "Answered aside with a long answer",
  "Latest pill",
  "Ask card with model menu open",
  "Drag over a Home folder, with the pill",
  "Prompt box with three file cards and an image",
  "Linked folders, one missing",
  "Linked folder with long files",
  "Chat scroll after a short reply",
  "Reply under the pointer",
  "Reply running, long model name",
  "Search panel, with results",
  "Search panel, with long names",
  "Settings, Skills with long names",
  "Add skills page, with long names",
  "Skill open, with long text and files",
  "Card with a long skill",
  "Settings, MCP servers",
  "MCP server open, with long names",
  "MCP form with three values",
  "MCP client ID form",
  "MCP long address",
  "MCP import page",
  "Card with a long MCP input",
  "Onboarding step 1",
  'Onboarding step 2, with Ollama missing and "Other providers" open',
] as const;
export const MAIN_STATES = STATES.filter((state) => !state.startsWith("Onboarding"));
export const THEMED_SETTINGS_STATES = new Set<string>([
  "Settings, General",
  "Settings, Appearance",
]);

let baseUrl = "";

export function configureStates(url: string): void {
  baseUrl = url;
}

export async function installedScript(page: Page): Promise<void> {
  await page.addScriptTag({ content: `(${installLayoutAudit.toString()})();` });
}

export async function isVisible(page: Page, selector: string): Promise<boolean> {
  return page.evaluate((sel) => {
    const element = document.querySelector<HTMLElement>(sel);
    if (!element) return false;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return element.getClientRects().length > 0;
  }, selector);
}

export async function waitVisible(page: Page, selector: string, timeout = 10_000): Promise<void> {
  await page.waitForFunction(
    (sel) => {
      const element = document.querySelector<HTMLElement>(sel);
      if (!element) return false;
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") return false;
      return element.getClientRects().length > 0;
    },
    selector,
    { timeout },
  );
}

export async function waitGone(page: Page, selector: string, timeout = 10_000): Promise<void> {
  await page.waitForFunction(
    (sel) => {
      const element = document.querySelector<HTMLElement>(sel);
      if (!element) return true;
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") return true;
      return element.getClientRects().length === 0;
    },
    selector,
    { timeout },
  );
}

export async function click(page: Page, selector: string): Promise<void> {
  await page.evaluate((sel) => {
    const element = document.querySelector<HTMLElement>(sel);
    if (!element) throw new Error(`Missing click target: ${sel}`);
    element.click();
  }, selector);
}

export async function clickTab(page: Page, label: string): Promise<void> {
  await page.evaluate((wanted) => {
    const tabs = [...document.querySelectorAll<HTMLElement>('.rd-top [role="tab"]')];
    const tab = tabs.find(
      (item) => (item.getAttribute("aria-label") ?? item.textContent ?? "").trim() === wanted,
    );
    if (!tab) {
      const labels = tabs.map(
        (item) => (item.getAttribute("aria-label") ?? item.textContent ?? "").trim(),
      );
      throw new Error(`Missing tab: ${wanted} (have: ${labels.join(", ")})`);
    }
    tab.click();
  }, label);
}

export async function closeMenus(page: Page): Promise<void> {
  if (await isVisible(page, ".rd-ask")) {
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await waitGone(page, ".rd-ask");
  }
  if (await isVisible(page, '[role="menu"][aria-label="Profile menu"]')) {
    await click(page, ".rd-acct");
    await waitGone(page, '[role="menu"][aria-label="Profile menu"]');
  }
  if (await isVisible(page, '[role="menu"][aria-label="Add files"]')) {
    await click(page, ".tab-panel:not([hidden]) .rd-newtab .rd-attach-plus");
    await waitGone(page, '[role="menu"][aria-label="Add files"]');
  }
  if (await isVisible(page, ".rd-effort-menu")) {
    await click(page, ".tab-panel:not([hidden]) .rd-newtab .rd-effort");
    await waitGone(page, ".rd-effort-menu");
  }
}

export async function openHarness(
  page: Page,
  panes: PaneMode,
  options: { newTabDraft?: string } = {},
): Promise<void> {
  const draftQuery =
    options.newTabDraft === undefined
      ? ""
      : `&newTabDraft=${encodeURIComponent(options.newTabDraft)}`;
  await page.goto(`${baseUrl}/tests/layout/harness.html?panes=${panes}${draftQuery}`, {
    waitUntil: "load",
  });
  await waitVisible(page, ".rd-top");
  await installedScript(page);
  await page.waitForFunction(
    () =>
      document.documentElement.dataset.theme === "dark" &&
      !document.querySelector(".startup-overlay") &&
      document.querySelectorAll(".rd-top .rd-tab").length === 12,
    undefined,
    { timeout: 15_000 },
  );
  await waitVisible(page, '.tab-panel:not([hidden]) .rd-newtab');
  await page.waitForFunction(
    () =>
      (document.querySelector(".tab-panel:not([hidden]) .rd-newtab .rd-recent-list")
        ?.querySelectorAll(".rd-row").length ?? 0) > 0,
    undefined,
    { timeout: 15_000 },
  );
  await page.evaluate(() => document.fonts.ready);
}

export async function openSetupHarness(
  page: Page,
  panes: PaneMode,
  theme: "dark" | "light",
): Promise<void> {
  await page.goto(`${baseUrl}/tests/layout/harness.html?panes=${panes}&setup=1`, {
    waitUntil: "load",
  });
  await waitVisible(page, ".rd-ob");
  await installedScript(page);
  await page.evaluate((wanted) => {
    document.documentElement.dataset.theme = wanted;
  }, theme);
  await page.evaluate(() => document.fonts.ready);
}

export async function setTheme(page: Page, theme: "dark" | "light"): Promise<void> {
  const current = await page.evaluate(() => document.documentElement.dataset.theme ?? "");
  if (current === theme) return;
  await closeMenus(page);
  await openSettingsSheet(page);
  await click(page, '.rd-snav-row[data-page="general"]');
  await waitVisible(page, '.rd-sbody[data-page="general"]');
  await page.evaluate((wanted) => {
    const buttons = [
      ...document.querySelectorAll<HTMLElement>('.rd-miniseg[aria-label="Light or dark"] button'),
    ];
    const label = wanted === "light" ? "Light" : "Dark";
    const button = buttons.find((item) => (item.textContent ?? "").trim() === label);
    if (!button) throw new Error(`Missing theme button: ${label}`);
    button.click();
  }, theme);
  await page.waitForFunction((wanted) => document.documentElement.dataset.theme === wanted, theme);
  await click(page, '.rd-sx[aria-label="Close settings"]');
  await waitGone(page, ".rd-sheet");
}

export async function openSettingsSheet(page: Page): Promise<void> {
  if (await isVisible(page, ".rd-sheet")) return;
  await closeMenus(page);
  await click(page, ".rd-acct");
  await waitVisible(page, '[role="menu"][aria-label="Profile menu"]');
  await page.evaluate(() => {
    const items = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="menu"][aria-label="Profile menu"] [role="menuitem"]',
      ),
    ];
    const settings =
      items.find((item) => item.getAttribute("aria-label") === "Settings") ??
      items.find((item) => (item.textContent ?? "").includes("Settings"));
    if (!settings) throw new Error("Missing Settings menu item");
    settings.click();
  });
  await waitVisible(page, ".rd-sheet");
}

export async function auditNow(page: Page): Promise<LayoutAuditProblem[]> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  return page.evaluate(() => {
    const fn = (
      window as unknown as { __layoutAudit?: () => LayoutAuditProblem[] }
    ).__layoutAudit;
    if (!fn) throw new Error("Layout audit is not installed");
    return fn();
  });
}

export async function longNameProblems(page: Page): Promise<LayoutAuditProblem[]> {
  return page.evaluate(() => {
    const problems: Array<{ rule: string; where: string; detail: string }> = [];
    for (const el of document.querySelectorAll<HTMLElement>(".rd-ovf")) {
      if (el.classList.contains("t-title")) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1) continue;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const text = (el.textContent ?? "").trim();
      if (text.length < 80) continue;
      if (el.getAttribute("data-ovf") !== "true") {
        problems.push({
          rule: "Long name",
          where: text.slice(0, 40),
          detail: 'Missing data-ovf="true" on a long name',
        });
      }
    }
    return problems;
  });
}

export async function reachHomeRoot(page: Page): Promise<void> {
  await click(page, ".rd-home");
  await waitVisible(page, '.tab-panel:not([hidden]) [data-testid="home-view"]');
  await page.evaluate(() => {
    const current = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-path-seg[aria-current="page"]',
    );
    if (current?.textContent?.trim() !== "Library") {
      const library = [
        ...document.querySelectorAll<HTMLElement>(".tab-panel:not([hidden]) .rd-path-seg"),
      ].find((item) => (item.textContent ?? "").trim() === "Library");
      if (!library) throw new Error("Missing Library path button");
      library.click();
    }
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector('.tab-panel:not([hidden]) .rd-files .rd-frow[data-path]')
        ?.getClientRects().length ?? 0 > 0,
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachHomeLongFolder(page: Page): Promise<void> {
  await reachHomeRoot(page);
  await page.evaluate((path) => {
    const row = document.querySelector<HTMLElement>(
      `.tab-panel:not([hidden]) .rd-files .rd-frow[data-path="${CSS.escape(path)}"]`,
    );
    if (!row) throw new Error(`Missing home row: ${path}`);
    row.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window }),
    );
  }, LONG_FOLDER);
  await page.waitForFunction(
    (path) =>
      document
        .querySelector('.tab-panel:not([hidden]) .rd-path-seg[aria-current="page"]')
        ?.textContent?.trim() === path &&
      (document.querySelector(".tab-panel:not([hidden]) .rd-files .rd-frow[data-path]")
        ?.getClientRects().length ?? 0) > 0,
    LONG_FOLDER,
    { timeout: 10_000 },
  );
}

export async function reachHomeConflictFolder(page: Page): Promise<void> {
  await reachHomeRoot(page);
  await page.evaluate(() => {
    const row = [
      ...document.querySelectorAll<HTMLElement>(
        ".tab-panel:not([hidden]) .rd-files .rd-frow[data-path]",
      ),
    ].find(
      (item) =>
        item.querySelector(".rd-frow-name > span:last-child")?.textContent?.trim() ===
        "Trip/",
    );
    if (!row) throw new Error("Missing Trip home row");
    row.dispatchEvent(
      new MouseEvent("dblclick", { bubbles: true, cancelable: true, view: window }),
    );
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-path-seg[aria-current=\"page\"]")
        ?.textContent?.trim() === "Trip" &&
      [...document.querySelectorAll<HTMLElement>(
        ".tab-panel:not([hidden]) .rd-files .rd-frow[data-path]",
      )].some((row) =>
        row.querySelector(".rd-link-note")?.textContent?.trim() === "Conflict copy",
      ),
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachHomeTrash(page: Page): Promise<void> {
  await closeMenus(page);
  await reachHomeRoot(page);
  await click(page, ".tab-panel:not([hidden]) .rd-toolbar [data-drop-trash]");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-files--trash .rd-frow");
}

export async function trashNameProblems(page: Page): Promise<LayoutAuditProblem[]> {
  return page.evaluate(() => {
    const row = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .rd-files--trash .rd-frow",
    );
    const name = row?.querySelector<HTMLElement>(".rd-frow-name > span:nth-child(2)");
    const from = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .rd-files--trash .rd-cols .rd-col--num",
    );
    if (!row || !name || !from) {
      return [
        {
          rule: "Trash name",
          where: "Trash row",
          detail: "Missing the Trash row, its name or the From column",
        },
      ];
    }
    const nameRect = name.getBoundingClientRect();
    const fromRect = from.getBoundingClientRect();
    if (nameRect.right > fromRect.left + 1) {
      return [
        {
          rule: "Trash name",
          where: "Trash row name",
          detail: `The name ends at ${Math.round(nameRect.right)}px, past the From column at ${Math.round(fromRect.left)}px`,
        },
      ];
    }
    return [];
  });
}

export async function reachTwelveTabs(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, LONG_CHAT_TITLE);
  await page.waitForFunction(
    (wanted) =>
      document.querySelectorAll(".rd-top .rd-tab").length === 12 &&
      document
        .querySelector('.rd-top .rd-tab[aria-selected="true"]')
        ?.getAttribute("aria-label") === wanted,
    LONG_CHAT_TITLE,
    { timeout: 10_000 },
  );
}

export async function tabProblems(page: Page): Promise<LayoutAuditProblem[]> {
  return page.evaluate(() => {
    const problems: LayoutAuditProblem[] = [];
    const tabs = [...document.querySelectorAll<HTMLElement>(".rd-top .rd-tab")];
    for (const tab of tabs) {
      if (tab.scrollWidth > tab.clientWidth + 1) {
        problems.push({
          rule: "Tabs clip",
          where: (tab.getAttribute("aria-label") ?? "").slice(0, 40),
          detail: `scrollWidth ${tab.scrollWidth}px is over clientWidth ${tab.clientWidth}px`,
        });
      }
      const close = tab.querySelector<HTMLElement>(".rd-tab-close");
      if (!close) {
        problems.push({ rule: "Tabs close", where: "tab", detail: "Missing the close button" });
      } else {
        const tr = tab.getBoundingClientRect();
        const cr = close.getBoundingClientRect();
        if (
          cr.left < tr.left - 1 ||
          cr.right > tr.right + 1 ||
          cr.top < tr.top - 1 ||
          cr.bottom > tr.bottom + 1
        ) {
          problems.push({
            rule: "Tabs close",
            where: (tab.getAttribute("aria-label") ?? "").slice(0, 40),
            detail: "The close button sits outside its tab",
          });
        }
      }
    }
    const rects = tabs
      .map((tab) => ({ label: tab.getAttribute("aria-label") ?? "", rect: tab.getBoundingClientRect() }))
      .sort((left, right) => left.rect.left - right.rect.left);
    for (let index = 1; index < rects.length; index += 1) {
      const previous = rects[index - 1]!;
      const current = rects[index]!;
      if (previous.rect.right > current.rect.left + 1) {
        problems.push({
          rule: "Tabs overlap",
          where: current.label.slice(0, 40),
          detail: `Starts at ${Math.round(current.rect.left)}px, before the previous tab ends at ${Math.round(previous.rect.right)}px`,
        });
      }
    }
    const pill = document.querySelector<HTMLElement>(".rd-tab-pill");
    const active = document.querySelector<HTMLElement>(
      '.rd-top .rd-tab[aria-selected="true"]',
    );
    if (pill && active) {
      const pr = pill.getBoundingClientRect();
      const ar = active.getBoundingClientRect();
      if (
        Math.abs(pr.left - ar.left) > 1 ||
        Math.abs(pr.right - ar.right) > 1 ||
        Math.abs(pr.width - ar.width) > 1
      ) {
        problems.push({
          rule: "Tabs pill",
          where: active.getAttribute("aria-label")?.slice(0, 40) ?? "active tab",
          detail: `Pill is ${Math.round(pr.left)}-${Math.round(pr.right)}px; active tab is ${Math.round(ar.left)}-${Math.round(ar.right)}px`,
        });
      }
    } else if (active) {
      problems.push({ rule: "Tabs pill", where: "active tab", detail: "Missing the tab pill" });
    }
    return problems;
  });
}

export async function reachNewTab(page: Page): Promise<void> {
  await clickTab(page, "New tab");
  await waitVisible(page, '.tab-panel:not([hidden]) .rd-newtab');
  await page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-newtab [contenteditable="true"]',
    );
    if (!editor) throw new Error("Missing New tab composer");
    editor.focus();
  });
  await page.waitForFunction(
    () =>
      document.activeElement instanceof HTMLElement &&
      document.activeElement.isContentEditable &&
      Boolean(document.activeElement.closest(".rd-newtab")),
  );
  const empty = await page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-newtab [contenteditable="true"]',
    );
    return (editor?.textContent ?? "").length === 0;
  });
  if (empty) await page.keyboard.insertText("One line");
  await page.waitForFunction(() => {
    const editor = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-newtab [contenteditable="true"]',
    );
    return (editor?.textContent ?? "").includes("One line");
  });
}

export async function reachTooledChat(page: Page): Promise<void> {
  await clickTab(page, "Sources for the naps section");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.includes("Sources for the naps section") &&
      document.querySelectorAll(".tab-panel:not([hidden]) .rd-steps-head").length > 0,
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    for (const head of document.querySelectorAll<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-steps-head[aria-expanded="false"]',
    )) {
      head.click();
    }
  });
  await page.waitForFunction(
    () =>
      document.querySelectorAll('.tab-panel:not([hidden]) .rd-steps-head').length > 0 &&
      document.querySelectorAll(
        '.tab-panel:not([hidden]) .rd-steps-head[aria-expanded="false"]',
      ).length === 0,
  );
}

export async function reachCleanedRow(page: Page): Promise<void> {
  await clickTab(page, "Sources for the naps section");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.includes("Sources for the naps section") &&
      document.querySelectorAll('.tab-panel:not([hidden]) .rd-step-clean').length > 0,
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    for (const head of document.querySelectorAll<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-steps-head[aria-expanded="false"]',
    )) {
      head.click();
    }
  });
  await waitVisible(page, '.tab-panel:not([hidden]) .rd-step-clean');
}

export async function reachCleanedPanel(page: Page): Promise<void> {
  await reachCleanedRow(page);
  await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-step-clean',
    );
    if (!button) throw new Error("Missing cleaned result row");
    if (button.getAttribute("aria-expanded") !== "true") button.click();
  });
  await waitVisible(page, '.tab-panel:not([hidden]) .rd-raw pre');
}

export async function reachSummaryLine(page: Page): Promise<void> {
  await clickTab(page, "Sources for the naps section");
  await waitVisible(page, '.tab-panel:not([hidden]) .rd-fold-line');
}

export async function reachSummaryCard(page: Page): Promise<void> {
  await reachSummaryLine(page);
  await page.evaluate(() => {
    const line = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-fold-line',
    );
    if (!line) throw new Error("Missing summary line");
    if (line.getAttribute("aria-expanded") !== "true") line.click();
  });
  await waitVisible(page, '.tab-panel:not([hidden]) .rd-fold-card');
}

export async function reachSavingsBox(page: Page): Promise<void> {
  await clickTab(page, "Sources for the naps section");
  await waitVisible(page, '.tab-panel:not([hidden]) .rd-msg--reply');
  await page.evaluate(() => {
    const links = [
      ...document.querySelectorAll<HTMLElement>(
        '.tab-panel:not([hidden]) .rd-msg--reply .rd-receipt-link',
      ),
    ];
    const last = links[links.length - 1];
    if (!last) throw new Error("Missing Show receipt link");
    last.click();
  });
  await waitVisible(page, ".rd-saved");
}

export async function reachLongChat(page: Page): Promise<void> {
  await clickTab(page, LONG_CHAT_TITLE);
  await page.waitForFunction(
    (title) =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.trim() === title &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-dir")),
    LONG_CHAT_TITLE,
    { timeout: 10_000 },
  );
}

export async function reachLongChatThreads(page: Page): Promise<void> {
  await reachLongChat(page);
  await click(
    page,
    '.tab-panel:not([hidden]) .rd-pane-tab[role="tab"][aria-label="threads"]',
  );
  await page.waitForFunction(
    (thread) => {
      const pane = document.querySelector(".tab-panel:not([hidden]) .rd-tmap");
      if (!pane || pane.getClientRects().length === 0) return false;
      const open = pane
        .closest(".rd-right")
        ?.querySelector(".rd-tmap-open-name")
        ?.textContent?.trim();
      const promote = [...document.querySelectorAll<HTMLButtonElement>(
        ".tab-panel:not([hidden]) .rd-tmap-acts .t-btn",
      )].find((button) => button.textContent?.includes("Promote to main"));
      return open === thread && promote !== undefined && !promote.disabled;
    },
    LONG_THREAD_NAME,
    { timeout: 10_000 },
  );
}

export async function reachLongChatMemory(page: Page): Promise<void> {
  await reachLongChat(page);
  await click(page, '.tab-panel:not([hidden]) .rd-pane-tab[role="tab"][aria-label="memory"]');
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-mem .rd-mem-row");
}

export async function reachMemoryFourNotes(page: Page): Promise<void> {
  await reachLongChatMemory(page);
  await page.waitForFunction(
    () => document.querySelectorAll(".tab-panel:not([hidden]) .rd-note-row").length === 4,
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachFileOpen(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "Sources for the naps section");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.includes("Sources for the naps section") &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-dir")),
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    const rows = [
      ...document.querySelectorAll<HTMLElement>(
        ".tab-panel:not([hidden]) .rd-dir .rd-row",
      ),
    ];
    const row = rows.find((item) =>
      item.querySelector(".rd-row-name")?.textContent?.trim().startsWith("Subfolder_"),
    );
    if (!row) throw new Error("Missing long subfolder tree row");
    row.click();
  });
  await page.waitForFunction(
    (wanted) =>
      [...document.querySelectorAll<HTMLElement>(".tab-panel:not([hidden]) .rd-dir .rd-row")].some(
        (item) => item.querySelector(".rd-row-name")?.textContent?.trim() === wanted,
      ),
    LONG_MD,
    { timeout: 10_000 },
  );
  await page.evaluate((wanted) => {
    const rows = [
      ...document.querySelectorAll<HTMLElement>(
        ".tab-panel:not([hidden]) .rd-dir .rd-row",
      ),
    ];
    const row = rows.find(
      (item) => item.querySelector(".rd-row-name")?.textContent?.trim() === wanted,
    );
    if (!row) throw new Error(`Missing ${wanted} tree row`);
    row.click();
  }, LONG_MD);
  await page.waitForFunction(
    (wanted) =>
      Boolean(
        document.querySelector(
          `.tab-panel:not([hidden]) .rd-pane-tab[role="tab"][aria-label="${CSS.escape(wanted)}"]`,
        ),
      ) &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-doc-read")),
    LONG_MD,
    { timeout: 15_000 },
  );
}

export async function closeOpenFile(page: Page): Promise<void> {
  if (!(await isVisible(page, ".tab-panel:not([hidden]) .rd-right .rd-doc-bar"))) return;
  await page.evaluate(() => {
    const button = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .rd-pane-file-x",
    );
    if (!button) throw new Error("Missing file close button");
    button.click();
  });
  await waitGone(page, ".tab-panel:not([hidden]) .rd-doc");
}

async function reachSkillsPage(page: Page): Promise<void> {
  await reachSettings(page, "general");
  await click(page, '.rd-snav-row[data-page="skills"]');
  await waitVisible(page, '.rd-sbody[data-page="skills"]');
  await page.waitForFunction(
    () => document.querySelectorAll(".rd-sbody[data-page='skills'] .rd-skill-main").length > 0,
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachSkillsLong(page: Page): Promise<void> {
  await reachSkillsPage(page);
}

export async function reachAddSkillsPage(page: Page): Promise<void> {
  await reachSkillsPage(page);
  await page.evaluate(() => {
    const buttons = [
      ...document.querySelectorAll<HTMLElement>(
        '.rd-sbody[data-page="skills"] .rd-skill-bar .rd-btn2',
      ),
    ];
    const add = buttons.find((button) => button.textContent?.trim() === "Add skills");
    if (!add) throw new Error("Missing Add skills button");
    add.click();
  });
  await waitVisible(page, '[role="menu"][aria-label="Add skills"]');
  await page.evaluate(() => {
    const item = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="menu"][aria-label="Add skills"] [role="menuitem"]',
      ),
    ].find((button) => (button.textContent ?? "").includes("From Claude Code"));
    if (!item) throw new Error("Missing From Claude Code menu item");
    item.click();
  });
  await page.waitForFunction(
    () =>
      document.querySelector(".rd-sbody[data-page='skills'] h2")?.textContent === "Add skills" &&
      document.querySelectorAll(".rd-sbody[data-page='skills'] .rd-skill-pick").length > 0,
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachOpenSkill(page: Page): Promise<void> {
  await reachSkillsPage(page);
  await page.evaluate(() => {
    const first = document.querySelector<HTMLElement>(
      ".rd-sbody[data-page='skills'] .rd-skill-main",
    );
    if (!first) throw new Error("Missing skill row");
    first.click();
  });
  await waitVisible(page, ".rd-sbody[data-page='skills'] .rd-skill-text");
}

export async function sendSkillCardPrompt(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "Sources for the naps section");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.includes("Sources for the naps section") &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-center .t-composer")),
    undefined,
    { timeout: 10_000 },
  );
  const editor = page.locator(
    '.tab-panel:not([hidden]) .rd-center .t-composer [contenteditable="true"]',
  );
  await editor.click();
  await page.keyboard.insertText("Make a skill card");
  await page.keyboard.press("Enter");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-write .rd-diff--wrap");
}

export async function reachSkillCard(page: Page): Promise<void> {
  await sendSkillCardPrompt(page);
}

export async function denySkillCard(page: Page): Promise<void> {
  if (!(await isVisible(page, ".tab-panel:not([hidden]) .rd-write .rd-diff--wrap"))) return;
  await page.evaluate(() => {
    const deny = [
      ...document.querySelectorAll<HTMLButtonElement>(
        ".tab-panel:not([hidden]) .rd-write .rd-write-acts button",
      ),
    ].find((item) => item.textContent?.trim() === "Deny");
    if (!deny) throw new Error("Missing Deny button");
    deny.click();
  });
  await waitGone(page, ".tab-panel:not([hidden]) .rd-write .rd-diff--wrap");
}

async function reachMcpPage(page: Page): Promise<void> {
  await reachSettings(page, "general");
  await click(page, '.rd-snav-row[data-page="mcp"]');
  await waitVisible(page, '.rd-sbody[data-page="mcp"]');
  await page.waitForFunction(
    () => document.querySelectorAll(".rd-sbody[data-page='mcp'] .rd-skill-main").length > 0,
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachMcpList(page: Page): Promise<void> {
  await reachMcpPage(page);
}

export async function reachMcpOpen(page: Page): Promise<void> {
  await reachMcpPage(page);
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>(
      ".rd-sbody[data-page='mcp'] .rd-skill-main",
    )];
    const row = rows.find((item) =>
      (item.querySelector("b")?.textContent ?? "").includes("issues-tracker"),
    );
    if (!row) throw new Error("Missing long MCP server row");
    row.click();
  });
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".rd-sbody[data-page='mcp'] .rd-set").length > 1 &&
      Boolean(document.querySelector(".rd-sbody[data-page='mcp'] .rd-mcp-log")),
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachMcpForm(page: Page): Promise<void> {
  await reachMcpPage(page);
  await page.evaluate(() => {
    const button = [...document.querySelectorAll<HTMLElement>(
      ".rd-sbody[data-page='mcp'] button",
    )].find((item) => item.textContent?.trim() === "Add a server");
    if (!button) throw new Error("Missing Add a server");
    button.click();
  });
  await waitVisible(page, '[role="menu"][aria-label="Add a server"]');
  await page.evaluate(() => {
    const item = [...document.querySelectorAll<HTMLElement>(
      '[role="menu"][aria-label="Add a server"] [role="menuitem"]',
    )].find((button) => (button.textContent ?? "").includes("With a command"));
    if (!item) throw new Error("Missing With a command");
    item.click();
  });
  await page.waitForFunction(
    () => document.querySelector(".rd-sbody[data-page='mcp'] h2")?.textContent === "Add a server",
    undefined,
    { timeout: 10_000 },
  );
  const nameInput = page.locator(".rd-mcp-form input.rd-field").first();
  await nameInput.fill("files-with-a-long-name-for-the-form");
  await page.locator(".rd-mcp-form textarea.rd-field").fill(
    "npx -y @modelcontextprotocol/server-filesystem ~/Desktop",
  );
  for (let index = 0; index < 3; index += 1) {
    await page.evaluate(() => {
      const button = [...document.querySelectorAll<HTMLElement>(
        ".rd-mcp-form button",
      )].find((item) => item.textContent?.trim() === "Add a value");
      if (!button) throw new Error("Missing Add a value");
      button.click();
    });
    await page.waitForFunction(
      (count) => document.querySelectorAll(".rd-mcp-val").length === count,
      index + 1,
    );
    const row = page.locator(".rd-mcp-val").nth(index);
    await row.locator('input[aria-label="Value name"]').fill(
      index === 0 ? "TRACKER_TOKEN" : index === 1 ? "CALENDAR_API_KEY_LONG_NAME" : "REGION",
    );
    await row.locator('input[aria-label="Value"]').fill(`value-${index}`);
  }
}

export async function reachMcpClientId(page: Page): Promise<void> {
  await reachMcpPage(page);
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>(
      ".rd-sbody[data-page='mcp'] .rd-skill-main",
    )];
    const row = rows.find((item) =>
      (item.querySelector("b")?.textContent ?? "") === "crm",
    );
    if (!row) throw new Error("Missing crm MCP server row");
    row.click();
  });
  await page.waitForFunction(
    () =>
      document.querySelector(".rd-sbody[data-page='mcp'] h2")?.textContent === "crm" &&
      Boolean(document.querySelector(".rd-sbody[data-page='mcp'] .rd-mcp-form input.rd-field")),
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachMcpLongAddress(page: Page): Promise<void> {
  await reachMcpPage(page);
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>(
      ".rd-sbody[data-page='mcp'] .rd-skill-main",
    )];
    const row = rows.find((item) =>
      (item.querySelector("b")?.textContent ?? "") === "context7",
    );
    if (!row) throw new Error("Missing context7 MCP server row");
    row.click();
  });
  await page.waitForFunction(
    () =>
      document.querySelector(".rd-sbody[data-page='mcp'] h2")?.textContent === "context7" &&
      Boolean(document.querySelector(".rd-sbody[data-page='mcp'] .rd-lede.rd-mcp-cmd")),
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachMcpImport(page: Page): Promise<void> {
  await reachMcpPage(page);
  await page.evaluate(() => {
    const button = [...document.querySelectorAll<HTMLElement>(
      ".rd-sbody[data-page='mcp'] button",
    )].find((item) => item.textContent?.trim() === "Add a server");
    if (!button) throw new Error("Missing Add a server");
    button.click();
  });
  await waitVisible(page, '[role="menu"][aria-label="Add a server"]');
  await page.waitForFunction(
    () => [...document.querySelectorAll<HTMLElement>(
      '[role="menu"][aria-label="Add a server"] [role="menuitem"]',
    )].some((button) => (button.textContent ?? "").includes("From other apps")),
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    const item = [...document.querySelectorAll<HTMLElement>(
      '[role="menu"][aria-label="Add a server"] [role="menuitem"]',
    )].find((button) => (button.textContent ?? "").includes("From other apps"));
    if (!item) throw new Error("Missing From other apps");
    item.click();
  });
  await page.waitForFunction(
    () =>
      document.querySelector(".rd-sbody[data-page='mcp'] h2")?.textContent ===
        "Add from other apps" &&
      document.querySelectorAll(".rd-sbody[data-page='mcp'] .rd-skill-pick").length > 0,
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachMcpCard(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "Sources for the naps section");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.includes("Sources for the naps section") &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-center .t-composer")),
    undefined,
    { timeout: 10_000 },
  );
  const editor = page.locator(
    '.tab-panel:not([hidden]) .rd-center .t-composer [contenteditable="true"]',
  );
  await editor.click();
  await page.keyboard.insertText("Use the issue tool");
  await page.keyboard.press("Enter");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-write .rd-mcp-input");
}

async function denyMcpCard(page: Page): Promise<void> {
  if (!(await isVisible(page, ".tab-panel:not([hidden]) .rd-write .rd-mcp-input"))) return;
  await page.evaluate(() => {
    const deny = [...document.querySelectorAll<HTMLButtonElement>(
      ".tab-panel:not([hidden]) .rd-write .rd-write-acts button",
    )].find((item) => item.textContent?.trim() === "Deny");
    if (!deny) throw new Error("Missing Deny button");
    deny.click();
  });
  await waitGone(page, ".tab-panel:not([hidden]) .rd-write .rd-mcp-input");
}

export async function reachSettings(page: Page, pageName: "general" | "models" | "appearance"): Promise<void> {
  await openSettingsSheet(page);
  await click(page, `.rd-snav-row[data-page="${pageName}"]`);
  await waitVisible(page, `.rd-sbody[data-page="${pageName}"]`);
}

export async function closeSettings(page: Page): Promise<void> {
  if (!(await isVisible(page, ".rd-sheet"))) return;
  await click(page, '.rd-sx[aria-label="Close settings"]');
  await waitGone(page, ".rd-sheet");
}

export async function reachEffortMenu(page: Page): Promise<void> {
  await closeSettings(page);
  await closeMenus(page);
  await clickTab(page, "New tab");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-newtab");
  await click(page, ".tab-panel:not([hidden]) .rd-newtab .rd-effort");
  await waitVisible(page, ".rd-effort-menu");
  await page.waitForFunction(
    () =>
      Boolean(
        document.querySelector<HTMLElement>(".rd-effort-menu") &&
          document.querySelector<HTMLElement>(".rd-effort-menu")!.getClientRects().length > 0,
      ),
  );
}

export async function reachAttachMenu(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "New tab");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-newtab");
  await click(page, ".tab-panel:not([hidden]) .rd-newtab .rd-attach-plus");
  await waitVisible(page, '[role="menu"][aria-label="Add files"]');
}

export async function reachProfileMenu(page: Page): Promise<void> {
  await closeMenus(page);
  await click(page, ".rd-acct");
  await waitVisible(page, '[role="menu"][aria-label="Profile menu"]');
}

export async function sendDocumentPrompt(
  page: Page,
  prompt = "Make a study guide document",
): Promise<void> {
  await clickTab(page, "Sources for the naps section");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.includes("Sources for the naps section") &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-center .t-composer")),
    undefined,
    { timeout: 10_000 },
  );
  const editor = page.locator(
    '.tab-panel:not([hidden]) .rd-center .t-composer [contenteditable="true"]',
  );
  await editor.click();
  await page.keyboard.insertText(prompt);
  await page.keyboard.press("Enter");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-write-out");
}

export async function clickWriteButton(page: Page, label: "Source" | "Page"): Promise<void> {
  await page.evaluate((wanted) => {
    const button = [
      ...document.querySelectorAll<HTMLElement>(
        ".tab-panel:not([hidden]) .rd-write .rd-seg button",
      ),
    ].find((item) => item.textContent?.trim() === wanted);
    if (!button) throw new Error(`Missing ${wanted} tab`);
    if (button.getAttribute("aria-pressed") !== "true") button.click();
  }, label);
}

export async function reachDocumentCard(page: Page, view: "source" | "page"): Promise<void> {
  if (!(await isVisible(page, ".tab-panel:not([hidden]) .rd-write-out"))) {
    await sendDocumentPrompt(page);
  }
  if (view === "page") {
    await clickWriteButton(page, "Page");
    await page.waitForFunction(
      () =>
        Boolean(
          document.querySelector(
            ".tab-panel:not([hidden]) .rd-write-page .docx-wrapper",
          ) || document.querySelector(".tab-panel:not([hidden]) .rd-write-page-note"),
        ),
      undefined,
      { timeout: 15_000 },
    );
  } else {
    await clickWriteButton(page, "Source");
    await waitVisible(page, ".tab-panel:not([hidden]) .rd-write .rd-diff");
  }
}

export async function denyPendingDocument(page: Page): Promise<void> {
  if (!(await isVisible(page, ".tab-panel:not([hidden]) .rd-write-out"))) return;
  await clickTab(page, "Sources for the naps section");
  await page.evaluate(() => {
    const deny = [
      ...document.querySelectorAll<HTMLButtonElement>(
        ".tab-panel:not([hidden]) .rd-write .rd-write-acts button",
      ),
    ].find((item) => item.textContent?.trim() === "Deny");
    if (!deny) throw new Error("Missing Deny button");
    deny.click();
  });
  await waitGone(page, ".tab-panel:not([hidden]) .rd-write-out");
}

export async function reachReceiptWithAttachments(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "New tab");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-newtab");
  await page.evaluate(() => {
    const rows = [
      ...document.querySelectorAll<HTMLElement>(
        ".tab-panel:not([hidden]) .rd-newtab .rd-recent-list .rd-row",
      ),
    ];
    const row = rows.find((item) => item.getAttribute("data-name") === "Sleep study attachments");
    if (!row) throw new Error("Missing Sleep study attachments recent row");
    row.click();
  });
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.includes("Sleep study attachments"),
    undefined,
    { timeout: 15_000 },
  );
  const receiptTab = '.tab-panel:not([hidden]) .rd-pane-tab[role="tab"][aria-label="receipt"]';
  if (await isVisible(page, receiptTab)) {
    const pressed = await page.evaluate((sel) => {
      const tab = document.querySelector<HTMLElement>(sel);
      if (!tab) return false;
      if (tab.getAttribute("aria-selected") === "true") return true;
      tab.click();
      return false;
    }, receiptTab);
    if (!pressed) {
      await page.waitForFunction(
        (sel) => document.querySelector(sel)?.getAttribute("aria-selected") === "true",
        receiptTab,
        { timeout: 5_000 },
      );
    }
  }
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".tab-panel:not([hidden]) .rd-rcpt-att").length === 4 &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-rcpt-att-top")),
    undefined,
    { timeout: 15_000 },
  );
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-rcpt-att-top");
}

export async function reachPdfDocumentPage(page: Page): Promise<void> {
  await denyPendingDocument(page);
  await sendDocumentPrompt(page, "Make a study guide as a PDF");
  await clickWriteButton(page, "Page");
  await page.waitForFunction(
    () =>
      Boolean(
        document.querySelector(
          ".tab-panel:not([hidden]) .rd-write-page .rd-doc-page",
        ) || document.querySelector(".tab-panel:not([hidden]) .rd-write-page-note"),
      ),
    undefined,
    { timeout: 20_000 },
  );
}

export async function openLongReplyChat(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, LONG_CHAT_TITLE);
  await page.waitForFunction(
    (title) =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.trim() === title &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .t-thread")),
    LONG_CHAT_TITLE,
    { timeout: 10_000 },
  );
}

export async function reachAnsweredAside(page: Page): Promise<void> {
  await openLongReplyChat(page);
  await page.waitForFunction(
    () => Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-asked")),
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    const thread = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .t-thread",
    );
    if (!thread) throw new Error("Missing chat thread");
    thread.scrollTop = thread.scrollHeight;
    thread.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await page.waitForFunction(
    () => {
      const mark = document.querySelector<HTMLElement>(
        ".tab-panel:not([hidden]) .rd-asked",
      );
      if (!mark) return false;
      const r = mark.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight;
    },
    undefined,
    { timeout: 5_000 },
  );
  await page.evaluate(() => {
    const mark = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .rd-asked",
    );
    if (!mark) throw new Error("Missing aside mark");
    mark.click();
  });
  await waitVisible(page, ".rd-ask .rd-ask-thread .rd-ask-q");
  await waitVisible(page, ".rd-ask .rd-ask-thread .rd-ask-answer.markdown");
}

export async function reachLatestPill(page: Page): Promise<void> {
  await openLongReplyChat(page);
  await page.evaluate(() => {
    const thread = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .t-thread",
    );
    if (!thread) throw new Error("Missing chat thread");
    thread.scrollTop = 0;
    thread.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-jump");
}

export async function reachAskModelMenu(page: Page): Promise<void> {
  await openLongReplyChat(page);
  await page.evaluate(() => {
    const thread = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .t-thread",
    );
    if (!thread) throw new Error("Missing chat thread");
    thread.scrollTop = thread.scrollHeight;
    thread.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  await page.evaluate(() => {
    const bodies = [
      ...document.querySelectorAll<HTMLElement>(
        ".tab-panel:not([hidden]) [data-testid='reply-text']",
      ),
    ];
    const body = bodies[bodies.length - 1];
    if (!body) throw new Error("Missing reply body");
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let target: Text | null = null;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (node.data.includes("z-scores")) {
        target = node;
        break;
      }
    }
    if (!target) throw new Error("Missing reply text");
    const start = target.data.indexOf("z-scores");
    const range = document.createRange();
    range.setStart(target, start);
    range.setEnd(target, start + "z-scores".length);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-selbar");
  await page.evaluate(() => {
    const bar = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .rd-selbar",
    );
    const ask = [
      ...(bar?.querySelectorAll<HTMLButtonElement>("button") ?? []),
    ].find((button) => button.textContent?.trim() === "Ask");
    if (!ask) throw new Error("Missing Ask selection button");
    ask.click();
  });
  await waitVisible(page, ".rd-ask .rd-ask-field");
  await page.evaluate(() => {
    const chip = document.querySelector<HTMLElement>(".rd-ask .rd-ask-model");
    if (!chip) throw new Error("Missing ask model chip");
    chip.click();
  });
  await waitVisible(page, ".context-menu");
  await page.waitForFunction(() => {
    const menu = document.querySelector<HTMLElement>(".context-menu");
    if (!menu) return false;
    const r = menu.getBoundingClientRect();
    return r.width > 1 && r.height > 1;
  });
}

export async function reachHomeImportDrag(page: Page): Promise<void> {
  await closeMenus(page);
  await reachHomeRoot(page);
  await page.evaluate(() => {
    const tile = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-desk .t-icon[data-path="Thesis"]',
    );
    if (!tile) throw new Error("Missing Thesis desktop tile");
    const rect = tile.getBoundingClientRect();
    const position = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const paths = [
      "/Users/me/Desktop/notes.md",
      "/Users/me/Desktop/data.csv",
      "/Users/me/Desktop/draft.txt",
    ];
    const emit = (window as unknown as { __emitTauriEvent?: (event: string, payload: unknown) => void })
      .__emitTauriEvent;
    if (!emit) throw new Error("Missing native event emitter");
    emit("tauri://drag-enter", { paths, position });
    emit("tauri://drag-over", { position });
  });
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-desk .rd-import-pill");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-desk .rd-import-pill")
        ?.textContent?.includes("Copy 3 items into Thesis") ?? false,
    undefined,
    { timeout: 5_000 },
  );
}

export async function cleanupHomeImportDrag(page: Page): Promise<void> {
  await page.evaluate(() => {
    const emit = (window as unknown as { __emitTauriEvent?: (event: string, payload: unknown) => void })
      .__emitTauriEvent;
    emit?.("tauri://drag-leave", null);
  });
  await waitGone(page, ".tab-panel:not([hidden]) .rd-desk .rd-import-pill");
}

export async function reachPromptAttachments(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "Methods sample size");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.includes("Methods sample size") &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-center .t-composer")),
    undefined,
    { timeout: 10_000 },
  );
  await click(page, ".tab-panel:not([hidden]) .rd-center .rd-attach-plus");
  await waitVisible(page, '[role="menu"][aria-label="Add files"]');
  await page.evaluate(() => {
    const item = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="menu"][aria-label="Add files"] [role="menuitem"]',
      ),
    ].find((entry) => (entry.textContent ?? "").includes("From your Mac"));
    if (!item) throw new Error("Missing From your Mac");
    item.click();
  });
  await page.waitForFunction(
    () => {
      const root = document.querySelector(".tab-panel:not([hidden]) .rd-center");
      if (!root) return false;
      return (
        root.querySelectorAll(".rd-attach--file").length === 3 &&
        root.querySelectorAll(".rd-attach:not(.rd-attach--file) img").length === 1
      );
    },
    undefined,
    { timeout: 15_000 },
  );
}

export async function cleanupPromptAttachments(page: Page): Promise<void> {
  for (let remaining = 4; remaining > 0; remaining -= 1) {
    await page.evaluate(() => {
      document
        .querySelector<HTMLButtonElement>(
          ".tab-panel:not([hidden]) .rd-center .t-composer .rd-attach-x",
        )
        ?.click();
    });
    await page.waitForFunction(
      (wanted) =>
        document.querySelectorAll(
          ".tab-panel:not([hidden]) .rd-center .t-composer .rd-attach",
        ).length === wanted,
      remaining - 1,
      { timeout: 5_000 },
    );
  }
}

export async function reachLinkedFolders(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "Sources for the naps section");
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".tab-panel:not([hidden]) .rd-linked-row").length === 3 &&
      document.querySelectorAll(".tab-panel:not([hidden]) .rd-linked-row.rd-link-missing")
        .length === 1,
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachLinkedLongFiles(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "Sources for the naps section");
  await page.waitForFunction(
    () =>
      document.querySelectorAll(".tab-panel:not([hidden]) .rd-linked-row").length === 3 &&
      document.querySelectorAll(".tab-panel:not([hidden]) .rd-linked-row.rd-link-missing")
        .length === 1,
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate((link) => {
    const row = document.querySelector<HTMLElement>(
      `.tab-panel:not([hidden]) .rd-linked-row[data-link="${CSS.escape(link)}"]`,
    );
    if (!row) throw new Error("Missing long linked folder row");
    row.click();
  }, LONG_LINK);
  await page.waitForFunction(
    (link) =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-right .rd-files")
        ?.getAttribute("aria-label") === `Linked folder ${link}` &&
      document.querySelectorAll(".tab-panel:not([hidden]) .rd-right .rd-files .rd-frow")
        .length === 4,
    LONG_LINK,
    { timeout: 10_000 },
  );
}

export async function reachRunningReply(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, LONG_CHAT_TITLE);
  await page.waitForFunction(
    (title) =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.trim() === title &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .t-thread")),
    LONG_CHAT_TITLE,
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .t-composer [contenteditable="true"]',
    );
    if (!editor) throw new Error("Missing chat composer");
    editor.focus();
  });
  await page.waitForFunction(
    () =>
      document.activeElement instanceof HTMLElement &&
      document.activeElement.isContentEditable,
  );
  await page.keyboard.insertText("Hold it open");
  await page.keyboard.press("Enter");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-status");
  await page.waitForFunction(() => {
    const chip = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .rd-status .model-chip",
    );
    return (chip?.textContent ?? "").length > 10;
  });
}

export async function reachReplyUnderPointer(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "Methods sample size");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-msg--reply");
  await page.hover(".tab-panel:not([hidden]) .rd-msg--reply");
  await page.waitForFunction(() => {
    const reply = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .rd-msg--reply",
    );
    const acts = reply?.querySelector<HTMLElement>(".rd-msg-acts");
    if (!reply || !acts) return false;
    return Number.parseFloat(getComputedStyle(acts).opacity) > 0.9;
  });
}

export async function newTabRowProblems(page: Page): Promise<LayoutAuditProblem[]> {
  return page.evaluate(async () => {
    const problems: LayoutAuditProblem[] = [];
    const col = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .rd-newtab .rd-newtab-col",
    );
    if (!col) {
      return [{ rule: "New tab row", where: "New tab column", detail: "Missing the New tab column" }];
    }
    const plus = col.querySelector<HTMLElement>(".rd-attach-plus");
    const send = col.querySelector<HTMLElement>(".t-throw");
    if (!plus || !send) {
      return [
        {
          rule: "New tab row",
          where: "New tab column",
          detail: "Missing the + button or Throw on the New tab page",
        },
      ];
    }
    const previousWidth = col.style.width;
    const previousMax = col.style.maxWidth;
    col.style.maxWidth = "none";
    for (let width = 670; width <= 690; width += 1) {
      col.style.width = `${width}px`;
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
      );
      const p = plus.getBoundingClientRect();
      const s = send.getBoundingClientRect();
      if (!(s.top < p.bottom && s.bottom > p.top)) {
        problems.push({
          rule: "New tab row",
          where: `New tab column ${width}px`,
          detail: `Throw (top ${Math.round(s.top)}px) wrapped off the row with + (top ${Math.round(p.top)}px)`,
        });
      }
    }
    col.style.width = previousWidth;
    col.style.maxWidth = previousMax;
    return problems;
  });
}

export async function newTabDraftProblems(page: Page): Promise<LayoutAuditProblem[]> {
  return page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .rd-newtab .t-composer-input',
    );
    if (!editor) {
      return [
        {
          rule: "New tab draft",
          where: "New tab composer",
          detail: "Missing the New tab composer",
        },
      ];
    }
    const problems: LayoutAuditProblem[] = [];
    const text = editor.textContent ?? "";
    if (!text.includes("Saved New tab draft")) {
      problems.push({
        rule: "New tab draft",
        where: "New tab composer",
        detail: `The saved draft text is missing (got "${text.slice(0, 40)}")`,
      });
    }
    const active = document.activeElement;
    if (active === editor || editor.contains(active)) {
      problems.push({
        rule: "New tab draft",
        where: "New tab composer",
        detail: "Loading a saved draft moved focus into the message box",
      });
    }
    return problems;
  });
}

export async function replyHoverProblems(page: Page): Promise<LayoutAuditProblem[]> {
  return page.evaluate(() => {
    const reply = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .rd-msg--reply",
    );
    const acts = reply?.querySelector<HTMLElement>(".rd-msg-acts");
    if (!reply || !acts) {
      return [
        {
          rule: "Reply hover",
          where: "reply",
          detail: "Missing a reply or its actions",
        },
      ];
    }
    const problems: LayoutAuditProblem[] = [];
    const background = getComputedStyle(reply).backgroundColor;
    if (
      background !== "rgba(0, 0, 0, 0)" &&
      background !== "transparent" &&
      background !== "none"
    ) {
      problems.push({
        rule: "Reply hover",
        where: "reply",
        detail: `Hover background is ${background}`,
      });
    }
    if (Number.parseFloat(getComputedStyle(acts).opacity) < 0.9) {
      problems.push({
        rule: "Reply hover",
        where: "reply actions",
        detail: "The actions are not visible on hover",
      });
    }
    return problems;
  });
}

export async function reachChatScroll(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "Methods sample size");
  await waitVisible(page, ".tab-panel:not([hidden]) .t-composer");
  await page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>(
      '.tab-panel:not([hidden]) .t-composer [contenteditable="true"]',
    );
    if (!editor) throw new Error("Missing chat composer");
    editor.focus();
  });
  await page.waitForFunction(
    () =>
      document.activeElement instanceof HTMLElement &&
      document.activeElement.isContentEditable,
  );
  await page.keyboard.insertText("Hi");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll(".tab-panel:not([hidden]) [data-testid='reply-text']")].some(
        (node) => node.textContent?.includes("Done."),
      ) &&
      !document.querySelector(
        ".tab-panel:not([hidden]) .rd-msg--reply[data-streaming='true']",
      ),
    undefined,
    { timeout: 10_000 },
  );
  await page.waitForFunction(
    () => {
      const spacer = document.querySelector<HTMLElement>(
        ".tab-panel:not([hidden]) .t-thread-spacer",
      );
      return spacer !== null && Number.parseFloat(spacer.style.height || "0") === 0;
    },
    undefined,
    { timeout: 5_000 },
  );
  await page.evaluate(() => {
    const thread = document.querySelector<HTMLElement>(
      ".tab-panel:not([hidden]) .t-thread",
    );
    if (!thread) throw new Error("Missing chat thread");
    thread.scrollTop = thread.scrollHeight;
    thread.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

export async function chatScrollGapProblems(page: Page): Promise<LayoutAuditProblem[]> {
  return page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>(".tab-panel:not([hidden])");
    const thread = panel?.querySelector<HTMLElement>(".t-thread");
    const composer = panel?.querySelector<HTMLElement>(".rd-chat-foot .t-composer");
    const replies = panel?.querySelectorAll<HTMLElement>(
      ".rd-msg--reply[data-testid='assistant-message']",
    );
    const reply = replies === undefined ? undefined : replies[replies.length - 1];
    const last = reply?.querySelector<HTMLElement>(".rd-msg-foot") ?? reply;
    if (!thread || !composer || !reply || !last) {
      return [
        {
          rule: "Chat scroll",
          where: "chat thread",
          detail: "Missing the thread, reply, last reply row or prompt box",
        },
      ];
    }
    const gap = Math.round(
      composer.getBoundingClientRect().top - last.getBoundingClientRect().bottom,
    );
    if (gap > 48) {
      return [
        {
          rule: "Chat scroll",
          where: "reply bottom to prompt box",
          detail: `The reply's last row sits ${gap}px above the prompt box (limit 48px)`,
        },
      ];
    }
    const past = Math.round(thread.scrollHeight - thread.clientHeight - thread.scrollTop);
    if (past > 1) {
      return [
        {
          rule: "Chat scroll",
          where: "thread bottom",
          detail: `The thread can still scroll ${past}px past the bottom`,
        },
      ];
    }
    return [];
  });
}

export async function reachSearchPanel(page: Page, query: string): Promise<void> {
  await closeMenus(page);
  if (await isVisible(page, ".rd-find")) {
    await page.keyboard.press("Escape");
    await waitGone(page, ".rd-find");
  }
  await click(page, ".rd-find-btn");
  await waitVisible(page, ".rd-find");
  await page.fill(".rd-find-input", query);
  await page.waitForFunction(
    () => {
      const foot = document.querySelector<HTMLElement>(".rd-find-foot");
      return (
        document.querySelectorAll(".rd-find-row--hit").length > 0 &&
        foot !== null &&
        !(foot.textContent ?? "").includes("Searching…")
      );
    },
    undefined,
    { timeout: 15_000 },
  );
}

async function prepareSlashComposer(page: Page, root: string): Promise<void> {
  const selector = `${root} [contenteditable="true"]`;
  const editor = page.locator(selector);
  await editor.click();
  const text = (await editor.textContent()) ?? "";
  if (text.length > 0) {
    await page.keyboard.press("Meta+A");
    await page.keyboard.press("Backspace");
    await page.waitForFunction(
      (sel) => (document.querySelector<HTMLElement>(sel)?.textContent ?? "").length === 0,
      selector,
      { timeout: 5_000 },
    );
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
  }
  await page.keyboard.insertText("/");
}

export async function reachChatSlashMenu(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "Methods sample size");
  await page.waitForFunction(
    () =>
      document
        .querySelector(".tab-panel:not([hidden]) .rd-center .t-title")
        ?.textContent?.includes("Methods sample size") &&
      Boolean(document.querySelector(".tab-panel:not([hidden]) .rd-center .t-composer")),
    undefined,
    { timeout: 10_000 },
  );
  await prepareSlashComposer(page, ".tab-panel:not([hidden]) .rd-center .t-composer");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-center .rd-slash");
  await page.waitForFunction(
    () => {
      const box = document.querySelector(
        ".tab-panel:not([hidden]) .rd-center .rd-slash",
      );
      return (
        box !== null &&
        box.querySelectorAll(".rd-slash-row").length >= 8 &&
        (box.textContent ?? "").includes("Skills")
      );
    },
    undefined,
    { timeout: 10_000 },
  );
}

export async function reachNewTabSlashMenu(page: Page): Promise<void> {
  await closeMenus(page);
  await clickTab(page, "New tab");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-newtab");
  await prepareSlashComposer(page, ".tab-panel:not([hidden]) .rd-newtab .t-composer");
  await waitVisible(page, ".tab-panel:not([hidden]) .rd-newtab .rd-slash");
  await page.waitForFunction(
    () => {
      const box = document.querySelector(
        ".tab-panel:not([hidden]) .rd-newtab .rd-slash",
      );
      return (
        box !== null &&
        box.querySelectorAll(".rd-slash-row").length >= 8 &&
        (box.textContent ?? "").includes("Skills")
      );
    },
    undefined,
    { timeout: 10_000 },
  );
}

async function clearSlashMenu(page: Page, root: string): Promise<void> {
  const selector = `${root} [contenteditable="true"]`;
  const editor = page.locator(selector);
  await editor.click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await page.waitForFunction(
    (sel) => (document.querySelector<HTMLElement>(sel)?.textContent ?? "").length === 0,
    selector,
    { timeout: 5_000 },
  );
  await waitGone(page, `${root} .rd-slash`).catch(() => {});
}

export async function reachState(
  page: Page,
  state: (typeof STATES)[number],
  panes: PaneMode,
  theme: "dark" | "light",
): Promise<void> {
  switch (state) {
    case "Onboarding step 1":
      await openSetupHarness(page, panes, theme);
      return;
    case 'Onboarding step 2, with Ollama missing and "Other providers" open':
      if (!(await isVisible(page, ".rd-ob"))) {
        await openSetupHarness(page, panes, theme);
      }
      await page.waitForFunction(() =>
        (document.querySelector(".rd-ob-path code")?.textContent ?? "").includes(
          "Documents/Grapple",
        ),
      );
      await page.evaluate(() => {
        const button = [
          ...document.querySelectorAll<HTMLButtonElement>(".rd-ob button"),
        ].find((item) => item.textContent?.trim() === "Use this folder");
        if (!button) throw new Error("Missing Use this folder");
        button.click();
      });
      await page.waitForFunction(
        () => document.querySelector(".rd-ob-h")?.textContent === "Connect a model",
      );
      await page.waitForFunction(
        () => document.querySelector(".rd-ob-missing")?.textContent === "Not running on this Mac",
      );
      await page.evaluate(() => {
        const summary = document.querySelector<HTMLElement>(".rd-ob-more summary");
        if (!summary) throw new Error("Missing Other providers");
        summary.click();
      });
      await page.waitForFunction(() => document.querySelector(".rd-ob-more")?.hasAttribute("open"));
      return;
    case "Home, root":
      await reachHomeRoot(page);
      return;
    case "Home, long-named folder":
      await reachHomeLongFolder(page);
      return;
    case "Home, folder with a conflict copy":
      await reachHomeConflictFolder(page);
      return;
    case "Home, Trash with a 120-character name":
      await reachHomeTrash(page);
      return;
    case "New tab, focused with 11 chat tabs":
      await closeMenus(page);
      await reachNewTab(page);
      return;
    case "Twelve tabs, with long names":
      await reachTwelveTabs(page);
      return;
    case "Tooled chat, all steps open":
      await reachTooledChat(page);
      return;
    case "Cleaned tool result row":
      await reachCleanedRow(page);
      return;
    case "Cleaned tool result panel open":
      await reachCleanedPanel(page);
      return;
    case "Summary line":
      await reachSummaryLine(page);
      return;
    case "Summary card open":
      await reachSummaryCard(page);
      return;
    case "Receipt with savings box":
      await reachSavingsBox(page);
      return;
    case "Long-named chat, Threads selected":
      await reachLongChatThreads(page);
      return;
    case "Long-named chat, Memory":
      await reachLongChatMemory(page);
      return;
    case "Memory pane with four notes":
      await reachMemoryFourNotes(page);
      return;
    case "File open in the right pane":
      await reachFileOpen(page);
      return;
    case "Settings, General":
      await reachSettings(page, "general");
      return;
    case "Settings, Models and keys":
      await reachSettings(page, "models");
      return;
    case "Settings, Appearance":
      await reachSettings(page, "appearance");
      return;
    case "Effort menu open":
      await reachEffortMenu(page);
      return;
    case "Attach menu open":
      await reachAttachMenu(page);
      return;
    case "Profile menu open":
      await reachProfileMenu(page);
      return;
    case "Failed reply, out of credits":
      await closeMenus(page);
      await clickTab(page, "Literature review outline");
      await waitVisible(page, '.tab-panel:not([hidden]) .reply-notes[data-tone="error"]');
      await waitVisible(page, '.tab-panel:not([hidden]) .rd-note-acts .t-btn--primary');
      return;
    case "Failed reply, cut off":
      await closeMenus(page);
      await clickTab(page, "Advisor email draft");
      await waitVisible(page, '.tab-panel:not([hidden]) .reply-notes[data-tone="warn"]');
      return;
    case "Chat with a folder-instructions cache miss":
      await closeMenus(page);
      await clickTab(page, "Methods sample size");
      await waitVisible(page, ".tab-panel:not([hidden]) .rd-cache");
      return;
    case "Chat tab with one item in the Trash":
      await closeMenus(page);
      await clickTab(page, "Advisor email draft");
      await waitVisible(page, ".tab-panel:not([hidden]) .rd-left .rd-tool .rd-tool-count");
      return;
    case "Pending document, Source":
      await reachDocumentCard(page, "source");
      return;
    case "Pending document, Page":
      await reachDocumentCard(page, "page");
      return;
    case "Pending PDF document, Page":
      await reachPdfDocumentPage(page);
      return;
    case "Receipt with attachments, narrow pane":
      await reachReceiptWithAttachments(page);
      return;
    case "Answered aside with a long answer":
      await reachAnsweredAside(page);
      return;
    case "Latest pill":
      await reachLatestPill(page);
      return;
    case "Ask card with model menu open":
      await reachAskModelMenu(page);
      return;
    case "Drag over a Home folder, with the pill":
      await reachHomeImportDrag(page);
      return;
    case "Prompt box with three file cards and an image":
      await reachPromptAttachments(page);
      return;
    case "Linked folders, one missing":
      await reachLinkedFolders(page);
      return;
    case "Linked folder with long files":
      await reachLinkedLongFiles(page);
      return;
    case "Chat scroll after a short reply":
      await reachChatScroll(page);
      return;
    case "Reply under the pointer":
      await reachReplyUnderPointer(page);
      return;
    case "Reply running, long model name":
      await reachRunningReply(page);
      return;
    case "Search panel, with results":
      await reachSearchPanel(page, "the");
      return;
    case "Search panel, with long names":
      await reachSearchPanel(page, "W");
      return;
    case "Settings, Skills with long names":
      await reachSkillsLong(page);
      return;
    case "Add skills page, with long names":
      await reachAddSkillsPage(page);
      return;
    case "Skill open, with long text and files":
      await reachOpenSkill(page);
      return;
    case "Card with a long skill":
      await reachSkillCard(page);
      return;
    case "Slash menu in a chat, with long skills":
      await reachChatSlashMenu(page);
      return;
    case "Slash menu on the New tab page, with long skills":
      await reachNewTabSlashMenu(page);
      return;
    case "Settings, MCP servers":
      await reachMcpList(page);
      return;
    case "MCP server open, with long names":
      await reachMcpOpen(page);
      return;
    case "MCP form with three values":
      await reachMcpForm(page);
      return;
    case "MCP client ID form":
      await reachMcpClientId(page);
      return;
    case "MCP long address":
      await reachMcpLongAddress(page);
      return;
    case "MCP import page":
      await reachMcpImport(page);
      return;
    case "Card with a long MCP input":
      await reachMcpCard(page);
      return;
  }
}

export async function cleanupState(
  page: Page,
  state: (typeof STATES)[number],
): Promise<void> {
  if (state === "Reply running, long model name") {
    await page.evaluate(() => {
      (window as unknown as { __releaseLayoutSend?: () => void }).__releaseLayoutSend?.();
    });
    await waitGone(page, ".tab-panel:not([hidden]) .rd-status");
  } else if (state === "Pending PDF document, Page") {
    await denyPendingDocument(page);
  } else if (state === "File open in the right pane") {
    await closeOpenFile(page);
  } else if (
    state === "Settings, Appearance" ||
    state === "Settings, Skills with long names" ||
    state === "Add skills page, with long names" ||
    state === "Skill open, with long text and files" ||
    state === "Settings, MCP servers" ||
    state === "MCP server open, with long names" ||
    state === "MCP form with three values" ||
    state === "MCP client ID form" ||
    state === "MCP long address" ||
    state === "MCP import page"
  ) {
    await closeSettings(page);
  } else if (state === "Card with a long skill") {
    await denySkillCard(page);
  } else if (state === "Card with a long MCP input") {
    await denyMcpCard(page);
  } else if (state === "Cleaned tool result panel open") {
    await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>(
        '.tab-panel:not([hidden]) .rd-step-clean[aria-expanded="true"]',
      );
      button?.click();
    });
    await waitGone(page, '.tab-panel:not([hidden]) .rd-raw');
  } else if (state === "Summary card open") {
    await page.evaluate(() => {
      const line = document.querySelector<HTMLElement>(
        '.tab-panel:not([hidden]) .rd-fold-line[aria-expanded="true"]',
      );
      line?.click();
    });
    await waitGone(page, '.tab-panel:not([hidden]) .rd-fold-card');
  } else if (state === "Slash menu in a chat, with long skills") {
    await clearSlashMenu(page, ".tab-panel:not([hidden]) .rd-center .t-composer");
  } else if (state === "Slash menu on the New tab page, with long skills") {
    await clearSlashMenu(page, ".tab-panel:not([hidden]) .rd-newtab .t-composer");
  } else if (state === "Effort menu open") {
    if (await isVisible(page, ".rd-effort-menu")) {
      await click(page, ".tab-panel:not([hidden]) .rd-newtab .rd-effort");
      await waitGone(page, ".rd-effort-menu");
    }
  } else if (state === "Attach menu open") {
    if (await isVisible(page, '[role="menu"][aria-label="Add files"]')) {
      await click(page, ".tab-panel:not([hidden]) .rd-newtab .rd-attach-plus");
      await waitGone(page, '[role="menu"][aria-label="Add files"]');
    }
  } else if (state === "Profile menu open") {
    if (await isVisible(page, '[role="menu"][aria-label="Profile menu"]')) {
      await click(page, ".rd-acct");
      await waitGone(page, '[role="menu"][aria-label="Profile menu"]');
    }
  } else if (
    state === "Answered aside with a long answer" ||
    state === "Ask card with model menu open"
  ) {
    await closeMenus(page);
  } else if (
    state === "Failed reply, out of credits" ||
    state === "Failed reply, cut off" ||
    state === "Chat tab with one item in the Trash"
  ) {
    await closeMenus(page);
    await clickTab(page, "New tab");
    await waitVisible(page, ".tab-panel:not([hidden]) .rd-newtab");
  } else if (state === "Drag over a Home folder, with the pill") {
    await cleanupHomeImportDrag(page);
  } else if (state === "Prompt box with three file cards and an image") {
    await cleanupPromptAttachments(page);
  } else if (state === "Linked folders, one missing") {
    await closeMenus(page);
  } else if (state === "Linked folder with long files") {
    await page.evaluate(() => {
      document
        .querySelector<HTMLElement>(".tab-panel:not([hidden]) .rd-pane-file-x")
        ?.click();
    });
    await waitGone(page, ".tab-panel:not([hidden]) .rd-right .rd-files");
  } else if (state === "Home, Trash with a 120-character name") {
    await click(page, ".tab-panel:not([hidden]) .rd-toolbar [data-drop-trash]");
    await waitGone(page, ".tab-panel:not([hidden]) .rd-files--trash");
  } else if (state === "Twelve tabs, with long names") {
    await clickTab(page, "New tab");
    await waitVisible(page, ".tab-panel:not([hidden]) .rd-newtab");
  } else if (
    state === "Search panel, with results" ||
    state === "Search panel, with long names"
  ) {
    if (await isVisible(page, ".rd-find")) {
      await page.keyboard.press("Escape");
      await waitGone(page, ".rd-find");
    }
  }
  // The document states sit before onboarding, whose state reloads the harness.
}
