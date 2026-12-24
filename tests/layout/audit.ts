/**
 * Literal port of docs/prototypes/layout/audit.js.
 * `installLayoutAudit` is serialized into the page with Function.prototype.toString and run there;
 * it must not reference anything outside its own body. The page calls window.__layoutAudit().
 */
export interface LayoutAuditProblem {
  rule: string;
  where: string;
  detail: string;
}

export interface LayoutAuditOptions {
  chatMin?: number;
  lightsW?: number;
  topH?: number;
}

export function installLayoutAudit(): void {
  const CARDS = [
    ".rd-left", ".rd-center", ".rd-right", ".rd-desk", ".rd-files", ".rd-newtab",
    ".t-popover", ".context-menu", ".rd-sheet", ".rd-picker", ".rd-ask", ".rd-selbar", ".rd-top",
    // cards inside cards: each is its own box too
    ".t-composer", ".rd-slash", ".rd-write", ".rd-steps", ".rd-traj-sec", ".rd-ledger", ".rd-group", ".rd-tile", ".rd-made-file",
    ".rd-status", ".undo-bar", ".rd-tmap-foot", ".rd-mem-row", ".rd-doc-bar",
  ].join(",");
  const SLACK = 1;

  function visible(el: Element): boolean {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) return false;
    if (el.closest(".t-sr, .sr-only")) return false; // screen-reader text is clipped on purpose
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false; // nothing, or visually hidden text
    for (let n: Element | null = el; n && n !== document.documentElement; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
      if (n.hasAttribute("hidden") || n.getAttribute("aria-hidden") === "true" && n.classList.contains("rd-chain")) return false;
    }
    return true;
  }

  function label(el: Element): string {
    const cls = typeof el.className === "string" ? el.className : el.getAttribute("class") || "";
    const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `${el.tagName.toLowerCase()}${cls ? "." + cls.trim().split(/\s+/).join(".") : ""}${text ? ` "${text}"` : ""}`;
  }

  function scroller(el: Element, stop: Element): { node: Element; x: boolean; y: boolean } | null {
    for (let n = el.parentElement; n && n !== stop; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (/(auto|scroll)/.test(s.overflowX + s.overflowY)) return { node: n, x: /(auto|scroll)/.test(s.overflowX), y: /(auto|scroll)/.test(s.overflowY) };
    }
    return null;
  }

  function audit(opts?: LayoutAuditOptions): LayoutAuditProblem[] {
    const o = Object.assign({ chatMin: 360, lightsW: 80, topH: 46 }, opts || {});
    const out: LayoutAuditProblem[] = [];
    const push = (rule: string, el: Element, detail: string) => out.push({ rule, where: label(el), detail });

    // R1
    for (const card of document.querySelectorAll(CARDS)) {
      if (!visible(card)) continue;
      const cr = card.getBoundingClientRect();
      const reported = new Set<Element>();
      for (const el of card.querySelectorAll("*")) {
        if (!visible(el) || el.closest("[data-clip-ok]")) continue;
        // The inner text of .rd-ovf is wider than its clipped box on purpose;
        // R9 checks the .rd-ovf box itself against its parent.
        if (el.classList.contains("rd-ovf-in")) continue;
        if (el.parentElement && [...reported].some((r) => r.contains(el))) continue; // report the outermost only
        if (el.closest(CARDS) !== card) continue;
        const r = el.getBoundingClientRect();
        const sc = scroller(el, card);
        const own = getComputedStyle(card);
        let box = cr, checkX = !/(auto|scroll)/.test(own.overflowX), checkY = !/(auto|scroll)/.test(own.overflowY);
        if (sc) { box = sc.node.getBoundingClientRect(); checkX = !sc.x; checkY = !sc.y; }
        const s = getComputedStyle(el);
        if (s.position === "fixed") continue;
        const dx = checkX ? Math.max(box.left - r.left, r.right - box.right) : 0;
        const dy = checkY ? Math.max(box.top - r.top, r.bottom - box.bottom) : 0;
        if (dx > SLACK || dy > SLACK) reported.add(el);
        if (dx > SLACK || dy > SLACK) push("R1 contained", el, `sticks out of ${label(sc ? sc.node : card)} by ${Math.round(Math.max(dx, dy))}px`);
      }
    }

    // R2 and R3
    for (const el of document.querySelectorAll("body *")) {
      if (!visible(el) || el.closest("[data-clip-ok]")) continue;
      const s = getComputedStyle(el);
      const over = (el as HTMLElement).scrollWidth - (el as HTMLElement).clientWidth;
      if (over > SLACK && (el as HTMLElement).clientWidth > 0) {
        const clips = /(hidden|clip)/.test(s.overflowX);
        const scrolls = /(auto|scroll)/.test(s.overflowX);
        if (clips && s.textOverflow !== "ellipsis") push("R2 no-cut", el, `cuts ${over}px of content with no "…"`);
        if (!clips && !scrolls && s.display.includes("flex") && s.flexDirection.startsWith("row") && s.flexWrap === "nowrap")
          push("R3 rows", el, `row needs ${(el as HTMLElement).scrollWidth}px, has ${(el as HTMLElement).clientWidth}px`);
      }
    }

    // R4
    const center = document.querySelector(".tab-panel:not([hidden]) .rd-center");
    if (center && visible(center) && center.getBoundingClientRect().width + SLACK < o.chatMin!)
      push("R4 columns", center, `chat is ${Math.round(center.getBoundingClientRect().width)}px, under ${o.chatMin}px`);
    const work = document.querySelector(".tab-panel:not([hidden]) .rd-work");
    if (work) {
      const cols = [".rd-left", ".rd-center", ".rd-right"].map((q) => work.querySelector(`:scope > ${q}`)).filter((n): n is Element => n !== null && visible(n));
      const sashes = [...work.querySelectorAll(":scope > .rd-sash")].filter(visible);
      sashes.forEach((sash, i) => {
        const a = cols[i], b = cols[i + 1];
        if (!a || !b) return;
        const gap = (a.getBoundingClientRect().right + b.getBoundingClientRect().left) / 2;
        const r = sash.getBoundingClientRect();
        const mid = (r.left + r.right) / 2;
        if (Math.abs(mid - gap) > SLACK) push("R4 columns", sash, `handle center ${Math.round(mid)}px, gap center ${Math.round(gap)}px`);
      });
    }

    // R5
    const clickable = "button, a[href], [role=tab], [role=button], input, select, textarea";
    for (const el of document.querySelectorAll(clickable)) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left < o.lightsW! && r.top < o.topH! && r.bottom > 0) push("R5 lights", el, `inside the traffic-light corner at x ${Math.round(r.left)}`);
    }

    // R6 overlay cards stay inside the window
    const overlays = ".rd-ask, .t-popover, .context-menu, .rd-sheet, .rd-picker, .rd-slash";
    for (const el of document.querySelectorAll(overlays)) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      const dx = Math.max(0, -r.left, r.right - window.innerWidth);
      const dy = Math.max(0, -r.top, r.bottom - window.innerHeight);
      if (dx > SLACK || dy > SLACK) {
        push("R6 window", el, `outside the window by ${Math.round(Math.max(dx, dy))}px`);
      }
    }

    // R7 an open menu is on top at its center
    for (const menu of document.querySelectorAll(".context-menu")) {
      if (!visible(menu)) continue;
      const r = menu.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!hit || !(hit === menu || menu.contains(hit))) {
        push("R7 top", menu, `its center hits ${hit ? label(hit) : "nothing"}`);
      }
    }

    // R8 the New tab's tool row sits within 16px of one line of input text
    const newTab = document.querySelector(".tab-panel:not([hidden]) .rd-newtab");
    if (newTab && visible(newTab)) {
      const input = newTab.querySelector(".t-composer-input");
      const row = newTab.querySelector(".t-composer-row");
      if (input && row) {
        const range = document.createRange();
        range.selectNodeContents(input);
        const rect = range.getBoundingClientRect();
        const top = rect.height > 0 ? rect.bottom : input.getBoundingClientRect().bottom;
        const gap = row.getBoundingClientRect().top - top;
        if (Math.abs(gap) > 16) {
          push("R8 spacing", row, `tool row is ${Math.round(gap)}px from the input text`);
        }
      }
    }

    // R9 a shared OverflowText never sticks out of its parent box
    for (const el of document.querySelectorAll(".rd-ovf")) {
      if (!visible(el)) continue;
      const parent = el.parentElement;
      if (!parent) continue;
      const r = el.getBoundingClientRect();
      const pr = parent.getBoundingClientRect();
      const dx = Math.max(pr.left - r.left, r.right - pr.right);
      const dy = Math.max(pr.top - r.top, r.bottom - pr.bottom);
      if (dx > SLACK || dy > SLACK) {
        push("R9 ovf", el, `sticks out of its parent by ${Math.round(Math.max(dx, dy))}px`);
      }
    }

    // R10 every tab respects its max width
    for (const tab of document.querySelectorAll(".rd-tab")) {
      if (!visible(tab)) continue;
      const maxWidth = Number.parseFloat(getComputedStyle(tab).maxWidth);
      if (!Number.isFinite(maxWidth)) continue;
      const width = tab.getBoundingClientRect().width;
      if (width > maxWidth + SLACK) {
        push("R10 tab", tab, `is ${Math.round(width)}px wide, over its ${maxWidth}px max`);
      }
    }

    // R11 the prompt box sits inside its chat with equal space on both sides
    const activePanel = document.querySelector(".tab-panel:not([hidden])");
    const composer = activePanel?.querySelector<HTMLElement>(".t-composer");
    if (activePanel && composer && visible(composer)) {
      const newTab = activePanel.querySelector(".rd-newtab");
      const container = newTab
        ? newTab.querySelector<HTMLElement>(".rd-newtab-col")
        : activePanel.querySelector<HTMLElement>(".rd-center");
      if (container) {
        const cr = container.getBoundingClientRect();
        const pr = composer.getBoundingClientRect();
        if (pr.left < cr.left - SLACK || pr.right > cr.right + SLACK) {
          push("R11 prompt box", composer, "sticks out of its column");
        }
        const left = pr.left - cr.left;
        const right = cr.right - pr.right;
        if (Math.abs(left - right) > SLACK) {
          push(
            "R11 prompt box",
            composer,
            `has ${Math.round(left)}px on the left and ${Math.round(right)}px on the right`,
          );
        }
      }
    }

    // R12 the Latest pill stays at least 8px above the prompt box
    const jump = activePanel?.querySelector<HTMLElement>(".rd-jump");
    if (jump && visible(jump) && composer && visible(composer)) {
      const gap = composer.getBoundingClientRect().top - jump.getBoundingClientRect().bottom;
      if (gap < 8 - SLACK) {
        push("R12 latest pill", jump, `sits ${Math.round(gap * 10) / 10}px above the prompt box`);
      }
    }

    // R13 everything in the Grappling status stays inside its bubble
    for (const status of document.querySelectorAll<HTMLElement>(".rd-status")) {
      if (!visible(status)) continue;
      const sr = status.getBoundingClientRect();
      for (const child of status.querySelectorAll<HTMLElement>("*")) {
        if (!visible(child) || child.closest(".t-sr, .sr-only")) continue;
        const r = child.getBoundingClientRect();
        if (
          r.left < sr.left - SLACK ||
          r.right > sr.right + SLACK ||
          r.top < sr.top - SLACK ||
          r.bottom > sr.bottom + SLACK
        ) {
          push("R13 status bubble", child, "sticks out of the Grappling bubble");
          break;
        }
      }
    }
    return out;
  }

  (window as unknown as { __layoutAudit?: (opts?: LayoutAuditOptions) => LayoutAuditProblem[] }).__layoutAudit = audit;
}
