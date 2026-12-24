/** Pure page layout math for PDF and Word views. */

export const DOC_PAGE_PADDING = 16;
const DOC_PAGE_SPACING = 36;
const DOC_PAGE_TOP_PADDING = 20;
export const DOC_ZOOM_STEPS = [50, 75, 100, 125, 150, 200] as const;
const DOC_ZOOM_MIN = DOC_ZOOM_STEPS[0];
const DOC_ZOOM_MAX = DOC_ZOOM_STEPS[DOC_ZOOM_STEPS.length - 1]!;

export type DocZoom = "fit" | number;

interface DocPageDim {
  width: number;
  height: number;
}

export interface DocPageBox {
  top: number;
  width: number;
  height: number;
}

/** The scale at which a page's width fills the pane minus its horizontal padding. */
export function fitScale(pageWidth: number, paneWidth: number): number {
  if (pageWidth <= 0) return 1;
  const available = Math.max(1, paneWidth - DOC_PAGE_PADDING * 2);
  return available / pageWidth;
}

export function docScale(
  zoom: DocZoom,
  pageWidth: number,
  paneWidth: number,
): number {
  return zoom === "fit" ? fitScale(pageWidth, paneWidth) : zoom / 100;
}

export function docFitPercent(pageWidth: number, paneWidth: number): number {
  return fitScale(pageWidth, paneWidth) * 100;
}

export function zoomLabel(zoom: DocZoom): string {
  return zoom === "fit" ? "Fit" : `${zoom}%`;
}

function zoomBasis(zoom: DocZoom, fitPercent: number): number {
  return zoom === "fit" ? fitPercent : zoom;
}

export function canStepZoom(
  zoom: DocZoom,
  fitPercent: number,
  direction: 1 | -1,
): boolean {
  const basis = zoomBasis(zoom, fitPercent);
  return direction > 0 ? basis < DOC_ZOOM_MAX - 0.01 : basis > DOC_ZOOM_MIN + 0.01;
}

/** The next zoom step above or below the current effective zoom. */
export function stepZoom(
  zoom: DocZoom,
  fitPercent: number,
  direction: 1 | -1,
): DocZoom {
  const basis = zoomBasis(zoom, fitPercent);
  if (direction > 0) {
    return DOC_ZOOM_STEPS.find((step) => step > basis + 0.01) ?? zoom;
  }
  const lower = [...DOC_ZOOM_STEPS].reverse().find((step) => step < basis - 0.01);
  return lower ?? zoom;
}

export function layoutPages(
  dimensions: readonly DocPageDim[],
  scale: number,
): DocPageBox[] {
  const out: DocPageBox[] = [];
  let top = DOC_PAGE_TOP_PADDING;
  for (const dim of dimensions) {
    const width = dim.width * scale;
    const height = dim.height * scale;
    out.push({ top, width, height });
    top += height + DOC_PAGE_SPACING;
  }
  return out;
}

function intersects(
  page: DocPageBox,
  top: number,
  bottom: number,
): boolean {
  return page.top + page.height >= top && page.top <= bottom;
}

/** Pages within one screen of the viewport, which is when their canvases draw. */
export function visiblePages(
  pages: readonly DocPageBox[],
  scrollTop: number,
  viewportHeight: number,
): number[] {
  const top = scrollTop - viewportHeight;
  const bottom = scrollTop + viewportHeight * 2;
  const out: number[] = [];
  pages.forEach((page, index) => {
    if (intersects(page, top, bottom)) out.push(index);
  });
  return out;
}

/** Pages whose canvases stay drawn: anything more than three screens away releases. */
export function keptPages(
  pages: readonly DocPageBox[],
  scrollTop: number,
  viewportHeight: number,
): number[] {
  const top = scrollTop - viewportHeight * 3;
  const bottom = scrollTop + viewportHeight * 4;
  const out: number[] = [];
  pages.forEach((page, index) => {
    if (intersects(page, top, bottom)) out.push(index);
  });
  return out;
}

export interface ScrollAnchor {
  page: number;
  fraction: number;
}

/** The page and fraction inside it at the top of the viewport. */
export function scrollAnchor(
  pages: readonly DocPageBox[],
  scrollTop: number,
): ScrollAnchor {
  if (pages.length === 0) return { page: 0, fraction: 0 };
  let index = 0;
  for (let i = 0; i < pages.length; i += 1) {
    if ((pages[i]?.top ?? 0) <= scrollTop) index = i;
    else break;
  }
  const page = pages[index]!;
  const fraction = Math.min(
    1,
    Math.max(0, (scrollTop - page.top) / Math.max(1, page.height)),
  );
  return { page: index, fraction };
}

/** Scroll position that keeps the same page and fraction after a relayout. */
export function scrollForAnchor(
  pages: readonly DocPageBox[],
  anchor: ScrollAnchor,
): number {
  if (pages.length === 0) return 0;
  const page = pages[Math.min(pages.length - 1, Math.max(0, anchor.page))]!;
  return page.top + anchor.fraction * page.height;
}
