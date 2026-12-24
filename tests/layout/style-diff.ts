import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { chromium } from "playwright";
import type { Browser, BrowserContext, Page } from "playwright";
import react from "@vitejs/plugin-react";
import { createServer } from "vite";
import type { ViteDevServer } from "vite";
import {
  SIZES,
  PANES,
  STATES,
  MAIN_STATES,
  THEMED_SETTINGS_STATES,
  configureStates,
  openHarness,
  setTheme,
  reachState,
  cleanupState,
} from "./states";
import type { PaneMode } from "./mock-ipc";

const ORIGIN_FILES = ["tokens", "app", "template", "deco", "providers", "readout"];
const CURRENT_FILES = ["tokens", "readout"];

function gitFile(name: string): string {
  return execFileSync("git", ["show", `origin/main:src/ui/styles/${name}.css`], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function originCss(): string {
  return ORIGIN_FILES.map(gitFile).join("\n");
}

function currentCss(): string {
  return CURRENT_FILES.map((name) =>
    readFileSync(`${process.cwd()}/src/ui/styles/${name}.css`, "utf8"),
  ).join("\n");
}

interface StyleScan {
  props: string[];
  custom: string[];
  rootCustom: string[];
  pseudoSelectors: string[];
}

function scanCss(css: string): StyleScan {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const props = new Set<string>();
  const custom = new Set<string>();
  for (const match of clean.matchAll(/\{([^{}]*)\}/g)) {
    for (const part of (match[1] ?? "").split(";")) {
      const colon = part.indexOf(":");
      if (colon < 0) continue;
      const prop = part.slice(0, colon).trim().toLowerCase();
      if (!/^(--)?[a-z][a-z0-9-]*$/.test(prop)) continue;
      if (prop.startsWith("--")) custom.add(prop);
      else props.add(prop);
    }
  }
  const pseudoSelectors = new Set<string>();
  for (const match of clean.matchAll(/([^{}]+)\{/g)) {
    const header = match[1] ?? "";
    if (header.trim().startsWith("@")) continue;
    for (const raw of header.split(",")) {
      const selector = raw.trim();
      const pseudo = /^(.*)::(?:before|after)$/.exec(selector);
      if (pseudo && pseudo[1] && pseudo[1].trim()) pseudoSelectors.add(pseudo[1].trim());
    }
  }
  return {
    props: [...props],
    custom: [...custom],
    rootCustom: [],
    pseudoSelectors: [...pseudoSelectors],
  };
}

/**
 * Installed before any page script: replaces the Vite-injected stylesheets for
 * src/ui/styles with the chosen bundle, so both variants render the same DOM.
 */
function initStyleSwap(css: string): void {
  const styleText = css;
  const install = (): void => {
    const root = document.documentElement;
    if (!root) return;
    const viteStyles = [...document.querySelectorAll("style[data-vite-dev-id]")].filter(
      (style) => (style.getAttribute("data-vite-dev-id") ?? "").includes("/src/ui/styles/"),
    );
    const existing = document.getElementById("__style_diff_sheet");
    if (existing && existing.textContent === styleText && viteStyles.length === 0) return;
    if (existing) {
      existing.textContent = styleText;
    } else {
      const tag = document.createElement("style");
      tag.id = "__style_diff_sheet";
      (document.head ?? root).appendChild(tag);
      tag.textContent = styleText;
    }
    for (const style of viteStyles) style.remove();
  };
  const observer = new MutationObserver(() => install());
  observer.observe(document, { childList: true, subtree: true });
  install();
}

interface SnapshotConfig {
  props: string[];
  custom: string[];
  rootCustom: string[];
  pseudoSelectors: string[];
}

interface Snapshot {
  count: number;
  styles: Array<[string, string]>;
}

function installSnapshotHelpers(cfg: SnapshotConfig): void {
  interface Helpers {
    __styleDiffFind?: (path: string) => Element | null;
    __styleDiffDetails?: (
      paths: string[],
    ) => Record<string, { element: string; before: string; after: string; label: string }>;
    __styleDiffSnapshot?: () => Snapshot;
  }
  const w = window as unknown as Helpers;
  // Expand shorthands to the longhands getComputedStyle reports.
  const names = new Set<string>(cfg.props);
  for (const prop of cfg.props) {
    try {
      const probe = document.createElement("div");
      probe.style.setProperty(prop, "inherit");
      for (let index = 0; index < probe.style.length; index += 1) {
        const item = probe.style.item(index);
        if (item) names.add(item);
      }
    } catch {
      // Ignore properties the engine rejects.
    }
  }
  for (const name of cfg.custom) names.add(name);
  const propNames = [...names].sort();
  const rootNames = [...new Set([...propNames, ...cfg.rootCustom])].sort();
  let pseudoElements: WeakSet<Element> | null = null;
  const ensurePseudoElements = (): WeakSet<Element> => {
    if (pseudoElements) return pseudoElements;
    pseudoElements = new WeakSet<Element>();
    for (const selector of cfg.pseudoSelectors) {
      try {
        for (const el of document.querySelectorAll(selector)) pseudoElements.add(el);
      } catch {
        // Dynamic pseudo-classes that querySelectorAll cannot evaluate.
      }
    }
    if (document.documentElement) pseudoElements.add(document.documentElement);
    if (document.body) pseudoElements.add(document.body);
    return pseudoElements;
  };

  const pathOf = (el: Element): string => {
    const parts: string[] = [];
    let node: Element | null = el;
    while (node && node !== document.body) {
      const parent: Element | null = node.parentElement;
      if (!parent) break;
      const tag = node.tagName.toLowerCase();
      let index = 0;
      let sibling = node.previousElementSibling;
      while (sibling) {
        if (sibling.tagName.toLowerCase() === tag) index += 1;
        sibling = sibling.previousElementSibling;
      }
      parts.push(`${tag}[${index}]`);
      node = parent;
    }
    return ["body", ...parts.reverse()].join("/");
  };
  const find = (path: string): Element | null => {
    const parts = path.split("/");
    if (parts[0] !== "body") return null;
    let current: Element | null = document.body;
    for (const part of parts.slice(1)) {
      if (!current) return null;
      const match = /^([a-z0-9-]+)\[(\d+)\]$/.exec(part);
      if (!match) return null;
      const tag = match[1];
      const wanted = Number(match[2]);
      let index = 0;
      let next: Element | null = null;
      for (const child of current.children) {
        if (child.tagName.toLowerCase() !== tag) continue;
        if (index === wanted) {
          next = child;
          break;
        }
        index += 1;
      }
      current = next;
    }
    return current;
  };
  const hashStyle = (
    style: CSSStyleDeclaration,
    list: readonly string[],
  ): string => {
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    let length = 0;
    for (const name of list) {
      const value = style.getPropertyValue(name);
      if (!value) continue;
      length += name.length + value.length + 2;
      for (let index = 0; index < name.length; index += 1) {
        const code = name.charCodeAt(index);
        h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ code, 0x811c9dc5) >>> 0;
      }
      h1 = Math.imul(h1 ^ 58, 0x01000193) >>> 0;
      for (let index = 0; index < value.length; index += 1) {
        const code = value.charCodeAt(index);
        h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ code, 0x811c9dc5) >>> 0;
      }
      h1 = Math.imul(h1 ^ 59, 0x01000193) >>> 0;
    }
    return `${h1.toString(16)}:${h2.toString(16)}:${length}`;
  };
  const serializeStyle = (style: CSSStyleDeclaration, list: readonly string[]): string => {
    let out = "";
    for (const name of list) {
      const value = style.getPropertyValue(name);
      if (value) out += `${name}:${value}\n`;
    }
    return out;
  };
  const serialize = (el: Element): { element: string; before: string; after: string; label: string } => {
    const list = el === document.documentElement || el === document.body ? rootNames : propNames;
    const pseudos = ensurePseudoElements();
    const output = {
      element: serializeStyle(getComputedStyle(el), list),
      before: "",
      after: "",
      label: `${el.tagName.toLowerCase()}${
        (el.getAttribute("class") ?? "")
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .slice(0, 4)
          .map((name) => `.${name}`)
          .join("")
      }${el.closest(".rd-msg-body") ? "@msgbody" : ""}`,
    };
    if (pseudos.has(el)) {
      output.before = serializeStyle(getComputedStyle(el, "::before"), list);
      output.after = serializeStyle(getComputedStyle(el, "::after"), list);
    }
    return output;
  };
  w.__styleDiffFind = find;
  w.__styleDiffDetails = (paths) => {
    const out: Record<string, { element: string; before: string; after: string; label: string }> = {};
    for (const path of paths) {
      const el = find(path);
      if (el) out[path] = serialize(el);
    }
    return out;
  };
  w.__styleDiffSnapshot = () => {
    const styles: Array<[string, string]> = [];
    const all = [document.body, ...document.body.querySelectorAll("*")];
    const pseudos = ensurePseudoElements();
    for (const el of all) {
      if (!el) continue;
      const list = el === document.documentElement || el === document.body ? rootNames : propNames;
      const style = getComputedStyle(el);
      let combined = hashStyle(style, list);
      if (pseudos.has(el)) {
        combined += `|${hashStyle(getComputedStyle(el, "::before"), list)}|${hashStyle(
          getComputedStyle(el, "::after"),
          list,
        )}`;
      }
      styles.push([pathOf(el), combined]);
    }
    return { count: all.length, styles };
  };
}

async function injectHelpers(page: Page, config: SnapshotConfig): Promise<void> {
  await page.addInitScript({
    content: `(${installSnapshotHelpers.toString()})(${JSON.stringify(config)});`,
  });
}

async function injectCss(page: Page, css: string): Promise<void> {
  await page.addInitScript(`(${initStyleSwap.toString()})(${JSON.stringify(css)});`);
  await page.addInitScript({
    content: `
      (() => {
        const NativeDate = Date;
        const fixed = 1760000000000;
        function FixedDate(...args) {
          if (!new.target) return new NativeDate(fixed).toString();
          return args.length === 0 ? new NativeDate(fixed) : new NativeDate(...args);
        }
        FixedDate.now = () => fixed;
        FixedDate.parse = NativeDate.parse.bind(NativeDate);
        FixedDate.UTC = NativeDate.UTC.bind(NativeDate);
        FixedDate.prototype = NativeDate.prototype;
        globalThis.Date = FixedDate;
        Math.random = () => 0.42;
      })();
    `,
  });
}

async function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const fn = (
      window as unknown as {
        __styleDiffSnapshot?: () => { count: number; styles: Array<[string, string]> };
      }
    ).__styleDiffSnapshot;
    if (!fn) throw new Error("Snapshot helpers are not installed");
    return fn();
  });
}

