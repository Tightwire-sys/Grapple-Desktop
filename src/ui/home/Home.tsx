import {
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  ABOUT_FILE,
  CHAT_FILE_SUFFIX,
  fileNameForTitle,
  titleFromFileName,
} from "../../core/chat-file";
import { fileKind } from "../../core/file-kind";
import type { FileKind } from "../../core/file-kind";
import {
  CHATS_FOLDER,
  HOME_SPLIT_DEFAULT,
  HOME_SPLIT_MIN_W,
  HOME_SPLIT_STEP,
  LAYOUT_SAVE_MS,
  TRASH_RETENTION_DAYS,
} from "../../core/config";
import {
  CANVAS_BOUNDS,
  DEFAULT_VIEW,
  clampView,
  fitView,
  stepZoom,
  toCanvas,
} from "../../core/canvas";
import type {
  Point,
  View,
} from "../../core/canvas";
import {
  addPin,
  emptyDesktop,
  parseDesktop,
  removePin,
  removePinsInside,
  serializeDesktop,
} from "../../core/desktop";
import type { DesktopFile } from "../../core/desktop";
import {
  BOX_COLORS,
  DEFAULT_BOX_COLOR,
  SLOT_W,
  TILE_H,
  TILE_W,
  folderLayout,
  nearestFreeSlot,
  parseLayout,
  pullInside,
  serializeLayout,
} from "../../core/layout";
import type {
  Box,
  BoxColor,
  FolderLayout,
  Layout,
} from "../../core/layout";
import { TRASH_DROP } from "../../core/trash";
import {
  trashDisplayName,
  trashFrom,
} from "../../core/trash";
import {
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryLayoutWrite,
  libraryList,
  libraryRead,
  libraryTrashDelete,
  libraryTrashEmpty,
  libraryTrashList,
  libraryTrashRestore,
  libraryUntrash,
} from "../../ipc/library";
import type {
  Entry,
  TrashItem,
} from "../../ipc/library";
import { useReplyDeps } from "../reply-deps";
import IconV2 from "../pixels/IconV2";
import { useContextMenu } from "../menu/ContextMenu";
import type { MenuItem } from "../menu/ContextMenu";
import { isTextInput } from "../menu/ContextMenu";
import ConfirmDialog from "../menu/ConfirmDialog";
import {
  newChatIn,
  openChatPath,
} from "../files/open-chat";
import type { TabOpener } from "../files/open-chat";
import { formatTokens } from "../../core/library-view";
import { getChatFacts } from "../files/chat-facts";
import {
  moveEntry,
  renameChatEntry,
  trashEntries,
} from "../files/library-ops";
import type { LibraryOpsContext } from "../files/library-ops";
import {
  ImportPill,
  useImportDrop,
} from "../files/useImportDrop";
import { useSelectionDismiss } from "../files/useSelectionDismiss";
import { boxColorSwatch } from "../files/DesktopCanvas";
import type { DesktopItem } from "../files/DesktopCanvas";
import {
  loadHomeSplit,
  saveHomeSplit,
} from "../prefs";
import type { WallpaperName } from "../prefs";
import HomeDesktop from "./HomeDesktop";
import {
  baseName,
  edgeName,
  parentOf,
} from "../../core/paths";
import FileViewer, { displayName, folderColorFor } from "./FileViewer";

const WALLPAPER_CHOICES: Array<{ value: WallpaperName; label: string }> = [
  { value: "dot", label: "Dot grid" },
  { value: "topo", label: "Topo" },
  { value: "crosshair", label: "Crosshair" },
  { value: "rope", label: "Rope weave" },
];

