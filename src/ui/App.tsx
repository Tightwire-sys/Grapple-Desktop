import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CHAT_FILE_SUFFIX,
  fileNameForTitle,
  parseChat,
  titleFromFileName,
} from "../core/chat-file";
import type { ChatFile } from "../core/chat-file";
import {
  CHATS_FOLDER,
  MAX_OPEN_TABS,
  PANE_FILE_W,
  TRASH_PURGE_INTERVAL_MS,
  TRASH_RETENTION_DAYS,
} from "../core/config";
import { inside, serializeDesktop } from "../core/desktop";
import { parseLayout } from "../core/layout";
import type { Layout } from "../core/layout";
import {
  addProfile,
  documentsDirForRoot,
  firstProfile,
  parseProfiles,
  removeProfile,
  serializeProfiles,
  updateProfile,
} from "../core/profiles";
import type { Profile, ProfilesFile } from "../core/profiles";
import { MEMORY_FILE_PATH } from "../core/memory";
import { serializeSettingsFile } from "../core/settings-file";
import { planMigration } from "../core/migrate-alpha";
import { buildRecent, removeRecent, renameRecent, touchRecent } from "../core/recent";
import type { RecentItem } from "../core/recent";
import {
  closeTab,
  displayTitle,
  moveTab,
  newChat,
  newChatFromPage,
  newPage,
  openChat,
  parseTabs,
  removePath,
  renamePath,
  serializeTabs,
  tabLabel,
} from "../core/tabs";
import type { Tab, TabsState } from "../core/tabs";
import type { LoadedImage, ModelRef } from "../core/types";
import type { PendingFile } from "../core/attachments";
import { getAppInfo } from "../ipc/app";
import {
  libraryCreateFolder,
  libraryDesktopRead,
  libraryDesktopWrite,
  libraryLayoutRead,
  libraryList,
  libraryRead,
  libraryRoot,
  libraryTrashPurge,
  profilesRead,
  profilesWrite,
  settingsRead,
  settingsWrite,
} from "../ipc/library";
import type { Entry } from "../ipc/library";
import { getSetupStatus } from "../ipc/setup";
import { updateRestart } from "../ipc/updates";
import { isFullscreen, onResized } from "../ipc/window";
import { hasUsableConnection, loadConnections } from "./connections";
import type { Connections } from "./connections";
import Setup from "./Setup";
import Home from "./home/Home";
import HomeButton from "./HomeButton";
import PlusIcon from "./icons/PlusIcon";
import OverflowText from "./primitives/OverflowText";
import NewTabPage from "./NewTabPage";
import SettingsSheet from "./SettingsSheet";
import SearchPanel from "./SearchPanel";
import type { SearchHitTarget } from "./SearchPanel";
import Workspace from "./workspace/Workspace";
import { saveOpenEditorsForRestart } from "./workspace/restart-save";
import { resolveStartingModel } from "./last-model";
import { flushDrafts, loadProfileDrafts } from "./files/drafts";
import { updateProfilesFile } from "./profile-file";
import type { TabOpener } from "./files/open-chat";
import { getCachedChat, getChatFacts } from "./files/chat-facts";
import { conflictMarksForEntries } from "./files/conflicts";
import { orderConflictCopies } from "../core/sync";
import { getChatEntry, resetChatStore, syncChatStore } from "./files/chat-store";
import ExportSheet from "./ExportSheet";
import type { ExportChatRequest } from "./export-target";
import { deleteConflictCopy, keepConflictVersion, migrationRename, renameChatEntry, trashEntries } from "./files/library-ops";
import type { LibraryOpsContext, TrashCloser } from "./files/library-ops";
import { useContextMenu } from "./menu/ContextMenu";
import type { MenuItem } from "./menu/ContextMenu";
import { isMenuKey, isTextInput } from "./menu/ContextMenu";
import StartupOverlay from "./pixels/StartupOverlay";
import { useReducedMotion } from "./brand/ScenePlayer";
import ConfirmDialog from "./menu/ConfirmDialog";
import { startUpdateLoop, useUpdates } from "./updates";
import ProfileSheet from "./ProfileSheet";
import Avatar from "./pixels/Avatar";
import RedrawIcon from "./pixels/RedrawIcon";
import ProfileMenu from "./primitives/ProfileMenu";
import {
  applyAccent,
  applyAppearance,
  applyChatText,
  applyTheme,
  flushPrefs,
  hydratePrefs,
  legacyPrefsSnapshot,
  loadAccent,
  loadAppearance,
  loadChatText,
  loadLastModel,
  loadPaneSizes,
  loadTabsText,
  loadTheme,
  loadWallpaper,
  prefsAreHydrated,
  prefsSnapshot,
  removeLegacyDockLayouts,
  removeLegacyPrefs,
  saveLastModel,
  savePaneSizes,
  saveTabsText,
  saveWallpaper,
  settingsValues,
} from "./prefs";
import type { WallpaperName } from "./prefs";
import type { PaneSizes } from "../core/panes";
import { edgeName, parentOf } from "../core/paths";
import { createFrameQueue } from "./raf-queue";
import type { FindJump } from "./workspace/find-jump";
import { registerAppKeyHandler } from "./app-keys";
import type { AppKeyLike } from "./app-keys";

function tabProject(tab: Tab): string | null {
  if (tab.kind === "new") return null;
  return tabLabel(tab.path, tab.dir);
}

type TabNotice = { kind: "closed"; tab: Tab } | { kind: "busy" } | null;

function tabDisplayName(tab: Tab): string {
  return tab.kind === "new" ? "New tab" : tab.title;
}

async function collectLibrary(): Promise<{
  paths: Set<string>;
  recent: RecentItem[];
  emptyChats: Set<string>;
}> {
  const found = new Set<string>();
  const chats: RecentItem[] = [];
  const emptyChats = new Set<string>();
  async function walk(dir: string): Promise<void> {
    let entries: Entry[];
    try {
      entries = await libraryList(dir);
    } catch {
      return;
    }
    const marks = await conflictMarksForEntries(dir, entries).catch(
      () => new Map<string, { original: string }>(),
    );
    await Promise.all(
      entries.map(async (entry) => {
        const path = edgeName(dir, entry.name);
        if (entry.kind === "folder") {
          await walk(path);
          return;
        }
        found.add(path);
        if (entry.kind === "chat") {
          const facts = await getChatFacts(path, entry.modified, entry.cloud === true);
          const cached = await getCachedChat(path, entry.modified, entry.cloud === true);
          if (cached.chat !== null && cached.chat.messages.length === 0) emptyChats.add(path);
          const mark = marks.get(entry.name);
          chats.push({
            path,
            title: titleFromFileName(entry.name),
            folder: dir,
            lastActivity: entry.modified,
            cents: facts.total.unknownCount > 0 ? null : facts.total.knownCents,
            ...(mark === undefined
              ? {}
              : {
                  conflictCopy: true,
                  conflictOriginalPath: edgeName(dir, mark.original),
                }),
          });
        }
      }),
    );
  }
  await walk("");
  const recent = buildRecent(chats);
  return {
    paths: found,
    recent: orderConflictCopies(
      recent.map((item) => ({ name: item.path, item })),
      (entry) => entry.item.conflictOriginalPath ?? null,
    ).map((entry) => entry.item),
    emptyChats,
  };
}

function dirForActive(state: TabsState): string {
  const active = state.tabs.find((tab) => tab.id === state.activeId);
  if (!active) return "";
  if (active.kind === "chat") return active.dir;
  return "";
}

async function runStage24Migration(): Promise<{
  attempted: boolean;
  migrated: boolean;
  movesDone: Array<{ from: string; to: string }>;
}> {
  let desktopText = "";
  try {
    desktopText = await libraryDesktopRead();
  } catch {
    return { attempted: false, migrated: false, movesDone: [] };
  }
  if (desktopText) return { attempted: false, migrated: false, movesDone: [] };
  const movesDone: Array<{ from: string; to: string }> = [];
  try {
    const rootEntries = await libraryList("");
    const chatsEntry = rootEntries.find(
      (entry) => entry.kind === "folder" && entry.name === CHATS_FOLDER,
    );
    let entries = rootEntries;
    if (chatsEntry) {
      const insideChats = await libraryList(CHATS_FOLDER);
      entries = [
        ...rootEntries,
        ...insideChats.map((entry) => ({ ...entry, dir: CHATS_FOLDER })),
      ];
    }
    let layoutText = "";
    try {
      layoutText = await libraryLayoutRead();
    } catch {
      return { attempted: false, migrated: false, movesDone: [] };
    }
    const plan = planMigration(entries, parseLayout(layoutText));
    if (plan.createChats) await libraryCreateFolder(CHATS_FOLDER);
    for (const move of plan.moves) {
      try {
        await migrationRename(move.from, move.to);
        movesDone.push(move);
      } catch {
        // A clash or a missing file is left for the next listing.
      }
    }
    await libraryDesktopWrite(serializeDesktop(plan.desktop));
    return { attempted: true, migrated: plan.moves.length > 0, movesDone };
  } catch {
    return { attempted: true, migrated: false, movesDone };
  }
}

