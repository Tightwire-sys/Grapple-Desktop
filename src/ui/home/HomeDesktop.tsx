import type { ReactNode, RefObject } from "react";
import { zoomFloor, zoomPercent } from "../../core/canvas";
import type { Point, View } from "../../core/canvas";
import type { Box, BoxColor } from "../../core/layout";
import DesktopCanvas from "../files/DesktopCanvas";
import type { DesktopItem } from "../files/DesktopCanvas";
import type { EntryKind } from "../../ipc/library";
import type { WallpaperName } from "../prefs";

interface HomeDesktopProps {
  surfaceRef: RefObject<HTMLDivElement | null>;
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
  onZoomOut: () => void;
  onZoomFit: () => void;
  onZoomIn: () => void;
  children?: ReactNode;
}

export default function HomeDesktop(props: HomeDesktopProps) {
  const width = props.surfaceRef.current?.clientWidth ?? 0;
  const height = props.surfaceRef.current?.clientHeight ?? 0;
  const floor = width > 0 && height > 0 ? zoomFloor({ width, height }) : 1;
  return (
    <div className="rd-desk" aria-label="Desktop" data-testid="files-surface" ref={props.surfaceRef}>
      <DesktopCanvas
        items={props.items}
        positions={props.positions}
        view={props.view}
        boxes={props.boxes}
        wallpaper={props.wallpaper}
        selected={props.selected}
        dropTarget={props.dropTarget}
        importDropFolder={props.importDropFolder ?? null}
        selectedBox={props.selectedBox}
        namingBox={props.namingBox}
        boxName={props.boxName}
        renaming={props.renaming}
        renameDraft={props.renameDraft}
        empty={props.empty}
        onView={props.onView}
        onSelect={props.onSelect}
        onClearSelection={props.onClearSelection}
        onOpen={props.onOpen}
        onRenameDraft={props.onRenameDraft}
        onCommitRename={props.onCommitRename}
        onCancelRename={props.onCancelRename}
        onEntryMenu={props.onEntryMenu}
        onEmptyMenu={props.onEmptyMenu}
        onDropTarget={props.onDropTarget}
        onDragging={props.onDragging}
        onDropInto={props.onDropInto}
        trashDockAt={props.trashDockAt}
        onTiles={props.onTiles}
        onBoxes={props.onBoxes}
        onSelectBox={props.onSelectBox}
        onNamingBox={props.onNamingBox}
        onBoxNameDraft={props.onBoxNameDraft}
        onCommitBoxName={props.onCommitBoxName}
        onBoxMenu={props.onBoxMenu}
        onNewBox={props.onNewBox}
      />
      {props.children}
      <div className="rd-zoom" role="group" aria-label="Zoom">
        <button
          type="button"
          className="rd-zoom-btn"
          aria-label="Zoom out"
          onClick={props.onZoomOut}
        >
          −
        </button>
        <button
          type="button"
          className="rd-zoom-level"
          aria-label="Zoom to fit"
          data-testid="zoom-readout"
          onClick={props.onZoomFit}
        >
          {zoomPercent(props.view, floor)}
        </button>
        <button
          type="button"
          className="rd-zoom-btn"
          aria-label="Zoom in"
          onClick={props.onZoomIn}
        >
          +
        </button>
      </div>
    </div>
  );
}

export type { BoxColor };
