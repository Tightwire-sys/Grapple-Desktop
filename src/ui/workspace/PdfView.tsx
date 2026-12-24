import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  docFitPercent,
  docScale,
  keptPages,
  layoutPages,
  scrollAnchor,
  scrollForAnchor,
  visiblePages,
} from "../../core/doc-layout";
import type { DocPageBox, DocZoom, ScrollAnchor } from "../../core/doc-layout";
import type { PDFPageProxy, RenderTask, TextLayer as PdfTextLayer } from "pdfjs-dist";
import { openLink } from "../../ipc/export";
import { defaultPaneWidth, usePaneWidth } from "./use-pane-width";

interface PdfLink {
  url: string;
  rect: number[];
}

interface PdfPageInfo {
  page: PDFPageProxy;
  width: number;
  height: number;
  links: PdfLink[];
}

function linkAnnotations(annotations: unknown[]): PdfLink[] {
  const links: PdfLink[] = [];
  for (const raw of annotations) {
    if (typeof raw !== "object" || raw === null) continue;
    const item = raw as { subtype?: unknown; url?: unknown; rect?: unknown };
    if (item.subtype !== "Link" || typeof item.url !== "string" || item.url.length === 0) continue;
    if (!Array.isArray(item.rect) || item.rect.length < 4) continue;
    const rect = item.rect.slice(0, 4).map((value) => Number(value));
    if (rect.some((value) => !Number.isFinite(value))) continue;
    links.push({ url: item.url, rect });
  }
  return links;
}

interface PdfViewProps {
  bytes: ArrayBuffer;
  zoom: DocZoom;
  onFitPercent: (percent: number) => void;
  onError?: () => void;
}

interface PageTask {
  render: RenderTask | null;
  text: PdfTextLayer | null;
}

