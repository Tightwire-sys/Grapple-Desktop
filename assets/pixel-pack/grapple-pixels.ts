/**
 * Grapple Pixel System v2 — App-Authentic, Auto-Shaded SVG Pixel Art for Tauri v2
 * -------------------------------------------------------------------------------
 * Zero-dependency TypeScript library tailored to Grapple's exact features,
 * Blueprint tokens, 3-tone Home desktop objects, serrated Receipt chrome,
 * and Tauri splashscreen / multi-window architecture.
 */

export type PixelChannel =
  | "h" // --px-accent-hi (3-tone bright highlight)
  | "#" // --px-accent (primary brand fill)
  | "d" // --px-accent-lo (3-tone deep shade / border)
  | "s" // --px-accent-soft (soft accent tint)
  | "w" // --px-surface (paper / page fill for chats, about.md, receipts)
  | "@" // --px-fg (primary ink)
  | "~" // --px-mute (muted ink)
  | "-" // --px-line2 (structural hardware / unlit posts)
  | "=" // --px-line (subtle blueprint ticks / paper lines)
  | "+" // --px-ok (Key guard / connected / Ollama free)
  | "!"; // --px-warn (Snag / budget circuit breaker)

export const CHANNEL_FILL: Record<PixelChannel, string> = {
  h: "var(--px-accent-hi)",
  "#": "var(--px-accent)",
  d: "var(--px-accent-lo)",
  s: "var(--px-accent-soft)",
  w: "var(--px-surface)",
  "@": "var(--px-fg)",
  "~": "var(--px-mute)",
  "-": "var(--px-line2)",
  "=": "var(--px-line)",
  "+": "var(--px-ok)",
  "!": "var(--px-warn)",
};

export interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
  fill: string;
}

export interface PixelAsset {
  id: string;
  name: string;
  category: "desktop" | "icon" | "empty" | "brand" | "decoration" | "provider" | "stamp" | "overlay" | "wallpaper";
  width: number;
  height: number;
  note: string;
  rows: readonly string[];
}

export interface RenderOptions {
  /** Integer scale multiplier (1, 2, 3, 4...). Never use fractional scales. */
  scale?: number;
  className?: string;
  title?: string;
  /** Per-element palette override (e.g. color-code one Home folder) */
  palette?: "blueprint" | "emerald" | "ember" | "violet" | "amber" | "ink";
  overrides?: Partial<Record<PixelChannel, string>>;
  flipX?: boolean;
  flipY?: boolean;
}

const SVG_NS = "http://www.w3.org/2000/svg";

export function bitmapToRects(
  rows: readonly string[],
  overrides?: Partial<Record<PixelChannel, string>>
): PixelRect[] {
  const rects: PixelRect[] = [];
  for (let y = 0; y < rows.length; y++) {
    const row = rows[y];
    let x = 0;
    while (x < row.length) {
      const ch = row[x] as PixelChannel | ".";
      if (ch === "." || ch === " " || !(ch in CHANNEL_FILL)) {
        x++;
        continue;
      }
      let w = 1;
      while (x + w < row.length && row[x + w] === ch) w++;
      rects.push({ x, y, w, h: 1, fill: overrides?.[ch] ?? CHANNEL_FILL[ch] });
      x += w;
    }
  }
  return rects;
}

function buildFlip(w: number, h: number, flipX?: boolean, flipY?: boolean): string {
  if (!flipX && !flipY) return "";
  return `translate(${flipX ? w : 0} ${flipY ? h : 0}) scale(${flipX ? -1 : 1} ${flipY ? -1 : 1})`;
}

