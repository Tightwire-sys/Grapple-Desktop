import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from "react";
import { CHATS_FOLDER, TOOLS_DEFAULT_ON, WEB_SEARCH_DEFAULT_ON } from "../core/config";
import { effortForModelChange, effortModelKnown } from "../core/effort";
import type { EffortLevel, OllamaShowInfo } from "../core/effort";
import type { BoxColor, Layout } from "../core/layout";
import type { RecentItem } from "../core/recent";
import { pendingFileRef } from "../core/attachments";
import type { PendingFile } from "../core/attachments";
import type { FileRef, LoadedImage, ModelRef } from "../core/types";
import { DEFAULT_VIEW } from "../core/canvas";
import {
  CAST_FRAME_MS,
  CAST_ROPE_DOT_STEP,
  castFrame,
  castFrameCount,
} from "../core/cast";
import { pickGreeting } from "../core/words";
import { libraryList } from "../ipc/library";
import { NEW_TAB_DRAFT_KEY } from "../core/drafts";
import {
  claimDraftKey,
  flushDrafts,
  getDraft,
  putDraft,
  useDraftsReady,
} from "./files/drafts";
import { useReducedMotion } from "./brand/ScenePlayer";
import PromptComposer from "./composer/PromptComposer";
import { useOpenRouterModelCatalog } from "./model-names";
import { folderColorFor } from "./home/FileViewer";
import { openChatPath, newChatIn } from "./files/open-chat";
import type { TabOpener } from "./files/open-chat";
import HookMark from "./icons/HookMark";
import HangingChain from "./newtab/HangingChain";
import OverflowText from "./primitives/OverflowText";
import PixelArt from "./pixels/PixelArt";
import WallpaperLayer from "./pixels/Wallpaper";
import type { WallpaperName } from "./prefs";
import RecentChats from "./RecentChats";

interface NewTabPageProps {
  active: boolean;
  opener: TabOpener;
  onClose: () => void;
  onOpenSettings: () => void;
  onNewChatCommand?: () => void;
  onNewTab?: () => void;
  onOpenSearch?: () => void;
  onRevealInHome: (path: string) => void;
  initialModel: ModelRef | null;
  noProviderConnected?: boolean;
  onModelChange: (model: ModelRef) => void;
  recent: RecentItem[];
  layout: Layout;
  libraryRev: number;
  onRenameRecent: (item: RecentItem, title: string) => Promise<string | null>;
  onExportRecent?: (path: string) => void;
  exportDisabled?: (path: string) => boolean;
  onTrashRecent: (path: string) => Promise<string | null>;
  onKeepConflict?: (
    originalPath: string,
    copyPath: string,
    copyName: string,
  ) => Promise<string | null>;
  onDeleteCopy?: (copyPath: string) => Promise<string | null>;
  wallpaper?: WallpaperName;
  busyPaths?: ReadonlySet<string>;
  unseenPaths?: ReadonlySet<string>;
  needsPaths?: ReadonlySet<string>;
  onDraftChange?: (hasDraft: boolean) => void;
}

function folderName(path: string): string {
  const parts = path.split("/").filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? path;
}

function tileFolders(recent: RecentItem[]): string[] {
  const seen = new Set<string>([CHATS_FOLDER]);
  const folders = [CHATS_FOLDER];
  for (const item of recent) {
    if (item.folder.length === 0 || seen.has(item.folder)) continue;
    seen.add(item.folder);
    folders.push(item.folder);
    if (folders.length >= 5) break;
  }
  return folders;
}

