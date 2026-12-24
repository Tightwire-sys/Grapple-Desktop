import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  CLOUD_FAIL_MS,
  CLOUD_SLOW_MS,
  FILE_DOC_MAX_BYTES,
  FILE_IMAGE_MAX_BYTES,
  FILE_SAVE_DEBOUNCE_MS,
  HTML_PREVIEW_MAX_SHEETS,
  HTML_PREVIEW_SHEET_MAX_BYTES,
  LIVE_PAGE_RESTART_MS,
  SYNC_POLL_MS,
} from "../../core/config";
import { isDownloadError } from "../../core/cloud";
import { canStepZoom, stepZoom, zoomLabel } from "../../core/doc-layout";
import type { DocZoom } from "../../core/doc-layout";
import { viewFor } from "../../core/file-pane";
import { htmlPreviewDoc, localStylesheets } from "../../core/html-preview";
import { livePageDoc, parseSurfaceColor, shortenAddress } from "../../core/live-page";
import type { SurfaceColor } from "../../core/live-page";
import { bytesToBase64 } from "../../core/images";
import { MEMORY_FILE_PATH } from "../../core/memory";
import { isLinkedToolPath } from "../../core/links";
import { baseName, parentOf } from "../../core/paths";
import { linkRead, linkReadBytes, linkSize } from "../../ipc/links";
import {
  libraryRead,
  libraryReadBytes,
  librarySize,
  libraryWrite,
  memoryRead,
  memoryWrite,
} from "../../ipc/library";
import type { SyncWriteResult } from "../../ipc/library";
import { fileExport, fileReveal, openLink } from "../../ipc/export";
import {
  livePageBounds,
  livePageShow,
  livePageStart,
  livePageStop,
  livePageSurface,
} from "../../ipc/live-page";
import { pollChanges } from "../files/sync-api";
import {
  CloudWait,
  beginCloudBusy,
  cloudStateFor,
  linkCloudStateFor,
} from "../files/cloud";
import ImageViewer from "../ImageViewer";
import { bumpMemory } from "../memory-live";
import Markdown from "../Markdown";
import MenuSurface from "../primitives/Menu";
import type { MenuItem } from "../primitives/Menu";
import OverflowText from "../primitives/OverflowText";
import { useWorkspace } from "./workspace-context";
import { registerRestartSave } from "./restart-save";
import { runPageKey } from "../app-keys";
import { useAnyOverlayOpen } from "../overlays";
import { createFrameQueue } from "../raf-queue";

const CodeEditor = lazy(() => import("./CodeEditor"));
const PdfView = lazy(() => import("./PdfView"));
const DocxView = lazy(() => import("./DocxView"));

let currentLiveOwner: object | null = null;

const markdownModes = new Map<string, "read" | "edit">();
const docZooms = new Map<string, DocZoom>();
const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

function imageMime(name: string): string {
  const dot = name.lastIndexOf(".");
  const ext = dot === -1 ? "" : name.slice(dot + 1).toLowerCase();
  return IMAGE_MIME[ext] ?? "application/octet-stream";
}

function detectEol(text: string): string {
  if (text.includes("\r\n")) return "\r\n";
  if (text.includes("\r")) return "\r";
  return "\n";
}

function normalizeEol(text: string): string {
  return text.replace(/\r\n|\r/g, "\n");
}

function isAbout(path: string): boolean {
  return path === "about.md" || path.endsWith("/about.md");
}

function paneSurfaceFor(element: HTMLElement | null): SurfaceColor | null {
  const pane =
    element?.closest<HTMLElement>(".rd-right") ??
    document.querySelector<HTMLElement>(".rd-right");
  if (!pane) return null;
  return parseSurfaceColor(window.getComputedStyle(pane).backgroundColor);
}

function surfaceKey(color: SurfaceColor | null): string {
  return color === null ? "null" : `${color.r},${color.g},${color.b}`;
}

function folderLabel(path: string): string {
  if (isLinkedToolPath(path)) {
    const slash = path.lastIndexOf("/");
    return slash === -1 ? "@" : `${path.slice(0, slash + 1)}`;
  }
  const dir = parentOf(path);
  return dir.length > 0 ? `~/${dir}/` : "~/";
}

interface FilePaneProps {
  path: string;
  active: boolean;
  onClose: () => void;
  sliding?: boolean;
}

type LoadStatus = "loading" | "downloading" | "ready" | "too-large" | "unsupported" | "missing";
type TextViewKind = "markdown" | "editor" | "html";
type LoadedView = TextViewKind | "pdf" | "docx" | "image";