interface ProfileInput {
  name: string;
  avatar: string;
  root: string;
}

interface AppShellProps {
  profiles: ProfilesFile;
  activeProfile: Profile;
  startupReady: boolean;
  onIntroPicked: (introId: string) => void;
  onSwitchProfile: (id: string) => Promise<void>;
  onCreateProfile: (input: ProfileInput) => Promise<void>;
  onSaveProfile: (id: string, input: ProfileInput) => Promise<void>;
  onDeleteProfile: (id: string) => Promise<void>;
  openNewTabOnStart?: boolean;
  onOpenNewTabConsumed?: () => void;
}

/** The profile session: profiles.json, its active root, and the app shell keyed by profile id. */
export default function App() {
  const reducedMotion = useReducedMotion();
  const fallback = firstProfile("~/Documents/Grapple");
  const [profiles, setProfiles] = useState<ProfilesFile>(fallback);
  const [session, setSession] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [appearanceTick, setAppearanceTick] = useState(0);
  const [setup, setSetup] = useState<{ saveProfiles: boolean } | null>(null);
  const [boot, setBoot] = useState<{ tick: number; fromSetup: boolean; startModel: ModelRef | null }>({
    tick: 0,
    fromSetup: false,
    startModel: null,
  });
  const [openNewTabOnStart, setOpenNewTabOnStart] = useState(false);
  const profilesRef = useRef(profiles);
  profilesRef.current = profiles;

  useLayoutEffect(() => {
    const accent = loadAccent();
    applyAppearance(loadAppearance());
    applyAccent(accent);
    applyTheme(loadTheme(), accent);
    applyChatText(loadChatText());
  }, [appearanceTick]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!boot.fromSetup) {
        let status: { needed: boolean; saveProfiles: boolean } | null = null;
        try {
          status = await getSetupStatus();
        } catch {
          status = null;
        }
        if (cancelled) return;
        if (status?.needed === true) {
          setSetup({ saveProfiles: status.saveProfiles });
          return;
        }
      }
      setSetup(null);
      let file: ProfilesFile | null = null;
      try {
        file = parseProfiles(await profilesRead());
      } catch {
        file = null;
      }
      if (cancelled) return;
      if (file === null) {
        let root = "~/Documents/Grapple";
        try {
          const current = await libraryRoot();
          if (typeof current === "string" && current.length > 0) root = current;
        } catch {
          // The default root stands in when Rust cannot answer.
        }
        const first = firstProfile(root);
        try {
          await profilesWrite(serializeProfiles(first));
        } catch {
          // A read-only config folder still opens the app.
        }
        const legacy = legacyPrefsSnapshot();
        if (Object.keys(legacy).length > 0) {
          try {
            await settingsWrite(
              serializeSettingsFile({ version: 1, values: legacy }),
            );
            removeLegacyPrefs();
          } catch {
            // Leave the legacy keys if the copy failed.
          }
        }
        if (cancelled) return;
        hydratePrefs(prefsAreHydrated() ? prefsSnapshot() : legacy);
        await loadProfileDrafts(first.profiles[0]?.id ?? first.active);
        if (cancelled) return;
        setAppearanceTick((value) => value + 1);
        profilesRef.current = first;
        setProfiles(first);
        // Saved after hydratePrefs, which would otherwise replace it.
        if (boot.startModel !== null) saveLastModel(boot.startModel);
        if (boot.fromSetup) setOpenNewTabOnStart(true);
        setLoaded(true);
        return;
      }
      let settingsText = "";
      try {
        settingsText = await settingsRead();
      } catch {
        settingsText = "";
      }
      if (cancelled) return;
      hydratePrefs(settingsValues(settingsText));
      const activeId =
        file.profiles.find((profile) => profile.id === file.active)?.id ??
        file.profiles[0]?.id ??
        file.active;
      await loadProfileDrafts(activeId);
      if (cancelled) return;
      setAppearanceTick((value) => value + 1);
      profilesRef.current = file;
      setProfiles(file);
      setSession((value) => value + 1);
      // Saved after hydratePrefs, which would otherwise replace it.
      if (boot.startModel !== null) saveLastModel(boot.startModel);
      if (boot.fromSetup) setOpenNewTabOnStart(true);
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [boot.tick]);

  async function switchProfile(id: string): Promise<void> {
    const current = profilesRef.current;
    if (id === current.active) return;
    if (!current.profiles.some((profile) => profile.id === id)) return;
    await flushPrefs();
    await flushDrafts();
    const next = await updateProfilesFile((latest) =>
      latest.profiles.some((profile) => profile.id === id)
        ? { ...latest, active: id }
        : null,
    );
    if (next === null) return;
    let settingsText = "";
    try {
      settingsText = await settingsRead();
    } catch {
      settingsText = "";
    }
    hydratePrefs(settingsValues(settingsText));
    await loadProfileDrafts(id);
    setAppearanceTick((value) => value + 1);
    profilesRef.current = next;
    setProfiles(next);
  }

  async function createProfile(input: ProfileInput): Promise<void> {
    const profile: Profile = { id: crypto.randomUUID(), ...input };
    const added = await updateProfilesFile((latest) => addProfile(latest, profile));
    if (added === null) return;
    const restoreActive = added.active;
    let next = added;
    try {
      // Move the active root briefly so the stage 24 migration prepares the new folder.
      const temporary = await updateProfilesFile((latest) => ({
        ...latest,
        active: profile.id,
      }));
      if (temporary === null) return;
      await runStage24Migration();
      next =
        (await updateProfilesFile((latest) => ({
          ...latest,
          active: restoreActive,
        }))) ?? added;
    } catch (error) {
      await updateProfilesFile((latest) => ({
        ...latest,
        active: restoreActive,
      })).catch(() => null);
      throw error;
    }
    profilesRef.current = next;
    setProfiles(next);
  }

  async function saveProfile(id: string, input: ProfileInput): Promise<void> {
    let activeRootChanged = false;
    const next = await updateProfilesFile(async (latest) => {
      const existing = latest.profiles.find((profile) => profile.id === id);
      if (!existing) return null;
      if (id === latest.active && existing.root !== input.root) {
        activeRootChanged = true;
        await flushPrefs();
        await flushDrafts();
      }
      return updateProfile(latest, id, input);
    });
    if (next === null) return;
    if (activeRootChanged) {
      let settingsText = "";
      try {
        settingsText = await settingsRead();
      } catch {
        settingsText = "";
      }
      hydratePrefs(settingsValues(settingsText));
      setAppearanceTick((value) => value + 1);
      profilesRef.current = next;
      setProfiles(next);
      setSession((value) => value + 1);
      return;
    }
    profilesRef.current = next;
    setProfiles(next);
  }

  async function deleteProfile(id: string): Promise<void> {
    const next = await updateProfilesFile((latest) => removeProfile(latest, id));
    if (!next) return;
    profilesRef.current = next;
    setProfiles(next);
  }

  function rememberIntro(introId: string): void {
    const current = profilesRef.current;
    if (current.lastIntro === introId) return;
    const next = { ...current, lastIntro: introId };
    profilesRef.current = next;
    setProfiles(next);
    void updateProfilesFile((latest) => ({ ...latest, lastIntro: introId })).catch(() => {
      // The intro still plays this launch; the next launch may pick again.
    });
  }

  const activeProfile =
    profiles.profiles.find((profile) => profile.id === profiles.active) ??
    profiles.profiles[0] ??
    fallback.profiles[0]!;

  if (setup !== null) {
    return (
      <div className="app t-window">
        <Setup
          saveProfiles={setup.saveProfiles}
          onComplete={(startModel) => {
            setSetup(null);
            setBoot((current) => ({ tick: current.tick + 1, fromSetup: true, startModel }));
          }}
        />
        {reducedMotion ? null : <StartupOverlay />}
      </div>
    );
  }

  return (
    <AppShell
      key={`${activeProfile.id}:${session}`}
      profiles={profiles}
      activeProfile={activeProfile}
      startupReady={loaded}
      onIntroPicked={rememberIntro}
      onSwitchProfile={switchProfile}
      onCreateProfile={createProfile}
      onSaveProfile={saveProfile}
      onDeleteProfile={deleteProfile}
      openNewTabOnStart={openNewTabOnStart}
      onOpenNewTabConsumed={() => setOpenNewTabOnStart(false)}
    />
  );
}