async function details(
  page: Page,
  paths: string[],
): Promise<Record<string, { element: string; before: string; after: string; label: string }>> {
  return page.evaluate((wanted) => {
    const fn = (
      window as unknown as {
        __styleDiffDetails?: (
          paths: string[],
        ) => Record<string, { element: string; before: string; after: string; label: string }>;
      }
    ).__styleDiffDetails;
    if (!fn) throw new Error("Snapshot helpers are not installed");
    return fn(wanted);
  }, paths);
}

function parseStyle(text: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    map.set(line.slice(0, colon), line.slice(colon + 1));
  }
  return map;
}

async function diffStyles(
  label: string,
  pageA: Page,
  pageB: Page,
): Promise<{ elements: number; diffs: string[] }> {
  const [a, b] = await Promise.all([snapshot(pageA), snapshot(pageB)]);
  const mapA = new Map(a.styles);
  const mapB = new Map(b.styles);
  const paths = new Set([...mapA.keys(), ...mapB.keys()]);
  const differing: string[] = [];
  for (const path of paths) {
    if (mapA.get(path) !== mapB.get(path)) differing.push(path);
  }
  const diffs: string[] = [];
  if (differing.length > 0) {
    const [detA, detB] = await Promise.all([details(pageA, differing), details(pageB, differing)]);
    for (const path of differing.sort()) {
      const left = detA[path];
      const right = detB[path];
      if (!left || !right) {
        diffs.push(`${label} ${path}: element exists on only one side`);
        continue;
      }
      for (const part of ["element", "before", "after"] as const) {
        const lm = parseStyle(left[part]);
        const rm = parseStyle(right[part]);
        const props = new Set([...lm.keys(), ...rm.keys()]);
        for (const prop of [...props].sort()) {
          const lv = lm.get(prop);
          const rv = rm.get(prop);
          if (lv !== rv) {
            const pseudo = part === "element" ? "" : `::${part} `;
            diffs.push(
              `${label} ${path} [${left.label}] ${pseudo}${prop}: ${lv ?? "<absent>"} -> ${rv ?? "<absent>"}`,
            );
          }
        }
      }
    }
  }
  return { elements: a.count, diffs };
}