/** The right pane's fourth tab: read and edit one file, with autosave and conflict checks. */
export default function FilePane(props: FilePaneProps) {
  const workspace = useWorkspace();
  const { path } = props;
  const sliding = props.sliding === true;
  const overlayOpen = useAnyOverlayOpen();
  const isMemory = path === MEMORY_FILE_PATH;
  const isLinked = isLinkedToolPath(path);
  const projectRoot = workspace.projectDir ?? (workspace.dir ?? "").split("/")[0] ?? "";
  const canExport = !isLinked && !path.split("/").includes(".grapple");
  const name = baseName(path);
  const [status, setStatus] = useState<LoadStatus>("loading");
  const [downloadPhase, setDownloadPhase] = useState<"waiting" | "slow" | "failed">("waiting");
  const [loadToken, setLoadToken] = useState(0);
  const [viewKind, setViewKind] = useState<LoadedView>("editor");
  const [mode, setMode] = useState<"read" | "edit">(() => markdownModes.get(path) ?? "read");
  const [htmlMode, setHtmlMode] = useState<"page" | "source">("page");
  const [exportOpen, setExportOpen] = useState(false);
  const [draft, setDraftState] = useState("");
  const [htmlSheets, setHtmlSheets] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<"saved" | "dirty" | "error">("saved");
  const [notice, setNotice] = useState<{ copyName: string; display: string } | null>(null);
  const noticeRef = useRef<{ copyName: string; display: string } | null>(null);
  const restartFlushRef = useRef<() => Promise<boolean>>(async () => true);
  const [docBytes, setDocBytes] = useState<ArrayBuffer | null>(null);
  const [image, setImage] = useState<{ mediaType: string; base64: string } | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [docZoom, setDocZoomState] = useState<DocZoom>(() => docZooms.get(path) ?? "fit");
  const [fitPercent, setFitPercent] = useState(100);
  const [liveView, setLiveViewState] = useState<"idle" | "starting" | "live" | "fallback" | "stopped">("idle");
  const [liveMissing, setLiveMissing] = useState<string[]>([]);
  const [missingDismissed, setMissingDismissed] = useState(false);
  const [linkRequest, setLinkRequest] = useState<string | null>(null);
  const [stuckNote, setStuckNote] = useState(false);
  const [liveStartToken, setLiveStartToken] = useState(0);
  const [docVisible, setDocVisible] = useState(true);

  const rootRef = useRef<HTMLDivElement>(null);
  const exportRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const statusRef = useRef<LoadStatus>("loading");
  const draftRef = useRef("");
  const loadedRef = useRef<string | null>(null);
  const eolRef = useRef("\n");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<boolean>>(Promise.resolve(true));
  const wasActive = useRef(props.active);
  const firstRev = useRef(workspace.libraryRev);
  const sheetRead = useRef(0);
  const livePageRef = useRef<HTMLDivElement>(null);
  const liveOwner = useRef<object>({});
  const liveRun = useRef(0);
  const liveViewRef = useRef<"idle" | "starting" | "live" | "fallback" | "stopped">("idle");
  const liveDraftRef = useRef<string | null>(null);
  const lastLiveStart = useRef(0);
  const liveSurfaceRef = useRef("");
  const restartTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingStart = useRef<{ run: number; owner: object; text: string } | null>(null);
  const mountedLive = useRef(true);

  function setLiveView(next: "idle" | "starting" | "live" | "fallback" | "stopped"): void {
    liveViewRef.current = next;
    if (mountedLive.current) setLiveViewState(next);
  }

  const htmlLinks =
    status === "ready" && viewKind === "html"
      ? localStylesheets(draft, path).slice(0, HTML_PREVIEW_MAX_SHEETS)
      : [];
  const htmlLinksKey = htmlLinks.map((link) => `${link.href}\u0000${link.path}`).join("\u0001");

  function clearTimer(): void {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }

  function setDraft(next: string): void {
    draftRef.current = next;
    if (mounted.current) setDraftState(next);
  }

  async function readDisk(): Promise<string> {
    if (isMemory) return memoryRead();
    if (isLinked) return linkRead(projectRoot, path);
    return libraryRead(path);
  }

  async function writeDisk(text: string): Promise<SyncWriteResult | void> {
    if (isLinked) throw new Error("This linked folder is read only.");
    if (isMemory) return memoryWrite(text);
    return libraryWrite(path, text);
  }

  function applyLoaded(raw: string, kind: TextViewKind): void {
    eolRef.current = detectEol(raw);
    const text = normalizeEol(raw);
    loadedRef.current = text;
    draftRef.current = text;
    clearTimer();
    if (!mounted.current) return;
    setDraftState(text);
    setViewKind(kind);
    setMode(
      isLinked
        ? "read"
        : kind === "markdown"
          ? (markdownModes.get(path) ?? "read")
          : "edit",
    );
    if (kind === "html") setHtmlMode("page");
    setPhase("saved");
    setStatus("ready");
    statusRef.current = "ready";
  }

  function applyDocument(bytes: ArrayBuffer, kind: "pdf" | "docx"): void {
    clearTimer();
    if (!mounted.current) return;
    setDocBytes(bytes);
    setViewKind(kind);
    setPhase("saved");
    setStatus("ready");
    statusRef.current = "ready";
  }

  function applyImage(bytes: ArrayBuffer): void {
    clearTimer();
    if (!mounted.current) return;
    setImage({ mediaType: imageMime(name), base64: bytesToBase64(new Uint8Array(bytes)) });
    setViewKind("image");
    setPhase("saved");
    setStatus("ready");
    statusRef.current = "ready";
  }

  function reloadText(raw: string): void {
    eolRef.current = detectEol(raw);
    const text = normalizeEol(raw);
    loadedRef.current = text;
    draftRef.current = text;
    clearTimer();
    if (!mounted.current) return;
    setDraftState(text);
    setPhase("saved");
  }

  function scheduleSave(): void {
    clearTimer();
    timer.current = setTimeout(() => {
      timer.current = null;
      void saveNow(false);
    }, FILE_SAVE_DEBOUNCE_MS);
  }

  async function runSave(force: boolean): Promise<boolean> {
    clearTimer();
    if (isLinked) return true;
    if (statusRef.current !== "ready") return true;
    const loaded = loadedRef.current;
    if (loaded === null) return true;
    const currentDraft = draftRef.current;
    const dirty = currentDraft !== loaded;
    if (!dirty && !force) return true;

    const toSave = draftRef.current;
    try {
      const result = await writeDisk(toSave.replace(/\n/g, eolRef.current));
      if (result?.conflict !== undefined) {
        const copyName = result.conflict;
        let originalRaw = "";
        try {
          originalRaw = await readDisk();
        } catch {
          originalRaw = "";
        }
        if (!mounted.current) return false;
        if (originalRaw.length > 0) reloadText(originalRaw);
        noticeRef.current = { copyName, display: copyName };
        setNotice({ copyName, display: copyName });
        workspace.ops.bumpLibrary();
        return false;
      }
    } catch {
      if (mounted.current) setPhase("error");
      return false;
    }
    loadedRef.current = toSave;
    if (mounted.current) {
      if (draftRef.current === toSave) setPhase("saved");
      else {
        setPhase("dirty");
        scheduleSave();
      }
    }
    if (isMemory) bumpMemory();
    else workspace.ops.bumpLibrary();
    return true;
  }

  function saveNow(force: boolean): Promise<boolean> {
    const next = queue.current.then(
      () => runSave(force),
      () => runSave(force),
    );
    queue.current = next.catch(() => false);
    return next.catch(() => false);
  }

  restartFlushRef.current = async () => {
    if (noticeRef.current !== null) return false;
    const saved = await saveNow(false);
    return saved && noticeRef.current === null;
  };

  useEffect(() => registerRestartSave(() => restartFlushRef.current()), []);

  async function checkExternal(): Promise<void> {
    if (statusRef.current !== "ready") return;
    const loaded = loadedRef.current;
    if (loaded === null) return;
    let onDiskRaw: string;
    try {
      onDiskRaw = await readDisk();
    } catch {
      return;
    }
    if (!mounted.current || normalizeEol(onDiskRaw) === loaded) return;
    if (draftRef.current !== loaded) return;
    reloadText(onDiskRaw);
  }

  const isHtmlPage = status === "ready" && viewKind === "html" && htmlMode === "page";

  function stopMine(): void {
    liveRun.current += 1;
    pendingStart.current = null;
    if (restartTimer.current !== null) {
      clearTimeout(restartTimer.current);
      restartTimer.current = null;
    }
    if (currentLiveOwner === liveOwner.current) {
      currentLiveOwner = null;
      void livePageStop();
    }
  }

  function startLive(): void {
    if (restartTimer.current !== null) {
      clearTimeout(restartTimer.current);
      restartTimer.current = null;
    }
    const owner = liveOwner.current;
    const run = ++liveRun.current;
    const doc = livePageDoc(draftRef.current);
    liveDraftRef.current = draftRef.current;
    pendingStart.current = { run, owner, text: doc.text };
    currentLiveOwner = owner;
    lastLiveStart.current = Date.now();
    if (mountedLive.current) {
      setLiveMissing(doc.missing);
      setMissingDismissed(false);
      setStuckNote(false);
      setLinkRequest(null);
      setLiveView("starting");
      setLiveStartToken((value) => value + 1);
    }
  }

  function requestLiveRestart(): void {
    const elapsed = Date.now() - lastLiveStart.current;
    const wait = Math.max(0, LIVE_PAGE_RESTART_MS - elapsed);
    if (restartTimer.current !== null) clearTimeout(restartTimer.current);
    if (wait === 0) {
      restartTimer.current = null;
      startLive();
      return;
    }
    restartTimer.current = setTimeout(() => {
      restartTimer.current = null;
      startLive();
    }, wait);
  }

  function stopPage(): void {
    stopMine();
    setStuckNote(false);
    setLinkRequest(null);
    setLiveView("stopped");
  }

  useEffect(() => {
    mountedLive.current = true;
    return () => {
      mountedLive.current = false;
      stopMine();
    };
  }, []);

  useEffect(() => {
    if (!isHtmlPage) {
      stopMine();
      setStuckNote(false);
      setLinkRequest(null);
      if (liveViewRef.current !== "idle") {
        setLiveView("idle");
      }
      return;
    }
    if (!props.active) {
      if (currentLiveOwner === liveOwner.current) void livePageShow(false);
      return;
    }
    const view = liveViewRef.current;
    if (view === "stopped") return;
    if (view === "live" || view === "starting") {
      if (currentLiveOwner === liveOwner.current) {
        if (view === "live") void livePageShow(true);
        return;
      }
    }
    startLive();
    // The live page starts on its own when the pane becomes active or leaves Source.
  }, [isHtmlPage, props.active, path, htmlMode]);

  useEffect(() => {
    if (liveView !== "starting") return;
    const pending = pendingStart.current;
    if (!pending || pending.run !== liveRun.current) return;
    const element = livePageRef.current;
    if (!element) return;
    pendingStart.current = null;
    const rect = element.getBoundingClientRect();
    const bounds = {
      x: rect.left,
      y: rect.top,
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
    };
    const surface = paneSurfaceFor(element);
    liveSurfaceRef.current = surfaceKey(surface);
    const run = pending.run;
    const owner = pending.owner;
    void livePageStart(
      { path, text: pending.text, bounds, project: projectRoot, surface },
      (event) => {
        if (run !== liveRun.current) return;
        if (event.type === "link") setLinkRequest(event.url);
        else if (event.type === "key") runPageKey(event.key);
        else if (event.type === "stuck") setStuckNote(true);
        else if (event.type === "alive") setStuckNote(false);
      },
    ).then((ok) => {
      if (run !== liveRun.current) return;
      if (ok) {
        currentLiveOwner = owner;
        setLiveView("live");
      } else {
        if (currentLiveOwner === owner) currentLiveOwner = null;
        setLiveView("fallback");
      }
    });
  }, [liveView, liveStartToken, path, projectRoot]);

  useEffect(() => {
    const onVisibility = (): void => {
      setDocVisible(document.visibilityState !== "hidden");
    };
    onVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (liveView !== "live") return;
    const show =
      props.active &&
      !overlayOpen &&
      !sliding &&
      docVisible &&
      isHtmlPage;
    void livePageShow(show);
  }, [liveView, props.active, overlayOpen, sliding, docVisible, isHtmlPage]);

  useEffect(() => {
    if (liveView !== "live" || !isHtmlPage) return;
    const send = (): void => {
      const next = paneSurfaceFor(livePageRef.current);
      const key = surfaceKey(next);
      if (key === liveSurfaceRef.current) return;
      liveSurfaceRef.current = key;
      void livePageSurface(next);
    };
    const observer =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(send);
    observer?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "data-theme", "data-accent", "data-palette", "class"],
    });
    const media =
      typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    media?.addEventListener?.("change", send);
    send();
    return () => {
      observer?.disconnect();
      media?.removeEventListener?.("change", send);
    };
  }, [liveView, isHtmlPage, path]);

  useEffect(() => {
    if (liveView !== "live" || !isHtmlPage) return;
    const element = livePageRef.current;
    if (!element) return;
    let last = "";
    const send = (): void => {
      const rect = element.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const bounds = {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
      };
      const key = `${bounds.x},${bounds.y},${bounds.width},${bounds.height}`;
      if (key === last) return;
      last = key;
      void livePageBounds(bounds);
    };
    const queue = createFrameQueue(send);
    const onResize = (): void => queue.schedule();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(onResize);
    observer?.observe(element);
    const work = element.closest(".rd-work");
    if (work && observer) {
      observer.observe(work);
      for (const selector of [".rd-left", ".rd-center", ".rd-right"]) {
        const node = work.querySelector(`:scope > ${selector}`);
        if (node) observer.observe(node);
      }
    }
    window.addEventListener("resize", onResize);
    queue.schedule();
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", onResize);
      queue.cancel();
    };
  }, [liveView, isHtmlPage, path]);

  useEffect(() => {
    if (!isHtmlPage || !props.active) return;
    const view = liveViewRef.current;
    if (view !== "live" && view !== "starting") return;
    if (liveDraftRef.current === draft) return;
    requestLiveRestart();
  }, [draft, isHtmlPage, props.active]);

  useEffect(() => {
    if (isMemory || isLinked) return;
    let cancelled = false;
    let running = false;
    const poll = async (): Promise<void> => {
      if (cancelled || running || statusRef.current !== "ready") return;
      running = true;
      try {
        const results = await pollChanges([path]);
        if (cancelled) return;
        const hit = results.find((item) => item.path === path && item.changed && !item.missing);
        if (!hit) return;
        const loaded = loadedRef.current;
        if (loaded === null || draftRef.current !== loaded) return;
        let onDiskRaw: string;
        try {
          onDiskRaw = await readDisk();
        } catch {
          return;
        }
        if (!cancelled && mounted.current && draftRef.current === loaded) reloadText(onDiskRaw);
      } finally {
        running = false;
      }
    };
    const timer = window.setInterval(() => void poll(), SYNC_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [path, isMemory, isLinked]);

  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    let slowTimer: ReturnType<typeof setTimeout> | null = null;
    let failTimer: ReturnType<typeof setTimeout> | null = null;
    let releaseBusy: (() => void) | null = null;
    let wasCloud = false;

    function clearDownloadTimers(): void {
      if (slowTimer !== null) {
        clearTimeout(slowTimer);
        slowTimer = null;
      }
      if (failTimer !== null) {
        clearTimeout(failTimer);
        failTimer = null;
      }
    }

    function stopBusy(): void {
      releaseBusy?.();
      releaseBusy = null;
    }

    function startDownload(): void {
      wasCloud = true;
      statusRef.current = "downloading";
      if (mounted.current) {
        setStatus("downloading");
        setDownloadPhase("waiting");
      }
      releaseBusy = beginCloudBusy(path);
      slowTimer = setTimeout(() => {
        if (!cancelled && mounted.current) {
          setDownloadPhase((current) => (current === "failed" ? current : "slow"));
        }
      }, CLOUD_SLOW_MS);
      failTimer = setTimeout(() => {
        if (!cancelled && mounted.current) setDownloadPhase("failed");
      }, CLOUD_FAIL_MS);
    }

    function finishDownload(): void {
      clearDownloadTimers();
      stopBusy();
      if (wasCloud) workspace.ops.bumpLibrary();
    }

    function failDownload(): void {
      clearDownloadTimers();
      stopBusy();
      if (!cancelled && mounted.current) {
        statusRef.current = "downloading";
        setStatus("downloading");
        setDownloadPhase("failed");
      }
    }

    void (async () => {
      if (isMemory) {
        if (await cloudStateFor(path)) {
          if (cancelled) return;
          startDownload();
        }
        if (cancelled) return;
        try {
          const text = await memoryRead();
          finishDownload();
          if (cancelled) return;
          const size = new TextEncoder().encode(text).length;
          const view = viewFor(name, size);
          if (view === "too-large" || view === "unsupported") {
            setStatus(view);
            statusRef.current = view;
            return;
          }
          if (view === "markdown" || view === "editor") applyLoaded(text, view);
          else {
            setStatus("unsupported");
            statusRef.current = "unsupported";
          }
        } catch (error: unknown) {
          if (isDownloadError(error)) {
            failDownload();
            return;
          }
          finishDownload();
          if (!cancelled) {
            setStatus("unsupported");
            statusRef.current = "unsupported";
          }
        }
        return;
      }
      let size: number;
      try {
        size = isLinked
          ? await linkSize(projectRoot, path)
          : await librarySize(path);
      } catch {
        if (!cancelled) {
          setStatus("missing");
          statusRef.current = "missing";
        }
        return;
      }
      if (cancelled) return;
      const view = viewFor(name, size);
      if (view === "too-large" || view === "unsupported") {
        setStatus(view);
        statusRef.current = view;
        return;
      }
      const cloud = isLinked
        ? await linkCloudStateFor(projectRoot, path)
        : await cloudStateFor(path);
      if (cancelled) return;
      if (cloud) startDownload();
      if (view === "pdf" || view === "docx" || view === "image") {
        const max = view === "image" ? FILE_IMAGE_MAX_BYTES : FILE_DOC_MAX_BYTES;
        try {
          const bytes = isLinked
            ? await linkReadBytes(projectRoot, path, max)
            : await libraryReadBytes(path, max);
          finishDownload();
          if (cancelled) return;
          if (view === "image") applyImage(bytes);
          else applyDocument(bytes, view);
        } catch (error: unknown) {
          if (isDownloadError(error)) {
            failDownload();
            return;
          }
          finishDownload();
          if (cancelled) return;
          const kind =
            typeof error === "object" && error !== null && "kind" in error
              ? (error as { kind?: unknown }).kind
              : null;
          const next: LoadStatus = kind === "too_large" ? "too-large" : "unsupported";
          setStatus(next);
          statusRef.current = next;
        }
        return;
      }
      try {
        const text = isLinked
          ? await linkRead(projectRoot, path)
          : await libraryRead(path);
        finishDownload();
        if (cancelled) return;
        applyLoaded(text, view as TextViewKind);
      } catch (error: unknown) {
        if (isDownloadError(error)) {
          failDownload();
          return;
        }
        finishDownload();
        if (!cancelled) {
          setStatus("unsupported");
          statusRef.current = "unsupported";
        }
      }
    })();
    return () => {
      cancelled = true;
      mounted.current = false;
      clearDownloadTimers();
      clearTimer();
      void saveNow(false);
    };
    // The component is keyed by path; loadToken retries a failed download.
  }, [path, loadToken]);

  useEffect(() => {
    if (status !== "ready" || viewKind !== "html") return;
    const generation = ++sheetRead.current;
    let cancelled = false;
    if (htmlLinks.length === 0) {
      setHtmlSheets({});
      return;
    }
    void (async () => {
      const entries = await Promise.all(
        htmlLinks.map(async (sheet) => {
          try {
            const text = isLinkedToolPath(sheet.path)
              ? await linkRead(projectRoot, sheet.path)
              : await libraryRead(sheet.path);
            if (new TextEncoder().encode(text).length > HTML_PREVIEW_SHEET_MAX_BYTES) return null;
            return [sheet.href, text] as const;
          } catch {
            return null;
          }
        }),
      );
      if (cancelled || !mounted.current || generation !== sheetRead.current) return;
      const next: Record<string, string> = {};
      for (const entry of entries) if (entry !== null) next[entry[0]] = entry[1];
      setHtmlSheets(next);
    })();
    return () => {
      cancelled = true;
    };
    // htmlLinksKey tracks the page's links; libraryRev catches edits to its CSS files.
  }, [htmlLinksKey, workspace.libraryRev, projectRoot]);

  useEffect(() => {
    function onBlur(): void {
      void saveNow(false);
    }
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, []);

  useEffect(() => {
    if (wasActive.current && !props.active) void saveNow(false);
    wasActive.current = props.active;
  }, [props.active]);

  useEffect(() => {
    if (workspace.libraryRev === firstRev.current) return;
    firstRev.current = workspace.libraryRev;
    void checkExternal();
  }, [workspace.libraryRev]);

  function changeText(next: string): void {
    setDraft(next);
    if (statusRef.current !== "ready") return;
    if (mounted.current) setPhase("dirty");
    scheduleSave();
  }

  function chooseMode(next: "read" | "edit"): void {
    markdownModes.set(path, next);
    setMode(next);
  }

  function chooseHtmlMode(next: "page" | "source"): void {
    if (next === "page") void saveNow(false);
    setHtmlMode(next);
  }

  useEffect(() => {
    if (!props.active || status !== "ready") return;
    function onKeyDown(event: KeyboardEvent): void {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== "e") return;
      const root = rootRef.current;
      if (!root) return;
      const target = event.target instanceof Node ? event.target : null;
      const focus = document.activeElement;
      if (
        !(target !== null && root.contains(target)) &&
        !(focus instanceof Node && root.contains(focus))
      ) {
        return;
      }
      if (!canExport) return;
      event.preventDefault();
      void fileExport(path);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.active, status, path, canExport]);

  function chooseZoom(next: DocZoom): void {
    docZooms.set(path, next);
    setDocZoomState(next);
  }

  function zoomStep(direction: 1 | -1): void {
    chooseZoom(stepZoom(docZoom, fitPercent, direction));
  }

  const isText = viewKind === "markdown" || viewKind === "editor";
  const exportItems: MenuItem[] = [
    { label: "Export…", shortcut: "⇧⌘E", onSelect: () => void fileExport(path) },
    { label: "Show in Finder", onSelect: () => void fileReveal(path) },
  ];

  const savedState = phase === "error" ? "error" : phase === "dirty" ? "dirty" : "saved";

  return (
    <div className="rd-pane-body rd-doc" ref={rootRef}>
      <div className="rd-doc-bar">
        <OverflowText
          className="rd-doc-path"
          text={isAbout(path) ? "Sent to every chat in this folder" : folderLabel(path)}
        />
        {status === "ready" && viewKind === "markdown" && !isLinked ? (
          <div className="rd-seg" role="group" aria-label="View">
            <button
              type="button"
              aria-pressed={mode === "read"}
              onClick={() => chooseMode("read")}
            >
              Read
            </button>
            <button
              type="button"
              aria-pressed={mode === "edit"}
              onClick={() => chooseMode("edit")}
            >
              Edit
            </button>
          </div>
        ) : null}
        {status === "ready" && viewKind === "html" ? (
          <div className="rd-seg" role="group" aria-label="View">
            <button
              type="button"
              aria-pressed={htmlMode === "page"}
              onClick={() => chooseHtmlMode("page")}
            >
              Page
            </button>
            <button
              type="button"
              aria-pressed={htmlMode === "source"}
              onClick={() => chooseHtmlMode("source")}
            >
              Source
            </button>
          </div>
        ) : null}
        {status === "ready" && (viewKind === "pdf" || viewKind === "docx") ? (
          <div className="rd-doc-zoom" role="group" aria-label="Zoom">
            <button
              type="button"
              aria-label="Zoom out"
              disabled={!canStepZoom(docZoom, fitPercent, -1)}
              onClick={() => zoomStep(-1)}
            >
              −
            </button>
            <span className="rd-doc-zoom-val">{zoomLabel(docZoom)}</span>
            <button
              type="button"
              aria-label="Zoom in"
              disabled={!canStepZoom(docZoom, fitPercent, 1)}
              onClick={() => zoomStep(1)}
            >
              +
            </button>
          </div>
        ) : null}
        {isHtmlPage ? (
          <button type="button" className="rd-live-btn" onClick={() => startLive()}>
            Restart
          </button>
        ) : null}
        {status === "ready" && canExport ? (
          isHtmlPage ? (
            <button
              type="button"
              className="rd-export-btn"
              onClick={() => void fileExport(path)}
            >
              Export
            </button>
          ) : (
            <>
              <button
                ref={exportRef}
                type="button"
                className="rd-export-btn"
                aria-haspopup="menu"
                aria-expanded={exportOpen}
                onClick={() => setExportOpen((open) => !open)}
              >
                Export
              </button>
              <MenuSurface
                items={exportItems}
                label="Export"
                open={exportOpen}
                onOpenChange={setExportOpen}
                anchor={exportRef.current}
                returnFocusTo={exportRef.current}
              />
            </>
          )
        ) : null}
        {!isHtmlPage || phase === "error" ? (
          <span className="rd-doc-state" data-state={phase === "error" ? "error" : undefined}>
            {savedState === "error" ? (
              <>
                Couldn't save.{" "}
                <button
                  type="button"
                  className="t-btn t-btn--quiet"
                  onClick={() => void saveNow(false)}
                >
                  Retry
                </button>
              </>
            ) : savedState === "dirty" ? (
              "Edited, saving…"
            ) : (
              "Saved"
            )}
          </span>
        ) : null}
      </div>
      {notice !== null ? (
        <div className="rd-notice" role="status">
          <span>
            {`This file changed on another device. Your version is saved as “${notice.display}”.`}
          </span>
          {!isMemory ? (
            <button
              type="button"
              className="rd-notice-btn"
              onClick={() => {
                const dir = parentOf(path);
                const copyPath = dir.length === 0 ? notice.copyName : `${dir}/${notice.copyName}`;
                workspace.onOpenPath(copyPath, false);
              }}
            >
              Open copy
            </button>
          ) : null}
          <button
            type="button"
            className="rd-notice-close"
            aria-label="Dismiss"
            onClick={() => {
              noticeRef.current = null;
              setNotice(null);
            }}
          >
            ×
          </button>
        </div>
      ) : null}
      {status === "ready" ? (
        viewKind === "pdf" && docBytes !== null ? (
          <Suspense fallback={null}>
            <PdfView
              bytes={docBytes}
              zoom={docZoom}
              onFitPercent={setFitPercent}
            />
          </Suspense>
        ) : viewKind === "docx" && docBytes !== null ? (
          <Suspense fallback={null}>
            <DocxView
              bytes={docBytes}
              zoom={docZoom}
              onFitPercent={setFitPercent}
            />
          </Suspense>
        ) : viewKind === "image" && image !== null ? (
          <div className="rd-doc-scroll">
            <div className="rd-doc-img">
              <img
                src={`data:${image.mediaType};base64,${image.base64}`}
                alt={name}
                onClick={() => setViewerOpen(true)}
              />
            </div>
            {viewerOpen ? (
              <ImageViewer
                name={name}
                mediaType={image.mediaType}
                base64={image.base64}
                onClose={() => setViewerOpen(false)}
              />
            ) : null}
          </div>
        ) : viewKind === "html" && htmlMode === "page" && liveView === "fallback" ? (
          <div className="rd-doc-html">
            <iframe
              className="rd-doc-html-frame"
              sandbox="allow-popups"
              title={`Page preview of ${name}`}
              srcDoc={htmlPreviewDoc(draft, htmlSheets)}
            />
          </div>
        ) : viewKind === "html" && htmlMode === "page" ? (
          <div className="rd-live">
            {liveView === "live" && stuckNote ? (
              <div className="rd-live-note" role="status">
                <p>This page isn't responding. The rest of Grapple still works.</p>
                <button type="button" className="rd-live-btn" onClick={stopPage}>
                  Stop page
                </button>
              </div>
            ) : liveView === "live" && linkRequest !== null ? (
              <div className="rd-live-note" role="status">
                <p>{`Open ${shortenAddress(linkRequest)} in your browser?`}</p>
                <button
                  type="button"
                  className="rd-live-btn"
                  onClick={() => {
                    const url = linkRequest;
                    setLinkRequest(null);
                    void openLink(url);
                  }}
                >
                  Open
                </button>
                <button
                  type="button"
                  className="rd-live-btn"
                  onClick={() => setLinkRequest(null)}
                >
                  Cancel
                </button>
              </div>
            ) : liveView === "live" && liveMissing.length > 0 && !missingDismissed ? (
              <div className="rd-live-note" role="status">
                <p>{`Parts of this page come from the internet, so they're missing: ${liveMissing.join(", ")}. Pages in Grapple can't go online.`}</p>
                <button
                  type="button"
                  className="rd-live-btn"
                  onClick={() => setMissingDismissed(true)}
                >
                  Dismiss
                </button>
              </div>
            ) : null}
            {liveView === "stopped" ? (
              <div className="rd-live-off">
                <p>This page stopped.</p>
                <button type="button" className="rd-live-btn" onClick={() => startLive()}>
                  Restart
                </button>
              </div>
            ) : (
              <div className="rd-live-page" ref={livePageRef} />
            )}
          </div>
        ) : viewKind === "html" ? (
          <Suspense fallback={null}>
            <CodeEditor
              path={path}
              text={draft}
              label={name}
              active={props.active}
              readOnly={isLinked}
              onChange={isLinked ? () => {} : changeText}
              onSaveNow={() => void saveNow(false)}
            />
          </Suspense>
        ) : viewKind === "markdown" && mode === "read" ? (
          <div className="rd-doc-scroll">
            <article className="rd-doc-read">
              <Markdown text={draft} />
            </article>
          </div>
        ) : isText ? (
          <Suspense fallback={null}>
            <CodeEditor
              path={path}
              text={draft}
              label={name}
              active={props.active}
              readOnly={isLinked}
              onChange={isLinked ? () => {} : changeText}
              onSaveNow={() => void saveNow(false)}
            />
          </Suspense>
        ) : null
      ) : status === "downloading" ? (
        <CloudWait
          kind="file"
          phase={downloadPhase}
          onRetry={() => {
            setDownloadPhase("waiting");
            setStatus("downloading");
            setLoadToken((value) => value + 1);
          }}
        />
      ) : status === "loading" ? null : (
        <div className="rd-doc-empty">
          <p>
            {status === "too-large"
              ? "This file is too large to show here."
              : status === "missing"
                ? "This file was moved or deleted."
                : "Grapple can't show this kind of file yet."}
          </p>
          {status === "missing" ? (
            <button type="button" className="t-btn" onClick={props.onClose}>
              Close
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
