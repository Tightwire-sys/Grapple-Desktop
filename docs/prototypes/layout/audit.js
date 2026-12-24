/* Grapple layout audit (PM prototype, stage 64 fix round).
   window.__layoutAudit() returns a list of problems on the page as it is now. Port it literally into
   tests/layout/audit.ts, run inside the page by Playwright. Each problem is { rule, where, detail }.

   R1 contained:  every visible element inside a card stays inside that card's box (1px slack).
                  Inside a scroller, only the scroller's cross axis is checked.
   R2 no-cut:     an element that clips its own content (overflow hidden or clip) and whose content is wider
                  than its box must use text-overflow: ellipsis, or carry data-clip-ok (with a reason).
   R3 rows:       a flex row that doesn't wrap must not be wider inside than out.
   R4 columns:    the chat column is at least CHAT_MIN_W wide; each resize handle's center is the gap's center.
   R5 lights:     nothing you can click sits in the traffic-light corner (0..lightsW x 0..topH).
*/
(function () {
  const CARDS = [
    ".rd-left", ".rd-center", ".rd-right", ".rd-desk", ".rd-files", ".rd-newtab",
    ".t-popover", ".context-menu", ".rd-sheet", ".rd-picker", ".rd-ask", ".rd-selbar", ".rd-top",
    // cards inside cards: each is its own box too
    ".t-composer", ".rd-write", ".rd-steps", ".rd-traj-sec", ".rd-ledger", ".rd-group", ".rd-tile", ".rd-made-file",
    ".rd-status", ".undo-bar", ".rd-tmap-foot", ".rd-mem-row", ".rd-doc-bar",
  ].join(",");
  const SLACK = 1;

  function visible(el) {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) return false;
    if (el.closest(".t-sr, .sr-only")) return false; // screen-reader text is clipped on purpose
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false; // nothing, or visually hidden text
    for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
      if (n.hasAttribute("hidden") || n.getAttribute("aria-hidden") === "true" && n.classList.contains("rd-chain")) return false;
    }
    return true;
  }

  function label(el) {
    const cls = typeof el.className === "string" ? el.className : el.getAttribute("class") || "";
    const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 40);
    return `${el.tagName.toLowerCase()}${cls ? "." + cls.trim().split(/\s+/).join(".") : ""}${text ? ` "${text}"` : ""}`;
  }

  function scroller(el, stop) {
    for (let n = el.parentElement; n && n !== stop; n = n.parentElement) {
      const s = getComputedStyle(n);
      if (/(auto|scroll)/.test(s.overflowX + s.overflowY)) return { node: n, x: /(auto|scroll)/.test(s.overflowX), y: /(auto|scroll)/.test(s.overflowY) };
    }
    return null;
  }

  function audit(opts) {
    const o = Object.assign({ chatMin: 360, lightsW: 80, topH: 46 }, opts || {});
    const out = [];
    const push = (rule, el, detail) => out.push({ rule, where: label(el), detail });

    // R1
    for (const card of document.querySelectorAll(CARDS)) {
      if (!visible(card)) continue;
      const cr = card.getBoundingClientRect();
      const reported = new Set();
      for (const el of card.querySelectorAll("*")) {
        if (!visible(el) || el.closest("[data-clip-ok]")) continue;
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
      const over = el.scrollWidth - el.clientWidth;
      if (over > SLACK && el.clientWidth > 0) {
        const clips = /(hidden|clip)/.test(s.overflowX);
        const scrolls = /(auto|scroll)/.test(s.overflowX);
        if (clips && s.textOverflow !== "ellipsis") push("R2 no-cut", el, `cuts ${over}px of content with no "…"`);
        if (!clips && !scrolls && s.display.includes("flex") && s.flexDirection.startsWith("row") && s.flexWrap === "nowrap")
          push("R3 rows", el, `row needs ${el.scrollWidth}px, has ${el.clientWidth}px`);
      }
    }

    // R4
    const center = document.querySelector(".tab-panel:not([hidden]) .rd-center");
    if (center && visible(center) && center.getBoundingClientRect().width + SLACK < o.chatMin)
      push("R4 columns", center, `chat is ${Math.round(center.getBoundingClientRect().width)}px, under ${o.chatMin}px`);
    const work = document.querySelector(".tab-panel:not([hidden]) .rd-work");
    if (work) {
      const cols = [".rd-left", ".rd-center", ".rd-right"].map((q) => work.querySelector(`:scope > ${q}`)).filter((n) => n && visible(n));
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
      if (r.left < o.lightsW && r.top < o.topH && r.bottom > 0) push("R5 lights", el, `inside the traffic-light corner at x ${Math.round(r.left)}`);
    }
    return out;
  }

  window.__layoutAudit = audit;
})();