function AppShell({
  profiles: profilesFile,
  activeProfile,
  startupReady,
  onIntroPicked,
  onSwitchProfile,
  onCreateProfile,
  onSaveProfile,
  onDeleteProfile,
  openNewTabOnStart = false,
  onOpenNewTabConsumed,
}: AppShellProps) {
  const reduced = useReducedMotion();
  const [version, setVersion] = useState<string | null>(null);
  const [state, setState] = useState<TabsState>(() => {
    const parsed = parseTabs(loadTabsText() ?? "");
    return openNewTabOnStart ? newPage(parsed) : parsed;
  });
  const [connections, setConnections] = useState<Connections>({
    anthropic: false,
    openai: false,
    deepseek: false,
    openrouter: false,
    ollamaCloud: false,
    localModels: null,
  });
  const [connectionsLoaded, setConnectionsLoaded] = useState(false);
  const [ready, setReady] = useState(false);
  const [panes, setPanes] = useState<PaneSizes>(() => loadPaneSizes());
  const [menuTabId, setMenuTabId] = useState<string | null>(null);
  const [filesReveal, setFilesReveal] = useState<{ dir: string; token: number } | null>(null);
  const [trashToken, setTrashToken] = useState(0);
  const [trashPurgeFailed, setTrashPurgeFailed] = useState(false);
  const [wallpaper, setWallpaper] = useState<WallpaperName>(() => loadWallpaper());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsMounted, setSettingsMounted] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const [findJump, setFindJump] = useState<(FindJump & { tabId: string }) | null>(null);
  const [findClear, setFindClear] = useState<{ tabId: string; token: number } | null>(null);
  const findReturn = useRef<HTMLElement | null>(null);
  const findToken = useRef(0);
  const findClearToken = useRef(0);
  const [models, setModels] = useState<Record<string, ModelRef>>({});
  const [lastModel, setLastModel] = useState<ModelRef | null>(() => {
    const stored = loadLastModel();
    return stored !== null && stored.provider !== "demo" ? stored : null;
  });
  const [renameTokens, setRenameTokens] = useState<Record<string, number>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: "before" | "after" } | null>(null);
  const [libraryRev, setLibraryRev] = useState(0);
  const [migrationNotice, setMigrationNotice] = useState(false);
  const [recent, setRecent] = useState<RecentItem[]>([]);
  const [layout, setLayout] = useState<Layout>(() => parseLayout(""));
  const [fullscreen, setFullscreen] = useState(false);
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set());
  const [needsIds, setNeedsIds] = useState<Set<string>>(new Set());
  const [unseen, setUnseen] = useState<Set<string>>(new Set());
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [profileSheet, setProfileSheet] = useState<
    { mode: "new" } | { mode: "edit"; id: string } | null
  >(null);
  const [switchConfirm, setSwitchConfirm] = useState<{
    targetId: string;
    title: string;
  } | null>(null);
  const [restartConfirm, setRestartConfirm] = useState(false);
  const [restartError, setRestartError] = useState(false);
  const updates = useUpdates();
  const [tabNotice, setTabNotice] = useState<TabNotice>(null);
  const [exportTarget, setExportTarget] = useState<{
    id: number;
    title: string;
    chat: ChatFile | null;
    threadId?: string;
    error?: string | null;
  } | null>(null);
  const exportIdRef = useRef(0);
  const emptyChatsRef = useRef<Set<string>>(new Set());
  const profile = useRef<HTMLButtonElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const pillQueueRef = useRef<ReturnType<typeof createFrameQueue> | null>(null);
  const pendingPrompts = useRef<Record<string, string>>({});
  const pendingImages = useRef<Record<string, LoadedImage[]>>({});
  const pendingFiles = useRef<Record<string, PendingFile[]>>({});
  const pendingTools = useRef<Record<string, ChatFile["tools"]>>({});
  const pendingEffort = useRef<Record<string, import("../core/effort").EffortLevel>>({});
  const pendingResearch = useRef<Record<string, boolean>>({});
  const wasSettingsOpen = useRef(false);
  const stateRef = useRef(state);
  stateRef.current = state;
  const busy = useRef<Set<string>>(new Set());
  const needs = useRef<Set<string>>(new Set());
  const drafts = useRef<Set<string>>(new Set());
  const unseenRef = useRef<Set<string>>(new Set());
  const pendingUnseen = useRef<Set<string>>(new Set());
  const stopHandlers = useRef<Map<string, () => void>>(new Map());
  const pendingWrites = useRef<Map<string, Set<Promise<void>>>>(new Map());
  const drag = useRef<{ id: string; startX: number; startIndex: number } | null>(null);
  const previousTab = useRef<Record<string, string | null>>({});
  const fileReturn = useRef<Map<string, Exclude<PaneSizes["tab"], "file" | undefined>>>(
    new Map(),
  );
  const lastUsed = useRef<Map<string, number>>(new Map());
  const useTick = useRef(0);

  useEffect(() => {
    let cancelled = false;
    getAppInfo()
      .then((info) => {
        if (!cancelled) setVersion(info.version);
      })
      .catch(() => {
        // No version to show. The shell does not report this.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const accent = loadAccent();
    applyAppearance(loadAppearance());
    applyAccent(accent);
    applyTheme(loadTheme(), accent);
    applyChatText(loadChatText());
  }, []);

  useEffect(() => {
    if (openNewTabOnStart) onOpenNewTabConsumed?.();
    // Consumed once, after the first tabs state has used it.
  }, []);

  useEffect(() => {
    const flush = (): void => {
      void flushDrafts();
    };
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, []);

  useEffect(() => startUpdateLoop(), []);

  useEffect(() => {
    if (settingsOpen || !startupReady) return;
    let cancelled = false;
    void (async () => {
      const next = await loadConnections();
      if (cancelled) return;
      const model = await resolveStartingModel(loadLastModel(), next);
      if (cancelled) return;
      setConnections(next);
      setConnectionsLoaded(true);
      setLastModel(model);
    })();
    return () => {
      cancelled = true;
    };
  }, [settingsOpen, startupReady]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    const update = (): void => {
      void isFullscreen().then((value) => {
        if (!cancelled) setFullscreen(value);
      });
    };
    const queue = createFrameQueue(update);
    update();
    void onResized(() => queue.schedule()).then((stop) => {
      if (cancelled) stop();
      else unlisten = stop;
    });
    return () => {
      cancelled = true;
      queue.cancel();
      unlisten?.();
    };
  }, []);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void libraryLayoutRead()
      .then((text) => parseLayout(text))
      .catch(() => parseLayout(""))
      .then((next) => {
        if (!cancelled) setLayout(next);
      });
    void syncChatStore(libraryRev);
    return () => {
      cancelled = true;
    };
  }, [ready, libraryRev]);

  useEffect(() => () => resetChatStore(), []);

  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [state.activeId, state.tabs.length]);

  useEffect(() => {
    const tabs = tabsRef.current;
    if (tabs === null) return;
    const paint = (): void => {
      const pill = pillRef.current;
      if (pill === null) return;
      const selected = tabs.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      pill.style.left = `${selected?.offsetLeft ?? 0}px`;
      pill.style.width = `${selected?.offsetWidth ?? 0}px`;
    };
    const queue = createFrameQueue(paint);
    pillQueueRef.current = queue;
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => queue.schedule());
    observer?.observe(tabs);
    const active = tabs.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (active !== null) observer?.observe(active);
    paint();
    return () => {
      observer?.disconnect();
      queue.cancel();
      pillQueueRef.current = null;
    };
  }, [state.activeId, state.tabs.length]);

  const pillMounted = useRef(false);
  useEffect(() => {
    if (!pillMounted.current) {
      pillMounted.current = true;
      return;
    }
    pillQueueRef.current?.schedule();
  }, [state.activeId, state.tabs]);

  useEffect(() => {
    if (state.activeId !== null) {
      useTick.current += 1;
      lastUsed.current.set(state.activeId, useTick.current);
    }
  }, [state.activeId]);

  // Run the one-time alpha migration, then restore the saved tabs, dropping any file that is gone.
  useEffect(() => {
    removeLegacyDockLayouts();
    let cancelled = false;
    const initialTabIds = new Set(stateRef.current.tabs.map((tab) => tab.id));
    void (async () => {
      const migration = await runStage24Migration();
      const movesDone = migration.movesDone;
      if (migration.attempted) setLibraryRev((value) => value + 1);
      if (cancelled) return;
      setMigrationNotice(migration.migrated);
      const {
        paths: existing,
        recent: loadedRecent,
        emptyChats,
      } = await collectLibrary();
      if (cancelled) return;
      emptyChatsRef.current = emptyChats;
      setRecent(loadedRecent);
      let next = stateRef.current;
      for (const move of movesDone) next = renamePath(next, move.from, move.to);
      for (const tab of [...next.tabs]) {
        if (!initialTabIds.has(tab.id)) continue;
        if (tab.kind === "chat" && tab.path !== null && !existing.has(tab.path)) {
          next = removePath(next, tab.path);
        }
      }
      next = {
        ...next,
        tabs: next.tabs.map((tab): Tab => {
          if (tab.kind !== "chat" || tab.file === undefined) return tab;
          if (tab.file === MEMORY_FILE_PATH || existing.has(tab.file)) return tab;
          const { file: _file, ...rest } = tab;
          return rest;
        }),
      };
      stateRef.current = next;
      setState(next);
      setReady(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  function trackWrite(tabId: string, promise: Promise<void>): void {
    let set = pendingWrites.current.get(tabId);
    if (!set) {
      set = new Set();
      pendingWrites.current.set(tabId, set);
    }
    set.add(promise);
    const remove = (): void => {
      const current = pendingWrites.current.get(tabId);
      if (!current) return;
      current.delete(promise);
      if (current.size === 0) pendingWrites.current.delete(tabId);
    };
    promise.then(remove, remove);
  }

  async function waitForWrites(tabIds: string[]): Promise<void> {
    for (;;) {
      const waiting: Promise<void>[] = [];
      for (const id of tabIds) {
        const set = pendingWrites.current.get(id);
        if (!set) continue;
        for (const promise of set) waiting.push(promise);
      }
      if (waiting.length === 0) return;
      await Promise.allSettled(waiting);
    }
  }

  async function waitForAllWrites(): Promise<void> {
    for (;;) {
      const waiting: Promise<void>[] = [];
      for (const set of pendingWrites.current.values()) {
        for (const promise of set) waiting.push(promise);
      }
      if (waiting.length === 0) return;
      await Promise.allSettled(waiting);
    }
  }

  function tabsInside(paths: string[]): Tab[] {
    return stateRef.current.tabs.filter((tab) => {
      if (tab.kind === "new") return false;
      return paths.some(
        (target) =>
          (tab.path !== null && inside(tab.path, target)) ||
          (tab.path === null && inside(tab.dir, target)),
      );
    });
  }

  function hasStreamingChat(paths: string[]): boolean {
    return tabsInside(paths).some((tab) => busy.current.has(tab.id));
  }

  function closeTabsForTrash(paths: string[]): TrashCloser {
    const current = stateRef.current;
    const matching = tabsInside(paths);
    const busyTab = matching.find((tab) => busy.current.has(tab.id));
    if (busyTab) {
      const title = busyTab.kind === "chat" ? busyTab.title : "New tab";
      return {
        closedTabIds: [],
        refused: `"${title}" is still replying. Move it when the reply is done.`,
      };
    }
    if (matching.length === 0) return { closedTabIds: [], refused: null };
    const ids = new Set(matching.map((tab) => tab.id));
    const tabs = current.tabs.filter((tab) => !ids.has(tab.id));
    let activeId = current.activeId;
    if (activeId !== null && ids.has(activeId)) {
      const index = current.tabs.findIndex((tab) => tab.id === activeId);
      const right = current.tabs.slice(index + 1).find((tab) => !ids.has(tab.id));
      const left = [...current.tabs.slice(0, index)].reverse().find((tab) => !ids.has(tab.id));
      activeId = (right ?? left)?.id ?? null;
    }
    commit({ tabs, activeId });
    return { closedTabIds: [...ids], refused: null };
  }

  function addUnseen(path: string): void {
    if (unseenRef.current.has(path)) return;
    const next = new Set(unseenRef.current).add(path);
    unseenRef.current = next;
    setUnseen(next);
  }

  function clearUnseen(path: string | null): void {
    if (path === null || !unseenRef.current.has(path)) return;
    const next = new Set(unseenRef.current);
    next.delete(path);
    unseenRef.current = next;
    setUnseen(next);
  }

  const busyPaths = useMemo(() => {
    const paths = new Set<string>();
    for (const tab of state.tabs) {
      if (tab.kind === "chat" && tab.path !== null && busyIds.has(tab.id)) paths.add(tab.path);
    }
    return paths;
  }, [state.tabs, busyIds]);

  const needsPaths = useMemo(() => {
    const paths = new Set<string>();
    for (const tab of state.tabs) {
      if (tab.kind === "chat" && tab.path !== null && needsIds.has(tab.id)) paths.add(tab.path);
    }
    return paths;
  }, [state.tabs, needsIds]);

  const busyTab = state.tabs.find((tab) => busyIds.has(tab.id)) ?? null;
  const busyTitle = busyTab?.kind === "chat" ? busyTab.title : "New tab";

  function canExportPath(path: string | null | undefined): boolean {
    if (path === null || path === undefined) return false;
    if (busyPaths.has(path)) return false;
    const entry = getChatEntry(path);
    if (entry !== undefined && entry.loaded && entry.error === null) {
      return entry.chat.messages.length > 0;
    }
    if (emptyChatsRef.current.has(path)) return false;
    return true;
  }

  function openChatExport(request: ExportChatRequest): void {
    const id = ++exportIdRef.current;
    const path = request.path ?? null;
    if (request.chat !== undefined) {
      setExportTarget({
        id,
        title: request.title ?? request.chat.title,
        chat: request.chat,
        ...(request.threadId === undefined ? {} : { threadId: request.threadId }),
      });
      return;
    }
    if (path === null) return;
    const entry = getChatEntry(path);
    const loaded = entry !== undefined && entry.loaded && entry.error === null ? entry.chat : null;
    const title =
      request.title ??
      loaded?.title ??
      titleFromFileName(path.split("/").pop() ?? path);
    let threadId = request.threadId;
    if (threadId === undefined) {
      const tab = stateRef.current.tabs.find(
        (item) => item.kind === "chat" && item.path === path,
      );
      if (tab !== undefined && tab.kind === "chat") threadId = tab.thread;
    }
    if (loaded !== null) {
      setExportTarget({
        id,
        title,
        chat: loaded,
        ...(threadId === undefined ? {} : { threadId }),
      });
      return;
    }
    setExportTarget({
      id,
      title,
      chat: null,
      ...(threadId === undefined ? {} : { threadId }),
    });
    void libraryRead(path).then(
      (text) => {
        if (exportIdRef.current !== id) return;
        const parsed = parseChat(text);
        if (!parsed.ok) {
          setExportTarget((current) =>
            current !== null && current.id === id
              ? { ...current, error: "Grapple couldn't build this page." }
              : current,
          );
          return;
        }
        setExportTarget((current) =>
          current !== null && current.id === id ? { ...current, chat: parsed.chat } : current,
        );
      },
      () => {
        if (exportIdRef.current !== id) return;
        setExportTarget((current) =>
          current !== null && current.id === id
            ? { ...current, error: "Grapple couldn't build this page." }
            : current,
        );
      },
    );
  }

  function closeChatExport(): void {
    exportIdRef.current += 1;
    setExportTarget(null);
  }

  const ops: LibraryOpsContext = {
    bumpLibrary: () => setLibraryRev((value) => value + 1),
    renameTabs: (from, to) => update((current) => renamePath(current, from, to)),
    renameRecent: (from, to) =>
      setRecent((list) => {
        const moved = renameRecent(list, from, to);
        const touched = moved.map((item, index) =>
          list[index]?.path === item.path ? item : { ...item, lastActivity: Date.now() },
        );
        return buildRecent(touched);
      }),
    removeRecent: (path) => setRecent((list) => removeRecent(list, path)),
    closeTabsForTrash,
    waitForWrites,
    hasStreamingChat,
  };

  useEffect(() => {
    if (!ready) return;
    saveTabsText(serializeTabs(state));
  }, [state, ready]);

  useEffect(() => {
    const current = state.tabs.find((tab) => tab.id === state.activeId);
    if (current?.kind === "chat" && current.path !== null) clearUnseen(current.path);
  }, [state.activeId, state.tabs]);

  // The Trash cleans itself on start and every six hours while Grapple runs.
  useEffect(() => {
    let cancelled = false;
    async function purge(): Promise<void> {
      try {
        await libraryTrashPurge(TRASH_RETENTION_DAYS);
        if (!cancelled) setTrashPurgeFailed(false);
      } catch {
        if (!cancelled) setTrashPurgeFailed(true);
      }
    }
    void purge();
    const timer = window.setInterval(() => void purge(), TRASH_PURGE_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Escape, Close or the dimmed area closes the sheet; focus returns to the profile button.
  useEffect(() => {
    if (wasSettingsOpen.current && !settingsOpen) profile.current?.focus();
    wasSettingsOpen.current = settingsOpen;
  }, [settingsOpen]);

  function commit(next: TabsState): void {
    stateRef.current = next;
    setState(next);
  }

  function update(change: (current: TabsState) => TabsState): void {
    commit(change(stateRef.current));
  }

  function setTabDraft(tabId: string, hasDraft: boolean): void {
    if (hasDraft) drafts.current.add(tabId);
    else drafts.current.delete(tabId);
  }

  function limitedTabs(
    next: TabsState,
    before: TabsState,
  ): { state: TabsState; closed: Tab | null; busy: boolean } {
    if (next.tabs.length <= MAX_OPEN_TABS) {
      return { state: next, closed: null, busy: false };
    }
    let tabs = [...next.tabs];
    let closed: Tab | null = null;
    while (tabs.length > MAX_OPEN_TABS) {
      const candidates = tabs
        .map((tab, index) => ({ tab, index }))
        .filter(
          ({ tab }) =>
            tab.id !== next.activeId &&
            !busy.current.has(tab.id) &&
            !needs.current.has(tab.id) &&
            !drafts.current.has(tab.id),
        );
      if (candidates.length === 0) {
        return { state: before, closed: null, busy: true };
      }
      candidates.sort(
        (left, right) =>
          (lastUsed.current.get(left.tab.id) ?? 0) -
            (lastUsed.current.get(right.tab.id) ?? 0) || left.index - right.index,
      );
      const victim = candidates[0]!.tab;
      tabs = tabs.filter((tab) => tab.id !== victim.id);
      closed = victim;
    }
    return { state: { ...next, tabs }, closed, busy: false };
  }

  function applyLimitedTabs(next: TabsState, before: TabsState): TabsState | null {
    const limited = limitedTabs(next, before);
    if (limited.busy) {
      setTabNotice({ kind: "busy" });
      return null;
    }
    setTabNotice(limited.closed === null ? null : { kind: "closed", tab: limited.closed });
    return limited.state;
  }

  function reopenClosedTab(): void {
    const notice = tabNotice;
    if (notice === null || notice.kind !== "closed") return;
    const before = stateRef.current;
    const tab = notice.tab;
    if (before.tabs.some((item) => item.id === tab.id)) {
      setTabNotice(null);
      return;
    }
    const next = applyLimitedTabs(
      { tabs: [...before.tabs, tab], activeId: tab.id },
      before,
    );
    if (next !== null) commit(next);
  }

  const [settingsPage, setSettingsPage] = useState<"general" | "models">("general");
  function openModelSettings(): void {
    openSettings();
    setSettingsPage("models");
  }
  function openSettings(): void {
    setSettingsPage("general");
    setSettingsMounted(true);
    setSettingsOpen(true);
  }

  function closeSettings(): void {
    setSettingsOpen(false);
  }

  function changePanes(next: PaneSizes): void {
    savePaneSizes(next);
    setPanes(next);
  }

  const startingModel = lastModel;
  const noProviderConnected = connectionsLoaded && !hasUsableConnection(connections);

  function rememberModel(model: ModelRef): void {
    saveLastModel(model);
    setLastModel(model);
  }

  function openChatAt(
    path: string,
    newTab: boolean,
    thread?: string,
    find?: { messageId: string; query: string; threadId: string },
  ): string | null {
    if (!path.endsWith(CHAT_FILE_SUFFIX)) {
      openFileAt(path, false);
      return null;
    }
    clearUnseen(path);
    const before = stateRef.current;
    const pageId = before.tabs.find((tab) => tab.id === before.activeId)?.kind === "new"
      ? before.activeId
      : null;
    const activeBusy = busy.current.has(before.activeId ?? "");
    let next = openChat(before, path, { newTab, activeBusy, thread });
    // Leaving a New tab page for a chat that was already open closes the page.
    if (pageId !== null && next.tabs.some((tab) => tab.id === pageId) && next.activeId !== pageId) {
      next = closeTab(next, pageId);
    }
    const limited = applyLimitedTabs(next, before);
    if (limited === null) return null;
    commit(limited);
    if (find !== undefined && limited.activeId !== null) {
      findToken.current += 1;
      setFindJump({
        tabId: limited.activeId,
        messageId: find.messageId,
        query: find.query,
        threadId: find.threadId,
        token: findToken.current,
      });
    }
    return limited.activeId;
  }

  function findBlocked(): boolean {
    return (
      settingsOpen ||
      profileSheet !== null ||
      switchConfirm !== null ||
      document.querySelector(".confirm-backdrop") !== null
    );
  }

  function openFind(): void {
    if (findBlocked()) return;
    findReturn.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFindOpen(true);
  }

  function closeFind(openedResult: boolean): void {
    setFindOpen(false);
    const previous = findReturn.current;
    findReturn.current = null;
    if (!openedResult) previous?.focus?.();
  }

  function toggleFind(): void {
    if (findOpen) {
      closeFind(false);
      return;
    }
    openFind();
  }

  function openSearchChat(path: string, newTab: boolean): void {
    const tabId = openChatAt(path, newTab);
    if (tabId === null) return;
    findClearToken.current += 1;
    setFindClear({ tabId, token: findClearToken.current });
    setFindJump((current) => (current !== null && current.tabId === tabId ? null : current));
  }

  function openSearchHit(path: string, newTab: boolean, target: SearchHitTarget): void {
    openChatAt(
      path,
      newTab,
      target.main ? undefined : target.threadId,
      { messageId: target.messageId, query: target.query, threadId: target.threadId },
    );
  }

  function openFileAt(filePath: string, fromHome: boolean): void {
    const before = stateRef.current;
    let targetId: string | null = null;
    if (fromHome) {
      const folder = parentOf(filePath);
      const candidates = before.tabs.filter(
        (tab): tab is Extract<Tab, { kind: "chat" }> =>
          tab.kind === "chat" && tab.dir === folder,
      );
      let chosen: Extract<Tab, { kind: "chat" }> | undefined;
      let chosenTick = -1;
      for (const tab of candidates) {
        const tick = lastUsed.current.get(tab.id) ?? 0;
        if (tick > chosenTick) {
          chosen = tab;
          chosenTick = tick;
        }
      }
      if (chosen) {
        targetId = chosen.id;
        setTabNotice(null);
        commit({
          ...before,
          activeId: chosen.id,
          tabs: before.tabs.map((tab) =>
            tab.id === chosen.id && tab.kind === "chat" ? { ...tab, file: filePath } : tab,
          ),
        });
      } else {
        const targetDir = folder.length === 0 ? CHATS_FOLDER : folder;
        const created = newChat(before, targetDir);
        const id = created.activeId;
        const candidate: TabsState = {
          ...created,
          tabs: created.tabs.map((tab) =>
            tab.id === id && tab.kind === "chat" ? { ...tab, file: filePath } : tab,
          ),
        };
        const limited = applyLimitedTabs(candidate, before);
        if (limited === null) return;
        targetId = id;
        commit(limited);
      }
    } else {
      const active = before.tabs.find((tab) => tab.id === before.activeId);
      if (!active || active.kind !== "chat") {
        openFileAt(filePath, true);
        return;
      }
      targetId = active.id;
      setTabNotice(null);
      commit({
        ...before,
        tabs: before.tabs.map((tab) =>
          tab.id === active.id && tab.kind === "chat" ? { ...tab, file: filePath } : tab,
        ),
      });
    }
    if (targetId !== null && panes.tab !== "file") {
      fileReturn.current.set(targetId, panes.tab ?? "receipt");
    }
    changePanes({
      ...panes,
      open: true,
      tab: "file",
      fileRight: panes.fileRight ?? PANE_FILE_W,
    });
  }

  function closeFileAt(tabId: string): void {
    const current = stateRef.current;
    const active = current.tabs.find((tab) => tab.id === tabId);
    if (!active || active.kind !== "chat" || active.file === undefined) return;
    commit({
      ...current,
      tabs: current.tabs.map((tab) => {
        if (tab.id !== tabId || tab.kind !== "chat") return tab;
        const { file: _file, ...rest } = tab;
        return rest;
      }),
    });
    const back = fileReturn.current.get(tabId) ?? "receipt";
    fileReturn.current.delete(tabId);
    changePanes({ ...panes, tab: back });
  }

  function newChatAt(
    dir: string,
    prompt?: string,
    images?: LoadedImage[],
    files?: PendingFile[],
    tools?: ChatFile["tools"],
    effort?: import("../core/effort").EffortLevel | null,
    research?: boolean,
  ): void {
    const target = dir.length === 0 ? CHATS_FOLDER : dir;
    const before = stateRef.current;
    const next = newChatFromPage(before, target);
    const limited = applyLimitedTabs(next, before);
    if (limited === null) return;
    if (limited.activeId) {
      if (prompt !== undefined && prompt.trim().length > 0) {
        pendingPrompts.current[limited.activeId] = prompt;
      }
      if (images !== undefined && images.length > 0) {
        pendingImages.current[limited.activeId] = images;
      }
      if (files !== undefined && files.length > 0) {
        pendingFiles.current[limited.activeId] = files;
      }
      if (tools !== undefined) {
        pendingTools.current[limited.activeId] = tools;
      }
      if (effort !== undefined && effort !== null) {
        pendingEffort.current[limited.activeId] = effort;
      }
      if (research === true) {
        pendingResearch.current[limited.activeId] = true;
      }
    }
    commit(limited);
  }

  const opener: TabOpener = {
    openChat: openChatAt,
    openFile: openFileAt,
    newChat: newChatAt,
  };

  async function renameRecentItem(item: RecentItem, title: string): Promise<string | null> {
    const nextName = fileNameForTitle(title) + CHAT_FILE_SUFFIX;
    const index = item.path.lastIndexOf("/");
    const to = index === -1 ? nextName : `${item.path.slice(0, index + 1)}${nextName}`;
    try {
      const renamed = await renameChatEntry(item.path, to, title, ops);
      return renamed.ok ? null : renamed.message;
    } catch {
      return "That name could not be saved.";
    }
  }

  async function trashRecentItem(path: string): Promise<string | null> {
    const result = await trashEntries([path], ops);
    return result.refused ?? result.error;
  }

  async function keepConflictRecent(
    originalPath: string,
    copyPath: string,
    _copyName: string,
  ): Promise<string | null> {
    const result = await keepConflictVersion(originalPath, copyPath, ops);
    return result.ok ? null : (result.message ?? "That version could not be kept.");
  }

  async function deleteConflictRecent(copyPath: string): Promise<string | null> {
    const result = await deleteConflictCopy(copyPath, ops);
    return result.ok ? null : (result.message ?? "That copy could not be moved to Trash.");
  }

  function openNewPage(): void {
    const before = stateRef.current;
    const next = newPage(before);
    const limited = applyLimitedTabs(next, before);
    if (limited === null) return;
    previousTab.current[limited.activeId ?? ""] = before.activeId;
    commit(limited);
  }

  function closePage(id: string): void {
    update((current) => {
      if (current.activeId !== id) return closeTab(current, id);
      const previous = previousTab.current[id] ?? null;
      const next = closeTab(current, id);
      if (previous === null) return { ...next, activeId: null };
      if (next.tabs.some((tab) => tab.id === previous)) return { ...next, activeId: previous };
      return next;
    });
  }

  function closeFromPage(id: string): void {
    update((current) => closeTab(current, id));
  }

  function revealInHome(path: string): void {
    setFilesReveal({ dir: parentOf(path), token: Date.now() });
    setActiveHome();
  }

  function setActiveHome(): void {
    update((current) => ({ ...current, activeId: null }));
  }

  function showTrash(): void {
    setTrashToken((token) => token + 1);
    setActiveHome();
  }

  function closeActive(): void {
    if (state.activeId === null) return;
    update((current) => (current.activeId === null ? current : closeTab(current, current.activeId)));
  }

  function closeOthers(id: string): void {
    update((current) => ({ tabs: current.tabs.filter((tab) => tab.id === id), activeId: id }));
  }

  function closeToRight(id: string): void {
    update((current) => {
      const index = current.tabs.findIndex((tab) => tab.id === id);
      if (index === -1) return current;
      const tabs = current.tabs.slice(0, index + 1);
      const activeId = tabs.some((tab) => tab.id === current.activeId)
        ? current.activeId
        : id;
      return { tabs, activeId };
    });
  }

  function startTitleRename(id: string): void {
    update((current) => ({ ...current, activeId: id }));
    setRenameTokens((current) => ({ ...current, [id]: (current[id] ?? 0) + 1 }));
  }

  function handleTabMenu(id: string): void {
    update((current) => ({ ...current, activeId: id }));
  }

  function setTabBusy(tabId: string, value: boolean): void {
    if (value) busy.current.add(tabId);
    else busy.current.delete(tabId);
    setBusyIds(new Set(busy.current));
    if (!value) {
      const tab = stateRef.current.tabs.find((item) => item.id === tabId);
      if (tab && stateRef.current.activeId !== tab.id) {
        if (tab.kind === "chat" && tab.path !== null) addUnseen(tab.path);
        else if (tab.kind === "chat") pendingUnseen.current.add(tab.id);
      }
    }
  }

  function setTabNeeds(tabId: string, value: boolean): void {
    if (value) needs.current.add(tabId);
    else needs.current.delete(tabId);
    setNeedsIds(new Set(needs.current));
  }

  function stopBusyTabs(): Promise<void> {
    const ids = [...busy.current];
    for (const id of ids) stopHandlers.current.get(id)?.();
    return waitForWrites(ids);
  }

  function requestRestartUpdate(): void {
    setRestartError(false);
    if (busy.current.size > 0) {
      setRestartConfirm(true);
      return;
    }
    void finishRestartUpdate();
  }

  async function finishRestartUpdate(): Promise<void> {
    setRestartConfirm(false);
    await stopBusyTabs();
    const [prefsSaved, draftsSaved, editorsSaved] = await Promise.all([
      flushPrefs(),
      flushDrafts(),
      saveOpenEditorsForRestart(),
    ]);
    await waitForAllWrites();
    if (!prefsSaved || !draftsSaved || !editorsSaved) {
      setRestartError(true);
      return;
    }
    try {
      await updateRestart();
    } catch {
      // Nothing else to do; the app stays open.
    }
  }

  async function pickProfile(id: string): Promise<void> {
    setProfileMenuOpen(false);
    if (id === activeProfile.id) return;
    if (busyTab) {
      setSwitchConfirm({ targetId: id, title: busyTitle });
      return;
    }
    try {
      await onSwitchProfile(id);
    } catch {
      // Staying in this profile is safe when profiles.json cannot be written.
    }
  }

  async function confirmStopAndSwitch(): Promise<void> {
    const pending = switchConfirm;
    setSwitchConfirm(null);
    if (!pending) return;
    await stopBusyTabs();
    try {
      await onSwitchProfile(pending.targetId);
    } catch {
      // The stop still followed its normal rules.
    }
  }

  function editActiveProfile(): void {
    setProfileSheet({ mode: "edit", id: activeProfile.id });
  }

  const tabMenuTarget = state.tabs.find((tab) => tab.id === menuTabId) ?? null;
  const tabItems: MenuItem[] = tabMenuTarget
    ? tabMenuTarget.kind === "new"
      ? [
          { label: "Close", onSelect: () => closeFromPage(menuTabId ?? "") },
          { label: "Close others", onSelect: () => closeOthers(menuTabId ?? "") },
          {
            label: "Close tabs to the right",
            onSelect: () => closeToRight(menuTabId ?? ""),
          },
        ]
      : [
          { label: "Close", onSelect: () => closeFromPage(menuTabId ?? "") },
          { label: "Close others", onSelect: () => closeOthers(menuTabId ?? "") },
          {
            label: "Close tabs to the right",
            onSelect: () => closeToRight(menuTabId ?? ""),
          },
          { separator: true },
          {
            label: "Reveal in Home",
            onSelect: () => {
              const path = tabMenuTarget.kind === "chat" ? tabMenuTarget.path : null;
              if (path !== null) revealInHome(path);
            },
          },
          ...(tabMenuTarget.kind === "chat"
            ? [
                {
                  label: "Rename",
                  onSelect: () => startTitleRename(menuTabId ?? ""),
                },
                {
                  label: "Export…",
                  shortcut: "⇧⌘E",
                  disabled: !canExportPath(tabMenuTarget.path),
                  onSelect: () => {
                    if (tabMenuTarget.path === null) return;
                    openChatExport({
                      path: tabMenuTarget.path,
                      ...(tabMenuTarget.thread === undefined
                        ? {}
                        : { threadId: tabMenuTarget.thread }),
                    });
                  },
                },
              ]
            : []),
        ]
    : [];
  const tabMenu = useContextMenu(tabItems, "Tab menu");
  const homeMenu = useContextMenu([{ label: "New tab", onSelect: openNewPage }], "Home menu");

  function previousOrNext(direction: -1 | 1): void {
    const positions: Array<string | null> = [null, ...state.tabs.map((tab) => tab.id)];
    const at = positions.indexOf(state.activeId);
    const next = positions[at + direction];
    if (next === undefined) return;
    update((current) => ({ ...current, activeId: next }));
  }

  function newChatForActive(): void {
    newChatAt(dirForActive(stateRef.current));
  }

  function handleAppKey(event: AppKeyLike): void {
    if (!(event.metaKey || event.ctrlKey)) return;
    const key = event.key.toLowerCase();
    if (key === "n") {
      event.preventDefault();
      newChatForActive();
      return;
    }
    if (key === "t") {
      event.preventDefault();
      openNewPage();
      return;
    }
    if (key === "k") {
      if (!event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      if (findOpen) {
        closeFind(false);
        return;
      }
      if (findBlocked()) return;
      openFind();
      return;
    }
    if (key === ",") {
      event.preventDefault();
      openSettings();
      return;
    }
    if (key === "w") {
      if (stateRef.current.activeId === null) return;
      event.preventDefault();
      closeActive();
      return;
    }
    if (key === "e" && event.shiftKey) {
      const active = stateRef.current.tabs.find(
        (tab) => tab.id === stateRef.current.activeId,
      );
      if (active === undefined || active.kind !== "chat" || active.path === null) return;
      if (!canExportPath(active.path)) return;
      const activeElement = document.activeElement;
      const target = event.target ?? null;
      if (
        (activeElement instanceof Element && activeElement.closest(".rd-doc") !== null) ||
        (target instanceof Element && target.closest(".rd-doc") !== null)
      ) {
        return;
      }
      event.preventDefault();
      openChatExport({
        path: active.path,
        ...(active.thread === undefined ? {} : { threadId: active.thread }),
      });
      return;
    }
    if (/^[1-9]$/.test(key)) {
      event.preventDefault();
      const index = Number(key) - 1;
      const id = index === 0 ? null : stateRef.current.tabs[index - 1]?.id;
      if (index === 0 || id !== undefined) update((current) => ({ ...current, activeId: id ?? null }));
      return;
    }
    if (event.shiftKey && (key === "[" || key === "{")) {
      event.preventDefault();
      previousOrNext(-1);
      return;
    }
    if (event.shiftKey && (key === "]" || key === "}")) {
      event.preventDefault();
      previousOrNext(1);
    }
  }

  // The listener is bound once; the ref gives it the newest tabs and active tab.
  const appKey = useRef(handleAppKey);
  useEffect(() => {
    appKey.current = handleAppKey;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => appKey.current(event);
    window.addEventListener("keydown", onKeyDown);
    const unregister = registerAppKeyHandler((event) => appKey.current(event));
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      unregister();
    };
  }, []);

  function tabPointerDown(event: React.PointerEvent, tab: Tab): void {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest(".rd-tab-close")) return;
    drag.current = {
      id: tab.id,
      startX: event.clientX,
      startIndex: state.tabs.findIndex((item) => item.id === tab.id),
    };
    const element = event.currentTarget as HTMLElement;
    try {
      element.setPointerCapture?.(event.pointerId);
    } catch {
      // A pointer that already ended cannot be captured.
    }
  }

  function tabPointerMove(event: React.PointerEvent, tab: Tab): void {
    const current = drag.current;
    if (!current || current.id !== tab.id) return;
    const dx = event.clientX - current.startX;
    if (Math.abs(dx) < 6) return;
    setDragId(tab.id);
    const step = Math.round(dx / 90);
    let target = current.startIndex + step;
    target = Math.max(0, Math.min(state.tabs.length - 1, target));
    const at = state.tabs.findIndex((item) => item.id === tab.id);
    if (target !== at) {
      const neighbor = state.tabs[target];
      if (neighbor) setDrop({ id: neighbor.id, side: target > at ? "after" : "before" });
      update((tabsState) => moveTab(tabsState, tab.id, target));
    }
  }

  function endTabDrag(): void {
    drag.current = null;
    setDragId(null);
    setDrop(null);
  }

  const openFiles = state.tabs.flatMap((tab) => {
    if (tab.kind === "new") return [];
    return [...(tab.path === null ? [] : [tab.path]), ...(tab.file === undefined ? [] : [tab.file])];
  });

  const workTabs = useMemo(
    () => state.tabs.filter((tab): tab is Exclude<Tab, { kind: "new" }> => tab.kind !== "new"),
    [state.tabs],
  );

  return (
    <div className="app t-window">
      <header className={fullscreen ? "rd-top is-fullscreen" : "rd-top"} data-tauri-drag-region>
        <span className="rd-lights" data-tauri-drag-region aria-hidden="true" />
        <nav ref={tabsRef} className="rd-tabs" role="tablist" aria-label="Tabs">
          <span ref={pillRef} className="rd-tab-pill" aria-hidden="true" />
          <HomeButton
            selected={state.activeId === null}
            onActivate={setActiveHome}
            onContextMenu={(event) => homeMenu.onContextMenu(event)}
            onKeyDown={(event) => {
              if (isMenuKey(event)) {
                event.preventDefault();
                homeMenu.openForElement(event.currentTarget);
              }
            }}
          />
          {state.tabs.map((tab) => {
            const name = displayTitle(tab);
            const project = tabProject(tab);
            return (
              <div
                key={tab.id}
                ref={tab.id === state.activeId ? activeTabRef : undefined}
                role="tab"
                aria-label={name}
                aria-selected={tab.id === state.activeId}
                tabIndex={0}
                className={["rd-tab", dragId === tab.id ? "is-dragging" : ""]
                  .filter((name) => name.length > 0)
                  .join(" ")}
                data-drop={drop?.id === tab.id ? drop.side : undefined}
                onPointerDown={(event) => tabPointerDown(event, tab)}
                onPointerMove={(event) => tabPointerMove(event, tab)}
                onPointerUp={endTabDrag}
                onPointerCancel={endTabDrag}
                onClick={() => handleTabMenu(tab.id)}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    closeFromPage(tab.id);
                  }
                }}
                onContextMenu={(event) => {
                  if (isTextInput(event.target)) return;
                  event.preventDefault();
                  setMenuTabId(tab.id);
                  tabMenu.openAt(event.clientX, event.clientY);
                }}
                onKeyDown={(event) => {
                  if (isMenuKey(event)) {
                    event.preventDefault();
                    setMenuTabId(tab.id);
                    tabMenu.openForElement(event.currentTarget);
                    return;
                  }
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    handleTabMenu(tab.id);
                  }
                }}
              >
                {tab.id !== state.activeId && needsIds.has(tab.id) ? (
                  <span className="rd-tab-needs" role="img" aria-label="Needs you" />
                ) : null}
                <OverflowText className="rd-tab-title" text={name} />
                {tab.kind === "chat" && project !== null ? (
                  <OverflowText className="rd-tab-proj" text={project} />
                ) : null}
                <button
                  type="button"
                  className="rd-tab-close"
                  aria-label={`Close ${name}`}
                  tabIndex={-1}
                  onClick={(event) => {
                    event.stopPropagation();
                    closeFromPage(tab.id);
                  }}
                >
                  ×
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="rd-plus"
            aria-label="New tab"
            title="New tab ⌘T"
            onClick={openNewPage}
          >
            <PlusIcon />
          </button>
        </nav>
        <span className="rd-spacer" data-tauri-drag-region />
        {updates.state.state === "ready" ? (
          <button
            type="button"
            className="rd-update"
            title={`Grapple ${updates.state.version} is ready`}
            onClick={requestRestartUpdate}
          >
            Restart to update
          </button>
        ) : null}
        <button
          type="button"
          className="rd-find-btn"
          aria-label="Search chats"
          title="Search chats ⌘K"
          onClick={toggleFind}
        >
          <RedrawIcon icon="search-16" />
        </button>
        <button
          ref={profile}
          type="button"
          className="rd-acct"
          aria-label={`Profile: ${activeProfile.name}`}
          aria-haspopup="menu"
          aria-expanded={profileMenuOpen}
          title={activeProfile.name}
          onClick={() => setProfileMenuOpen((open) => !open)}
        >
          <span className="rd-avatar">
            <Avatar id={activeProfile.avatar} scale={1} />
          </span>
        </button>
      </header>
      {restartError ? (
        <div className="rd-notice" role="alert">
          <span>Grapple couldn't save your work, so it didn't restart.</span>
          <button
            type="button"
            className="rd-notice-close"
            aria-label="Dismiss"
            onClick={() => setRestartError(false)}
          >
            ×
          </button>
        </div>
      ) : null}
      {tabNotice !== null ? (
        <div className="rd-notice" role="status">
          {tabNotice.kind === "busy"
            ? "Close a tab to open another."
            : `Closed “${tabDisplayName(tabNotice.tab)}” to stay at ${MAX_OPEN_TABS} tabs.`}
          {tabNotice.kind === "closed" ? (
            <button type="button" className="rd-notice-btn" onClick={reopenClosedTab}>
              Reopen
            </button>
          ) : null}
          <button
            type="button"
            className="rd-notice-close"
            aria-label="Dismiss"
            onClick={() => setTabNotice(null)}
          >
            ×
          </button>
        </div>
      ) : null}

      <div className="content">
        <div className="tab-panel" hidden={state.activeId !== null}>
          <Home
            active={state.activeId === null}
            opener={opener}
            reveal={filesReveal}
            showTrashToken={trashToken}
            startNaming={0}
            trashPurgeFailed={trashPurgeFailed}
            wallpaper={wallpaper}
            onWallpaperChange={(name) => {
              saveWallpaper(name);
              setWallpaper(name);
            }}
            libraryRev={libraryRev}
            ops={ops}
            migrationNotice={migrationNotice}
            onDismissMigrationNotice={() => setMigrationNotice(false)}
            onExportChat={(path) => openChatExport({ path })}
            exportDisabled={(path) => !canExportPath(path)}
          />
        </div>
        {workTabs.map((tab) => (
          <div key={tab.id} className="tab-panel" hidden={tab.id !== state.activeId}>
            <Workspace
              tabId={tab.id}
              kind="chat"
              dir={tab.dir}
              path={tab.path}
              openFile={tab.file ?? null}
              onCloseFile={() => closeFileAt(tab.id)}
              initialThread={tab.thread}
              initialModel={models[tab.id] ?? startingModel}
              noProviderConnected={noProviderConnected}
              active={tab.id === state.activeId}
              opener={opener}
              panes={panes}
              libraryRev={libraryRev}
              layout={layout}
              ops={ops}
              onTrackWrite={(promise) => trackWrite(tab.id, promise)}
              openPaths={openFiles}
              onPanesChange={changePanes}
              onRevealInHome={revealInHome}
              onShowTrash={showTrash}
              onExportChat={openChatExport}
              canExportChat={canExportPath}
              onOpenSettings={openModelSettings}
              onNewChatCommand={newChatForActive}
              onNewTab={openNewPage}
              onOpenSearch={openFind}
              onTabPathChange={(path) => {
                let firstSave = false;
                update((current) => {
                  const found = current.tabs.find((item) => item.id === tab.id);
                  if (!found || found.kind !== "chat") return current;
                  if (found.path === null) {
                    firstSave = true;
                    return {
                      ...current,
                      tabs: current.tabs.map((item) =>
                        item.id === tab.id
                          ? {
                              ...found,
                              path,
                              dir: parentOf(path),
                              title: titleFromFileName(path.split("/").pop() ?? path),
                            }
                          : item,
                      ),
                    };
                  }
                  return renamePath(current, found.path, path);
                });
                if (firstSave) {
                  setLibraryRev((value) => value + 1);
                  if (pendingUnseen.current.has(tab.id)) {
                    pendingUnseen.current.delete(tab.id);
                    if (stateRef.current.activeId !== tab.id) addUnseen(path);
                  }
                }
              }}
              onTitleChange={(title) =>
                update((current) => ({
                  ...current,
                  tabs: current.tabs.map((item) =>
                    item.id === tab.id ? { ...item, title } : item,
                  ),
                }))
              }
              onThreadChange={(thread) =>
                update((current) => ({
                  ...current,
                  tabs: current.tabs.map((item) => {
                    if (item.id !== tab.id || item.kind !== "chat") return item;
                    const nextTab: Tab = { ...item };
                    if (thread !== undefined) nextTab.thread = thread;
                    else delete nextTab.thread;
                    return nextTab;
                  }),
                }))
              }
              onModelChange={(model) =>
                setModels((current) => ({ ...current, [tab.id]: model }))
              }
              onModelChosen={rememberModel}
              onBusyChange={(value) => setTabBusy(tab.id, value)}
              onNeedsYouChange={(value) => setTabNeeds(tab.id, value)}
              onDraftChange={(value) => setTabDraft(tab.id, value)}
              findJump={findJump?.tabId === tab.id ? findJump : null}
              findClear={findClear?.tabId === tab.id ? findClear.token : null}
              onFindJumpDone={(token) =>
                setFindJump((current) =>
                  current !== null && current.token === token ? null : current,
                )
              }
              renameToken={renameTokens[tab.id] ?? 0}
              recent={recent}
              onRecentTouch={(item) => setRecent((list) => touchRecent(list, item))}
              initialPrompt={pendingPrompts.current[tab.id]}
              initialImages={pendingImages.current[tab.id]}
              initialFiles={pendingFiles.current[tab.id]}
              initialTools={pendingTools.current[tab.id]}
              initialEffort={pendingEffort.current[tab.id]}
              initialResearch={pendingResearch.current[tab.id]}
              busyPaths={busyPaths}
              unseenPaths={unseen}
              needsPaths={needsPaths}
              onRegisterStop={(id, stop) => {
                if (stop) stopHandlers.current.set(id, stop);
                else stopHandlers.current.delete(id);
              }}
            />
          </div>
        ))}
        {state.tabs
          .filter((tab) => tab.kind === "new")
          .map((tab) => (
            <div key={tab.id} className="tab-panel" hidden={tab.id !== state.activeId}>
              <NewTabPage
                active={tab.id === state.activeId}
                opener={opener}
                onClose={() => closePage(tab.id)}
                onOpenSettings={openModelSettings}
                onNewChatCommand={newChatForActive}
                onNewTab={openNewPage}
                onOpenSearch={openFind}
                onRevealInHome={revealInHome}
                initialModel={models[tab.id] ?? startingModel}
                noProviderConnected={noProviderConnected}
                onModelChange={(model) => {
                  setModels((current) => ({ ...current, [tab.id]: model }));
                  rememberModel(model);
                }}
                recent={recent}
                layout={layout}
                libraryRev={libraryRev}
                onRenameRecent={renameRecentItem}
                onExportRecent={(path) => openChatExport({ path })}
                exportDisabled={(path) => !canExportPath(path)}
                onTrashRecent={trashRecentItem}
                onKeepConflict={keepConflictRecent}
                onDeleteCopy={deleteConflictRecent}
                onDraftChange={(value) => setTabDraft(tab.id, value)}
                wallpaper={wallpaper}
                busyPaths={busyPaths}
                unseenPaths={unseen}
                needsPaths={needsPaths}
              />
            </div>
          ))}
      </div>

      {exportTarget !== null ? (
        <ExportSheet
          key={exportTarget.id}
          chat={exportTarget.chat}
          {...(exportTarget.threadId === undefined
            ? {}
            : { threadId: exportTarget.threadId })}
          loadError={exportTarget.error ?? null}
          onClose={closeChatExport}
        />
      ) : null}
      {findOpen ? (
        <SearchPanel
          recent={recent}
          onClose={closeFind}
          onOpenChat={openSearchChat}
          onOpenHit={openSearchHit}
        />
      ) : null}
      {tabMenu.menu}
      {homeMenu.menu}
      {settingsMounted ? (
        <SettingsSheet
          open={settingsOpen}
          startPage={settingsPage}
          version={version}
          wallpaper={wallpaper}
          onWallpaperChange={(name) => {
            saveWallpaper(name);
            setWallpaper(name);
          }}
          onClose={closeSettings}
          profileName={activeProfile.name}
          profileAvatar={activeProfile.avatar}
          onEditProfile={() => {
            closeSettings();
            editActiveProfile();
          }}
          onRestartUpdate={requestRestartUpdate}
        />
      ) : null}
      <ProfileMenu
        open={profileMenuOpen}
        onOpenChange={(open) => setProfileMenuOpen(open)}
        anchor={profile.current}
        profiles={profilesFile.profiles}
        activeId={activeProfile.id}
        busy={busyTab !== null}
        onPick={(id) => void pickProfile(id)}
        onStopAndSwitch={() => {
          setProfileMenuOpen(false);
          const target = profilesFile.profiles.find((item) => item.id !== activeProfile.id);
          if (target) setSwitchConfirm({ targetId: target.id, title: busyTitle });
        }}
        onNew={() => {
          setProfileMenuOpen(false);
          setProfileSheet({ mode: "new" });
        }}
        onEdit={() => {
          setProfileMenuOpen(false);
          editActiveProfile();
        }}
        onSettings={() => {
          setProfileMenuOpen(false);
          openSettings();
        }}
      />
      {profileSheet ? (
        <ProfileSheet
          key={
            profileSheet.mode === "new"
              ? "new"
              : `${profileSheet.id}:${activeProfile.id}`
          }
          open
          mode={profileSheet.mode}
          profile={
            profileSheet.mode === "edit"
              ? profilesFile.profiles.find((item) => item.id === profileSheet.id)
              : undefined
          }
          profiles={profilesFile.profiles}
          activeId={activeProfile.id}
          documentsDir={documentsDirForRoot(activeProfile.root)}
          onClose={() => setProfileSheet(null)}
          onCreate={(input) => {
            setProfileSheet(null);
            void onCreateProfile(input).catch(() => {});
          }}
          onSave={(id, input) => {
            setProfileSheet(null);
            void onSaveProfile(id, input).catch(() => {});
          }}
          onDelete={(id) => {
            setProfileSheet(null);
            void onDeleteProfile(id).catch(() => {});
          }}
        />
      ) : null}
      {switchConfirm ? (
        <ConfirmDialog
          title={`A reply is still running in "${switchConfirm.title}". Stop it and switch?`}
          note={null}
          confirmLabel="Stop and switch"
          onCancel={() => setSwitchConfirm(null)}
          onConfirm={() => void confirmStopAndSwitch()}
        />
      ) : null}
      {restartConfirm ? (
        <ConfirmDialog
          title="Restart now?"
          detail="A reply is still running and would stop. If you wait, the update opens the next time you start Grapple."
          note={null}
          cancelLabel="Wait"
          confirmLabel="Restart"
          onCancel={() => setRestartConfirm(false)}
          onConfirm={() => void finishRestartUpdate()}
        />
      ) : null}
      {reduced ? null : (
        <StartupOverlay
          ready={startupReady}
          lastIntro={profilesFile.lastIntro ?? null}
          onIntroPicked={onIntroPicked}
        />
      )}
    </div>
  );
}
