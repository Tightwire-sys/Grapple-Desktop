import { useEffect, useRef, useState } from "react";
import { docFitPercent, fitScale } from "../../core/doc-layout";
import type { DocZoom } from "../../core/doc-layout";
import { openLink } from "../../ipc/export";
import { defaultPaneWidth, usePaneWidth } from "./use-pane-width";

interface DocxViewProps {
  bytes: ArrayBuffer;
  zoom: DocZoom;
  onFitPercent: (percent: number) => void;
  onError?: () => void;
}

/** Word documents rendered as pages by docx-preview, view-only. */
export default function DocxView(props: DocxViewProps) {
  const { bytes, zoom } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const styleRef = useRef<HTMLDivElement>(null);
  const [pageWidth, setPageWidth] = useState(0);
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const paneWidth = usePaneWidth(scrollRef);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const onClick = (event: MouseEvent): void => {
      const target = event.target as Element | null;
      const link =
        target && typeof target.closest === "function"
          ? target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute("href") ?? "";
      if (/^https?:\/\//i.test(href)) void openLink(href).catch(() => {});
    };
    body.addEventListener("click", onClick, true);
    return () => body.removeEventListener("click", onClick, true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    setFailed(false);
    const body = bodyRef.current;
    const styles = styleRef.current;
    if (!body || !styles) return;
    void (async () => {
      try {
        const { renderAsync } = await import("docx-preview");
        if (cancelled) return;
        const blob = new Blob([bytes], {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        });
        await renderAsync(blob, body, styles, {
          inWrapper: true,
          breakPages: true,
          ignoreLastRenderedPageBreak: false,
          ignoreWidth: false,
          ignoreHeight: false,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          useBase64URL: true,
          ignoreFonts: true,
        });
        body.querySelectorAll("script").forEach((script) => script.remove());
        styles.querySelectorAll("script").forEach((script) => script.remove());
        if (cancelled) return;
        const first = body.querySelector<HTMLElement>("section.docx");
        const width =
          first?.getBoundingClientRect().width ||
          first?.offsetWidth ||
          816;
        setPageWidth(width > 0 ? width : 816);
        setReady(true);
      } catch {
        if (!cancelled) {
          setFailed(true);
          props.onError?.();
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bytes]);

  const width = defaultPaneWidth(paneWidth);
  const fitPercent = pageWidth > 0 ? docFitPercent(pageWidth, width) : 100;
  const scale = zoom === "fit" ? fitScale(pageWidth || 816, width) : zoom / 100;

  useEffect(() => {
    props.onFitPercent(fitPercent);
  }, [fitPercent]);

  useEffect(() => {
    const wrapper = bodyRef.current?.querySelector<HTMLElement>(".docx-wrapper");
    if (wrapper) wrapper.style.setProperty("zoom", String(scale));
  }, [scale, ready]);

  if (failed) {
    return (
      <div className="rd-doc-scroll" ref={scrollRef}>
        <div className="rd-doc-empty">
          <p>Grapple couldn't show this Word file.</p>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="rd-doc-scroll" ref={scrollRef}>
        <div className="rd-doc-docx" ref={bodyRef} />
      </div>
      <div ref={styleRef} className="rd-doc-docx-styles" hidden />
    </>
  );
}