async function screenshotDiff(
  pageA: Page,
  pageB: Page,
  label: string,
): Promise<{ differ: boolean; detail: string }> {
  const a = await pageA.screenshot({ fullPage: true, animations: "disabled", caret: "hide" });
  const b = await pageB.screenshot({ fullPage: true, animations: "disabled", caret: "hide" });
  if (a.equals(b)) return { differ: false, detail: "" };
  if (process.env.STYLE_DIFF_SAVE) {
    const safe = label.replace(/[^a-zA-Z0-9]+/g, "-");
    writeFileSync(`/private/var/folders/pn/g6pmj6cd5msc66c97wd8k_8c0000gn/T/opencode/fold/a-${safe}.png`, a);
    writeFileSync(`/private/var/folders/pn/g6pmj6cd5msc66c97wd8k_8c0000gn/T/opencode/fold/b-${safe}.png`, b);
  }
  const detail = await pageA.evaluate(
    async ({ left, right }) => {
      const load = (src: string): Promise<HTMLImageElement> =>
        new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = reject;
          img.src = src;
        });
      const [ia, ib] = await Promise.all([load(left), load(right)]);
      if (ia.width !== ib.width || ia.height !== ib.height) {
        return `size ${ia.width}x${ia.height} vs ${ib.width}x${ib.height}`;
      }
      const canvas = document.createElement("canvas");
      canvas.width = ia.width;
      canvas.height = ia.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return "no canvas";
      ctx.drawImage(ia, 0, 0);
      const da = ctx.getImageData(0, 0, ia.width, ia.height).data;
      ctx.clearRect(0, 0, ia.width, ia.height);
      ctx.drawImage(ib, 0, 0);
      const db = ctx.getImageData(0, 0, ia.width, ia.height).data;
      let count = 0;
      let minX = ia.width;
      let minY = ia.height;
      let maxX = -1;
      let maxY = -1;
      for (let y = 0; y < ia.height; y += 1) {
        for (let x = 0; x < ia.width; x += 1) {
          const idx = (y * ia.width + x) * 4;
          if (
            da[idx] !== db[idx] ||
            da[idx + 1] !== db[idx + 1] ||
            da[idx + 2] !== db[idx + 2] ||
            da[idx + 3] !== db[idx + 3]
          ) {
            count += 1;
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
          }
        }
      }
      return `pixels ${count} bbox ${minX},${minY}..${maxX},${maxY}`;
    },
    {
      left: `data:image/png;base64,${a.toString("base64")}`,
      right: `data:image/png;base64,${b.toString("base64")}`,
    },
  );
  return { differ: true, detail };
}