export default function NewTabPage(props: NewTabPageProps) {
  const reduced = useReducedMotion();
  const [greeting] = useState(() => pickGreeting(Math.random()));
  const [castDone, setCastDone] = useState(reduced);
  const [castIndex, setCastIndex] = useState(0);
  const [draft, setDraftRaw] = useState("");
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const draftOwnedRef = useRef(false);
  const draftTouchedRef = useRef(false);
  const leavingRef = useRef(false);
  const draftsReady = useDraftsReady();
  const [attachments, setAttachments] = useState<LoadedImage[]>([]);
  const draftChangeRef = useRef(props.onDraftChange);
  draftChangeRef.current = props.onDraftChange;
  useEffect(() => {
    draftChangeRef.current?.(draft.trim().length > 0);
  }, [draft]);
  useEffect(() => () => draftChangeRef.current?.(false), []);
  useEffect(() => {
    if (!draftsReady) return;
    const claim = claimDraftKey(NEW_TAB_DRAFT_KEY, () => {
      draftOwnedRef.current = true;
      if (draftTouchedRef.current) {
        putDraft(NEW_TAB_DRAFT_KEY, draftRef.current, []);
      }
    });
    draftOwnedRef.current = claim.granted;
    if (claim.granted) {
      if (draftTouchedRef.current) {
        putDraft(NEW_TAB_DRAFT_KEY, draftRef.current, []);
      } else {
        const saved = getDraft(NEW_TAB_DRAFT_KEY);
        if (saved !== null) {
          draftRef.current = saved.text;
          setDraftRaw(saved.text);
        }
      }
    }
    return () => {
      void flushDrafts();
      claim.release();
      draftOwnedRef.current = false;
    };
  }, [draftsReady]);
  const [attachmentFiles, setAttachmentFiles] = useState<PendingFile[]>([]);
  const [picked, setPicked] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [toolsOn, setToolsOn] = useState(TOOLS_DEFAULT_ON);
  const [webOn, setWebOn] = useState(WEB_SEARCH_DEFAULT_ON);
  const [researchOn, setResearchOn] = useState(false);
  const [effort, setEffort] = useState<EffortLevel | null>(null);
  const [ollamaInfo, setOllamaInfo] = useState<Record<string, OllamaShowInfo>>({});
  const openRouterModels = useOpenRouterModelCatalog();

  function changeModel(choice: ModelRef): void {
    const catalog = {
      openRouterModels: openRouterModels ?? [],
      ollama: ollamaInfo,
    };
    const next = effortModelKnown(choice, catalog)
      ? effortForModelChange(effort ?? undefined, choice, catalog)
      : (effort ?? undefined);
    setEffort(next ?? null);
    props.onModelChange(choice);
  }

  useEffect(() => {
    if (researchOn && (attachments.length > 0 || attachmentFiles.length > 0)) {
      setResearchOn(false);
    }
  }, [researchOn, attachments, attachmentFiles]);

  const folders = useMemo(() => tileFolders(props.recent), [props.recent]);
  const foldersKey = folders.join("\n");
  const totalCastFrames = castFrameCount(greeting);
  const cast = castDone
    ? { hookX: 0, ropeDots: 0, ropeStart: 0, shown: greeting }
    : castFrame(greeting, castIndex);

  useEffect(() => {
    if (reduced) {
      setCastDone(true);
      return;
    }
    if (castDone) return;
    let frame = 0;
    setCastIndex(0);
    const timer = window.setInterval(() => {
      frame += 1;
      if (frame >= totalCastFrames) {
        window.clearInterval(timer);
        setCastIndex(totalCastFrames - 1);
        setCastDone(true);
      } else {
        setCastIndex(frame);
      }
    }, CAST_FRAME_MS);
    return () => window.clearInterval(timer);
  }, [reduced, greeting, totalCastFrames, castDone]);

  function changeDraft(text: string): void {
    if (leavingRef.current) return;
    if (text === draftRef.current) return;
    if (text.length > 0) setCastDone(true);
    draftTouchedRef.current = true;
    draftRef.current = text;
    setDraftRaw(text);
    if (draftOwnedRef.current) putDraft(NEW_TAB_DRAFT_KEY, text, []);
  }

  useEffect(() => {
    if (!props.active) return;
    let cancelled = false;
    void Promise.all(
      folders.map(async (folder) => {
        try {
          const entries = await libraryList(folder);
          return [folder, entries.filter((entry) => entry.kind === "chat").length] as const;
        } catch {
          return [folder, 0] as const;
        }
      }),
    ).then((results) => {
      if (cancelled) return;
      setCounts(Object.fromEntries(results));
    });
    return () => {
      cancelled = true;
    };
    // The folder list is captured by its stable key.
  }, [props.active, foldersKey, props.libraryRev]);

  useEffect(() => {
    if (!props.active) return;
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      event.preventDefault();
      props.onClose();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [props.active, props.onClose]);

  function throwPrompt(): void {
    const files = attachmentFiles
      .map((file) => pendingFileRef(file))
      .filter((file): file is FileRef => file !== null);
    if (
      draft.trim().length === 0 &&
      attachments.length === 0 &&
      files.length === 0
    ) {
      return;
    }
    const promptText = draft;
    leavingRef.current = true;
    if (draftOwnedRef.current) putDraft(NEW_TAB_DRAFT_KEY, "", []);
    draftTouchedRef.current = true;
    draftRef.current = "";
    setDraftRaw("");
    const research = researchOn;
    setResearchOn(false);
    newChatIn(
      props.opener,
      picked ?? CHATS_FOLDER,
      promptText,
      attachments,
      attachmentFiles,
      { files: toolsOn, web: webOn },
      effort,
      research,
    );
  }

  function openRecent(path: string, newTab: boolean): void {
    openChatPath(props.opener, path, newTab);
  }

  function moveTileFocus(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (
      event.key !== "ArrowRight" &&
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp"
    ) {
      return;
    }
    const buttons = [
      ...(event.currentTarget.closest(".rd-tiles")?.querySelectorAll<HTMLButtonElement>(".rd-tile") ??
        []),
    ];
    const at = buttons.indexOf(event.currentTarget);
    if (at === -1 || buttons.length === 0) return;
    event.preventDefault();
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  }

  const target = picked ?? CHATS_FOLDER;

  return (
    <div
      className="rd-newtab"
      data-testid="new-tab-page"
      style={props.wallpaper && props.wallpaper !== "dot" ? { backgroundImage: "none" } : undefined}
      onContextMenu={(event) => event.preventDefault()}
    >
      {props.wallpaper && props.wallpaper !== "dot" ? (
        <WallpaperLayer wallpaper={props.wallpaper} view={DEFAULT_VIEW} />
      ) : null}
      <HangingChain active={props.active} />
      <div className="rd-newtab-col">
        <h1 className="rd-greet" aria-label={greeting}>
          <span className="rd-greet-hook" aria-hidden="true">
            <span className="rd-cast-rope">
              {Array.from({ length: cast.ropeDots }, (_, index) => (
                <span
                  key={index}
                  className="rd-cast-dot"
                  style={{ left: cast.ropeStart + index * CAST_ROPE_DOT_STEP }}
                />
              ))}
            </span>
            <HookMark
              style={
                cast.hookX === 0 ? undefined : { transform: `translateX(${cast.hookX}px)` }
              }
            />
          </span>
          {castDone ? (
            greeting
          ) : (
            <span className="rd-cast-text" aria-hidden="true">
              {Array.from(greeting).map((character, index) => (
                <span
                  key={index}
                  className="rd-cast-letter"
                  style={{ visibility: index < cast.shown.length ? "visible" : "hidden" }}
                >
                  {character}
                </span>
              ))}
            </span>
          )}
        </h1>
        <PromptComposer
          value={draft}
          onChange={changeDraft}
          onSubmit={throwPrompt}
          active={props.active}
          placeholder="Ask anything. It starts a new chat."
          model={props.initialModel}
          noProviderConnected={props.noProviderConnected}
          onModelChange={changeModel}
          onOpenSettings={props.onOpenSettings}
          slash={{
            ...(props.onNewChatCommand === undefined
              ? {}
              : { newChat: props.onNewChatCommand }),
            ...(props.onNewTab === undefined ? {} : { newTab: props.onNewTab }),
            ...(props.onOpenSearch === undefined ? {} : { search: props.onOpenSearch }),
          }}
          throwLabel="Throw"
          throwAriaLabel="Throw"
          attachments={attachments}
          onAttachmentsChange={setAttachments}
          files={attachmentFiles}
          onFilesChange={setAttachmentFiles}
          fromFolder={target}
          toolsEnabled={toolsOn}
          onToolsChange={setToolsOn}
          webEnabled={webOn}
          onWebChange={setWebOn}
          researchEnabled={researchOn}
          onResearchChange={setResearchOn}
          effort={effort}
          onEffortChange={setEffort}
          onOllamaInfoChange={setOllamaInfo}
          chainCollider
        />
        <ul className="rd-tiles" aria-label="Where the new chat goes">
          {folders.map((folder) => {
            const name = folderName(folder);
            const color: BoxColor = folderColorFor(props.layout, folder, name) ?? "blue";
            const count = counts[folder] ?? 0;
            return (
              <li key={folder}>
                <button
                  type="button"
                  className="rd-tile"
                  aria-pressed={picked === folder}
                  data-target={folder === target ? "true" : undefined}
                  data-chain-collider="true"
                  title={name}
                  onClick={() => setPicked((current) => (current === folder ? null : folder))}
                  onKeyDown={moveTileFocus}
                >
                  <PixelArt
                    sprite="deskFolderClosed"
                    scale={1}
                    style={{ "--px-accent": `var(--px-folder-${color})` } as CSSProperties}
                  />
                  <span>
                    <OverflowText className="rd-tile-name" text={name} />
                    <span className="rd-tile-count">
                      {folder === CHATS_FOLDER
                        ? "Default"
                        : `${count} ${count === 1 ? "chat" : "chats"}`}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <p className="rd-goes" aria-live="polite">
          {picked === null ? (
            <>
              New chat goes to <span className="rd-goes-path">{`~/${CHATS_FOLDER}/`}</span> (the
              default)
            </>
          ) : (
            <>
              New chat goes to <span className="rd-goes-path">{`~/${target}/`}</span>
            </>
          )}
        </p>
        <RecentChats
          items={props.recent}
          hideWhenEmpty
          activeFolder={null}
          shortTags
          rowIcon
          chainCollider
          selectedPath={null}
          onOpen={openRecent}
          onReveal={props.onRevealInHome}
          onRename={props.onRenameRecent}
          {...(props.onExportRecent === undefined ? {} : { onExport: props.onExportRecent })}
          {...(props.exportDisabled === undefined
            ? {}
            : { exportDisabled: props.exportDisabled })}
          onTrash={props.onTrashRecent}
          onKeepConflict={props.onKeepConflict}
          onDeleteCopy={props.onDeleteCopy}
          busyPaths={props.busyPaths}
          unseenPaths={props.unseenPaths}
          needsPaths={props.needsPaths}
        />
      </div>
    </div>
  );
}
