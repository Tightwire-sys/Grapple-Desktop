import { useEffect, useRef, useSyncExternalStore } from "react";
import { importTarget } from "../../core/import";
import { onNativeDragDrop } from "../../ipc/drag-drop";
import type { NativeDragDropEvent } from "../../ipc/drag-drop";

export type NativeDropPane = "desktop" | "files" | "sidebar" | "prompt";

export interface NativeDropTarget {
  kind: "prompt" | "library";
  pane: NativeDropPane;
  dest: string;
  element: Element;
}

interface NativeDragState {
  active: boolean;
  paths: readonly string[];
  target: NativeDropTarget | null;
}

interface NativeDropDetail {
  paths: string[];
  target: NativeDropTarget | null;
}

const idleState: NativeDragState = { active: false, paths: [], target: null };
let state: NativeDragState = idleState;
const stateListeners = new Set<() => void>();
const dropListeners = new Set<(drop: NativeDropDetail) => void>();
let started = false;

function sameTarget(left: NativeDropTarget | null, right: NativeDropTarget | null): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.kind === right.kind &&
    left.pane === right.pane &&
    left.dest === right.dest &&
    left.element === right.element
  );
}

function sameState(left: NativeDragState, right: NativeDragState): boolean {
  if (left.active !== right.active || !sameTarget(left.target, right.target)) return false;
  if (left.paths.length !== right.paths.length) return false;
  return left.paths.every((path, index) => path === right.paths[index]);
}

function setState(next: NativeDragState): void {
  if (sameState(state, next)) return;
  state = next;
  for (const listener of [...stateListeners]) listener();
}

function resolveTarget(element: Element | null): NativeDropTarget | null {
  if (!element) return null;
  const composer = element.closest(".t-composer");
  if (composer) {
    return { kind: "prompt", pane: "prompt", dest: "", element: composer };
  }
  const files = element.closest<HTMLElement>(".rd-files");
  if (files) {
    if (files.classList.contains("rd-files--trash")) return null;
    const dir = files.dataset.dropDir ?? "";
    const folderEl = element.closest<HTMLElement>("[data-drop-folder]");
    if (folderEl && files.contains(folderEl)) {
      const folder = folderEl.dataset.dropFolder ?? dir;
      return {
        kind: "library",
        pane: "files",
        dest: importTarget("folder", folder, dir),
        element: files,
      };
    }
    const rowEl = element.closest<HTMLElement>(".rd-frow[data-path], .rd-gitem[data-path]");
    if (rowEl && files.contains(rowEl)) {
      const path = rowEl.dataset.path ?? "";
      if (path.length > 0) {
        return {
          kind: "library",
          pane: "files",
          dest: importTarget("file", path, dir),
          element: files,
        };
      }
    }
    return { kind: "library", pane: "files", dest: importTarget("empty", "", dir), element: files };
  }
  const desk = element.closest(".rd-desk, [data-testid='files-home']");
  if (desk) {
    const folderEl = element.closest<HTMLElement>("[data-drop-folder]");
    if (folderEl && desk.contains(folderEl)) {
      const folder = folderEl.dataset.dropFolder ?? "";
      return {
        kind: "library",
        pane: "desktop",
        dest: importTarget("folder", folder, ""),
        element: desk,
      };
    }
    const tile = element.closest<HTMLElement>(".t-icon[data-path]");
    if (tile && desk.contains(tile)) {
      const path = tile.dataset.path ?? "";
      if (tile.dataset.kind === "folder") {
        return {
          kind: "library",
          pane: "desktop",
          dest: importTarget("folder", path, ""),
          element: desk,
        };
      }
      return {
        kind: "library",
        pane: "desktop",
        dest: importTarget("file", path, ""),
        element: desk,
      };
    }
    return { kind: "library", pane: "desktop", dest: importTarget("empty", "", ""), element: desk };
  }
  const section = element.closest<HTMLElement>(
    "section[data-drop-dir], section[aria-label='Project directory']",
  );
  if (section) {
    const dir = section.dataset.dropDir ?? "";
    const folderEl = element.closest<HTMLElement>("[data-drop-folder]");
    if (folderEl && section.contains(folderEl)) {
      const folder = folderEl.dataset.dropFolder ?? dir;
      return {
        kind: "library",
        pane: "sidebar",
        dest: importTarget("folder", folder, dir),
        element: section,
      };
    }
    const rowEl = element.closest<HTMLElement>(
      ".rd-row[data-tree-path], .rd-row[data-made-path]",
    );
    if (rowEl && section.contains(rowEl)) {
      const path = rowEl.dataset.treePath ?? rowEl.dataset.madePath ?? "";
      if (path.length > 0) {
        return {
          kind: "library",
          pane: "sidebar",
          dest: importTarget("file", path, dir),
          element: section,
        };
      }
    }
    return {
      kind: "library",
      pane: "sidebar",
      dest: importTarget("empty", "", dir),
      element: section,
    };
  }
  return null;
}

function targetAt(position: { x: number; y: number }): NativeDropTarget | null {
  const scale =
    typeof window !== "undefined" && window.devicePixelRatio > 0 ? window.devicePixelRatio : 1;
  try {
    return resolveTarget(document.elementFromPoint(position.x / scale, position.y / scale));
  } catch {
    return null;
  }
}

function handleEvent(event: NativeDragDropEvent): void {
  if (event.type === "enter") {
    setState({ active: true, paths: [...event.paths], target: targetAt(event.position) });
    return;
  }
  if (event.type === "over") {
    setState({ active: true, paths: state.paths, target: targetAt(event.position) });
    return;
  }
  if (event.type === "drop") {
    const target = targetAt(event.position);
    const paths = [...event.paths];
    setState(idleState);
    for (const listener of [...dropListeners]) listener({ paths, target });
    return;
  }
  setState(idleState);
}

function ensureListener(): void {
  if (started) return;
  started = true;
  void onNativeDragDrop(handleEvent).catch(() => {});
}

function subscribeState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => {
    stateListeners.delete(listener);
    if (stateListeners.size === 0 && dropListeners.size === 0) state = idleState;
  };
}

function getSnapshot(): NativeDragState {
  return state;
}

export function useNativeDragState(): NativeDragState {
  ensureListener();
  return useSyncExternalStore(subscribeState, getSnapshot, getSnapshot);
}

export function useNativeDragDrop(handler: (drop: NativeDropDetail) => void): void {
  ensureListener();
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const listener = (drop: NativeDropDetail): void => ref.current(drop);
    dropListeners.add(listener);
    return () => {
      dropListeners.delete(listener);
      if (stateListeners.size === 0 && dropListeners.size === 0) state = idleState;
    };
  }, []);
}
