import { useEffect, useRef, useState } from "react";
import type {
  CSSProperties,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import { flushSync } from "react-dom";
import {
  CANVAS_BOUNDS,
  gridStyle,
  layerTransform,
  panBy,
  screenLength,
  toCanvas,
  wheelView,
} from "../../core/canvas";
import type { Point, View } from "../../core/canvas";
import { TRASH_DROP } from "../../core/trash";
import { DESKTOP_SPRITE_SCALE, ZOOM_LABELS_MIN } from "../../core/config";
import {
  BOX_MIN_H,
  BOX_MIN_W,
  DEFAULT_BOX_COLOR,
  TILE_H,
  TILE_W,
  dropPositions,
  resizeBox,
} from "../../core/layout";
import type { Box, BoxColor, BoxHandle } from "../../core/layout";
import type { EntryKind } from "../../ipc/library";
import type { FileKind } from "../../core/file-kind";
import type { SpriteId } from "../../core/pixels/sprites";
import { DeskFileKindIcon } from "../pixels/FileKindIcon";
import PixelArt from "../pixels/PixelArt";
import WallpaperLayer from "../pixels/Wallpaper";
import { isMenuKey, isTextInput } from "../menu/ContextMenu";
import OverflowText from "../primitives/OverflowText";
import type { WallpaperName } from "../prefs";

export interface DesktopItem {
  path: string;
  name: string;
  kind: EntryKind;
  missing: boolean;
  sub: string;
  sprite?: SpriteId;
  fileKind?: FileKind;
  folderColor?: BoxColor;
  title?: string;
  open?: boolean;
}

interface DesktopCanvasProps {
  items: DesktopItem[];
  positions: Record<string, [number, number]>;
  view: View;
  boxes: Box[];
  wallpaper: WallpaperName;
  selected: string[];
  dropTarget: string | null;
  importDropFolder?: string | null;
  selectedBox: string | null;
  namingBox: string | null;
  boxName: string;
  renaming: string | null;
  renameDraft: string;
  empty: boolean;
  onView: (view: View) => void;
  onSelect: (path: string, additive: boolean) => void;
  onClearSelection: () => void;
  onOpen: (path: string, kind: EntryKind) => void;
  onRenameDraft: (text: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onEntryMenu: (path: string, kind: EntryKind, x: number, y: number) => void;
  onEmptyMenu: (point: Point, x: number, y: number) => void;
  onDropTarget: (path: string | null) => void;
  onDragging: (paths: string[]) => void;
  onDropInto: (source: string, folder: string) => void;
  trashDockAt: (clientX: number, clientY: number) => boolean;
  onTiles: (positions: Record<string, [number, number]>) => void;
  onBoxes: (boxes: Box[]) => void;
  onSelectBox: (id: string | null) => void;
  onNamingBox: (id: string | null) => void;
  onBoxNameDraft: (text: string) => void;
  onCommitBoxName: () => void;
  onBoxMenu: (id: string, x: number, y: number, point: Point) => void;
  onNewBox: (x: number, y: number, w: number, h: number) => void;
}

const BOX_EDGES = ["n", "e", "s", "w"] as const;
const BOX_HANDLES: BoxHandle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
/** A pointer may wander this far before a click on a box becomes a selection drag. */
const CLICK_SLOP = 4;

function intersects(
  rect: { x: number; y: number; x2: number; y2: number },
  position: [number, number],
): boolean {
  const left = Math.min(rect.x, rect.x2);
  const right = Math.max(rect.x, rect.x2);
  const top = Math.min(rect.y, rect.y2);
  const bottom = Math.max(rect.y, rect.y2);
  return (
    left < position[0] + TILE_W &&
    right > position[0] &&
    top < position[1] + TILE_H &&
    bottom > position[1]
  );
}

/**
 * The Home desktop: the transformed canvas layer with pins and boxes, and the
 * pointer and wheel gestures on it. Home owns the library and desktop.json.
 */
export default function DesktopCanvas(props: DesktopCanvasProps) {
  const [rect, setRect] = useState<{ x: number; y: number; x2: number; y2: number } | null>(null);
  const [drawRect, setDrawRect] = useState<{ x: number; y: number; x2: number; y2: number } | null>(
    null,
  );
  const [boxDraft, setBoxDraft] = useState<Box | null>(null);
  const [dragging, setDragging] = useState<string[]>([]);
  const rootRef = useRef<HTMLDivElement>(null);
  const tileRefs = useRef(new Map<string, HTMLDivElement>());
  const dragFrame = useRef<number | null>(null);
  const dragPoint = useRef<{ dx: number; dy: number } | null>(null);
  const pointer = useRef<{
    path: string;
    sources: string[];
    start: Point;
    started: boolean;
  } | null>(null);
  const rectStart = useRef<Point | null>(null);
  const panPointer = useRef<{ start: Point; view: View; started: boolean } | null>(null);
  const spaceDown = useRef(false);
  const boxPointer = useRef<{
    mode: "move" | "resize";
    handle?: BoxHandle;
    box: Box;
    start: Point;
  } | null>(null);
  const boxDraftRef = useRef<Box | null>(null);
  const boxClick = useRef<{ id: string; start: Point } | null>(null);
  const marquee = useRef<{
    surface: Element;
    selected: string[];
    selectedBox: string | null;
    capture: Element;
    pointerId: number;
  } | null>(null);
  const drawStart = useRef<Point | null>(null);
  const suppressClick = useRef(false);
  const viewRef = useRef(props.view);
  const onViewRef = useRef(props.onView);

  useEffect(() => {
    viewRef.current = props.view;
  }, [props.view]);

  useEffect(() => {
    onViewRef.current = props.onView;
  }, [props.onView]);

  useEffect(
    () => () => {
      if (dragFrame.current !== null) cancelAnimationFrame(dragFrame.current);
    },
    [],
  );

  function localPoint(event: { clientX: number; clientY: number }): Point {
    const bounds = rootRef.current?.getBoundingClientRect();
    return { x: event.clientX - (bounds?.left ?? 0), y: event.clientY - (bounds?.top ?? 0) };
  }

  function canvasPoint(event: { clientX: number; clientY: number }): Point {
    return toCanvas(localPoint(event), viewRef.current);
  }

  /** A press that may start a drag: keeps the webview from making a text selection. */
  function beginPress(event: ReactPointerEvent): boolean {
    if (event.button !== 0 || isTextInput(event.target)) return false;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    return true;
  }

  function capturePointer(element: Element, pointerId: number): void {
    const target = element as Element & { setPointerCapture?: (id: number) => void };
    if (typeof target.setPointerCapture !== "function") return;
    try {
      target.setPointerCapture(pointerId);
    } catch {
      // A pointer that already ended cannot be captured.
    }
  }

  function releaseMarqueePointer(
    held: { capture: Element; pointerId: number } | null,
  ): void {
    if (!held) return;
    const target = held.capture as Element & { releasePointerCapture?: (id: number) => void };
    if (typeof target.releasePointerCapture !== "function") return;
    try {
      target.releasePointerCapture(held.pointerId);
    } catch {
      // The pointer may already be released.
    }
  }

  function marqueeTargetAllowed(event: {
    clientX: number;
    clientY: number;
    target?: EventTarget | null;
  }): boolean {
    const root = rootRef.current;
    if (!root) return true;
    let under: Element | null = null;
    const doc = document as Document & {
      elementFromPoint?: (x: number, y: number) => Element | null;
    };
    if (typeof doc.elementFromPoint === "function") {
      const found = doc.elementFromPoint(event.clientX, event.clientY);
      if (found) under = found;
    }
    if (under === null && event.target instanceof Element) under = event.target;
    if (under === null) return true;
    return root.contains(under);
  }

  function restoreMarqueeSelection(snapshot: {
    selected: string[];
    selectedBox: string | null;
  }): void {
    props.onClearSelection();
    if (snapshot.selected.length > 0) {
      for (const path of snapshot.selected) props.onSelect(path, true);
    } else if (snapshot.selectedBox !== null) {
      props.onSelectBox(snapshot.selectedBox);
    }
  }

  function cancelMarquee(restore: boolean): void {
    const held = marquee.current;
    marquee.current = null;
    releaseMarqueePointer(held);
    rectStart.current = null;
    boxClick.current = null;
    setRect(null);
    if (held && restore) restoreMarqueeSelection(held);
  }

  /** Space+drag or middle-drag pans; it never draws a selection. */
  function beginPan(event: ReactPointerEvent): boolean {
    const pans = event.button === 1 || (event.button === 0 && spaceDown.current);
    if (!pans || isTextInput(event.target)) return false;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    const element = event.currentTarget;
    if (element instanceof HTMLElement && typeof element.setPointerCapture === "function") {
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // A pointer that already ended cannot be captured.
      }
    }
    panPointer.current = { start: localPoint(event), view: viewRef.current, started: false };
    return true;
  }

  // Wheel arrives as a native listener so the webview's own zoom can be cancelled.
  useEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    function onWheel(event: WheelEvent): void {
      event.preventDefault();
      const desktop = rootRef.current;
      if (!desktop) return;
      const bounds = desktop.getBoundingClientRect();
      const point = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      const parent = desktop.parentElement;
      onViewRef.current(
        wheelView(viewRef.current, event, point, {
          width: desktop.clientWidth || parent?.clientWidth || window.innerWidth,
          height: desktop.clientHeight || parent?.clientHeight || window.innerHeight,
        }),
      );
    }
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      if (!pointer.current && !rectStart.current && !drawStart.current && !boxPointer.current) {
        return;
      }
      cancelDrag();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
    // cancelDrag only sets state and clears refs.
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.code === "Space" && !isTextInput(event.target)) spaceDown.current = true;
    }
    function onKeyUp(event: KeyboardEvent): void {
      if (event.code === "Space") spaceDown.current = false;
    }
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, []);

  function folderAt(clientX: number, clientY: number): string | null {
    const point = toCanvas(localPoint({ clientX, clientY }), viewRef.current);
    for (const item of props.items) {
      if (item.kind !== "folder" || item.missing) continue;
      const position = props.positions[item.path];
      if (!position) continue;
      if (
        point.x >= position[0] &&
        point.x <= position[0] + TILE_W &&
        point.y >= position[1] &&
        point.y <= position[1] + TILE_H
      ) {
        return item.path;
      }
    }
    return null;
  }

  function dropAt(clientX: number, clientY: number): string | null {
    return props.trashDockAt(clientX, clientY) ? TRASH_DROP : folderAt(clientX, clientY);
  }

  function paintDrag(dx: number, dy: number): void {
    dragPoint.current = { dx, dy };
    if (dragFrame.current !== null) return;
    // At most one style write per animation frame; pointer moves never render.
    dragFrame.current = requestAnimationFrame(() => {
      dragFrame.current = null;
      const point = dragPoint.current;
      const drag = pointer.current;
      if (!point || !drag) return;
      for (const source of drag.sources) {
        const element = tileRefs.current.get(source);
        if (element) {
          element.style.transform = `translate(${point.dx}px, ${point.dy}px)`;
        }
      }
    });
  }

  function clearDragStyles(): void {
    if (dragFrame.current !== null) {
      cancelAnimationFrame(dragFrame.current);
      dragFrame.current = null;
    }
    dragPoint.current = null;
    for (const element of tileRefs.current.values()) {
      element.style.transform = "";
    }
  }

  function beginDrag(path: string, event: ReactPointerEvent): void {
    if (beginPan(event)) return;
    if (!beginPress(event)) return;
    const element = event.currentTarget;
    if (element instanceof HTMLElement && typeof element.setPointerCapture === "function") {
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // A pointer that already ended cannot be captured.
      }
    }
    suppressClick.current = false;
    props.onSelectBox(null);
    pointer.current = {
      path,
      sources: props.selected.includes(path) ? props.selected : [path],
      start: canvasPoint(event),
      started: false,
    };
  }

  function beginBoxDrag(box: Box, event: ReactPointerEvent, handle?: BoxHandle): void {
    if (beginPan(event)) return;
    if (event.button !== 0 || isTextInput(event.target)) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();
    event.stopPropagation();
    const element = event.currentTarget;
    if (element instanceof HTMLElement && typeof element.setPointerCapture === "function") {
      try {
        element.setPointerCapture(event.pointerId);
      } catch {
        // A pointer that already ended cannot be captured.
      }
    }
    props.onSelectBox(box.id);
    props.onClearSelection();
    boxPointer.current = {
      mode: handle ? "resize" : "move",
      ...(handle ? { handle } : {}),
      box,
      start: canvasPoint(event),
    };
  }

  /** A press on a box's inside: a click selects it, a drag draws the selection rectangle. */
  function beginBoxPress(box: Box, event: ReactPointerEvent): void {
    if (beginPan(event)) return;
    if (!beginPress(event)) return;
    const element = event.currentTarget;
    capturePointer(element, event.pointerId);
    const snapshot = {
      selected: [...props.selected],
      selectedBox: props.selectedBox,
    };
    const point = canvasPoint(event);
    marquee.current = {
      surface: element,
      ...snapshot,
      capture: element,
      pointerId: event.pointerId,
    };
    boxClick.current = { id: box.id, start: point };
    rectStart.current = point;
    setRect({ x: point.x, y: point.y, x2: point.x, y2: point.y });
    props.onSelectBox(null);
    props.onClearSelection();
  }

  function endBoxDrag(): Box | null {
    boxPointer.current = null;
    const next = boxDraftRef.current;
    boxDraftRef.current = null;
    setBoxDraft(null);
    return next;
  }

  function finishRect(start: Point, end: Point): void {
    const box = { x: start.x, y: start.y, x2: end.x, y2: end.y };
    const chosen = props.items
      .filter((item) => !item.missing)
      .map((item) => item.path)
      .filter((path) => {
        const position = props.positions[path];
        return position ? intersects(box, position) : false;
      });
    props.onClearSelection();
    chosen.forEach((path) => props.onSelect(path, true));
    setRect(null);
  }

  function handlePointerMove(event: ReactPointerEvent): void {
    const pan = panPointer.current;
    if (pan) {
      const point = localPoint(event);
      const dx = point.x - pan.start.x;
      const dy = point.y - pan.start.y;
      if (!pan.started && Math.hypot(dx, dy) <= CLICK_SLOP) return;
      pan.started = true;
      const element = rootRef.current;
      const viewport = {
        width: element?.clientWidth || window.innerWidth,
        height: element?.clientHeight || window.innerHeight,
      };
      props.onView(panBy(pan.view, { x: dx, y: dy }, viewport));
      return;
    }
    if (drawStart.current) {
      const point = canvasPoint(event);
      setDrawRect({
        x: drawStart.current.x,
        y: drawStart.current.y,
        x2: point.x,
        y2: point.y,
      });
      return;
    }
    const boxDrag = boxPointer.current;
    if (boxDrag) {
      const point = canvasPoint(event);
      const dx = point.x - boxDrag.start.x;
      const dy = point.y - boxDrag.start.y;
      const next =
        boxDrag.mode === "resize" && boxDrag.handle
          ? resizeBox(boxDrag.box, boxDrag.handle, dx, dy)
          : { ...boxDrag.box, x: boxDrag.box.x + dx, y: boxDrag.box.y + dy };
      boxDraftRef.current = next;
      setBoxDraft(next);
      return;
    }
    if (rectStart.current) {
      if (marquee.current && !marqueeTargetAllowed(event)) {
        cancelMarquee(true);
        return;
      }
      const point = canvasPoint(event);
      const click = boxClick.current;
      if (click) {
        if (Math.hypot(point.x - click.start.x, point.y - click.start.y) > CLICK_SLOP) {
          boxClick.current = null;
        }
      }
      setRect({ x: rectStart.current.x, y: rectStart.current.y, x2: point.x, y2: point.y });
      return;
    }
    const drag = pointer.current;
    if (!drag) return;
    const point = canvasPoint(event);
    const dx = point.x - drag.start.x;
    const dy = point.y - drag.start.y;
    if (!drag.started) {
      if (Math.hypot(dx, dy) <= CLICK_SLOP) return;
      drag.started = true;
      setDragging(drag.sources);
      props.onDragging(drag.sources);
    }
    paintDrag(dx, dy);
    const target = dropAt(event.clientX, event.clientY);
    props.onDropTarget(target && target !== drag.path ? target : null);
  }

  function handlePointerUp(event: ReactPointerEvent): void {
    if (panPointer.current) {
      panPointer.current = null;
      return;
    }
    if (drawStart.current) {
      const start = drawStart.current;
      drawStart.current = null;
      setDrawRect(null);
      const end = canvasPoint(event);
      props.onNewBox(
        Math.min(start.x, end.x),
        Math.min(start.y, end.y),
        Math.max(BOX_MIN_W, Math.abs(end.x - start.x)),
        Math.max(BOX_MIN_H, Math.abs(end.y - start.y)),
      );
      return;
    }
    if (boxPointer.current) {
      const next = endBoxDrag();
      if (next) props.onBoxes(props.boxes.map((box) => (box.id === next.id ? next : box)));
      return;
    }
    if (boxClick.current) {
      const click = boxClick.current;
      boxClick.current = null;
      rectStart.current = null;
      const held = marquee.current;
      marquee.current = null;
      releaseMarqueePointer(held);
      setRect(null);
      props.onSelectBox(click.id);
      return;
    }
    if (rectStart.current) {
      const start = rectStart.current;
      rectStart.current = null;
      const held = marquee.current;
      marquee.current = null;
      releaseMarqueePointer(held);
      finishRect(start, canvasPoint(event));
      return;
    }
    const drag = pointer.current;
    pointer.current = null;
    if (!drag?.started) {
      clearDragStyles();
      return;
    }
    suppressClick.current = true;
    setDragging([]);
    props.onDragging([]);
    props.onDropTarget(null);
    const target = dropAt(event.clientX, event.clientY);
    clearDragStyles();
    if (target && target !== drag.path) {
      for (const source of drag.sources) props.onDropInto(source, target);
      return;
    }
    const end = canvasPoint(event);
    const delta = { dx: end.x - drag.start.x, dy: end.y - drag.start.y };
    const origins = drag.sources.map(
      (source): [number, number] => props.positions[source] ?? [0, 0],
    );
    const placed = dropPositions(origins, delta, CANVAS_BOUNDS);
    const next = { ...props.positions };
    drag.sources.forEach((source, index) => {
      next[source] = placed[index] ?? [0, 0];
    });
    // New left/top and the cleared transform land in the same paint: no flash back.
    flushSync(() => props.onTiles(next));
  }

  function cancelDrag(): void {
    const pan = panPointer.current;
    panPointer.current = null;
    if (pan?.started) props.onView(pan.view);
    const held = marquee.current;
    marquee.current = null;
    releaseMarqueePointer(held);
    pointer.current = null;
    rectStart.current = null;
    drawStart.current = null;
    boxPointer.current = null;
    boxClick.current = null;
    boxDraftRef.current = null;
    clearDragStyles();
    setDragging([]);
    props.onDragging([]);
    setDrawRect(null);
    setBoxDraft(null);
    props.onDropTarget(null);
    setRect(null);
    if (held) restoreMarqueeSelection(held);
  }

  function itemMenu(path: string, kind: EntryKind, event: ReactMouseEvent): void {
    if (!props.selected.includes(path)) props.onSelect(path, false);
    props.onEntryMenu(path, kind, event.clientX, event.clientY);
  }

  const band = screenLength(8, props.view);
  const labels = props.view.zoom >= ZOOM_LABELS_MIN;
  const grid: CSSProperties =
    props.wallpaper === "dot"
      ? gridStyle(props.view, window.devicePixelRatio || 1)
      : { backgroundImage: "none" };

  return (
    <div
      ref={rootRef}
      className="t-desktop"
      data-testid="files-home"
      style={grid}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={cancelDrag}
      onPointerDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (beginPan(event)) return;
        if (!beginPress(event)) return;
        const element = event.currentTarget;
        const snapshot = {
          selected: [...props.selected],
          selectedBox: props.selectedBox,
        };
        if (props.namingBox) props.onCommitBoxName();
        if (props.renaming) props.onCommitRename();
        props.onClearSelection();
        props.onSelectBox(null);
        const point = canvasPoint(event);
        if (event.altKey) {
          drawStart.current = point;
          setDrawRect({ x: point.x, y: point.y, x2: point.x, y2: point.y });
          return;
        }
        capturePointer(element, event.pointerId);
        marquee.current = {
          surface: element,
          ...snapshot,
          capture: element,
          pointerId: event.pointerId,
        };
        rectStart.current = point;
        setRect({ x: point.x, y: point.y, x2: point.x, y2: point.y });
      }}
      onContextMenu={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        props.onEmptyMenu(canvasPoint(event), event.clientX, event.clientY);
      }}
    >
      <WallpaperLayer wallpaper={props.wallpaper} view={props.view} />

      {props.empty ? (
        <div className="files-empty">
          <p>Pin a folder or chat to the desktop.</p>
          <p>Right-click one in the library, then choose Pin to desktop.</p>
        </div>
      ) : null}

      <div className="t-canvas" style={{ transform: layerTransform(props.view) }}>
        {props.boxes.map((stored) => {
          const item = boxDraft && boxDraft.id === stored.id ? boxDraft : stored;
          const isSelected = props.selectedBox === stored.id;
          const classes = [
            "t-box",
            `box--${item.color ?? DEFAULT_BOX_COLOR}`,
            isSelected ? "is-sel" : "",
          ]
            .filter((name) => name.length > 0)
            .join(" ");
          return (
            <div
              key={item.id}
              className={classes}
              data-box={item.id}
              data-color={item.color ?? DEFAULT_BOX_COLOR}
              style={{
                left: `${item.x}px`,
                top: `${item.y}px`,
                width: `${item.w}px`,
                height: `${item.h}px`,
              }}
              onPointerDown={(event) => beginBoxPress(item, event)}
              onContextMenu={(event) => {
                event.preventDefault();
                event.stopPropagation();
                props.onSelectBox(item.id);
                props.onBoxMenu(item.id, event.clientX, event.clientY, canvasPoint(event));
              }}
            >
              {props.namingBox === item.id ? (
                <input
                  className="t-box-tab is-input"
                  aria-label="Box name"
                  placeholder="Name"
                  autoFocus
                  value={props.boxName}
                  onChange={(event) => props.onBoxNameDraft(event.target.value)}
                  onPointerDown={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      props.onCommitBoxName();
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      props.onNamingBox(null);
                    }
                  }}
                />
              ) : !labels ? null : isSelected ? (
                <span
                  className="t-box-tab"
                  role="button"
                  aria-label={`Move ${item.name}`}
                  onPointerDown={(event) => beginBoxDrag(item, event)}
                  onDoubleClick={() => {
                    props.onNamingBox(item.id);
                    props.onBoxNameDraft(item.name);
                  }}
                >
                  {item.name}
                </span>
              ) : (
                <span className="t-box-name">{item.name}</span>
              )}
              {BOX_EDGES.map((edge) => (
                <div
                  key={edge}
                  className={`t-box-edge is-${edge}`}
                  style={{
                    width: edge === "e" || edge === "w" ? `${band}px` : undefined,
                    height: edge === "n" || edge === "s" ? `${band}px` : undefined,
                  }}
                  onPointerDown={(event) => beginBoxDrag(item, event)}
                />
              ))}
              {isSelected
                ? BOX_HANDLES.map((handle) => (
                    <div
                      key={handle}
                      className={`t-box-handle is-${handle}`}
                      data-handle={handle}
                      onPointerDown={(event) => beginBoxDrag(item, event, handle)}
                    />
                  ))
                : null}
            </div>
          );
        })}

        {props.items.map((item) => {
          const path = item.path;
          const position = props.positions[path] ?? [0, 0];
          const selectedNow = props.selected.includes(path);
          const isFolder = item.kind === "folder";
          const classes = [
            "t-icon",
            selectedNow ? "is-sel" : "",
            item.missing ? "is-missing" : "",
            dragging.includes(path) ? "tile-dragging" : "",
            props.dropTarget === path || (isFolder && props.importDropFolder === path)
              ? "tile-drop"
              : "",
          ]
            .filter((name) => name.length > 0)
            .join(" ");
          const tileStyle = {
            left: `${position[0]}px`,
            top: `${position[1]}px`,
            ...(isFolder && item.folderColor ? { "--px-accent": `var(--px-folder-${item.folderColor})` } : {}),
          } as CSSProperties;
          return (
            <div
              key={path}
              ref={(node) => {
                if (node) tileRefs.current.set(path, node);
                else tileRefs.current.delete(path);
              }}
              role="button"
              tabIndex={0}
              aria-label={item.name}
              data-folder-color={isFolder ? item.folderColor : undefined}
              title={labels ? item.title : item.name}
              className={classes}
              data-path={path}
              data-kind={item.kind}
              data-drop-folder={isFolder && !item.missing ? path : undefined}
              data-drop-label={isFolder && !item.missing ? item.name : undefined}
              style={tileStyle}
              onPointerDown={(event) => beginDrag(path, event)}
              onClick={(event) => {
                if (suppressClick.current) {
                  suppressClick.current = false;
                  return;
                }
                props.onSelect(path, event.shiftKey || event.metaKey || event.ctrlKey);
              }}
              onDoubleClick={() => {
                if (!item.missing) props.onOpen(path, item.kind);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                itemMenu(path, item.kind, event);
              }}
              onKeyDown={(event) => {
                if (isMenuKey(event)) {
                  event.preventDefault();
                  event.stopPropagation();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  props.onEntryMenu(path, item.kind, bounds.left, bounds.bottom);
                }
              }}
            >
              <span className="art">
                {item.fileKind !== undefined ? (
                  <DeskFileKindIcon kind={item.fileKind} scale={DESKTOP_SPRITE_SCALE} />
                ) : item.sprite !== undefined ? (
                  <PixelArt sprite={item.sprite} scale={DESKTOP_SPRITE_SCALE} />
                ) : null}
              </span>
              {props.renaming === path ? (
                <input
                  className="t-field"
                  aria-label="Name"
                  autoFocus
                  value={props.renameDraft}
                  onClick={(event) => event.stopPropagation()}
                  onFocus={(event) => event.currentTarget.select()}
                  onChange={(event) => props.onRenameDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      props.onCommitRename();
                    }
                    if (event.key === "Escape") {
                      event.preventDefault();
                      props.onCancelRename();
                    }
                  }}
                />
              ) : labels ? (
                <OverflowText className="name" text={item.name} />
              ) : null}
              {labels ? <span className="sub t-fig">{item.sub}</span> : null}
            </div>
          );
        })}

        {drawRect ? (
          <div
            className="t-box is-drawing"
            style={{
              left: `${Math.min(drawRect.x, drawRect.x2)}px`,
              top: `${Math.min(drawRect.y, drawRect.y2)}px`,
              width: `${Math.abs(drawRect.x2 - drawRect.x)}px`,
              height: `${Math.abs(drawRect.y2 - drawRect.y)}px`,
            }}
          />
        ) : null}

        {rect ? (
          <div
            className="selection-rect"
            style={{
              left: `${Math.min(rect.x, rect.x2)}px`,
              top: `${Math.min(rect.y, rect.y2)}px`,
              width: `${Math.abs(rect.x2 - rect.x)}px`,
              height: `${Math.abs(rect.y2 - rect.y)}px`,
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

/** The menu's 12px swatch for a colour; the value itself lives in tokens.css. */
export function boxColorSwatch(color: BoxColor): string {
  return `var(--box-${color}-line)`;
}