function aboutLine(line: string): string {
  return line
    .trim()
    .replace(/^#+\s*/, "")
    .trim()
    .slice(0, 80);
}

function subtitleFor(text: string, folder: string): string {
  const lines = text
    .split("\n")
    .map(aboutLine)
    .filter((line) => line.length > 0);
  const first = lines[0] ?? "";
  return first === folder ? (lines[1] ?? "") : first;
}

function boxColorLabel(color: (typeof BOX_COLORS)[number]): string {
  return color.charAt(0).toUpperCase() + color.slice(1);
}

interface HomeProps {
  active: boolean;
  opener: TabOpener;
  reveal: { dir: string; token: number } | null;
  showTrashToken: number;
  startNaming: number;
  trashPurgeFailed: boolean;
  wallpaper: WallpaperName;
  onWallpaperChange: (name: WallpaperName) => void;
  libraryRev: number;
  ops: LibraryOpsContext;
  migrationNotice: boolean;
  onDismissMigrationNotice: () => void;
  onExportChat?: (path: string) => void;
  exportDisabled?: (path: string) => boolean;
}

interface ResolvedPin {
  entry: Entry;
  missing: boolean;
  sub: string;
  sprite?: "deskFolderClosed" | "deskFolderOpen" | "deskFolderAbout" | "deskChatFile" | "deskAboutMd";
  fileKind?: FileKind;
  title?: string;
  count?: number;
}

interface Confirmation {
  kind: "delete" | "empty" | "pin";
  title: string;
  detail?: string;
  names?: string[];
  path?: string;
}

export default function Home(props: HomeProps) {
  const deps = useReplyDeps();
  const [layout, setLayout] = useState<Layout>(() => parseLayout(""));
  const [desktop, setDesktop] = useState<DesktopFile>(() => emptyDesktop());
  const [layoutLoaded, setLayoutLoaded] = useState(false);
  const [desktopLoaded, setDesktopLoaded] = useState(false);
  const [desktopReady, setDesktopReady] = useState(false);
  const [resolved, setResolved] = useState<Record<string, ResolvedPin>>({});

  const [dir, setDir] = useState("");
  const [inTrash, setInTrash] = useState(false);
  const [trashItems, setTrashItems] = useState<TrashItem[]>([]);
  const [trashNote, setTrashNote] = useState<string | null>(null);
  const [trashDropActive, setTrashDropActive] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [migrationDismissed, setMigrationDismissed] = useState(false);
  const [split, setSplit] = useState<number>(() => loadHomeSplit());
  const [resizing, setResizing] = useState(false);
  const [fileNaming, setFileNaming] = useState(0);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);

  const [desktopSelected, setDesktopSelected] = useState<string[]>([]);
  const [selectedBox, setSelectedBox] = useState<string | null>(null);
  const [namingBox, setNamingBox] = useState<string | null>(null);
  const [boxName, setBoxName] = useState("");
  const [pinRenaming, setPinRenaming] = useState<string | null>(null);
  const [pinRenameDraft, setPinRenameDraft] = useState("");
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [menuTarget, setMenuTarget] = useState<
    | { kind: "pin"; path: string }
    | { kind: "box"; id: string }
    | { kind: "empty" }
    | { kind: "trash" }
    | null
  >(null);
  const [menuPoint, setMenuPoint] = useState<Point>({ x: 0, y: 0 });
  const [boxUndo, setBoxUndo] = useState<{ box: Box } | null>(null);
  const [pinUndo, setPinUndo] = useState<Array<{ path: string; trashName: string }> | null>(null);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;
  const dropTargetRef = useRef<string | null>(null);
  const trashDropActiveRef = useRef(false);
  const desktopSelectedRef = useRef<string[]>([]);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const splitRef = useRef<HTMLDivElement | null>(null);
  const trashButtonRef = useRef<HTMLButtonElement | null>(null);
  const desktopViewTimer = useRef<number | null>(null);
  const pendingDesktopView = useRef<DesktopFile | null>(null);
  const layoutReadFailed = useRef(false);
  const desktopReadFailed = useRef(false);

  function clearDesktopViewTimer(): void {
    if (desktopViewTimer.current !== null) {
      clearTimeout(desktopViewTimer.current);
      desktopViewTimer.current = null;
    }
  }

  // Load layout.json and desktop.json on start and after every library revision.
  useEffect(() => {
    if (!props.active) return;
    let cancelled = false;
    void (async () => {
      async function safe<T>(
        read: () => Promise<T>,
        fallback: T,
      ): Promise<{ ok: boolean; value: T }> {
        try {
          const value = await read();
          return { ok: true, value: value ?? fallback };
        } catch {
          return { ok: false, value: fallback };
        }
      }
      const pendingView = pendingDesktopView.current?.viewport ?? null;
      clearDesktopViewTimer();
      pendingDesktopView.current = null;
      const [layoutResult, desktopResult] = await Promise.all([
        safe(() => libraryLayoutRead(), ""),
        safe(() => libraryDesktopRead(), ""),
      ]);
      if (cancelled) return;
      layoutReadFailed.current = !layoutResult.ok;
      desktopReadFailed.current = !desktopResult.ok;
      const parsedLayout = parseLayout(layoutResult.value);
      const nextLayout = pullInside(parsedLayout, CANVAS_BOUNDS);
      if (layoutResult.ok && nextLayout !== parsedLayout) {
        void libraryLayoutWrite(serializeLayout(nextLayout)).catch(() => {});
      }
      layoutRef.current = nextLayout;
      setLayout(nextLayout);
      setLayoutLoaded(true);
      const parsedDesktop = parseDesktop(desktopResult.value);
      const nextDesktop: DesktopFile = {
        ...parsedDesktop,
        pins: parsedDesktop.pins.map((pin) => ({
          ...pin,
          x: Math.min(Math.max(pin.x, CANVAS_BOUNDS.left), CANVAS_BOUNDS.right - TILE_W),
          y: Math.min(Math.max(pin.y, CANVAS_BOUNDS.top), CANVAS_BOUNDS.bottom - TILE_H),
        })),
      };
      if (pendingView) nextDesktop.viewport = pendingView;
      desktopRef.current = nextDesktop;
      setDesktop(nextDesktop);
      setDesktopLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [props.active, props.libraryRev]);

  useEffect(
    () => () => {
      clearDesktopViewTimer();
      const pending = pendingDesktopView.current;
      pendingDesktopView.current = null;
      if (pending) void libraryDesktopWrite(serializeDesktop(pending)).catch(() => {});
    },
    [],
  );

  // Re-list the Trash for the toolbar count.
  useEffect(() => {
    if (!props.active) return;
    let cancelled = false;
    void libraryTrashList().then(
      (items) => {
        if (!cancelled) setTrashItems(items);
      },
      () => {
        if (!cancelled) setTrashItems([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [props.active, props.libraryRev]);

  useEffect(() => {
    if (!props.reveal) return;
    setInTrash(false);
    setDir(props.reveal.dir);
    setNotice(null);
  }, [props.reveal?.token]);

  useEffect(() => {
    if (!props.showTrashToken) return;
    setInTrash(true);
    setNotice(null);
  }, [props.showTrashToken]);

  useEffect(() => {
    if (!props.startNaming) return;
    setInTrash(false);
    setDir("");
    setNotice(null);
    setFileNaming((value) => value + 1);
  }, [props.startNaming]);

  const pinPathsKey = desktop.pins.map((pin) => pin.path).join("\n");
  useEffect(() => {
    if (!props.active || !desktopLoaded) return;
    let cancelled = false;
    void (async () => {
      const next: Record<string, ResolvedPin> = {};
      for (const pin of desktopRef.current.pins) {
        const path = pin.path;
        const parent = parentOf(path);
        const name = baseName(path);
        let entry: Entry | undefined;
        try {
          const list = await libraryList(parent);
          entry = list.find((candidate) => candidate.name === name);
        } catch {
          entry = undefined;
        }
        if (!entry) {
          const chatLike = path.endsWith(CHAT_FILE_SUFFIX);
          next[path] = {
            entry: {
              name,
              kind: chatLike ? "chat" : "folder",
              modified: 0,
            },
            missing: true,
            sub: "missing",
            sprite: chatLike ? "deskChatFile" : "deskFolderClosed",
          };
          continue;
        }
        if (entry.kind === "folder") {
          let count = 0;
          let hasAbout = false;
          let title: string | undefined;
          try {
            const inside = await libraryList(path);
            count = inside.filter((item) => item.kind === "chat").length;
            hasAbout = inside.some((item) => item.kind === "about");
            if (hasAbout) {
              const text = await libraryRead(edgeName(path, ABOUT_FILE), {
                download: false,
              }).catch(() => "");
              const line = subtitleFor(text, entry.name);
              if (line.length > 0) title = line;
            }
          } catch {
            count = 0;
          }
          next[path] = {
            entry,
            missing: false,
            sub: `${count} ${count === 1 ? "chat" : "chats"}`,
            sprite: hasAbout ? "deskFolderAbout" : "deskFolderClosed",
            ...(title ? { title } : {}),
            count,
          };
        } else if (entry.kind === "chat") {
          const facts = await getChatFacts(path, entry.modified, entry.cloud === true);
          next[path] = {
            entry,
            missing: false,
            sub: `${facts.tokens === null ? "?" : formatTokens(facts.tokens)} tokens`,
            sprite: "deskChatFile",
          };
        } else if (entry.kind === "about") {
          next[path] = {
            entry,
            missing: false,
            sub: "Notes",
            sprite: "deskAboutMd",
          };
        } else {
          next[path] = {
            entry,
            missing: false,
            sub: "",
            fileKind: fileKind(entry.name),
          };
        }
      }
      if (!cancelled) {
        setResolved(next);
        setDesktopReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [props.active, props.libraryRev, desktopLoaded, pinPathsKey, dir, inTrash]);

  const view = desktopReady ? (desktop.viewport ?? DEFAULT_VIEW) : DEFAULT_VIEW;

  useEffect(() => {
    if (!props.active || !layoutLoaded || !desktopLoaded) return;
    if (desktopReadFailed.current) return;
    if (desktop.viewport) return;
    const size = viewportSize();
    if (size.width === 0) return;
    const rects = desktop.pins.map((pin) => ({
      x: pin.x,
      y: pin.y,
      w: TILE_W,
      h: TILE_H,
    }));
    if (desktop.pins.length === 0) {
      saveDesktop({ ...desktop, viewport: { x: -size.width / 2, y: -size.height / 2, zoom: 1 } });
      return;
    }
    const left = Math.min(...rects.map((r) => r.x));
    const top = Math.min(...rects.map((r) => r.y));
    const right = Math.max(...rects.map((r) => r.x + r.w));
    const bottom = Math.max(...rects.map((r) => r.y + r.h));
    const x = (left + right) / 2 - size.width / 2;
    const y = (top + bottom) / 2 - size.height / 2;
    saveDesktop({ ...desktop, viewport: { x, y, zoom: 1 } });
    // Only runs while the desktop has never had a viewport.
  }, [props.active, layoutLoaded, desktopLoaded, desktop.viewport, pinPathsKey]);

  useEffect(() => {
    if (!boxUndo) return;
    const timer = setTimeout(() => setBoxUndo(null), 8000);
    return () => clearTimeout(timer);
  }, [boxUndo]);

  useEffect(() => {
    if (!pinUndo) return;
    const timer = setTimeout(() => setPinUndo(null), 8000);
    return () => clearTimeout(timer);
  }, [pinUndo]);

  function viewportSize(): { width: number; height: number } {
    const element = surfaceRef.current;
    return { width: element?.clientWidth ?? 0, height: element?.clientHeight ?? 0 };
  }

  function saveDesktop(next: DesktopFile): void {
    clearDesktopViewTimer();
    pendingDesktopView.current = null;
    desktopRef.current = next;
    setDesktop(next);
    void libraryDesktopWrite(serializeDesktop(next)).catch(() => {});
  }

  function saveDesktopBoxes(boxes: Box[]): void {
    saveDesktop({ ...desktopRef.current, boxes });
  }

  function saveDesktopView(next: View): void {
    const clamped = clampView(next, viewportSize());
    const updated = { ...desktopRef.current, viewport: clamped };
    desktopRef.current = updated;
    setDesktop(updated);
    pendingDesktopView.current = updated;
    clearDesktopViewTimer();
    desktopViewTimer.current = window.setTimeout(() => {
      desktopViewTimer.current = null;
      const waiting = pendingDesktopView.current;
      pendingDesktopView.current = null;
      if (waiting) void libraryDesktopWrite(serializeDesktop(waiting)).catch(() => {});
    }, LAYOUT_SAVE_MS);
  }

  async function updateFolder(target: string, change: Partial<FolderLayout>): Promise<void> {
    let current = layoutRef.current;
    if (layoutReadFailed.current) {
      try {
        current = parseLayout(await libraryLayoutRead());
        layoutReadFailed.current = false;
      } catch {
        // Keep the defaults; the write still follows the stale/refused rules.
      }
    }
    const base = folderLayout(current, target);
    const next: Layout = {
      version: 1,
      folders: { ...current.folders, [target]: { ...base, ...change } },
    };
    layoutRef.current = next;
    setLayout(next);
    void libraryLayoutWrite(serializeLayout(next)).catch(() => {});
  }

  const items: DesktopItem[] = useMemo(() => {
    if (!desktopReady) return [];
    return desktop.pins.flatMap((pin) => {
      const info = resolved[pin.path];
      if (!info) return [];
      const folder = info.entry.kind === "folder";
      const color = folder ? folderColorFor(layout, pin.path, info.entry.name) : undefined;
      const open =
        folder &&
        ((!inTrash && (dir === pin.path || dir.startsWith(`${pin.path}/`))) ||
          dropTarget === pin.path);
      return [
        {
          path: pin.path,
          name:
            info.entry.kind === "chat"
              ? titleFromFileName(baseName(pin.path))
              : displayName(info.entry, pin.path),
          kind: info.entry.kind,
          missing: info.missing,
          sub: info.sub,
          ...(open ? { sprite: "deskFolderOpen" as const } : info.sprite ? { sprite: info.sprite } : {}),
          ...(info.fileKind ? { fileKind: info.fileKind } : {}),
          ...(color ? { folderColor: color } : {}),
          ...(info.title ? { title: info.title } : {}),
        } satisfies DesktopItem,
      ];
    });
  }, [desktop.pins, resolved, layout, dir, inTrash, dropTarget, desktopReady]);

  const positions = useMemo(
    () => Object.fromEntries(desktop.pins.map((pin) => [pin.path, [pin.x, pin.y] as [number, number]])),
    [desktop.pins],
  );

  function touch(): void {
    setNotice(null);
  }

  function navigate(next: string): void {
    touch();
    setInTrash(false);
    setDir(next);
  }

  function openPin(path: string, kind: Entry["kind"]): void {
    touch();
    if (kind === "folder") {
      navigate(path);
    } else if (kind === "chat") {
      openChatPath(props.opener, path, true);
    } else {
      props.opener.openFile(path, true);
    }
  }

  function openPinMenuItems(path: string): MenuItem[] {
    const info = resolved[path];
    if (info?.missing) {
      return [
        {
          label: "Remove from desktop",
          onSelect: () => {
            touch();
            saveDesktop(removePin(desktopRef.current, path));
          },
        },
      ];
    }
    const entry = info?.entry;
    const isFolder = entry?.kind === "folder";
    const locked = path === CHATS_FOLDER;
    const colorItems: MenuItem[] = BOX_COLORS.map((color) => ({
      label: `${(folderColorFor(layout, path, baseName(path)) ?? DEFAULT_BOX_COLOR) === color ? "✓ " : ""}${boxColorLabel(color)}`,
      swatch: boxColorSwatch(color),
      onSelect: () => {
        const parent = parentOf(path);
        const base = folderLayout(layoutRef.current, parent);
        void updateFolder(parent, {
          colors: { ...(base.colors ?? {}), [path]: color as BoxColor },
        });
      },
    }));
    return [
      { label: "Open", onSelect: () => openPin(path, entry?.kind ?? "folder") },
      {
        label: "Show in files",
        onSelect: () => {
          touch();
          setInTrash(false);
          setDir(parentOf(path));
        },
      },
      {
        label: "Rename",
        disabled: locked,
        onSelect: () => {
          touch();
          setPinRenaming(path);
          setPinRenameDraft(
            entry?.kind === "chat" ? titleFromFileName(baseName(path)) : baseName(path),
          );
        },
      },
      ...(entry?.kind === "chat"
        ? [
            {
              label: "Export…",
              shortcut: "⇧⌘E",
              disabled: props.exportDisabled?.(path) === true,
              onSelect: () => props.onExportChat?.(path),
            },
          ]
        : []),
      ...(isFolder
        ? [{ label: "Color", submenu: colorItems, disabled: locked } as MenuItem]
        : []),
      { separator: true },
      {
        label: "Remove from desktop",
        onSelect: () => {
          touch();
          saveDesktop(removePin(desktopRef.current, path));
        },
      },
      {
        label: "Move to Trash…",
        disabled: locked,
        onSelect: () => {
          touch();
          const title =
            entry?.kind === "chat" ? titleFromFileName(baseName(path)) : baseName(path);
          setConfirmation({
            kind: "pin",
            path,
            title: `Move "${title}" to the Trash? It will also leave the desktop.`,
          });
        },
      },
    ];
  }

  function menuItems(): MenuItem[] {
    if (!menuTarget) return [];
    if (menuTarget.kind === "pin") return openPinMenuItems(menuTarget.path);
    if (menuTarget.kind === "trash") {
      return [
        {
          label: "Open",
          onSelect: () => {
            touch();
            setInTrash(true);
          },
        },
        {
          label: "Empty Trash…",
          disabled: trashItems.length === 0,
          onSelect: askEmptyTrash,
        },
      ];
    }
    if (menuTarget.kind === "box") {
      const id = menuTarget.id;
      const box = desktop.boxes.find((candidate) => candidate.id === id);
      const colorItems: MenuItem[] = BOX_COLORS.map((color) => ({
        label: `${(box?.color ?? DEFAULT_BOX_COLOR) === color ? "✓ " : ""}${boxColorLabel(color)}`,
        swatch: boxColorSwatch(color),
        onSelect: () =>
          saveDesktopBoxes(
            desktopRef.current.boxes.map((item) =>
              item.id === id ? { ...item, color: color as BoxColor } : item,
            ),
          ),
      }));
      return [
        {
          label: "Rename",
          onSelect: () => {
            if (!box) return;
            setNamingBox(id);
            setBoxName(box.name);
          },
        },
        { label: "Color", submenu: colorItems },
        {
          label: "Delete box",
          onSelect: () => {
            if (box) removeBox(id);
          },
        },
        { separator: true },
        {
          label: "New box",
          onSelect: () =>
            createBox(Math.max(0, menuPoint.x - 160), Math.max(0, menuPoint.y - 100)),
        },
      ];
    }
    const wallpaperItems: MenuItem[] = WALLPAPER_CHOICES.map((choice) => ({
      label: `${props.wallpaper === choice.value ? "✓ " : ""}${choice.label}`,
      onSelect: () => {
        touch();
        props.onWallpaperChange(choice.value);
      },
    }));
    return [
      {
        label: "New box",
        onSelect: () => createBox(menuPoint.x - 160, menuPoint.y - 100),
      },
      { label: "Wallpaper", submenu: wallpaperItems },
      { label: "Zoom to fit", onSelect: fitToContent },
    ];
  }

  const menuLabel =
    menuTarget?.kind === "pin"
      ? "Pin menu"
      : menuTarget?.kind === "box"
        ? "Box menu"
        : menuTarget?.kind === "trash"
          ? "Trash menu"
          : "Desktop menu";
  const contextMenu = useContextMenu(menuItems(), menuLabel);

  function createBox(x: number, y: number, w = 320, h = 200): void {
    const box: Box = { id: deps.newId(), name: "", x, y, w, h, color: DEFAULT_BOX_COLOR };
    saveDesktopBoxes([...desktopRef.current.boxes, box]);
    setSelectedBox(box.id);
    setNamingBox(box.id);
    setBoxName("");
  }

  function commitBoxName(): void {
    const id = namingBox;
    if (!id) return;
    setNamingBox(null);
    saveDesktopBoxes(
      desktopRef.current.boxes.map((box) => (box.id === id ? { ...box, name: boxName.trim() } : box)),
    );
  }

  function removeBox(id: string): void {
    const box = desktopRef.current.boxes.find((candidate) => candidate.id === id);
    if (!box) return;
    saveDesktopBoxes(desktopRef.current.boxes.filter((candidate) => candidate.id !== id));
    setSelectedBox(null);
    setNamingBox(null);
    setBoxUndo({ box });
  }

  function fitToContent(): void {
    const rects = [
      ...desktopRef.current.pins.map((pin) => ({ x: pin.x, y: pin.y, w: TILE_W, h: TILE_H })),
      ...desktopRef.current.boxes.map((box) => ({ x: box.x, y: box.y, w: box.w, h: box.h })),
    ];
    saveDesktopView(fitView(rects, viewportSize()));
  }

  function stepDesktopZoom(direction: 1 | -1): void {
    saveDesktopView(stepZoom(view, direction, viewportSize()));
  }

  function onDesktopTiles(nextPositions: Record<string, [number, number]>): void {
    const pins = desktopRef.current.pins.map((pin) => {
      const position = nextPositions[pin.path];
      return position ? { ...pin, x: position[0], y: position[1] } : pin;
    });
    saveDesktop({ ...desktopRef.current, pins });
  }

  function onDesktopDropInto(source: string, target: string): void {
    if (target === TRASH_DROP) void trashHomePaths([source]);
  }

  function pinPoint(point: { clientX: number; clientY: number } | null): Point {
    if (!point) {
      const size = viewportSize();
      return toCanvas({ x: size.width / 2, y: size.height / 2 }, view);
    }
    const rect = surfaceRef.current?.getBoundingClientRect();
    const local = {
      x: point.clientX - (rect?.left ?? 0),
      y: point.clientY - (rect?.top ?? 0),
    };
    return toCanvas(local, view);
  }

  function pinPaths(paths: string[], point: { clientX: number; clientY: number } | null): void {
    if (paths.length === 0) return;
    touch();
    const centre = pinPoint(point);
    const taken = desktopRef.current.pins.map(
      (pin): [number, number] => [pin.x, pin.y],
    );
    const width = surfaceRef.current?.clientWidth ?? 0;
    const columns = width > 0 ? Math.max(1, Math.floor(width / SLOT_W)) : 6;
    let next = desktopRef.current;
    for (const path of paths) {
      const slot = nearestFreeSlot(taken, [centre.x, centre.y], columns, CANVAS_BOUNDS);
      taken.push(slot);
      next = addPin(next, path, slot[0], slot[1]);
    }
    saveDesktop(next);
  }

  async function commitPinRename(): Promise<void> {
    const path = pinRenaming;
    if (!path) return;
    setPinRenaming(null);
    const title = pinRenameDraft.trim();
    if (title.length === 0) return;
    const info = resolved[path];
    if (!info || info.missing) return;
    const parent = parentOf(path);
    const nextName =
      info.entry.kind === "chat" ? fileNameForTitle(title) + CHAT_FILE_SUFFIX : title;
    const nextPath = edgeName(parent, nextName);
    if (nextPath === path) return;
    try {
      const siblings = await libraryList(parent);
      if (siblings.some((entry) => entry.name === nextName)) {
        setNotice(`There's already an item named "${title}" in ${parent.length === 0 ? "Grapple" : baseName(parent)}.`);
        return;
      }
      if (info.entry.kind === "chat") {
        const renamed = await renameChatEntry(path, nextPath, title, props.ops);
        if (!renamed.ok) setNotice(renamed.message);
      } else {
        await moveEntry(path, nextPath, props.ops);
      }
      setDesktopSelected([]);
    } catch (error: unknown) {
      setNotice(error instanceof Error ? error.message : "That name could not be saved.");
    }
  }

  async function trashHomePaths(paths: string[]): Promise<void> {
    touch();
    const result = await trashEntries(paths, props.ops);
    if (result.refused) {
      setNotice(result.refused);
      return;
    }
    if (result.moved.length > 0) {
      let next = desktopRef.current;
      for (const item of result.moved) next = removePinsInside(next, item.path);
      desktopRef.current = next;
      setDesktop(next);
      setDesktopSelected([]);
      setPinRenaming(null);
      setSelectedBox(null);
      setPinUndo(result.moved);
    }
    if (result.error) setNotice(result.error);
  }

  function askDeleteTrash(names: string[]): void {
    if (names.length === 0) return;
    const first = trashItems.find((item) => item.trashName === names[0]);
    const title =
      names.length === 1 && first
        ? `Delete "${trashDisplayName(first.name, first.kind)}" forever?`
        : `Delete ${names.length} items forever?`;
    setConfirmation({ kind: "delete", names, title });
  }

  function askEmptyTrash(): void {
    if (trashItems.length === 0) return;
    setConfirmation({
      kind: "empty",
      title: "Empty the Trash?",
      detail: `${trashItems.length} ${trashItems.length === 1 ? "item will" : "items will"} be deleted forever.`,
    });
  }

  async function restoreTrashNames(names: string[]): Promise<void> {
    const restored: Array<{ name: string; path: string }> = [];
    for (const trashName of names) {
      const item = trashItems.find((candidate) => candidate.trashName === trashName);
      try {
        const path = await libraryTrashRestore(trashName);
        restored.push({
          name: item ? trashDisplayName(item.name, item.kind) : trashName,
          path,
        });
      } catch (error: unknown) {
        setTrashNote(error instanceof Error ? error.message : "That item could not be restored.");
      }
    }
    if (restored.length === 1) {
      const one = restored[0];
      if (one) setTrashNote(`Restored "${one.name}" to ${trashFrom(one.path)}.`);
    } else if (restored.length > 1) {
      setTrashNote(`Restored ${restored.length} items.`);
    }
    props.ops.bumpLibrary();
  }

  function startNewChat(): void {
    touch();
    const target = inTrash ? CHATS_FOLDER : dir.length === 0 ? CHATS_FOLDER : dir;
    newChatIn(props.opener, target);
  }

  function startNewFolder(): void {
    touch();
    if (inTrash) setInTrash(false);
    setFileNaming((value) => value + 1);
  }

  function onHomeKeyDown(event: ReactKeyboardEvent): void {
    if (isTextInput(event.target)) return;
    const target = event.target as HTMLElement;
    if (target.closest(".rd-files")) return;
    const meta = event.metaKey || event.ctrlKey;
    if (meta && (event.key === "=" || event.key === "+" || event.key === "-" || event.key === "_")) {
      event.preventDefault();
      stepDesktopZoom(event.key === "=" || event.key === "+" ? 1 : -1);
      return;
    }
    if (meta && event.key === "0") {
      event.preventDefault();
      saveDesktopView({ ...view, zoom: 1 });
      return;
    }
    if (meta && event.key === "ArrowUp") {
      event.preventDefault();
      if (!inTrash && dir.length > 0) navigate(parentOf(dir));
      return;
    }
    if (!meta && event.key === "Enter" && selectedBox && !target.closest(".rd-files")) {
      const box = desktopRef.current.boxes.find((candidate) => candidate.id === selectedBox);
      if (box) {
        event.preventDefault();
        setNamingBox(box.id);
        setBoxName(box.name);
        return;
      }
    }
    if (!meta && (event.key === "Delete" || event.key === "Backspace") && selectedBox) {
      event.preventDefault();
      removeBox(selectedBox);
      return;
    }
    if (!meta && event.key === "Enter" && desktopSelected.length === 1 && !pinRenaming) {
      event.preventDefault();
      const path = desktopSelected[0];
      if (path) {
        const info = resolved[path];
        setPinRenaming(path);
        setPinRenameDraft(
          info?.entry.kind === "chat"
            ? titleFromFileName(baseName(path))
            : baseName(path),
        );
      }
    }
  }

  function splitWidth(): number {
    const rect = splitRef.current?.getBoundingClientRect();
    return rect && rect.width > 0 ? rect.width : window.innerWidth || 1000;
  }

  function clampSplit(percent: number): number {
    const width = splitWidth();
    const min = (HOME_SPLIT_MIN_W / width) * 100;
    return Math.min(100 - min, Math.max(min, percent));
  }

  function setSplitPercent(percent: number, persist = true): void {
    const next = clampSplit(percent);
    setSplit(next);
    if (persist) saveHomeSplit(next);
  }

  function startDividerDrag(event: React.PointerEvent<HTMLButtonElement>): void {
    event.preventDefault();
    const startX = event.clientX;
    const startSplit = split;
    setResizing(true);
    let latest = startSplit;
    let frame: number | null = null;
    const paint = (): void => {
      frame = null;
      splitRef.current?.style.setProperty("--rd-split", `${latest}%`);
    };
    function onMove(move: PointerEvent): void {
      const width = splitWidth();
      const delta = ((move.clientX - startX) / width) * 100;
      latest = clampSplit(startSplit + delta);
      if (frame !== null) return;
      frame = requestAnimationFrame(paint);
    }
    function onUp(): void {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
      paint();
      setResizing(false);
      setSplit(latest);
      saveHomeSplit(latest);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function dividerKey(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? HOME_SPLIT_STEP : -HOME_SPLIT_STEP;
    setSplitPercent(split + delta);
  }

  const importDrop = useImportDrop({ ops: props.ops, panes: ["desktop", "files"] });
  const importNotice = importDrop.notice;
  useSelectionDismiss({
    active: desktopSelected.length > 0 || selectedBox !== null,
    onClear: () => {
      setDesktopSelected([]);
      setSelectedBox(null);
    },
    containerRef: surfaceRef,
    insideSelector: ".t-desktop, .t-icon, .t-box, .undo-bar",
  });
  const showMigration =
    props.migrationNotice && !migrationDismissed;
  const viewMode = folderLayout(layout, dir).view === "icons" ? "icons" : "list";

  return (
    <div
      className="rd-homeview"
      data-testid="home-view"
      onKeyDown={onHomeKeyDown}
    >
      <div className="rd-toolbar" role="toolbar" aria-label="Home tools">
        <button
          type="button"
          className="rd-tool"
          aria-label="New chat"
          title="New chat ⌘N"
          onClick={startNewChat}
        >
          <IconV2 icon="new-chat-16" />
        </button>
        <button
          type="button"
          className="rd-tool"
          aria-label="New folder"
          title="New folder"
          onClick={startNewFolder}
        >
          <IconV2 icon="new-folder-16" />
        </button>
        <span className="rd-tool-sep" />
        <button
          type="button"
          className="rd-tool"
          aria-label="Icon view"
          title="Icon view"
          aria-pressed={viewMode === "icons"}
          onClick={() => {
            touch();
            void updateFolder(dir, { view: "icons" });
          }}
        >
          <IconV2 icon="view-desktop-16" />
        </button>
        <button
          type="button"
          className="rd-tool"
          aria-label="List view"
          title="List view"
          aria-pressed={viewMode === "list"}
          onClick={() => {
            touch();
            void updateFolder(dir, { view: "list" });
          }}
        >
          <IconV2 icon="view-list-16" />
        </button>
        <span className="rd-tool-sep" />
        <button
          ref={trashButtonRef}
          type="button"
          data-drop-trash="true"
          className={`rd-tool${trashDropActive ? " is-trash-drop" : ""}`}
          aria-label={
            trashItems.length > 0
              ? `Trash, ${trashItems.length} ${trashItems.length === 1 ? "item" : "items"}`
              : "Trash"
          }
          title="Trash"
          aria-pressed={inTrash}
          onClick={() => {
            touch();
            setInTrash((current) => !current);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenuTarget({ kind: "trash" });
            contextMenu.openAt(event.clientX, event.clientY, event.currentTarget);
          }}
        >
          <IconV2 icon="trash-full-16" />
          {trashItems.length > 0 ? <span className="rd-tool-count">{trashItems.length}</span> : null}
        </button>
      </div>

      {showMigration ? (
        <div className="rd-notice" role="status">
          Loose chats moved to the Chats folder.
          <button
            type="button"
            className="rd-notice-btn"
            onClick={() => {
              setMigrationDismissed(true);
              props.onDismissMigrationNotice();
              setInTrash(false);
              setDir(CHATS_FOLDER);
            }}
          >
            Show
          </button>
          <button
            type="button"
            className="rd-notice-close"
            aria-label="Dismiss"
            onClick={() => {
              setMigrationDismissed(true);
              props.onDismissMigrationNotice();
            }}
          >
            ×
          </button>
        </div>
      ) : null}

      {importNotice ? (
        <div className="rd-notice" role="status">
          {importNotice.text}
          {importNotice.undo ? (
            <button type="button" className="rd-notice-btn" onClick={importNotice.undo}>
              Undo
            </button>
          ) : null}
          <button
            type="button"
            className="rd-notice-close"
            aria-label="Dismiss"
            onClick={importDrop.clearNotice}
          >
            ×
          </button>
        </div>
      ) : notice ? (
        <div className="rd-notice" role="status">
          {notice}
          <button
            type="button"
            className="rd-notice-close"
            aria-label="Dismiss"
            onClick={() => setNotice(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      <div
        ref={splitRef}
        className={`rd-split${resizing ? " is-resizing" : ""}`}
        style={{ "--rd-split": `${split}%` } as React.CSSProperties}
      >
        <HomeDesktop
          surfaceRef={surfaceRef}
          items={items}
          positions={positions}
          view={view}
          boxes={desktopReady ? desktop.boxes : []}
          wallpaper={props.wallpaper}
          selected={desktopSelected}
          dropTarget={dropTarget}
          importDropFolder={importDrop.dropFolder}
          selectedBox={selectedBox}
          namingBox={namingBox}
          boxName={boxName}
          renaming={pinRenaming}
          renameDraft={pinRenameDraft}
          empty={desktopReady && items.length === 0}
          onView={(next) => saveDesktopView(next)}
          onSelect={(path, additive) => {
            touch();
            setSelectedBox(null);
            setDesktopSelected((current) => {
              if (!additive) return [path];
              return current.includes(path)
                ? current.filter((item) => item !== path)
                : [...current, path];
            });
          }}
          onClearSelection={() => setDesktopSelected([])}
          onOpen={(path, kind) => openPin(path, kind)}
          onRenameDraft={setPinRenameDraft}
          onCommitRename={() => void commitPinRename()}
          onCancelRename={() => setPinRenaming(null)}
          onEntryMenu={(path, _kind, x, y) => {
            touch();
            setMenuTarget({ kind: "pin", path });
            contextMenu.openAt(x, y);
          }}
          onEmptyMenu={(point, x, y) => {
            touch();
            setMenuPoint(point);
            setMenuTarget({ kind: "empty" });
            contextMenu.openAt(x, y);
          }}
          onDropTarget={(path) => {
            if (dropTargetRef.current === path) return;
            dropTargetRef.current = path;
            setDropTarget(path);
            const trashActive = path === TRASH_DROP;
            if (trashDropActiveRef.current !== trashActive) {
              trashDropActiveRef.current = trashActive;
              setTrashDropActive(trashActive);
            }
          }}
          onDragging={(paths) => {
            const current = desktopSelectedRef.current;
            if (
              current.length === paths.length &&
              current.every((item, index) => item === paths[index])
            ) {
              return;
            }
            desktopSelectedRef.current = paths;
            setDesktopSelected(paths);
          }}
          onDropInto={onDesktopDropInto}
          trashDockAt={(clientX, clientY) => {
            const element = trashButtonRef.current;
            if (!element) return false;
            const rect = element.getBoundingClientRect();
            if (rect.width === 0 && rect.height === 0) return false;
            return (
              clientX >= rect.left &&
              clientX <= rect.right &&
              clientY >= rect.top &&
              clientY <= rect.bottom
            );
          }}
          onTiles={onDesktopTiles}
          onBoxes={(boxes) => saveDesktopBoxes(boxes)}
          onSelectBox={(id) => {
            setSelectedBox(id);
            if (id) setDesktopSelected([]);
          }}
          onNamingBox={setNamingBox}
          onBoxNameDraft={setBoxName}
          onCommitBoxName={commitBoxName}
          onBoxMenu={(id, x, y, point) => {
            setMenuPoint(point);
            setMenuTarget({ kind: "box", id });
            contextMenu.openAt(x, y);
          }}
          onNewBox={createBox}
          onZoomOut={() => stepDesktopZoom(-1)}
          onZoomFit={fitToContent}
          onZoomIn={() => stepDesktopZoom(1)}
        >
          {boxUndo ? (
            <div className="undo-bar" role="status">
              <span>Box removed.</span>
              <button
                type="button"
                onClick={() => {
                  const box = boxUndo.box;
                  setBoxUndo(null);
                  saveDesktopBoxes([...desktopRef.current.boxes, box]);
                }}
              >
                Undo
              </button>
            </div>
          ) : null}

          {pinUndo ? (
            <div className="undo-bar" role="status">
              <span>
                Moved {pinUndo.length} {pinUndo.length === 1 ? "item" : "items"} to Trash.
              </span>
              <button
                type="button"
                onClick={() => {
                  const items = pinUndo;
                  setPinUndo(null);
                  void (async () => {
                    for (const item of items) {
                      try {
                        await libraryUntrash(item.trashName, item.path);
                      } catch (error: unknown) {
                        setNotice(
                          error instanceof Error ? error.message : "That item could not be restored.",
                        );
                      }
                    }
                    props.ops.bumpLibrary();
                  })();
                }}
              >
                Undo
              </button>
            </div>
          ) : null}

          {importDrop.pill?.pane === "desktop" ? <ImportPill pill={importDrop.pill} /> : null}
        </HomeDesktop>

        <button
          type="button"
          className={`rd-divider${resizing ? " is-dragging" : ""}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize desktop and files"
          aria-valuenow={Math.round(split)}
          aria-valuemin={0}
          aria-valuemax={100}
          onPointerDown={startDividerDrag}
          onDoubleClick={() => {
            setSplitPercent(HOME_SPLIT_DEFAULT);
          }}
          onKeyDown={dividerKey}
        />

        <FileViewer
          active={props.active}
          opener={props.opener}
          dir={dir}
          inTrash={inTrash}
          trashItems={trashItems}
          trashNote={trashNote}
          trashError={props.trashPurgeFailed}
          retentionDays={TRASH_RETENTION_DAYS}
          nowMs={Date.parse(deps.now())}
          layout={layout}
          libraryRev={props.libraryRev}
          ops={props.ops}
          trashButtonRef={trashButtonRef}
          importDropFolder={importDrop.dropFolder}
          importPill={
            importDrop.pill?.pane === "files" ? <ImportPill pill={importDrop.pill} /> : null
          }
          onNavigate={navigate}
          onUpdateFolder={updateFolder}
          onPinPaths={pinPaths}
          {...(props.onExportChat === undefined ? {} : { onExportChat: props.onExportChat })}
          {...(props.exportDisabled === undefined
            ? {}
            : { exportDisabled: props.exportDisabled })}
          onNotice={(message) => {
            importDrop.clearNotice();
            setNotice(message);
          }}
          onTrashDropActive={setTrashDropActive}
          onRestore={(names) => void restoreTrashNames(names)}
          onAskDelete={askDeleteTrash}
          onAskEmpty={askEmptyTrash}
          startNaming={fileNaming}
        />
      </div>

      {confirmation ? (
        <ConfirmDialog
          title={confirmation.title}
          detail={confirmation.detail}
          confirmLabel={confirmation.kind === "pin" ? "Move to Trash" : "Delete forever"}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => {
            const action = confirmation;
            setConfirmation(null);
            if (action.kind === "pin") {
              if (action.path) void trashHomePaths([action.path]);
            } else if (action.kind === "empty") {
              setTrashNote(null);
              void libraryTrashEmpty().then(
                () => {
                  props.ops.bumpLibrary();
                },
                () => setTrashNote("Couldn't empty the Trash."),
              );
            } else if (action.names) {
              const names = action.names;
              setTrashNote(null);
              void Promise.all(names.map((trashName) => libraryTrashDelete(trashName))).then(
                () => {
                  props.ops.bumpLibrary();
                },
                () => setTrashNote("Couldn't delete that item forever."),
              );
            }
          }}
        />
      ) : null}

      {contextMenu.menu}
    </div>
  );
}