async function hasMessageBody(page: Page): Promise<boolean> {
  return page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>(".rd-msg-body")].some((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    }),
  );
}

describe("stage 77 style diff", () => {
  it(
    "compares every layout-audit combination between stage 76 and the working tree",
    async () => {
      const executable = chromium.executablePath();
      if (!existsSync(executable)) throw new Error("Run: npx playwright install chromium");
      const before = originCss();
      const after = currentCss();
      const beforeNonTokens = ORIGIN_FILES.filter((name) => name !== "tokens")
        .map(gitFile)
        .join("\n");
      const afterNonTokens = readFileSync(
        `${process.cwd()}/src/ui/styles/readout.css`,
        "utf8",
      );
      const beforeScan = scanCss(beforeNonTokens);
      const afterScan = scanCss(afterNonTokens);
      const snapshotConfig: SnapshotConfig = {
        props: [...new Set([...beforeScan.props, ...afterScan.props])],
        // Rendered styles are compared through standard computed properties; CSS custom
        // properties are variables whose effects are captured by the properties that use them.
        custom: [],
        rootCustom: [],
        pseudoSelectors: [
          ...new Set([...beforeScan.pseudoSelectors, ...afterScan.pseudoSelectors]),
        ],
      };
      const browser: Browser = await chromium.launch({ headless: true, args: ["--disable-lcd-text", "--disable-partial-raster", "--disable-gpu-compositing", "--force-color-profile=srgb"] });
      const server: ViteDevServer = await createServer({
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
      if (!address || typeof address === "string") throw new Error("Vite did not report a port");
      configureStates(`http://127.0.0.1:${address.port}`);
      let combinationsCompared = 0;
      let elementsCompared = 0;
      const styleDiffs: string[] = [];
      const shotDiffLabels: string[] = [];
      const shotDiffWithoutMessages: string[] = [];
      const quick = Boolean(process.env.STYLE_DIFF_QUICK);
      try {
        const compareSizes = quick ? [SIZES[1]] : SIZES;
        const comparePanes = quick ? [PANES[0] as PaneMode] : PANES;
        const combinations = compareSizes.flatMap((size) =>
          comparePanes.map((panes) => ({ size, panes })),
        );
        let next = 0;
        const worker = async (): Promise<void> => {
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
              const pageA = await context.newPage();
              const pageB = await context.newPage();
              await injectHelpers(pageA, snapshotConfig);
              await injectHelpers(pageB, snapshotConfig);
              await injectCss(pageA, before);
              await injectCss(pageB, after);
              const compare = async (
                theme: "dark" | "light",
                state: (typeof STATES)[number],
              ): Promise<void> => {
                const label = `${size.width}x${size.height} ${panes} ${theme} ${state}`;
                await Promise.all([
                  pageA.evaluate(() => document.fonts.ready),
                  pageB.evaluate(() => document.fonts.ready),
                  pageA.evaluate(
                    () =>
                      new Promise<void>((resolve) => {
                        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
                      }),
                  ),
                  pageB.evaluate(
                    () =>
                      new Promise<void>((resolve) => {
                        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
                      }),
                  ),
                ]);
                const t0 = Date.now();
                const computed = await diffStyles(label, pageA, pageB);
                const t1 = Date.now();
                if (process.env.STYLE_DIFF_TIME) {
                  process.stdout.write(`time diff ${label} ${t1 - t0}ms diffs=${computed.diffs.length}\n`);
                }
                combinationsCompared += 1;
                elementsCompared += computed.elements;
                for (const diff of computed.diffs) styleDiffs.push(diff);
                const shot = await screenshotDiff(pageA, pageB, label);
                const t2 = Date.now();
                if (process.env.STYLE_DIFF_TIME) {
                  process.stdout.write(`time shot ${label} ${t2 - t1}ms ${shot.detail}\n`);
                }
                if (shot.differ) {
                  shotDiffLabels.push(`${label} (${shot.detail})`);
                  if (!(await hasMessageBody(pageA))) shotDiffWithoutMessages.push(label);
                }
              };
              const setupTheme = async (wanted: "dark" | "light"): Promise<void> => {
                await Promise.all(
                  [pageA, pageB].map(async (page) => {
                    await page.evaluate((theme) => {
                      document.documentElement.dataset.theme = theme;
                    }, wanted);
                    await page.evaluate(() => document.fonts.ready);
                  }),
                );
              };
              const panelsFor = (): Page[] => [pageA, pageB];
              await Promise.all(panelsFor().map((page) => openHarness(page, panes)));
              const only = process.env.STYLE_DIFF_ONLY
                ? new Set(process.env.STYLE_DIFF_ONLY.split("|"))
                : null;
              for (const state of MAIN_STATES.filter((item) => !only || only.has(item))) {
                await Promise.all(
                  panelsFor().map((page) => reachState(page, state, panes, "dark")),
                );
                await compare("dark", state);
                if (!THEMED_SETTINGS_STATES.has(state)) {
                  await setupTheme("light");
                  await compare("light", state);
                  await setupTheme("dark");
                }
                await Promise.all(panelsFor().map((page) => cleanupState(page, state)));
              }
              await Promise.all(panelsFor().map((page) => setTheme(page, "light")));
              for (const state of MAIN_STATES) {
                if (only && !only.has(state)) continue;
                if (!THEMED_SETTINGS_STATES.has(state)) continue;
                await Promise.all(
                  panelsFor().map((page) => reachState(page, state, panes, "light")),
                );
                await compare("light", state);
                await Promise.all(panelsFor().map((page) => cleanupState(page, state)));
              }
              for (const setupState of ([
                "Onboarding step 1",
                'Onboarding step 2, with Ollama missing and "Other providers" open',
              ] as const).filter((item) => !only || only.has(item))) {
                await Promise.all(
                  panelsFor().map((page) => reachState(page, setupState, panes, "dark")),
                );
                await compare("dark", setupState);
                await setupTheme("light");
                await compare("light", setupState);
                await setupTheme("dark");
              }
            } finally {
              await context.close();
            }
          }
        };
        await Promise.all([worker(), worker(), worker(), worker(), worker()]);
      } finally {
        await browser.close();
        await server.close();
      }
      const write = (line: string): void => {
        process.stdout.write(`${line}\n`);
      };
      write(`style-diff: combinations compared: ${combinationsCompared}`);
      write(`style-diff: elements compared: ${elementsCompared}`);
      write(
        `style-diff: computed style differences: ${styleDiffs.length} (in ${
          new Set(styleDiffs.map((line) => line.split(" ").slice(0, 7).join(" "))).size
        } elements)`,
      );
      if (process.env.STYLE_DIFF_SUMMARY) {
        const groups = new Map<string, { count: number; example: string }>();
        for (const line of styleDiffs) {
          const match = /\[([^\]]+)\] ([^:]+): /.exec(line);
          const key = match ? `${match[1]} ${match[2]}` : line;
          const existing = groups.get(key);
          if (existing) existing.count += 1;
          else groups.set(key, { count: 1, example: line });
        }
        for (const [key, info] of [...groups].sort((a, b) => b[1].count - a[1].count).slice(0, 120)) {
          write(`style-diff: summary ${info.count}x ${key} :: ${info.example.split(": ").slice(1).join(": ")}`);
        }
      } else {
        for (const line of styleDiffs) write(`style-diff: ${line}`);
      }
      write(`style-diff: screenshots that differ: ${shotDiffLabels.length}`);
      for (const label of shotDiffLabels) write(`style-diff: screenshot differs: ${label}`);
      if (shotDiffWithoutMessages.length > 0) {
        write(
          `style-diff: screenshots that differ without a visible .rd-msg-body: ${shotDiffWithoutMessages.length}`,
        );
        for (const label of shotDiffWithoutMessages) {
          write(`style-diff: screenshot without message body differs: ${label}`);
        }
      }
      const expected = quick
        ? 2 * STATES.length
        : SIZES.length * 3 * 2 * STATES.length;
      write(
        `style-diff: checksum ${createHash("sha1").update(String(combinationsCompared)).digest("hex")}`,
      );
      if (!process.env.STYLE_DIFF_ONLY) expect(combinationsCompared).toBe(expected);
    },
    30 * 60 * 1000,
  );
});