export function toSvgString(asset: PixelAsset, opts: RenderOptions = {}): string {
  const scale = Math.max(1, Math.round(opts.scale ?? 2));
  const rects = bitmapToRects(asset.rows, opts.overrides)
    .map((r) => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${r.fill}"/>`)
    .join("");
  const tf = buildFlip(asset.width, asset.height, opts.flipX, opts.flipY);
  const inner = tf ? `<g transform="${tf}">${rects}</g>` : rects;
  const pal = opts.palette ? ` data-palette="${opts.palette}"` : "";
  return `<svg xmlns="${SVG_NS}" class="px-svg"${pal} width="${asset.width * scale}" height="${asset.height * scale}" viewBox="0 0 ${asset.width} ${asset.height}" shape-rendering="crispEdges" aria-hidden="true">${inner}</svg>`;
}

export function renderPixelSvg(asset: PixelAsset, opts: RenderOptions = {}): SVGSVGElement {
  const scale = Math.max(1, Math.round(opts.scale ?? 2));
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", ["px-svg", opts.className].filter(Boolean).join(" "));
  if (opts.palette) svg.setAttribute("data-palette", opts.palette);
  svg.setAttribute("width", String(asset.width * scale));
  svg.setAttribute("height", String(asset.height * scale));
  svg.setAttribute("viewBox", `0 0 ${asset.width} ${asset.height}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  if (opts.title) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", opts.title);
  } else {
    svg.setAttribute("aria-hidden", "true");
  }
  const tf = buildFlip(asset.width, asset.height, opts.flipX, opts.flipY);
  const target: SVGElement = tf
    ? (() => {
        const g = document.createElementNS(SVG_NS, "g");
        g.setAttribute("transform", tf);
        svg.appendChild(g);
        return g;
      })()
    : svg;
  for (const r of bitmapToRects(asset.rows, opts.overrides)) {
    const el = document.createElementNS(SVG_NS, "rect");
    el.setAttribute("x", String(r.x));
    el.setAttribute("y", String(r.y));
    el.setAttribute("width", String(r.w));
    el.setAttribute("height", String(r.h));
    el.setAttribute("fill", r.fill);
    target.appendChild(el);
  }
  return svg;
}

/* ==========================================================================
   1. HOME DESKTOP OBJECTS (32x32 — 3-tone shaded, matches Grapple Files view)
   ========================================================================== */

export const DESKTOP_ASSETS: Record<string, PixelAsset> = {
  deskFolderClosed: {
    id: "deskFolderClosed",
    name: "Project Folder (Closed)",
    category: "desktop",
    width: 32,
    height: 32,
    note: "3-tone shaded folder matching Grapple's Home desktop. Recolor per folder with data-palette.",
    rows: [
      "................................",
      "................................",
      "................................",
      "................................",
      "...dddddddddd...................",
      "..dhhhhhhhhhhd..................",
      "..d##########dddddddddddddddd...",
      "..d##########################d..",
      "..dddddddddddddddddddddddddddd..",
      "..dhhhhhhhhhhhhhhhhhhhhhhhhhhd..",
      "..dhhhhhhhhhhhhhhhhhhhhhhhhhhd..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..dddddddddddddddddddddddddddd..",
      "...dddddddddddddddddddddddddd...",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  deskFolderOpen: {
    id: "deskFolderOpen",
    name: "Project Folder (Open)",
    category: "desktop",
    width: 32,
    height: 32,
    note: "Active / hovered desktop folder showing a white chat sheet tucked inside.",
    rows: [
      "................................",
      "................................",
      "................................",
      "...dddddddddd...................",
      "..d##########d..................",
      "..d##########dddddddddddddddd...",
      "..d####wwwwwwwwwwwwwwwwww####d..",
      "..d####w================w####d..",
      "..d####w=##############=w####d..",
      "..d####w================w####d..",
      "..dddddddddddddddddddddddddddd..",
      ".dhhhhhhhhhhhhhhhhhhhhhhhhhhhhd.",
      ".dhhhhhhhhhhhhhhhhhhhhhhhhhhhhd.",
      ".d############################d.",
      ".d############################d.",
      ".d############################d.",
      ".d############################d.",
      ".d############################d.",
      ".d############################d.",
      ".d############################d.",
      ".d############################d.",
      ".d############################d.",
      ".d############################d.",
      ".d############################d.",
      "..d##########################d..",
      "..dddddddddddddddddddddddddddd..",
      "...dddddddddddddddddddddddddd...",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  deskFolderAbout: {
    id: "deskFolderAbout",
    name: "Folder with about.md",
    category: "desktop",
    width: 32,
    height: 32,
    note: "Project folder pinned with an about.md context badge in the bottom-right corner.",
    rows: [
      "................................",
      "................................",
      "................................",
      "................................",
      "...dddddddddd...................",
      "..dhhhhhhhhhhd..................",
      "..d##########dddddddddddddddd...",
      "..d##########################d..",
      "..dddddddddddddddddddddddddddd..",
      "..dhhhhhhhhhhhhhhhhhhhhhhhhhhd..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d##########################d..",
      "..d################@@@@@@@@@@d..",
      "..d################@wwwwwwww@d..",
      "..d################@w######w@d..",
      "..d################@wwwwwwww@d..",
      "..d################@w------w@d..",
      "..d################@wwwwwwww@d..",
      "..d################@w----www@d..",
      "..d################@wwwwwwww@d..",
      "..ddddddddddddddddd@@@@@@@@@@d..",
      "...dddddddddddddddddddddddddd...",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  deskChatFile: {
    id: "deskChatFile",
    name: "Chat File",
    category: "desktop",
    width: 32,
    height: 32,
    note: "Chats-as-files desktop icon matching Grapple's folded white page with blue text bars.",
    rows: [
      "................................",
      "................................",
      "......@@@@@@@@@@@@@@@...........",
      ".....@wwwwwwwwwwwwwww@..........",
      ".....@wwwwwwwwwwwwwww@@.........",
      ".....@wwwwwwwwwwwwwww@=@........",
      ".....@wwwwwwwwwwwwwww@==@.......",
      ".....@wwwwwwwwwwwwwww@@@@@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www#############www@......",
      ".....@www#############www@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www#############www@......",
      ".....@www#############www@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www#########wwwwwww@......",
      ".....@www#########wwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www-------------www@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www---------wwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@@@@@@@@@@@@@@@@@@@@@......",
      "......===================.......",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  deskBranchChat: {
    id: "deskBranchChat",
    name: "Branched Chat File",
    category: "desktop",
    width: 32,
    height: 32,
    note: "Chat file containing nested side threads / branches.",
    rows: [
      "................................",
      "................................",
      "......@@@@@@@@@@@@@@@...........",
      ".....@wwwwwwwwwwwwwww@..........",
      ".....@wwwwwwwwwwwwwww@@.........",
      ".....@wwwwwwwwwwwwwww@=@........",
      ".....@wwwwwwwwwwwwwww@==@.......",
      ".....@wwwwwwwwwwwwwww@@@@@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@wwww###wwwwwwwwwwww@......",
      ".....@wwww###wwwwwwwwwwww@......",
      ".....@wwwww##wwwwwwwwwwww@......",
      ".....@wwwww##wwww###wwwww@......",
      ".....@wwwww##wwww###wwwww@......",
      ".....@wwwww##www##wwwwwww@......",
      ".....@wwwww######wwwwwwww@......",
      ".....@wwwww##wwwwwwwwwwww@......",
      ".....@wwwww##wwwwwwwwwwww@......",
      ".....@wwwww##wwww+++wwwww@......",
      ".....@wwwww##wwww+++wwwww@......",
      ".....@wwwww##www++wwwwwww@......",
      ".....@wwwww##++wwwwwwwwww@......",
      ".....@wwww###wwwwwwwwwwww@......",
      ".....@wwww###wwwwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@@@@@@@@@@@@@@@@@@@@@......",
      "......===================.......",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  deskAboutMd: {
    id: "deskAboutMd",
    name: "about.md Note",
    category: "desktop",
    width: 32,
    height: 32,
    note: "Folder context note (about.md) with an accent pin header.",
    rows: [
      "................................",
      "................................",
      "..............####..............",
      ".............######.............",
      ".....@@@@@@@@@@@@@@@@@@@@@......",
      ".....@###################@......",
      ".....@###################@......",
      ".....@###################@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www@@@@@@wwwwwwwwww@......",
      ".....@www@@@@@@wwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www-------------www@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www-------------www@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www---------wwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www-------------www@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@www######wwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@wwwwwwwwwwwwwwwwwww@......",
      ".....@@@@@@@@@@@@@@@@@@@@@......",
      "......===================.......",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  deskRouteFile: {
    id: "deskRouteFile",
    name: "Route (Saved Workflow)",
    category: "desktop",
    width: 32,
    height: 32,
    note: "Repeatable Route (code + narrow model calls) depicted as a fixed-line blueprint card.",
    rows: [
      "................................",
      "................................",
      "....dddddddddddddddddddddddd....",
      "...dssssssssssssssssssssssssd...",
      "...ds======================sd...",
      "...dssssssssssssssssssssssssd...",
      "...dssss####ssssssssssssssssd...",
      "...dssss#hh#ssssssssssssssssd...",
      "...dssss####ssssssssssssssssd...",
      "...dsssss##sssssssssssssssssd...",
      "...dsssss##sssssssssssssssssd...",
      "...dsssss##..##..##sssssssssd...",
      "...dsssss##..##..##sssssssssd...",
      "...dsssssssssssss####sssssssd...",
      "...dsssssssssssss#hh#sssssssd...",
      "...dsssssssssssss####sssssssd...",
      "...dssssssssssssss##ssssssssd...",
      "...dssssssssssssss##ssssssssd...",
      "...dssssssssssssss##..##ssssd...",
      "...dssssssssssssss##..##ssssd...",
      "...dssssssssssssssssss++++ssd...",
      "...dssssssssssssssssss+ww+ssd...",
      "...dssssssssssssssssss++++ssd...",
      "...dssssssssssssssssssssssssd...",
      "...ds======================sd...",
      "...dssssssssssssssssssssssssd...",
      "....dddddddddddddddddddddddd....",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  deskLogbook: {
    id: "deskLogbook",
    name: "Logbook (Call History)",
    category: "desktop",
    width: 32,
    height: 32,
    note: "Bound ledger book for call history, spend, and receipts.",
    rows: [
      "................................",
      "................................",
      ".....dddddddddddddddddddddd.....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@###hhhhhhhhhhhh###@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@###wwwwwwwwwwww###@@d....",
      "....d@@###w----------w###@@d....",
      "....d@@###wwwwwwwwwwww###@@d....",
      "....d@@###w--------www###@@d....",
      "....d@@###wwwwwwwwwwww###@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@##################@@d....",
      "....d@@wwwwwwwwwwwwwwwwww@@d....",
      "....d@@==================@@d....",
      "....d@@wwwwwwwwwwwwwwwwww@@d....",
      ".....dddddddddd!!dddddddddd.....",
      "...............!!...............",
      "...............!!...............",
      "................................",
      "................................",
      "................................",
    ],
  },
  deskMemoryVault: {
    id: "deskMemoryVault",
    name: "Memory Vault (MCP)",
    category: "desktop",
    width: 32,
    height: 32,
    note: "Local encrypted memory shared across Claude, Gemini, DeepSeek, Ollama, and MCP.",
    rows: [
      "................................",
      "................................",
      "................................",
      "...........@@@@@@@@@@...........",
      ".........@@----------@@.........",
      "........@@............@@........",
      "........@@............@@........",
      "........@@............@@........",
      "........@@............@@........",
      "......@@@@@@@@@@@@@@@@@@@@......",
      ".....@ssssssssssssssssssss@.....",
      ".....@s------------------s@.....",
      ".....@s------------------s@.....",
      ".....@ssssssss++++ssssssss@.....",
      ".....@sssssss++++++sssssss@.....",
      ".....@sssssss++ww++sssssss@.....",
      ".....@sssssss++ww++sssssss@.....",
      ".....@sssssss++++++sssssss@.....",
      ".....@ssssssss++++ssssssss@.....",
      ".....@sssssssss++sssssssss@.....",
      ".....@sssssssss++sssssssss@.....",
      ".....@sssssssss++sssssssss@.....",
      ".....@s------------------s@.....",
      ".....@ssssssssssssssssssss@.....",
      "......@@@@@@@@@@@@@@@@@@@@......",
      ".......==================.......",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  deskTrash: {
    id: "deskTrash",
    name: "30-Day Trash Bin",
    category: "desktop",
    width: 32,
    height: 32,
    note: "Home dock trash bin for safely parked chats (30-day recovery).",
    rows: [
      "................................",
      "................................",
      "................................",
      "...........@@@@@@@@@@...........",
      "..........@@........@@..........",
      "......@@@@@@@@@@@@@@@@@@@@......",
      ".....@--------------------@.....",
      ".....@@@@@@@@@@@@@@@@@@@@@@.....",
      ".......@================@.......",
      ".......@=--------------=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--@@--@@--@@--=@.......",
      ".......@=--------------=@.......",
      ".......@================@.......",
      "........@@@@@@@@@@@@@@@@........",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
};

/* ==========================================================================
   2. 16x16 GRAPPLE FEATURE ICONS (1-to-1 with Final Roadmap Names)
   ========================================================================== */

export const ICON_ASSETS: Record<string, PixelAsset> = {
  iconThrow: {
    id: "iconThrow",
    name: "Throw (Send)",
    category: "icon",
    width: 16,
    height: 16,
    note: "Accepted horizontal G-hook for the Throw / Send action.",
    rows: [
      "................",
      "................",
      "................",
      "................",
      ".###............",
      "##.##########...",
      "##.###########..",
      ".###.........##.",
      "..............##",
      "........##....##",
      "........####..##",
      ".........##...##",
      "..........##.##.",
      "...........###..",
      "................",
      "................",
    ],
  },
  iconReceipt: {
    id: "iconReceipt",
    name: "Receipt",
    category: "icon",
    width: 16,
    height: 16,
    note: "Serrated paper receipt showing exact payload sent and cost in cents.",
    rows: [
      "................",
      "..@@@@@@@@@@@@..",
      "..@wwwwwwwwww@..",
      "..@w########w@..",
      "..@wwwwwwwwww@..",
      "..@w--------w@..",
      "..@wwwwwwwwww@..",
      "..@w------www@..",
      "..@wwwwwwwwww@..",
      "..@w====++++w@..",
      "..@wwwwwwwwww@..",
      "..@w@@w@@w@@w@..",
      "..@@..@@..@@.@..",
      "................",
      "................",
      "................",
    ],
  },
  iconLogbook: {
    id: "iconLogbook",
    name: "Logbook",
    category: "icon",
    width: 16,
    height: 16,
    note: "Call history ledger of every run, model, and spend.",
    rows: [
      "................",
      "..@@@@@@@@@@@@..",
      "..@##wwwwwwww@..",
      "..@##w------w@..",
      "..@##wwwwwwww@..",
      "..@##w------w@..",
      "..@##wwwwwwww@..",
      "..@##w----www@..",
      "..@##wwwwwwww@..",
      "..@##w------w@..",
      "..@##wwwwwwww@..",
      "..@@@@@@@@@@@@..",
      "......##........",
      "......##........",
      "................",
      "................",
    ],
  },
  iconContextProfiler: {
    id: "iconContextProfiler",
    name: "Context Profiler",
    category: "icon",
    width: 16,
    height: 16,
    note: "Segmented bar showing System, Memory, Files, and History token share.",
    rows: [
      "................",
      ".@@@@@@@@@@@@@@.",
      ".@wwwwwwwwwwww@.",
      ".@w##########w@.",
      ".@w##########w@.",
      ".@wwwwwwwwwwww@.",
      ".@w++++++----w@.",
      ".@w++++++----w@.",
      ".@wwwwwwwwwwww@.",
      ".@w####ssssssw@.",
      ".@w####ssssssw@.",
      ".@wwwwwwwwwwww@.",
      ".@@@@@@@@@@@@@@.",
      "................",
      "................",
      "................",
    ],
  },
  iconKeyGuard: {
    id: "iconKeyGuard",
    name: "Key Guard",
    category: "icon",
    width: 16,
    height: 16,
    note: "Masks API keys before leaving your machine and restores them in tool calls.",
    rows: [
      "................",
      "....++++++++....",
      "..++++++++++++..",
      "..++ssssssss++..",
      "..++ss++++ss++..",
      "..++s++ss++s++..",
      "..++s++++++s++..",
      "..++ss++++ss++..",
      "...++ss++ss++...",
      "...++ss++ss++...",
      "....++ssss++....",
      ".....++++++.....",
      "......++++......",
      ".......++.......",
      "................",
      "................",
    ],
  },
  iconMemory: {
    id: "iconMemory",
    name: "Memory (MCP)",
    category: "icon",
    width: 16,
    height: 16,
    note: "Local encrypted facts shared across all providers and MCP.",
    rows: [
      "................",
      "......####......",
      ".....##ss##.....",
      "......####......",
      ".......##.......",
      "....########....",
      ".......##.......",
      "..###..##..###..",
      ".##s##.##.##s##.",
      "..###..##..###..",
      ".......##.......",
      ".....######.....",
      "....##ssss##....",
      ".....######.....",
      "................",
      "................",
    ],
  },
  iconBudgets: {
    id: "iconBudgets",
    name: "Budgets / Breaker",
    category: "icon",
    width: 16,
    height: 16,
    note: "Quiet spend limits and per-task circuit breaker.",
    rows: [
      "................",
      "....@@@@@@@@....",
      "..@@ssssssss@@..",
      ".@@ss######ss@@.",
      ".@ss##ssssss##@.",
      "@ss##ssssssssss@",
      "@ss##ssssssssss@",
      "@ss##ssssssssss@",
      "@ss##ssssss!!!!@",
      ".@ss##sssss!!!!@",
      ".@@ss######!!!!@",
      "..@@sssssss!!!!@",
      "....@@@@@@@!!!!.",
      "................",
      "................",
      "................",
    ],
  },
  iconGearCheck: {
    id: "iconGearCheck",
    name: "Gear Check (Preflight)",
    category: "icon",
    width: 16,
    height: 16,
    note: "Opt-in preflight cost & payload check before sending.",
    rows: [
      "................",
      ".....@@@@@@.....",
      "..@@@######@@@..",
      "..@wwwwwwwwww@..",
      "..@w++w-----w@..",
      "..@w++w-----w@..",
      "..@wwwwwwwwww@..",
      "..@w++w-----w@..",
      "..@w++w-----w@..",
      "..@wwwwwwwwww@..",
      "..@w##w---www@..",
      "..@w##w---www@..",
      "..@wwwwwwwwww@..",
      "..@@@@@@@@@@@@..",
      "................",
      "................",
    ],
  },
  iconRigging: {
    id: "iconRigging",
    name: "Rigging (Routing)",
    category: "icon",
    width: 16,
    height: 16,
    note: "If-then routing rules sending short prompts to cheap models and hard ones to strong models.",
    rows: [
      "................",
      "...........##...",
      "..........####..",
      ".......####..##.",
      "......##........",
      ".....##.........",
      ".####...........",
      "##.####.........",
      "##.####.........",
      ".####...........",
      ".....++.........",
      "......++........",
      ".......++++..++.",
      "..........++++..",
      "...........++...",
      "................",
    ],
  },
  iconRoute: {
    id: "iconRoute",
    name: "Route (Recipe)",
    category: "icon",
    width: 16,
    height: 16,
    note: "Fixed-line repeatable workflow (code + narrow LLM surface).",
    rows: [
      "................",
      "..####..........",
      "..#ww#..........",
      "..####..........",
      "....##..........",
      "....##..##......",
      "........####....",
      "........#ww#....",
      "........####....",
      "..........##....",
      "..........##....",
      "..........++++..",
      "..........+ww+..",
      "..........++++..",
      "................",
      "................",
    ],
  },
  iconGuide: {
    id: "iconGuide",
    name: "Guide (Explorer)",
    category: "icon",
    width: 16,
    height: 16,
    note: "Floating explorer bar & agent that manages chats and folders.",
    rows: [
      "................",
      "....@@@@@@@@....",
      "..@@ssssssss@@..",
      ".@@sssss##sss@@.",
      ".@sssss###ssss@.",
      "@sssss####sssss@",
      "@ssss####ssssss@",
      "@sss####sssssss@",
      "@sss###ssssssss@",
      ".@ss##ssssssss@.",
      ".@@ssssssssss@@.",
      "..@@ssssssss@@..",
      "....@@@@@@@@....",
      "................",
      "................",
      "................",
    ],
  },
  iconLookout: {
    id: "iconLookout",
    name: "Lookout (Watcher)",
    category: "icon",
    width: 16,
    height: 16,
    note: "Quiet ambient watcher that notices repeated patterns and offers a Route.",
    rows: [
      "................",
      "................",
      "................",
      ".....@@@@@@.....",
      "...@@wwwwww@@...",
      "..@www####www@..",
      ".@www######www@.",
      "@www###@@###www@",
      "@www###@@###www@",
      ".@www######www@.",
      "..@www####www@..",
      "...@@wwwwww@@...",
      ".....@@@@@@.....",
      "................",
      "................",
      "................",
    ],
  },
  iconBranch: {
    id: "iconBranch",
    name: "Threads / Branches",
    category: "icon",
    width: 16,
    height: 16,
    note: "Main thread with nested side threads that can be promoted.",
    rows: [
      "................",
      "..####..........",
      "..#ww#..........",
      "..####..........",
      "...##...........",
      "...##.....####..",
      "...##.....#ww#..",
      "...##.....####..",
      "...##....##.....",
      "...#######......",
      "...##...........",
      "...##...........",
      "..####..........",
      "..#ww#..........",
      "..####..........",
      "................",
    ],
  },
  iconHighlightAsk: {
    id: "iconHighlightAsk",
    name: "Highlight to Ask",
    category: "icon",
    width: 16,
    height: 16,
    note: "Select text to hook a side question on a cheap model with its own mini receipt.",
    rows: [
      "................",
      ".--------------.",
      "................",
      ".ssssssssssssss.",
      ".s@@@@@@@@@@@@s.",
      ".s@@@@@@@@@@@@s.",
      ".ssssssssssssss.",
      "................",
      ".------...###...",
      ".........##.##..",
      "........##...##.",
      ".........##.##..",
      "..........###...",
      "................",
      "................",
      "................",
    ],
  },
  iconTearOff: {
    id: "iconTearOff",
    name: "Open in New Window",
    category: "icon",
    width: 16,
    height: 16,
    note: "Pop any tab into its own Tauri v2 window.",
    rows: [
      "................",
      "......##########",
      "......#ssssssss#",
      "......#ssss##ss#",
      "..@@@@#sss###ss#",
      "..@ww@#ss##s#ss#",
      "..@ww@#s##sssss#",
      "..@ww@##########",
      "..@wwwwwwww@....",
      "..@wwwwwwww@....",
      "..@wwwwwwww@....",
      "..@wwwwwwww@....",
      "..@@@@@@@@@@....",
      "................",
      "................",
      "................",
    ],
  },
  iconOllamaLocal: {
    id: "iconOllamaLocal",
    name: "Ollama (Local $0)",
    category: "icon",
    width: 16,
    height: 16,
    note: "Free on-device local models through Ollama—no API key needed.",
    rows: [
      "................",
      ".@@@@@@@@@@@@@@.",
      ".@ssssssssssss@.",
      ".@s++s++ssssss@.",
      ".@ssssssssssss@.",
      ".@ssss++++ssss@.",
      ".@ssss++++ssss@.",
      ".@ssssssssssss@.",
      ".@@@@@@@@@@@@@@.",
      "......@@@@......",
      "......@@@@......",
      "...@@@@@@@@@@...",
      "...@@@@@@@@@@...",
      "................",
      "................",
      "................",
    ],
  },
};

/* ==========================================================================
   3. GRAPPLE EMPTY STATES & FEATURE ILLUSTRATIONS (56x36 Multi-Channel)
   ========================================================================== */

export const EMPTY_STATE_ASSETS: Record<string, PixelAsset> = {
  emptyNewTab: {
    id: "emptyNewTab",
    name: "New Tab — Ready to Throw",
    category: "empty",
    width: 56,
    height: 36,
    note: "Spool and horizontal G-hook poised beside a fresh chat file on the dot-grid.",
    rows: [
      "========================================================",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "....................................@@@@@@@@@@..........",
      "...................................@wwwwwwwwww@.........",
      "..........@@@@@@@@.................@wwwwwwwwww@@........",
      "..........@@@@@@@@.................@wwwwwwwwww@=@.......",
      "...........##--##..................@wwwwwwwwww@@@@......",
      "...........######..................@ww######wwwwww@.....",
      "...........##--##..................@wwwwwwwwwwwwww@.....",
      "...........######..................@ww----------ww@.....",
      "...........##--##......###.........@wwwwwwwwwwwwww@.....",
      "...........######.....##.##########@ww--------wwww@.....",
      "...........##--##.....##.###########wwwwwwwwwwwwww@.....",
      "..........@@@@@@@@.....###.........##wwwwwwwwwwwww@.....",
      "..........@@@@@@@@..................##wwwwwwwwwwww@.....",
      "..............................##....##wwwwwwwwwwww@.....",
      "..............##..##..##..##..####..##@@@@@@@@@@@@@.....",
      "..............##..##..##..##...##...##=============.....",
      "................................##.##...................",
      ".................................###....................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "....------------------------------------------------....",
      "........................................................",
      "........==..........==..........==..........==..........",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  },
  emptyReceipt: {
    id: "emptyReceipt",
    name: "Empty Receipt Panel",
    category: "empty",
    width: 56,
    height: 36,
    note: "Blank serrated receipt slip waiting for your first reply's payload and cost.",
    rows: [
      "========================================================",
      "........................................................",
      "........................................................",
      "..................@@@@@@@@@@@@@@@@@@@@..................",
      "..................@wwwwwwwwwwwwwwwwww@..................",
      "..................@ww####ww--------ww@..................",
      "..................@wwwwwwwwwwwwwwwwww@..................",
      "..................@ww==============ww@..................",
      "..................@wwwwwwwwwwwwwwwwww@..................",
      "..................@ww------....----ww@..................",
      "..................@wwwwwwwwwwwwwwwwww@..................",
      "..................@ww------....----ww@..................",
      "..................@wwwwwwwwwwwwwwwwww@..................",
      "..................@ww------....----ww@..................",
      "..................@wwwwwwwwwwwwwwwwww@..................",
      "..................@ww==============ww@..................",
      "..................@wwwwwwwwwwwwwwwwww@..................",
      "..................@ww@@@@......####ww@..................",
      "..................@ww@@@@......####ww@..................",
      "..................@wwwwwwwwwwwwwwwwww@..................",
      "..................@ww++++++++++++++ww@..................",
      "..................@ww+ssssssssssss+ww@..................",
      "..................@ww++++++++++++++ww@..................",
      "..................@wwwwwwwwwwwwwwwwww@..................",
      "..................@w@@w@@w@@w@@w@@w@@w..................",
      "..................@@..@@..@@..@@..@@..@.................",
      "........................................................",
      "........................................................",
      "....------------------------------------------------....",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  },
  emptyKeyGuard: {
    id: "emptyKeyGuard",
    name: "Key Guard — Masked on the Wire",
    category: "empty",
    width: 56,
    height: 36,
    note: "API key enters the green Key Guard shield and leaves redacted (••••) over the wire.",
    rows: [
      "========================================================",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      ".......................++++++++++.......................",
      ".....................++++++++++++++.....................",
      ".....................++ssssssssss++.....................",
      ".....................++ss++++++ss++.....................",
      "......####...........++s++ssss++s++.....................",
      ".....##..##..........++s++++++++s++.....................",
      "....##....#########..++ss++++++ss++..--..--..++++++.....",
      "....##....#########..++sss++++sss++..--..--..+ssss+.....",
      ".....##..##....##@#...++ss++++ss++...........+s++s+.....",
      "......####.....##@#...++ss++++ss++...........+ssss+.....",
      "...............##......++ssssss++............++++++.....",
      "........................++++++++........................",
      ".........................++++++.........................",
      "..........................++++..........................",
      "...........................++...........................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "....------------------------------------------------....",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  },
  emptyBudgetTrip: {
    id: "emptyBudgetTrip",
    name: "Budgets — Circuit Breaker Caught",
    category: "empty",
    width: 56,
    height: 36,
    note: "A runaway task caught cleanly by your spend limit brake before overspending.",
    rows: [
      "========================================================",
      "........................................................",
      "........................................................",
      "........................................................",
      "......................................!!!!..............",
      "......................................!!!!..............",
      "......................................!!!!..............",
      "......................................!!!!..............",
      "........................................................",
      "......................................!!!!..............",
      "......................................!!!!..............",
      "........................................................",
      "........................###...........@@@@..............",
      ".......................##.##########..@@@@..............",
      "......##..##..##..##...##.###########.@@@@..............",
      "......##..##..##..##....###.........##@@@@..............",
      ".....................................#@@@@..............",
      "...............................##....#@@@@..............",
      "...............................####..#@@@@..............",
      "................................##...#@@@@..............",
      ".................................##.##@@@@..............",
      "..................................###.@@@@..............",
      "......................................@@@@..............",
      "....................................@@@@@@@@............",
      "....................................@@@@@@@@............",
      "........................................................",
      "........................................................",
      "....------------------------------------------------....",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  },
  emptyContextFull: {
    id: "emptyContextFull",
    name: "Context Profiler — Window Breakdown",
    category: "empty",
    width: 56,
    height: 36,
    note: "Visualizes System prompt, Memory, Files, and History filling the context window.",
    rows: [
      "========================================================",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "..........@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@..........",
      "..........@wwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwww@..........",
      "..........@w######w++++++++w######w--------ww@..........",
      "..........@w######w++++++++w######w--------ww@..........",
      "..........@w######w++++++++w######w--------ww@..........",
      "..........@w######w++++++++w######w--------ww@..........",
      "..........@w######w++++++++w######w--------ww@..........",
      "..........@w######w++++++++w######w--------ww@..........",
      "..........@wwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwwww@..........",
      "..........@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@..........",
      "........................................................",
      ".............##........++......##......--...............",
      ".............##........++......##......--...............",
      "..........######....++++++++.######.--------............",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "....------------------------------------------------....",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  },
  emptyNoSearch: {
    id: "emptyNoSearch",
    name: "Home / Guide — Nothing Matched",
    category: "empty",
    width: 56,
    height: 36,
    note: "Hook dangling over empty desktop folder slots with a floating question mark.",
    rows: [
      "========================================================",
      "..........................##............................",
      "..........................##............................",
      "........................................................",
      "..........................##............................",
      "..........................##............................",
      "........................................................",
      "..........................##............................",
      "..........................##............................",
      "........................................................",
      ".........................####............@@@@...........",
      "........................##..##..........@@..@@..........",
      "........................##..##..............@@..........",
      ".........................####.............@@............",
      "..........................##..............@@............",
      "..........................##............................",
      "......................##..##..............@@............",
      "......................##..##............................",
      "......................###.##............................",
      ".......................#####............................",
      "........................###.............................",
      "........................................................",
      "........................................................",
      "........--------........--------........--------........",
      "........-======-........-======-........-======-........",
      "........-======-........-======-........-======-........",
      "........--------........--------........--------........",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  },
};

/* ==========================================================================
   4. BRAND MARKS & APP ICON TILES
   ========================================================================== */

export const BRAND_ASSETS: Record<string, PixelAsset> = {
  hookHorizontal: {
    id: "hookHorizontal",
    name: "Barbed Crook (Horizontal G)",
    category: "brand",
    width: 16,
    height: 16,
    note: "Accepted top-bar logo & in-flight hook.",
    rows: ICON_ASSETS.iconThrow.rows,
  },
  hookDiagonal: {
    id: "hookDiagonal",
    name: "Barbed Crook (Diagonal G)",
    category: "brand",
    width: 16,
    height: 16,
    note: "Diagonal G-hook with ring and rope tail for app icons and stamps.",
    rows: [
      "................",
      "..........###...",
      ".........##.##..",
      "........##...##.",
      ".......##....##.",
      "......##....##..",
      ".....##...###...",
      "....##....##....",
      "..####....#.....",
      ".##..##.........",
      ".##..#..........",
      "..###...........",
      ".##.............",
      "##..............",
      "................",
      "................",
    ],
  },
  hookTwoProng: {
    id: "hookTwoProng",
    name: "Two-Prong Grapnel (I)",
    category: "brand",
    width: 16,
    height: 16,
    note: "Secondary double-prong grapnel mark.",
    rows: [
      "................",
      "..........###...",
      ".........##.##..",
      "........##...##.",
      ".......##.##.##.",
      "......##..#.##..",
      ".....##..##.##..",
      "....##.....#....",
      "..####..........",
      ".##..##.........",
      ".##..#..........",
      "..###...........",
      ".##.............",
      "##..............",
      "................",
      "................",
    ],
  },
  appIconBlueprint: {
    id: "appIconBlueprint",
    name: "App Icon Tile (Blueprint)",
    category: "brand",
    width: 32,
    height: 32,
    note: "32px framed Tauri icon tile with blueprint rivets and soft accent field.",
    rows: [
      "..dddddddddddddddddddddddddddd..",
      ".dssssssssssssssssssssssssssssd.",
      "dss--ssssssssssssssssssssss--ssd",
      "dss--ssssssssssssssssssssss--ssd",
      "dssssssssssssssssssssssssssssssd",
      "dssssssssssssssssssssssssssssssd",
      "dssssssssssssssssssss####ssssssd",
      "dsssssssssssssssssss##ss##sssssd",
      "dssssssssssssssssss##ssss##ssssd",
      "dsssssssssssssssss##ssssss##sssd",
      "dssssssssssssssss##ssssss##ssssd",
      "dsssssssssssssss##ssssss##sssssd",
      "dssssssssssssss##ssss####ssssssd",
      "dsssssssssssss##sssss###sssssssd",
      "dssssssssssss##ssssss##ssssssssd",
      "dsssssssssss##sssssssssssssssssd",
      "dsssssssss#####ssssssssssssssssd",
      "dssssssss##sss##sssssssssssssssd",
      "dsssssss##sssss##ssssssssssssssd",
      "dsssssss##ssss##sssssssssssssssd",
      "dssssssss######ssssssssssssssssd",
      "dsssssss##sssssssssssssssssssssd",
      "dssssss##ssssssssssssssssssssssd",
      "dsssss##sssssssssssssssssssssssd",
      "dssss##ssssssssssssssssssssssssd",
      "dssssssssssssssssssssssssssssssd",
      "dssssssssssssssssssssssssssssssd",
      "dss--ssssssssssssssssssssss--ssd",
      "dss--ssssssssssssssssssssss--ssd",
      "dssssssssssssssssssssssssssssssd",
      ".dssssssssssssssssssssssssssssd.",
      "..dddddddddddddddddddddddddddd..",
    ],
  },
  appIconSolid: {
    id: "appIconSolid",
    name: "App Icon Tile (3-Tone Dock)",
    category: "brand",
    width: 32,
    height: 32,
    note: "3-tone shaded macOS/Windows dock icon tile with bright top bevel and crisp white hook.",
    rows: [
      "..dddddddddddddddddddddddddddd..",
      ".dhhhhhhhhhhhhhhhhhhhhhhhhhhhhd.",
      "dh#ss######################ss#hd",
      "dh#ss######################ss#hd",
      "d##############################d",
      "d##############################d",
      "d####################wwww######d",
      "d###################ww##ww#####d",
      "d##################ww####ww####d",
      "d#################ww######ww###d",
      "d################ww######ww####d",
      "d###############ww######ww#####d",
      "d##############ww####wwww######d",
      "d#############ww#####www#######d",
      "d############ww######ww########d",
      "d###########ww#################d",
      "d#########wwwww################d",
      "d########ww###ww###############d",
      "d#######ww#####ww##############d",
      "d#######ww####ww###############d",
      "d########wwwwww################d",
      "d#######ww#####################d",
      "d######ww######################d",
      "d#####ww#######################d",
      "d####ww########################d",
      "d##############################d",
      "d##############################d",
      "d##ss######################ss##d",
      "d##ss######################ss##d",
      "d##############################d",
      ".dddddddddddddddddddddddddddddd.",
      "..dddddddddddddddddddddddddddd..",
    ],
  },
};

/* ==========================================================================
   5. RECEIPT, MAT & WORKSPACE DECORATIONS
   ========================================================================== */

export const DECORATION_ASSETS: Record<string, PixelAsset> = {
  decorReceiptEdge: {
    id: "decorReceiptEdge",
    name: "Receipt Sawtooth Edge",
    category: "decoration",
    width: 16,
    height: 6,
    note: "Tileable pixel-serrated bottom edge for Grapple's Receipt panel.",
    rows: [
      "wwwwwwwwwwwwwwww",
      "wwwwwwwwwwwwwwww",
      "w-wwwww--wwwww-w",
      "..w-ww-..-ww-w..",
      "...w--....--w...",
      "....-......-....",
    ],
  },
  decorKeyGuardPill: {
    id: "decorKeyGuardPill",
    name: "Key Guard Redact Badge",
    category: "decoration",
    width: 16,
    height: 12,
    note: "Tiny masked-key icon for the green 'Key redacted …fwAA' pill inside Receipts.",
    rows: [
      "................",
      ".++++++++++++++.",
      "+ssssssssssssss+",
      "+ss++sssss++sss+",
      "+s+ss+sss++++ss+",
      "+s+ss+++++ss+ss+",
      "+ss++sssss++sss+",
      "+ssssssssssssss+",
      ".++++++++++++++.",
      "................",
      "................",
      "................",
    ],
  },
  decorCornerTL: {
    id: "decorCornerTL",
    name: "Desktop Mat Corner Bracket",
    category: "decoration",
    width: 16,
    height: 16,
    note: "Mirror via flipX / flipY to frame project mats (e.g. 'starter') on the Home canvas.",
    rows: [
      "##########......",
      "##########......",
      "##..............",
      "##..............",
      "##..--..........",
      "##..--..........",
      "##..............",
      "##..............",
      "##..............",
      "##..............",
      "................",
      "................",
      "................",
      "................",
      "................",
      "................",
    ],
  },
  decorKnotDivider: {
    id: "decorKnotDivider",
    name: "Rope Divider Knot",
    category: "decoration",
    width: 32,
    height: 10,
    note: "Drop inside .px-rope-divider between Receipt sections or New Tab groups.",
    rows: [
      "................................",
      "................................",
      "............########............",
      "...........##......##...........",
      "..--..--..##..####..##..--..--..",
      "..--..--..##..####..##..--..--..",
      "...........##......##...........",
      "............########............",
      "................................",
      "................................",
    ],
  },
  decorRivet: {
    id: "decorRivet",
    name: "Blueprint Rivet",
    category: "decoration",
    width: 12,
    height: 12,
    note: "Subtle technical corner rivet for splash shells and settings cards.",
    rows: [
      "............",
      "............",
      "..--------..",
      "..-ssssss-..",
      "..-ss##ss-..",
      "..-ss##ss-..",
      "..-ssssss-..",
      "..--------..",
      "............",
      "............",
      "............",
      "............",
    ],
  },
  decorSparkCluster: {
    id: "decorSparkCluster",
    name: "Tension Spark Cluster",
    category: "decoration",
    width: 24,
    height: 16,
    note: "Ambient accent sparks for onboarding headers and splash corners.",
    rows: [
      "........................",
      "......##................",
      ".....#hh#...............",
      "....#hhhh#..............",
      ".....#hh#.........ss....",
      "......##.........ssss...",
      "..................ss....",
      "........................",
      "............##..........",
      "...........#hh#.........",
      "............##..........",
      "....ss..................",
      "...ssss.................",
      "....ss..............##..",
      "...................#hh#.",
      "....................##..",
    ],
  },
  decorBadgeOk: {
    id: "decorBadgeOk",
    name: "Provider Status — Ready",
    category: "decoration",
    width: 8,
    height: 8,
    note: "Crisp 8px pixel status dot for connected / local Ollama providers.",
    rows: [
      "..++++..",
      ".++++++.",
      "++ssss++",
      "++ssss++",
      "++ssss++",
      "++ssss++",
      ".++++++.",
      "..++++..",
    ],
  },
  decorBadgeWarn: {
    id: "decorBadgeWarn",
    name: "Provider Status — Snag",
    category: "decoration",
    width: 8,
    height: 8,
    note: "Crisp 8px pixel warning dot for snag / tripped budget breaker.",
    rows: [
      "..!!!!..",
      ".!!!!!!.",
      "!!....!!",
      "!!..!.!!",
      "!!..!.!!",
      "!!....!!",
      ".!!!!!!.",
      "..!!!!..",
    ],
  },
};

export const ALL_STATIC_ASSETS: Record<string, PixelAsset> = {
  ...DESKTOP_ASSETS,
  ...ICON_ASSETS,
  ...EMPTY_STATE_ASSETS,
  ...BRAND_ASSETS,
  ...DECORATION_ASSETS,
};

/* ==========================================================================
   6. TAURI SPLASH SCREEN CONTROLLER (4 Grapple-authentic variants)
   ========================================================================== */

const HZ_POINTS: Array<[number, number]> = [];
ICON_ASSETS.iconThrow.rows.forEach((row, y) => {
  for (let x = 0; x < row.length; x++) {
    if (row[x] === "#") HZ_POINTS.push([x, y]);
  }
});

function clearSvg(svg: SVGSVGElement) {
  while (svg.firstChild) svg.removeChild(svg.firstChild);
}
function addRect(svg: SVGSVGElement, x: number, y: number, w: number, h: number, fill = "var(--px-accent)") {
  const r = document.createElementNS(SVG_NS, "rect");
  r.setAttribute("x", String(x));
  r.setAttribute("y", String(y));
  r.setAttribute("width", String(w));
  r.setAttribute("height", String(h));
  r.setAttribute("fill", fill);
  svg.appendChild(r);
}
function addPts(svg: SVGSVGElement, pts: Array<[number, number]>, dx: number, dy: number, fill = "var(--px-accent)") {
  for (const [x, y] of pts) addRect(svg, x + dx, y + dy, 1, 1, fill);
}
function addSagRope(svg: SVGSVGElement, x0: number, x1: number, y0: number, dy: number, sag: number, fill = "var(--px-accent)") {
  const span = x1 - x0;
  for (let x = x0; x < x1; x++) {
    if ((x - x0) % 4 >= 2) continue;
    const t = span ? (x - x0) / span : 0;
    const y = Math.round(y0 + dy * t + sag * 4 * t * (1 - t));
    addRect(svg, x, y, 1, 2, fill);
  }
}

export type SplashVariant = "throw" | "providers" | "demo" | "update";

export interface SplashOptions {
  scale?: number;
  fps?: number;
  statusText?: string;
  versionText?: string;
}

export interface SplashController {
  setProgress: (pct: number, statusText?: string) => void;
  destroy: () => void;
}

export function mountTauriSplash(
  container: HTMLElement,
  variant: SplashVariant = "throw",
  opts: SplashOptions = {}
): SplashController {
  const scale = Math.max(1, Math.round(opts.scale ?? 3));
  const fps = opts.fps ?? 12;
  const W = variant === "update" || variant === "demo" ? 96 : 112;
  const H = 40;

  container.innerHTML = "";
  const shell = document.createElement("div");
  shell.className = "px-splash-shell";

  const head = document.createElement("div");
  head.className = "px-splash-meta";
  head.innerHTML = `<span style="color:var(--px-fg);font-weight:600;letter-spacing:.02em">GRAPPLE</span><span>${opts.versionText ?? "v1.0 · tauri"}</span>`;

  const stage = document.createElement("div");
  stage.className = "px-splash-stage px-desktop-grid";

  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "px-svg px-block");
  svg.setAttribute("width", String(W * scale));
  svg.setAttribute("height", String(H * scale));
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("aria-hidden", "true");
  stage.appendChild(svg);

  const prog = document.createElement("div");
  prog.className = "px-progress";
  const fill = document.createElement("div");
  fill.className = "px-progress-fill";
  fill.style.width = "40%";
  prog.appendChild(fill);

  const foot = document.createElement("div");
  foot.className = "px-splash-meta";
  const statusEl = document.createElement("span");
  statusEl.textContent = opts.statusText ?? "Loading workspace & keychain…";
  const pctEl = document.createElement("span");
  pctEl.textContent = "40%";
  foot.append(statusEl, pctEl);

  shell.append(head, stage, prog, foot);
  container.appendChild(shell);

  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;
  let last = 0;
  let rafId = 0;

  const draw = (f: number) => {
    clearSvg(svg);
    if (variant === "throw") drawSplashThrow(svg, f);
    else if (variant === "providers") drawSplashProviders(svg, f);
    else if (variant === "demo") drawSplashDemo(svg, f);
    else drawSplashUpdate(svg, f);
  };

  const tick = (t: number) => {
    if (t - last >= 1000 / fps) {
      last = t;
      draw(reduce.matches ? 14 : frame);
      if (!reduce.matches) frame++;
    }
    rafId = requestAnimationFrame(tick);
  };
  draw(reduce.matches ? 14 : 0);
  rafId = requestAnimationFrame(tick);

  return {
    setProgress(pct: number, text?: string) {
      const c = Math.max(0, Math.min(100, Math.round(pct)));
      fill.style.width = `${c}%`;
      pctEl.textContent = `${c}%`;
      if (text !== undefined) statusEl.textContent = text;
    },
    destroy() {
      cancelAnimationFrame(rafId);
    },
  };
}

function drawSplashThrow(svg: SVGSVGElement, rawF: number) {
  const f = rawF % 42;
  // Left Home Folder (mini 3-tone)
  addRect(svg, 6, 13, 6, 2, "var(--px-accent-hi)");
  addRect(svg, 6, 15, 14, 11, "var(--px-accent)");
  addRect(svg, 6, 15, 14, 2, "var(--px-accent-hi)");
  addRect(svg, 6, 26, 14, 1, "var(--px-accent-lo)");

  const seq: Array<[number, number, number, number, number]> = [
    [22,0,2,0,0],[22,0,2,0,0],[21,0,2,0,0],[20,0,2,0,0],
    [28,-3,5,0,0],[40,-5,5,0,0],[54,-6,4,0,0],[66,-5,4,0,0],[74,-3,3,0,0],[80,-1,1,0,0],[82,0,0,0,0],
    [82,0,0,1,1],[82,0,0,1,2],[82,0,0,1,0],[82,0,0,1,0],[82,0,0,1,0],[82,0,0,1,0],[82,0,0,1,0],
    [81,0,0,1,0],[82,0,0,1,0],[81,0,0,1,0],[82,0,0,1,0],
    [82,0,0,1,0],[82,0,0,1,0],[82,0,0,1,0],[82,0,0,1,0],[82,0,0,1,0],[82,0,0,1,0],[82,0,0,1,0],[82,0,0,1,0],
    [76,0,2,0,0],[64,0,3,0,0],[50,0,3,0,0],[38,0,2,0,0],[28,0,2,0,0],[22,0,2,0,0],
    [22,0,2,0,0],[22,0,2,0,0],[22,0,2,0,0],[22,0,2,0,0],[22,0,2,0,0],[22,0,2,0,0],
  ];
  const [hx, hy, sag, lit, sp] = seq[f];

  // Right Receipt / Model Post
  addRect(svg, 98, 9, 8, 22, lit ? "var(--px-accent-soft)" : "var(--px-panel)");
  addRect(svg, 98, 9, 8, 2, lit ? "var(--px-accent)" : "var(--px-line2)");
  addRect(svg, 98, 9, 2, 22, lit ? "var(--px-accent)" : "var(--px-line2)");
  addRect(svg, 101, 14, 4, 2, lit ? "var(--px-accent)" : "var(--px-line2)");
  addRect(svg, 101, 19, 4, 2, lit ? "var(--px-ok)" : "var(--px-line2)");

  addSagRope(svg, 20, hx, 19, hy, sag);
  addPts(svg, HZ_POINTS, hx, 14 + hy);

  if (sp === 1) { addRect(svg, 96, 12, 1, 1); addRect(svg, 96, 27, 1, 1); }
  if (sp === 2) { addRect(svg, 94, 9, 1, 1); addRect(svg, 107, 19, 1, 1); addRect(svg, 94, 30, 1, 1); }
}

function drawSplashProviders(svg: SVGSVGElement, rawF: number) {
  const f = rawF % 40;
  // Left Grapple Hub
  addRect(svg, 6, 12, 14, 16, "var(--px-fg)");
  addRect(svg, 8, 14, 10, 12, "var(--px-accent-soft)");
  addRect(svg, 11, 18, 4, 4, "var(--px-accent)");

  // 4 Providers: Claude, Gemini, DeepSeek, Ollama (green local)
  const slots = [
    { y: 3, start: 0, col: "var(--px-accent)" },
    { y: 12, start: 6, col: "var(--px-accent)" },
    { y: 21, start: 12, col: "var(--px-accent)" },
    { y: 30, start: 18, col: "var(--px-ok)" },
  ];
  slots.forEach((s) => {
    const p = Math.max(0, Math.min(1, (f - s.start) / 6));
    const lit = f >= s.start + 6 && f < 36;
    const xEnd = Math.round(22 + p * 64);
    for (let x = 22; x < xEnd; x += 4) {
      const frac = (x - 22) / 64;
      addRect(svg, x, Math.round(19 + (s.y + 3 - 19) * frac), 2, 2, lit ? s.col : "var(--px-accent)");
    }
    addRect(svg, 86, s.y, 18, 6, lit ? s.col : "var(--px-line2)");
    addRect(svg, 88, s.y + 2, 14, 2, lit ? "var(--px-panel)" : "var(--px-bg)");
  });
}

function drawSplashDemo(svg: SVGSVGElement, rawF: number) {
  const f = rawF % 28;
  // $0 Practice badge on left
  addRect(svg, 8, 12, 18, 16, "var(--px-ok)");
  addRect(svg, 10, 14, 14, 12, "var(--px-panel)");
  addRect(svg, 13, 17, 8, 6, "var(--px-ok)");
  addRect(svg, 15, 19, 4, 2, "var(--px-panel)");

  // Hook tethered to sample chat card
  const bob = Math.floor(f / 7) % 2;
  for (let x = 28; x < 50; x += 4) addRect(svg, x, 19, 2, 2, "var(--px-accent)");
  addPts(svg, HZ_POINTS, 48, 13 + bob);

  // Sample chat slip on right
  addRect(svg, 68, 9, 20, 22, "var(--px-fg)");
  addRect(svg, 70, 11, 16, 18, "var(--px-surface)");
  addRect(svg, 72, 14, 12, 2, "var(--px-accent)");
  addRect(svg, 72, 18, 10, 2, "var(--px-line2)");
  addRect(svg, 72, 22, 8, 2, "var(--px-ok)");
}

function drawSplashUpdate(svg: SVGSVGElement, rawF: number) {
  const f = rawF % 24;
  // Local Tauri Mac window
  addRect(svg, 8, 12, 18, 14, "var(--px-fg)");
  addRect(svg, 10, 14, 14, 10, "var(--px-accent-soft)");
  addRect(svg, 14, 26, 6, 3, "var(--px-fg)");
  addRect(svg, 11, 29, 12, 2, "var(--px-fg)");

  // Signed build package with green seal
  addRect(svg, 70, 11, 18, 18, "var(--px-ok)");
  addRect(svg, 72, 13, 14, 14, "var(--px-panel)");
  addRect(svg, 75, 19, 2, 3, "var(--px-ok)");
  addRect(svg, 77, 21, 2, 2, "var(--px-ok)");
  addRect(svg, 79, 17, 2, 4, "var(--px-ok)");
  addRect(svg, 81, 15, 2, 2, "var(--px-ok)");

  const sh = f % 4;
  for (let x = 28; x < 68; x++) if (((x - sh) % 4 + 4) % 4 < 2) addRect(svg, x, 19, 1, 2, "var(--px-line2)");
  const px = 28 + ((f * 3) % 36);
  addRect(svg, px, 17, 4, 6, "var(--px-accent)");
  addRect(svg, px + 1, 19, 2, 2, "var(--px-panel)");
}

/* ==========================================================================
   7. STARTUP LOGO ASSEMBLY ANIMATION ("Grappling Grapple Into Place")
   Each letter of "Grapple" is hauled into place on the baseline by its own
   colored G-hook on a dotted rope, then the main brand hook locks the wordmark.
   ========================================================================== */

export const GRAPPLE_WORDMARK_GLYPHS: Record<string, readonly string[]> = {
  G: [
    "..######..",
    ".########.",
    "##......##",
    "##........",
    "##........",
    "##........",
    "##...#####",
    "##...#####",
    "##......##",
    "##......##",
    "##......##",
    "##......##",
    ".########.",
    "..######..",
    "..........",
    "..........",
    "..........",
  ],
  r: [
    "........",
    "........",
    "........",
    "........",
    "##.####.",
    "#######.",
    "###...##",
    "##......",
    "##......",
    "##......",
    "##......",
    "##......",
    "##......",
    "##......",
    "........",
    "........",
    "........",
  ],
  a: [
    ".........",
    ".........",
    ".........",
    ".........",
    ".######..",
    "########.",
    "......##.",
    ".#######.",
    "########.",
    "##....##.",
    "##....##.",
    "##...###.",
    "########.",
    ".#####.##",
    ".........",
    ".........",
    ".........",
  ],
  p: [
    ".........",
    ".........",
    ".........",
    ".........",
    "#######..",
    "########.",
    "##....##.",
    "##....##.",
    "##....##.",
    "##....##.",
    "##....##.",
    "##....##.",
    "########.",
    "#######..",
    "##.......",
    "##.......",
    "##.......",
  ],
  l: [
    "##...",
    "##...",
    "##...",
    "##...",
    "##...",
    "##...",
    "##...",
    "##...",
    "##...",
    "##...",
    "##...",
    "##...",
    "####.",
    ".###.",
    ".....",
    ".....",
    ".....",
  ],
  e: [
    ".........",
    ".........",
    ".........",
    ".........",
    "..#####..",
    ".#######.",
    "##.....##",
    "##.....##",
    "#########",
    "#########",
    "##.......",
    "##.....##",
    ".#######.",
    "..#####..",
    ".........",
    ".........",
    ".........",
  ],
};

// Rotated G-hook point clouds for vertical hauling (downward and upward)
const HZ_DOWN: Array<[number, number]> = HZ_POINTS.map(([x, y]) => [15 - y, x]);
const HZ_UP: Array<[number, number]> = HZ_POINTS.map(([x, y]) => [y, 15 - x]);

export interface LogoAssembleOptions {
  scale?: number;
  fps?: number;
  loop?: boolean;
  onComplete?: () => void;
}

export interface LogoAssembleController {
  replay: () => void;
  setLoop: (loop: boolean) => void;
  destroy: () => void;
}

/**
 * Mount the fun startup logo animation: 7 different colored hooks grapple
 * each letter of "Grapple" into place, followed by the main brand hook
 * catching the G to complete the official lockup.
 */
export function mountLogoAssemble(
  container: HTMLElement,
  opts: LogoAssembleOptions = {}
): LogoAssembleController {
  const scale = Math.max(1, Math.round(opts.scale ?? 4));
  const fps = opts.fps ?? 15;
  let loop = opts.loop ?? true;
  const W = 136;
  const H = 56;
  const BASE_Y = 20;

  container.innerHTML = "";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "px-svg px-block");
  svg.setAttribute("width", String(W * scale));
  svg.setAttribute("height", String(H * scale));
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Grapple startup logo animation");
  container.appendChild(svg);

  // Build letter specs with exact horizontal positions and alternating haul directions
  const chars = ["G", "r", "a", "p", "p", "l", "e"] as const;
  const hookColors = [
    "var(--px-hook-1)",
    "var(--px-hook-2)",
    "var(--px-hook-3)",
    "var(--px-hook-4)",
    "var(--px-hook-5)",
    "var(--px-hook-6)",
    "var(--px-hook-7)",
  ];
  let cursorX = 36;
  const letters = chars.map((ch, idx) => {
    const rows = GRAPPLE_WORDMARK_GLYPHS[ch];
    const w = rows[0].length;
    const pts: Array<[number, number]> = [];
    rows.forEach((r, y) => {
      for (let x = 0; x < r.length; x++) if (r[x] === "#") pts.push([x, y]);
    });
    const item = {
      ch,
      x: cursorX,
      w,
      pts,
      color: hookColors[idx],
      fromTop: idx % 2 === 1, // even: hauled up from bottom; odd: pulled down from top
      start: idx * 5,
    };
    cursorX += w + (ch === "l" ? 2 : 3);
    return item;
  });

  const TOTAL_FRAMES = 92;
  const LOCK_START = 54;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  let frame = 0;
  let last = 0;
  let rafId = 0;
  let finishedOnce = false;

  const drawFrame = (f: number) => {
    clearSvg(svg);

    // Subtle blueprint baseline ticks
    for (let x = 34; x < 118; x += 8) addRect(svg, x, BASE_Y + 15, 2, 1, "var(--px-line)");

    // Whole-wordmark jolt when the main brand hook catches the G
    const lockF = f - LOCK_START;
    const wordJolt = lockF === 9 || lockF === 10 || lockF === 15 ? 1 : 0;

    // 1. Render each letter + its colored grappling hook
    for (const L of letters) {
      const t = f - L.start;
      // Phase timings per letter (24 frames total per letter):
      // 0..5: hook shoots in to grab letter off-screen
      // 6..13: hook hauls letter to BASE_Y (overshoots 1px at 12, settles at 13)
      // 14..15: catch spark + unhook
      // 16..22: colored hook reels away off-screen
      const offY = L.fromTop ? -22 : 58;
      let ly = offY;
      let drawHook = false;
      let hookY = 0;
      let spark = 0;
      let letterColor = "var(--px-fg)";

      if (t < 0) {
        continue;
      } else if (t <= 5) {
        // Hook approaches off-screen letter
        const p = t / 5;
        ly = offY;
        drawHook = true;
        hookY = L.fromTop
          ? Math.round(58 + (offY + 12 - 58) * p)
          : Math.round(-16 + (offY - 12 - -16) * p);
      } else if (t <= 13) {
        // Hauling letter into place
        const p = (t - 5) / 8;
        const ease = 1 - Math.pow(1 - p, 2);
        const overshoot = t === 12 ? (L.fromTop ? 1 : -1) : 0;
        ly = Math.round(offY + (BASE_Y - offY) * ease) + overshoot;
        drawHook = true;
        hookY = L.fromTop ? ly + 10 : ly - 10;
        if (t === 13) spark = 1;
      } else if (t <= 22) {
        // Letter locked in place; hook unhooks and reels back
        ly = BASE_Y;
        if (t === 14) spark = 2;
        const p = (t - 14) / 8;
        drawHook = true;
        const startH = L.fromTop ? BASE_Y + 10 : BASE_Y - 10;
        const endH = L.fromTop ? 60 : -18;
        hookY = Math.round(startH + (endH - startH) * p);
      } else {
        ly = BASE_Y;
      }

      // Draw dotted rope + colored hook
      if (drawHook) {
        const ropeX = L.x + Math.floor(L.w / 2);
        if (L.fromTop) {
          // Rope goes from bottom edge (H) up to hookY + 14
          for (let y = hookY + 14; y < H; y += 4) addRect(svg, ropeX, y, 2, 2, L.color);
          addPts(svg, HZ_UP, ropeX - 7, hookY, L.color);
        } else {
          // Rope goes from top edge (0) down to hookY
          for (let y = 0; y < hookY + 2; y += 4) addRect(svg, ropeX, y, 2, 2, L.color);
          addPts(svg, HZ_DOWN, ropeX - 8, hookY, L.color);
        }
      }

      // Draw letter
      addPts(svg, L.pts, L.x + wordJolt, ly, letterColor);

      // Snap spark in hook's color
      if (spark === 1) {
        addRect(svg, L.x - 2, BASE_Y + 2, 1, 1, L.color);
        addRect(svg, L.x + L.w + 1, BASE_Y + 2, 1, 1, L.color);
      } else if (spark === 2) {
        addRect(svg, L.x - 3, BASE_Y, 1, 1, L.color);
        addRect(svg, L.x + L.w + 2, BASE_Y, 1, 1, L.color);
        addRect(svg, L.x + Math.floor(L.w / 2), BASE_Y - 3, 1, 1, L.color);
      }
    }

    // 2. Main brand G-hook on the left locks onto "Grapple"
    const hookBaseY = BASE_Y;
    if (lockF >= 0) {
      const throwSeq: Array<[number, number, number, number]> = [
        // [x, dy, sag, spark]
        [4, 0, 1, 0], [3, 0, 1, 0], [2, 0, 1, 0],
        [7, -2, 3, 0], [12, -3, 3, 0], [16, -2, 2, 0], [19, -1, 1, 0], [20, 0, 0, 0],
        [20, 0, 0, 1], [20, 0, 0, 2], [20, 0, 0, 0], [20, 0, 0, 0],
        [19, 0, 0, 0], [20, 0, 0, 0], [19, 0, 0, 0], [20, 0, 0, 0],
        [16, 0, 1, 0], [13, 0, 1, 0], [12, 0, 0, 0],
      ];
      const idx = Math.min(lockF, throwSeq.length - 1);
      const [hx, hy, sag, sp] = throwSeq[idx];
      if (lockF < throwSeq.length - 1) {
        addSagRope(svg, 0, hx, hookBaseY + 5, hy, sag, "var(--px-accent)");
      }
      addPts(svg, HZ_POINTS, hx, hookBaseY + hy, "var(--px-accent)");
      if (sp === 1) {
        addRect(svg, 35, hookBaseY + 2, 1, 1, "var(--px-accent)");
        addRect(svg, 35, hookBaseY + 11, 1, 1, "var(--px-accent)");
      } else if (sp === 2) {
        addRect(svg, 34, hookBaseY, 1, 1, "var(--px-accent)");
        addRect(svg, 34, hookBaseY + 13, 1, 1, "var(--px-accent)");
      }
    }
  };

  const tick = (t: number) => {
    if (t - last >= 1000 / fps) {
      last = t;
      if (reduce.matches) {
        drawFrame(TOTAL_FRAMES - 1);
      } else {
        drawFrame(frame);
        if (frame < TOTAL_FRAMES - 1) {
          frame++;
        } else {
          if (!finishedOnce) {
            finishedOnce = true;
            opts.onComplete?.();
          }
          if (loop) frame = 0;
        }
      }
    }
    rafId = requestAnimationFrame(tick);
  };

  drawFrame(reduce.matches ? TOTAL_FRAMES - 1 : 0);
  rafId = requestAnimationFrame(tick);

  return {
    replay() {
      frame = 0;
      finishedOnce = false;
    },
    setLoop(nextLoop: boolean) {
      loop = nextLoop;
    },
    destroy() {
      cancelAnimationFrame(rafId);
    },
  };
}

/* ==========================================================================
   8. EXPANSION PACKS (Providers, Receipt Stamps, Overlays, Wallpapers, Safety)
   ========================================================================== */

export const PROVIDER_ASSETS: Record<string, PixelAsset> = {
  providerClaude: {
    id: "providerClaude",
    name: "Claude",
    category: "provider",
    width: 16,
    height: 16,
    note: "Chunky sunburst glyph for Claude model chips, Rigging rules, and Receipts.",
    rows: [
      "................",
      ".......##.......",
      "..##...##...##..",
      "...##..##..##...",
      "....########....",
      "....########....",
      ".##############.",
      ".##############.",
      "....########....",
      "....########....",
      "...##..##..##...",
      "..##...##...##..",
      ".......##.......",
      "................",
      "................",
      "................",
    ],
  },
  providerGemini: {
    id: "providerGemini",
    name: "Gemini",
    category: "provider",
    width: 16,
    height: 16,
    note: "Chunky 4-point star glyph for Gemini model chips and Receipts.",
    rows: [
      "................",
      ".......##.......",
      "......####......",
      "......####......",
      ".....##hh##.....",
      "....##hhhh##....",
      "..###hhhhhh###..",
      ".####hhhhhh####.",
      "..###hhhhhh###..",
      "....##hhhh##....",
      ".....##hh##.....",
      "......####......",
      "......####......",
      ".......##.......",
      "................",
      "................",
    ],
  },
  providerDeepSeek: {
    id: "providerDeepSeek",
    name: "DeepSeek",
    category: "provider",
    width: 16,
    height: 16,
    note: "Chunky pixel whale/wave glyph for DeepSeek model chips.",
    rows: [
      "................",
      "................",
      "................",
      ".....######.....",
      "...##########...",
      "..###ww#######..",
      ".####@@########.",
      ".##############.",
      ".###########..##",
      "..#########..###",
      "...#######..###.",
      ".....#########..",
      "................",
      "..--..--..--..--",
      "................",
      "................",
    ],
  },
  providerOllama: {
    id: "providerOllama",
    name: "Ollama (Local)",
    category: "provider",
    width: 16,
    height: 16,
    note: "Chunky local llama silhouette in ok green (free, on-device, no key).",
    rows: [
      "................",
      "....++..++......",
      "....++..++......",
      "....++++++......",
      "....+w++w+......",
      "....++++++......",
      ".....++++.......",
      ".....++++++++++.",
      ".....+++++++++++",
      ".....++++++++++.",
      ".....++......++.",
      ".....++......++.",
      ".....++......++.",
      "................",
      "................",
      "................",
    ],
  },
  providerDemo: {
    id: "providerDemo",
    name: "Demo Mode ($0)",
    category: "provider",
    width: 16,
    height: 16,
    note: "$0 practice provider badge for Phase 4 onboarding and test fixtures.",
    rows: [
      "................",
      "..++++++++++++..",
      ".+ssssssssssss+.",
      "+ss++ssss++++ss+",
      "+s++++ss++ss++s+",
      "+s++ssss++ss++s+",
      "+ss++sss++ss++s+",
      "+sss++ss++ss++s+",
      "+s++++ss++ss++s+",
      "+ss++ssss++++ss+",
      ".+ssssssssssss+.",
      "..++++++++++++..",
      "................",
      "................",
      "................",
      "................",
    ],
  }
};

export const STAMP_ASSETS: Record<string, PixelAsset> = {
  stampCacheHit: {
    id: "stampCacheHit",
    name: "CACHE HIT",
    category: "stamp",
    width: 16,
    height: 12,
    note: "Green savings bolt for cached prompt tokens in the Receipt.",
    rows: [
      "................",
      "........++++....",
      ".......++++.....",
      "......++++......",
      ".....++++++++...",
      "....+++++++++...",
      ".......++++.....",
      "......++++......",
      ".....++++.......",
      "....++++........",
      "................",
      "................",
    ],
  },
  stampKeyRedacted: {
    id: "stampKeyRedacted",
    name: "KEY REDACTED",
    category: "stamp",
    width: 16,
    height: 12,
    note: "Key Guard shield stamp confirming secrets were masked before leaving.",
    rows: [
      "....++++++++....",
      "..++++++++++++..",
      "..++ssssssss++..",
      "..++s++ss++s++..",
      "..++s++++++s++..",
      "..++ss++++ss++..",
      "...++ss++ss++...",
      "....++ssss++....",
      ".....++++++.....",
      "......++++......",
      ".......++.......",
      "................",
    ],
  },
  stampMemoryUsed: {
    id: "stampMemoryUsed",
    name: "MEMORY USED",
    category: "stamp",
    width: 16,
    height: 12,
    note: "Shows local encrypted Memory facts were injected into the payload.",
    rows: [
      "................",
      "......####......",
      ".....##ss##.....",
      "......####......",
      "..###..##..###..",
      ".##s########s##.",
      "..###..##..###..",
      ".......##.......",
      ".....######.....",
      "....##ssss##....",
      ".....######.....",
      "................",
    ],
  },
  stampRiggingFired: {
    id: "stampRiggingFired",
    name: "RIGGING FIRED",
    category: "stamp",
    width: 16,
    height: 12,
    note: "Indicates which Rigging routing rule selected this model.",
    rows: [
      "................",
      "..........##....",
      ".........####...",
      "..####..##..##..",
      ".##..####.......",
      ".##..####.......",
      "..####..++......",
      ".........++++...",
      "..........++....",
      "................",
      "................",
      "................",
    ],
  },
  stampDemoFree: {
    id: "stampDemoFree",
    name: "DEMO $0",
    category: "stamp",
    width: 16,
    height: 12,
    note: "Zero-cost practice call badge for Demo Mode receipts.",
    rows: [
      "................",
      "..++++++++++++..",
      ".+ssssssssssss+.",
      "+ss++ssss++++ss+",
      "+s++++ss++ss++s+",
      "+ss++sss++ss++s+",
      "+s++++ss++ss++s+",
      "+ss++ssss++++ss+",
      ".+ssssssssssss+.",
      "..++++++++++++..",
      "................",
      "................",
    ],
  },
  stampBudgetCapped: {
    id: "stampBudgetCapped",
    name: "BUDGET CAPPED",
    category: "stamp",
    width: 16,
    height: 12,
    note: "Red circuit-breaker stamp when a task hits its spend limit.",
    rows: [
      "................",
      "....!!!!!!!!....",
      "..!!wwwwwwww!!..",
      ".!!wwww!!wwww!!.",
      ".!!wwww!!wwww!!.",
      ".!!wwww!!wwww!!.",
      ".!!wwwwwwwwww!!.",
      ".!!wwww!!wwww!!.",
      "..!!wwwwwwww!!..",
      "....!!!!!!!!....",
      "................",
      "................",
    ],
  }
};

export const OVERLAY_ASSETS: Record<string, PixelAsset> = {
  overlayGit: {
    id: "overlayGit",
    name: "Git Repo Badge",
    category: "overlay",
    width: 12,
    height: 12,
    note: "Snap onto bottom-right of a desktop folder to mark a Git project.",
    rows: [
      ".@@@@@@@@@@.",
      "@wwwwwwwwww@",
      "@w##wwww##w@",
      "@w##wwww##w@",
      "@ww##ww##ww@",
      "@ww######ww@",
      "@wwww##wwww@",
      "@wwww##wwww@",
      "@www####www@",
      "@www####www@",
      "@wwwwwwwwww@",
      ".@@@@@@@@@@.",
    ],
  },
  overlayMcp: {
    id: "overlayMcp",
    name: "MCP Shared Badge",
    category: "overlay",
    width: 12,
    height: 12,
    note: "Marks folders whose Memory facts are served over MCP.",
    rows: [
      ".@@@@@@@@@@.",
      "@wwwwwwwwww@",
      "@ww++ww++ww@",
      "@ww++ww++ww@",
      "@w++++++++w@",
      "@ww++ww++ww@",
      "@ww++ww++ww@",
      "@w++++++++w@",
      "@ww++ww++ww@",
      "@ww++ww++ww@",
      "@wwwwwwwwww@",
      ".@@@@@@@@@@.",
    ],
  },
  overlayPinned: {
    id: "overlayPinned",
    name: "Pinned Folder",
    category: "overlay",
    width: 12,
    height: 12,
    note: "Pinned project folder on the Home desktop.",
    rows: [
      ".@@@@@@@@@@.",
      "@wwwwwwwwww@",
      "@www####www@",
      "@ww######ww@",
      "@www####www@",
      "@ww######ww@",
      "@wwww##wwww@",
      "@wwww##wwww@",
      "@wwww##wwww@",
      "@wwww##wwww@",
      "@wwwwwwwwww@",
      ".@@@@@@@@@@.",
    ],
  },
  overlayRoute: {
    id: "overlayRoute",
    name: "Has Route",
    category: "overlay",
    width: 12,
    height: 12,
    note: "Folder contains repeatable saved Routes.",
    rows: [
      ".@@@@@@@@@@.",
      "@wwwwwwwwww@",
      "@w###wwwwww@",
      "@w###wwwwww@",
      "@ww##ww##ww@",
      "@ww######ww@",
      "@wwwwww##ww@",
      "@wwwwww##ww@",
      "@wwwwww+++w@",
      "@wwwwww+++w@",
      "@wwwwwwwwww@",
      ".@@@@@@@@@@.",
    ],
  },
  overlayLocked: {
    id: "overlayLocked",
    name: "Encrypted Vault",
    category: "overlay",
    width: 12,
    height: 12,
    note: "Encrypted local folder / keychain-protected context.",
    rows: [
      ".@@@@@@@@@@.",
      "@wwwwwwwwww@",
      "@www++++www@",
      "@ww+wwww+ww@",
      "@ww+wwww+ww@",
      "@w++++++++w@",
      "@w+++ww+++w@",
      "@w+++ww+++w@",
      "@w++++++++w@",
      "@w++++++++w@",
      "@wwwwwwwwww@",
      ".@@@@@@@@@@.",
    ],
  },
  overlayArchived: {
    id: "overlayArchived",
    name: "Archived Folder",
    category: "overlay",
    width: 12,
    height: 12,
    note: "Read-only archived project folder.",
    rows: [
      ".@@@@@@@@@@.",
      "@wwwwwwwwww@",
      "@w--------w@",
      "@w--------w@",
      "@ww------ww@",
      "@ww--@@--ww@",
      "@ww------ww@",
      "@ww------ww@",
      "@ww------ww@",
      "@ww------ww@",
      "@wwwwwwwwww@",
      ".@@@@@@@@@@.",
    ],
  }
};

export const WALLPAPER_ASSETS: Record<string, PixelAsset> = {
  wallDotGrid: {
    id: "wallDotGrid",
    name: "Blueprint Dot Grid",
    category: "wallpaper",
    width: 32,
    height: 32,
    note: "Grapple's default Home desktop dot-matrix tile.",
    rows: [
      "-...............-...............",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "-...............-...............",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  wallTopo: {
    id: "wallTopo",
    name: "Climbing Topo Contours",
    category: "wallpaper",
    width: 32,
    height: 32,
    note: "Subtle repeating topographic elevation lines inspired by climbing topos.",
    rows: [
      "................................",
      "................................",
      "......====......................",
      "....==....==....................",
      "...=........=...................",
      "..=....==....=..................",
      "..=...=..=...=..................",
      "..=...=..=...=..................",
      "..=....==....=..................",
      "...=........=...................",
      "....==....==....................",
      "......====......................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "......................====......",
      "....................==....==....",
      "...................=........=...",
      "..................=....==....=..",
      "..................=...=..=...=..",
      "..................=...=..=...=..",
      "..................=....==....=..",
      "...................=........=...",
      "....................==....==....",
      "......................====......",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  wallCrosshair: {
    id: "wallCrosshair",
    name: "Drafting Crosshairs",
    category: "wallpaper",
    width: 32,
    height: 32,
    note: "Blueprint registration marks tiled across the Home canvas.",
    rows: [
      ".......=........................",
      ".......=........................",
      ".....=====......................",
      ".......=........................",
      ".......=........................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      ".......................=........",
      ".......................=........",
      ".....................=====......",
      ".......................=........",
      ".......................=........",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
      "................................",
    ],
  },
  wallRopeWeave: {
    id: "wallRopeWeave",
    name: "Subtle Rope Weave",
    category: "wallpaper",
    width: 32,
    height: 32,
    note: "Faint diagonal climbing-rope stitch pattern.",
    rows: [
      "==......==......==......==......",
      ".==......==......==......==.....",
      "................................",
      "................................",
      "....==......==......==......==..",
      ".....==......==......==......==.",
      "................................",
      "................................",
      "==......==......==......==......",
      ".==......==......==......==.....",
      "................................",
      "................................",
      "....==......==......==......==..",
      ".....==......==......==......==.",
      "................................",
      "................................",
      "==......==......==......==......",
      ".==......==......==......==.....",
      "................................",
      "................................",
      "....==......==......==......==..",
      ".....==......==......==......==.",
      "................................",
      "................................",
      "==......==......==......==......",
      ".==......==......==......==.....",
      "................................",
      "................................",
      "....==......==......==......==..",
      ".....==......==......==......==.",
      "................................",
      "................................",
    ],
  }
};

export const ONBOARDING_ASSETS: Record<string, PixelAsset> = {
  sceneKeychain: {
    id: "sceneKeychain",
    name: "OS Keychain \u2014 Never in a File",
    category: "empty",
    width: 56,
    height: 36,
    note: "API key locks into the OS keychain vault while a plain .env file is crossed out.",
    rows: [
      "========================================================",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................++++++++........................",
      "......................++........++......................",
      "......................++........++......................",
      "......................++........++......................",
      ".......####.........++++++++++++++++............@@@@@@..",
      "......##..##........+ssssssssssssss+...........@wwwwww@.",
      ".....##....#########s++++++ss++++++s...........@w!--!w@.",
      ".....##....#########s++ss++ss++ss++s...........@ww!!ww@.",
      "......##..##....##@#+s+++++ss+++++s+...........@w!--!w@.",
      ".......####.....##@#+ssssssssssssss+...........@wwwwww@.",
      "................##..++++++++++++++++............@@@@@@..",
      "........................................................",
      "......................++++++++++++......................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "....------------------------------------------------....",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  },
  sceneOllamaClick: {
    id: "sceneOllamaClick",
    name: "One-Click Ollama ($0 Local)",
    category: "empty",
    width: 56,
    height: 36,
    note: "Connect local Ollama models with zero API keys and $0 cost.",
    rows: [
      "========================================================",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      ".......................++++++++++++++++++...............",
      "......................+ssssssssssssssssss+..............",
      "......................+sss++ss++sssssssss+..............",
      "......................+sss++ss++sssssssss+..............",
      "......................+sss++++++sssssssss+..............",
      "......................+sss+w++w+sssssssss+..............",
      "........###...........+sss++++++sssssssss+..............",
      ".......##.##########..+ssss++++ssssssssss+..............",
      ".......##.###########.+ssss++++++++++ssss+..............",
      "........###.........##+ssss+++++++++++sss+..............",
      ".....................#+ssss++++++++++ssss+..............",
      "...............##....#+ssss++ssssss++ssss+..............",
      "...............####..#+ssss++ssssss++ssss+..............",
      "................##...#+ssssssssssssssssss+..............",
      ".................##.##.++++++++++++++++++...............",
      "..................###...................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "....------------------------------------------------....",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  },
  sceneGitGuard: {
    id: "sceneGitGuard",
    name: "Git Guard \u2014 Uncommitted Changes",
    category: "empty",
    width: 56,
    height: 36,
    note: "v2 Coding agent pauses cleanly before editing a dirty Git working tree.",
    rows: [
      "========================================================",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "...........####......................!!!!!!!!...........",
      "...........#ww#....................!!wwwwwwww!!.........",
      "...........####...................!!wwww!!wwww!!........",
      "............##....................!!wwww!!wwww!!........",
      "............##.....####...........!!wwww!!wwww!!........",
      "............##.....#ww#...........!!wwwwwwwwww!!........",
      "............##.....####...........!!wwww!!wwww!!........",
      "............##....##...............!!wwwwwwww!!.........",
      "............#######..................!!!!!!!!...........",
      "............##..........................................",
      "............##..........................................",
      "...........####..........##..##..##.....................",
      "...........#ww#..........##..##..##.....................",
      "...........####.........................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "....------------------------------------------------....",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  },
  sceneGitUndo: {
    id: "sceneGitUndo",
    name: "Git Undo \u2014 Reel Back Run",
    category: "empty",
    width: 56,
    height: 36,
    note: "Reels a coding-agent run cleanly back to a verified green Git checkpoint.",
    rows: [
      "========================================================",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      ".....................##########.........................",
      "...................##############.......................",
      "..................###..........###......................",
      ".................###............###.....................",
      "..........++++..#####............###....................",
      ".........++++++..###..............###...................",
      ".........++ww++...#.....................................",
      ".........++ww++.........................................",
      ".........++++++..##..##..##..##..##..##..----...........",
      "..........++++...##..##..##..##..##..##..----...........",
      ".........................................----...........",
      ".........................................----...........",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "....------------------------------------------------....",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "........................................................",
      "========================================================",
    ],
  }
};


export type MicroAnimKind = "key-guard" | "highlight-ask" | "branch-promote" | "lookout-blink";

/** Mount one of Grapple's 4 workspace micro-animations (honors prefers-reduced-motion). */
export function mountMicroAnim(
  container: HTMLElement,
  kind: MicroAnimKind,
  scale = 2
): { destroy: () => void } {
  const dims: Record<MicroAnimKind, [number, number]> = {
    "key-guard": [48, 16],
    "highlight-ask": [48, 16],
    "branch-promote": [32, 24],
    "lookout-blink": [24, 16],
  };
  const [W, H] = dims[kind];
  container.innerHTML = "";
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "px-svg px-block");
  svg.setAttribute("width", String(W * scale));
  svg.setAttribute("height", String(H * scale));
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("aria-hidden", "true");
  container.appendChild(svg);

  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  let f = 0, last = 0, raf = 0;

  const draw = (raw: number) => {
    clearSvg(svg);
    if (kind === "key-guard") {
      const k = raw % 28;
      // Shield in center
      const flash = k >= 10 && k <= 13;
      addRect(svg, 19, 2, 10, 11, flash ? "var(--px-ok)" : "var(--px-line2)");
      addRect(svg, 21, 4, 6, 7, "var(--px-panel)");
      addRect(svg, 23, 6, 2, 3, "var(--px-ok)");
      if (k < 12) {
        const kx = Math.min(18, 2 + k * 2);
        addRect(svg, kx, 6, 4, 4, "var(--px-accent)");
        addRect(svg, kx + 4, 7, 5, 2, "var(--px-accent)");
        addRect(svg, kx + 7, 9, 1, 2, "var(--px-accent)");
      }
      if (k >= 11) {
        const dx = Math.min(40, 30 + (k - 11) * 2);
        for (let i = 0; i < 4; i++) addRect(svg, Math.min(44, dx + i * 3 - 8), 7, 2, 2, "var(--px-ok)");
      }
      if (flash) { addRect(svg, 23, 0, 2, 1, "var(--px-ok)"); addRect(svg, 23, 14, 2, 1, "var(--px-ok)"); }
    } else if (kind === "highlight-ask") {
      const k = raw % 28;
      // Highlighted text bar on left
      addRect(svg, 2, 4, 18, 8, "var(--px-accent-soft)");
      addRect(svg, 4, 7, 14, 2, "var(--px-fg)");
      const reach = k < 10 ? k * 2 : k < 20 ? 18 : Math.max(0, 18 - (k - 20) * 3);
      for (let x = 20; x < 20 + reach; x += 3) addRect(svg, x, 7, 2, 2, "var(--px-accent)");
      const lit = k >= 9 && k <= 20;
      addRect(svg, 38, 3, 8, 10, lit ? "var(--px-accent)" : "var(--px-line2)");
      addRect(svg, 40, 5, 4, 6, "var(--px-panel)");
      addRect(svg, 41, 6, 2, 2, lit ? "var(--px-accent)" : "var(--px-mute)");
      addRect(svg, 41, 9, 2, 1, lit ? "var(--px-accent)" : "var(--px-mute)");
    } else if (kind === "branch-promote") {
      const k = raw % 28;
      // Main vertical blue reply bar
      addRect(svg, 6, 2, 3, 20, "var(--px-accent)");
      // Side branch zips left onto main bar
      const bx = k < 10 ? 22 - k * 1.5 : k < 20 ? 7 : 22;
      const rx = Math.round(bx);
      const merged = k >= 10 && k < 20;
      if (!merged) {
        for (let x = 9; x < rx; x += 3) addRect(svg, x, 11, 2, 2, "var(--px-line2)");
      }
      addRect(svg, rx, 9, 5, 6, merged ? "var(--px-ok)" : "var(--px-accent)");
      addRect(svg, rx + 1, 11, 3, 2, "var(--px-panel)");
      if (k === 10 || k === 11) { addRect(svg, 4, 7, 1, 1, "var(--px-ok)"); addRect(svg, 12, 16, 1, 1, "var(--px-ok)"); }
    } else {
      const k = raw % 30;
      const blink = k === 14 || k === 15;
      addRect(svg, 4, 4, 16, 8, "var(--px-fg)");
      addRect(svg, 6, 6, 12, 4, "var(--px-surface)");
      if (!blink) {
        const px = k < 10 ? 10 : k < 22 ? 12 : 10;
        addRect(svg, px, 6, 4, 4, "var(--px-accent)");
        addRect(svg, px + 1, 7, 2, 2, "var(--px-fg)");
      } else {
        addRect(svg, 6, 7, 12, 2, "var(--px-fg)");
      }
      if (k >= 17 && k <= 23) {
        addRect(svg, 21, 2, 2, 2, "var(--px-ok)");
      }
    }
  };

  const tick = (t: number) => {
    if (t - last >= 1000 / 12) {
      last = t;
      draw(reduce.matches ? 12 : f);
      if (!reduce.matches) f++;
    }
    raf = requestAnimationFrame(tick);
  };
  draw(reduce.matches ? 12 : 0);
  raf = requestAnimationFrame(tick);
  return { destroy: () => cancelAnimationFrame(raf) };
}
