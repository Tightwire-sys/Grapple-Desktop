import { useEffect, useRef, useState } from "react";
import { IMPORT_PILL_MS } from "../../core/config";
import {
  importDoneText,
  importFailedText,
  importLimitText,
  importPillText,
  importProgressText,
  planImport,
} from "../../core/import";
import type { ImportPlan } from "../../core/import";
import {
  libraryCreateFolder,
  libraryImportCopy,
  libraryImportScan,
  libraryList,
} from "../../ipc/library";
import { trashEntries } from "./library-ops";
import type { LibraryOpsContext } from "./library-ops";
import { useNativeDragDrop, useNativeDragState } from "./native-drag";
import type { NativeDropPane, NativeDropTarget } from "./native-drag";

interface ImportNoticeState {
  text: string;
  undo?: () => void;
}

interface ImportPillState {
  tone: "ok" | "no";
  text: string;
  pane: string;
}

function errorMessage(error: unknown, fallback: string): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string" &&
    (error as { message: string }).message.length > 0
  ) {
    return (error as { message: string }).message;
  }
  if (error instanceof Error && error.message.length > 0) return error.message;
  return fallback;
}

function joinSource(root: string, relative: string): string {
  if (relative.length === 0) return root;
  return root.endsWith("/") ? `${root}${relative}` : `${root}/${relative}`;
}

interface UseImportDropOptions {
  ops: LibraryOpsContext;
  panes: readonly NativeDropPane[];
}

export function useImportDrop(options: UseImportDropOptions) {
  const dragState = useNativeDragState();
  const [limitPill, setLimitPill] = useState<ImportPillState | null>(null);
  const [notice, setNotice] = useState<ImportNoticeState | null>(null);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const pillTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const importing = useRef(false);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
      if (pillTimer.current !== null) clearTimeout(pillTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!dragState.active) return;
    if (pillTimer.current !== null) {
      clearTimeout(pillTimer.current);
      pillTimer.current = null;
    }
    setLimitPill(null);
  }, [dragState.active]);

  function clearPillTimer(): void {
    if (pillTimer.current !== null) {
      clearTimeout(pillTimer.current);
      pillTimer.current = null;
    }
  }

  function showLimitPill(target: NativeDropTarget, text: string): void {
    clearPillTimer();
    setLimitPill({ tone: "no", text, pane: target.pane });
    pillTimer.current = setTimeout(() => {
      pillTimer.current = null;
      if (mounted.current) setLimitPill(null);
    }, IMPORT_PILL_MS);
  }

  async function undoImport(paths: string[]): Promise<void> {
    setNotice(null);
    const result = await trashEntries(paths, optionsRef.current.ops);
    if (!mounted.current) return;
    if (result.refused) setNotice({ text: result.refused });
    else if (result.error) setNotice({ text: result.error });
  }

  async function runImport(paths: string[], target: NativeDropTarget): Promise<void> {
    importing.current = true;
    const ops = optionsRef.current.ops;
    let plan: ImportPlan;
    try {
      const tree = await libraryImportScan(paths);
      let existingNames: string[] = [];
      try {
        existingNames = (await libraryList(target.dest)).map((entry) => entry.name);
      } catch {
        existingNames = [];
      }
      plan = planImport(tree, target.dest, existingNames);
    } catch (error: unknown) {
      if (mounted.current) {
        setNotice({ text: errorMessage(error, "That drop could not be read.") });
      }
      importing.current = false;
      return;
    }
    if (plan.limit !== null) {
      if (mounted.current) showLimitPill(target, importLimitText(plan.limit));
      importing.current = false;
      return;
    }

    const createdTop: string[] = [];
    let added = 0;
    let failure: string | null = null;
    try {
      if (plan.files.length > 0 && mounted.current) {
        setNotice({ text: importProgressText(1, plan.files.length) });
      }
      for (const folder of plan.folders) {
        await libraryCreateFolder(folder);
        const top = plan.topLevel.find(
          (item) => item.kind === "folder" && item.path === folder,
        );
        if (top && !createdTop.includes(top.path)) createdTop.push(top.path);
      }
      for (let index = 0; index < plan.files.length; index += 1) {
        const item = plan.files[index];
        if (!item) continue;
        if (mounted.current) {
          setNotice({ text: importProgressText(index + 1, plan.files.length) });
        }
        const root = paths[item.rootIndex];
        if (root === undefined) throw new Error("That file could not be read.");
        const source = joinSource(root, item.sourceRelative);
        await libraryImportCopy(source, item.path);
        added += 1;
        const top = plan.topLevel.find(
          (entry) => entry.kind === "file" && entry.path === item.path,
        );
        if (top && !createdTop.includes(top.path)) createdTop.push(top.path);
      }
    } catch (error: unknown) {
      failure = errorMessage(error, "That file could not be copied.");
    }

    importing.current = false;
    if (!mounted.current) return;
    const undo = createdTop.length > 0 ? () => void undoImport(createdTop) : undefined;
    const text =
      failure !== null
        ? importFailedText(added, target.dest, failure)
        : importDoneText(added, target.dest, plan.skipped);
    setNotice({ text, ...(undo === undefined ? {} : { undo }) });
    if (createdTop.length > 0 || added > 0) ops.bumpLibrary();
  }

  useNativeDragDrop((drop) => {
    const target = drop.target;
    if (!target || target.kind !== "library") return;
    if (!optionsRef.current.panes.includes(target.pane)) return;
    if (importing.current) return;
    void runImport(drop.paths, target);
  });

  const activeTarget =
    dragState.active &&
    dragState.target?.kind === "library" &&
    options.panes.includes(dragState.target.pane)
      ? dragState.target
      : null;
  const pill: ImportPillState | null =
    activeTarget !== null
      ? {
          tone: "ok",
          text: importPillText(dragState.paths.length, activeTarget.dest),
          pane: activeTarget.pane,
        }
      : limitPill !== null && options.panes.includes(limitPill.pane as NativeDropPane)
        ? limitPill
        : null;
  const dropFolder = activeTarget?.dest ?? null;

  return {
    pill,
    dropFolder,
    notice,
    clearNotice: () => setNotice(null),
  };
}

export function ImportPill({ pill }: { pill: ImportPillState }) {
  return (
    <div className="rd-import-pill" data-tone={pill.tone} role="status">
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M8 3v8M4.5 7.5 8 11l3.5-3.5M3 13h10" />
      </svg>
      {pill.text}
    </div>
  );
}