/** PDF pages rendered with pdf.js: page boxes first, canvases on demand. */
export default function PdfView(props: PdfViewProps) {
  const { bytes, zoom } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<Array<HTMLDivElement | null>>([]);
  const textRefs = useRef<Array<HTMLDivElement | null>>([]);
  const tasksRef = useRef<Map<number, PageTask>>(new Map());
  const workerRef = useRef<Worker | null>(null);
  const [pages, setPages] = useState<PdfPageInfo[]>([]);
  const [failed, setFailed] = useState(false);
  const [drawnTick, setDrawnTick] = useState(0);
  const scaleRef = useRef(1);
  const previousRef = useRef<{ scale: number; boxes: DocPageBox[] }>({ scale: 0, boxes: [] });
  const drawnScaleRef = useRef(0);
  const pendingAnchor = useRef<ScrollAnchor | null>(null);
  const [resizeTick, setResizeTick] = useState(0);
  const paneWidth = usePaneWidth(scrollRef, () => setResizeTick((tick) => tick + 1));

  const width = defaultPaneWidth(paneWidth);
  const firstWidth = pages[0]?.width ?? 0;
  const scale = pages.length > 0 ? docScale(zoom, firstWidth, width) : 1;
  scaleRef.current = scale;

  const boxes = useMemo(
    () => layoutPages(pages.map((page) => ({ width: page.width, height: page.height })), scale),
    [pages, scale],
  );

  useEffect(() => {
    props.onFitPercent(pages.length > 0 ? docFitPercent(firstWidth, width) : 100);
  }, [pages, firstWidth, width]);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: ReturnType<typeof import("pdfjs-dist")["getDocument"]> | null = null;
    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        await import("pdfjs-dist/web/pdf_viewer.css");
        if (cancelled) return;
        const worker = new Worker(
          new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url),
          { type: "module" },
        );
        workerRef.current = worker;
        pdfjs.GlobalWorkerOptions.workerPort = worker;
        const params = {
          data: new Uint8Array(bytes).slice(),
          isEvalSupported: false,
          enableXfa: false,
          useSystemFonts: true,
          useWasm: false,
        } as Parameters<typeof pdfjs.getDocument>[0] & { isEvalSupported: boolean };
        loadingTask = pdfjs.getDocument(params);
        const doc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        const next: PdfPageInfo[] = [];
        for (let number = 1; number <= doc.numPages; number += 1) {
          const page = await doc.getPage(number);
          const viewport = page.getViewport({ scale: 1 });
          const annotations =
            typeof page.getAnnotations === "function" ? await page.getAnnotations() : [];
          next.push({
            page,
            width: viewport.width,
            height: viewport.height,
            links: linkAnnotations(annotations),
          });
          if (cancelled) return;
        }
        if (!cancelled) setPages(next);
      } catch {
        if (!cancelled) {
          setFailed(true);
          props.onError?.();
        }
      }
    })();
    return () => {
      cancelled = true;
      for (const task of tasksRef.current.values()) {
        try {
          task.render?.cancel();
          task.text?.cancel();
        } catch {
          // A task that already finished has nothing to cancel.
        }
      }
      tasksRef.current.clear();
      void loadingTask?.destroy();
      workerRef.current?.terminate();
      workerRef.current = null;
    };
  }, [bytes]);

  async function releasePage(index: number): Promise<void> {
    const task = tasksRef.current.get(index);
    if (!task) return;
    tasksRef.current.delete(index);
    try {
      task.render?.cancel();
      task.text?.cancel();
    } catch {
      // Already finished.
    }
    const page = pagesRef.current[index];
    const canvas = page?.querySelector("canvas");
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    const text = textRefs.current[index];
    if (text) text.replaceChildren();
  }

  async function drawPage(index: number, forScale: number): Promise<void> {
    const info = pages[index];
    const pageEl = pagesRef.current[index];
    if (!info || !pageEl) return;
    const existing = tasksRef.current.get(index);
    if (existing && tasksRef.current.get(index)?.render) return;
    const task: PageTask = { render: null, text: null };
    tasksRef.current.set(index, task);
    try {
      const dpr = typeof window !== "undefined" && window.devicePixelRatio ? window.devicePixelRatio : 1;
      const cssViewport = info.page.getViewport({ scale: forScale });
      const pixelViewport = info.page.getViewport({ scale: forScale * dpr });
      const canvas = pageEl.querySelector("canvas") ?? document.createElement("canvas");
      if (!canvas.parentElement) pageEl.appendChild(canvas);
      canvas.width = Math.max(1, Math.round(pixelViewport.width));
      canvas.height = Math.max(1, Math.round(pixelViewport.height));
      canvas.style.width = `${cssViewport.width}px`;
      canvas.style.height = `${cssViewport.height}px`;
      task.render = info.page.render({ canvas, viewport: pixelViewport });
      await task.render.promise;
      if (tasksRef.current.get(index) !== task) return;
      const text = textRefs.current[index];
      if (text) {
        text.replaceChildren();
        const source =
          typeof info.page.streamTextContent === "function"
            ? info.page.streamTextContent()
            : await info.page.getTextContent();
        const pdfjs = await import("pdfjs-dist");
        const layer = new pdfjs.TextLayer({
          textContentSource: source,
          container: text,
          viewport: cssViewport,
        });
        task.text = layer;
        await layer.render();
      }
      if (tasksRef.current.get(index) === task) setDrawnTick((tick) => tick + 1);
    } catch {
      if (tasksRef.current.get(index) === task) tasksRef.current.delete(index);
    }
  }

  useEffect(() => {
    if (Math.abs(drawnScaleRef.current - scale) < 0.0001) return;
    drawnScaleRef.current = scale;
    for (const index of [...tasksRef.current.keys()]) void releasePage(index);
  }, [scale]);

  useEffect(() => {
    const root = scrollRef.current;
    if (!root || pages.length === 0) return;
    const drawable = (index: number): boolean => tasksRef.current.has(index);
    if (typeof IntersectionObserver === "undefined") {
      const drawVisible = (): void => {
        const height = root.clientHeight || 800;
        for (const index of visiblePages(boxes, root.scrollTop, height)) {
          if (!drawable(index)) void drawPage(index, scale);
        }
      };
      drawVisible();
      root.addEventListener("scroll", drawVisible);
      return () => root.removeEventListener("scroll", drawVisible);
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const index = Number((entry.target as HTMLElement).dataset.page);
          if (Number.isInteger(index) && !drawable(index)) void drawPage(index, scale);
        }
      },
      { root, rootMargin: "100% 0px 100% 0px", threshold: 0 },
    );
    for (const pageEl of pagesRef.current) {
      if (pageEl) observer.observe(pageEl);
    }
    const onScroll = (): void => {
      const height = root.clientHeight || 800;
      const keep = new Set(keptPages(boxes, root.scrollTop, height));
      for (const index of [...tasksRef.current.keys()]) {
        if (!keep.has(index)) void releasePage(index);
      }
    };
    root.addEventListener("scroll", onScroll);
    return () => {
      observer.disconnect();
      root.removeEventListener("scroll", onScroll);
    };
  }, [pages, boxes, scale, resizeTick]);

  // Keep the same page and fraction at the top when the pane width or zoom changes.
  const previous = previousRef.current;
  if (
    boxes.length > 0 &&
    previous.boxes.length > 0 &&
    Math.abs(previous.scale - scale) > 0.0001 &&
    pendingAnchor.current === null
  ) {
    pendingAnchor.current = scrollAnchor(previous.boxes, scrollRef.current?.scrollTop ?? 0);
  }
  useLayoutEffect(() => {
    previousRef.current = { scale, boxes };
    const anchor = pendingAnchor.current;
    if (anchor !== null && scrollRef.current && boxes.length > 0) {
      scrollRef.current.scrollTop = scrollForAnchor(boxes, anchor);
      pendingAnchor.current = null;
    }
  }, [scale, boxes, drawnTick]);

  if (failed) {
    return (
      <div className="rd-doc-scroll">
        <div className="rd-doc-empty">
          <p>Grapple couldn't show this PDF.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="rd-doc-scroll" ref={scrollRef}>
      <div className="rd-doc-pages">
        {pages.map((info, index) => {
          const box = boxes[index];
          const viewport = info.links.length > 0 ? info.page.getViewport({ scale }) : null;
          return (
            <div key={index} style={{ display: "contents" }}>
              <div
                className="rd-doc-page"
                data-page={index}
                ref={(el) => {
                  pagesRef.current[index] = el;
                }}
                style={{ width: `${box?.width ?? 0}px`, height: `${box?.height ?? 0}px` }}
              >
                <div
                  className="textLayer"
                  data-clip-ok="pdf.js selection text bounds"
                  ref={(el) => {
                    textRefs.current[index] = el;
                  }}
                />
                {viewport
                  ? info.links.map((link, linkIndex) => {
                      const [x1 = 0, y1 = 0] = viewport.convertToViewportPoint(
                        link.rect[0] ?? 0,
                        link.rect[1] ?? 0,
                      ) as number[];
                      const [x2 = 0, y2 = 0] = viewport.convertToViewportPoint(
                        link.rect[2] ?? 0,
                        link.rect[3] ?? 0,
                      ) as number[];
                      return (
                        <a
                          key={linkIndex}
                          className="rd-doc-link"
                          href={link.url}
                          style={{
                            left: `${Math.min(x1, x2)}px`,
                            top: `${Math.min(y1, y2)}px`,
                            width: `${Math.abs(x2 - x1)}px`,
                            height: `${Math.abs(y2 - y1)}px`,
                          }}
                          onClick={(event) => {
                            event.preventDefault();
                            void openLink(link.url).catch(() => {});
                          }}
                        />
                      );
                    })
                  : null}
              </div>
              <span className="rd-doc-pageno">{index + 1}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
