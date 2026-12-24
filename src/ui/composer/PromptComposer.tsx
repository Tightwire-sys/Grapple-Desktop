import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import {
  ANTHROPIC_PDF_MAX_PAGES,
  ANTHROPIC_WEB_SEARCH_USD,
  OPENAI_WEB_SEARCH_USD,
  ATTACH_FILE_MAX_BYTES,
  ATTACH_IMAGE_MAX_BYTES,
  ATTACH_MAX_PER_MESSAGE,
  DEFAULT_MAX_TOKENS,
  OPENROUTER_SEARCH_ENGINES,
  OWN_SEARCH_ENGINES,
  SEARCH_ENGINE_DEFAULT,
} from "../../core/config";
import type { SearchEngine } from "../../core/config";
import { composerFit } from "../../core/composer-fit";
import type { ComposerFit } from "../../core/composer-fit";
import { effortLabel, effortLevelsFor } from "../../core/effort";
import type { EffortCatalog, EffortLevel, OllamaShowInfo } from "../../core/effort";
import { ownEngineOf, searchPriceText, searchPriceUsd } from "../../core/web-search";
import { matchCommands, matchSkills, slashQuery } from "../../core/commands";
import type { SlashCommand, SlashCommandId } from "../../core/commands";
import { buildSkills } from "../../core/skills";
import type { RawSkillEntry, SkillInfo } from "../../core/skills";
import { skillsList } from "../../ipc/skills";
import { loadSearchChoice, loadSkillsOff } from "../prefs";
import {
  extensionOf,
  fileMetaLine,
  isImageExtensionName,
  pendingFileLoaded,
  pendingFileProblem,
  pendingFileRef,
} from "../../core/attachments";
import type { PendingFile } from "../../core/attachments";
import {
  estimateFileTokens,
  estimateImageInputTokens,
  estimateInputCostCents,
  formatCents,
  formatTokenEstimate,
  preSendInputPrice,
} from "../../core/cost";
import { base64ToBytes, bytesToBase64, imageSize, sniffImage } from "../../core/images";
import type { ImageExt } from "../../core/types";
import { maxOutputTokensFor } from "../../core/model-limits";
import { modelButtonName } from "../../core/model-display";
import type { OpenRouterModel } from "../../core/openrouter-models";
import { canUseTools, canUseWebSearch } from "../../core/tools/availability";
import type { LoadedImage, ModelRef } from "../../core/types";
import { canSeeImages } from "../../core/vision";
import type { VisionCatalog } from "../../core/vision";
import { attachmentPick, attachmentPut, attachmentPutPath } from "../../ipc/attachments";
import { ollamaShow } from "../../ipc/ollama";
import { voiceFirstUseTitle } from "../../core/voice";
import { classifyAttachmentFile } from "../files/attachments";
import { fileKind } from "../../core/file-kind";
import MicIcon from "../icons/MicIcon";
import ModelPicker from "../model-picker/ModelPicker";
import MenuSurface from "../primitives/Menu";
import type { MenuItem } from "../primitives/Menu";
import OverflowText from "../primitives/OverflowText";
import Popover from "../primitives/Popover";
import { DeskFileKindIcon } from "../pixels/FileKindIcon";
import IconV2 from "../pixels/IconV2";
import RichEditor from "./RichEditor";
import type { ComposerFormats, RichEditorHandle } from "./RichEditor";
import { useVoice } from "./useVoice";
import { createFrameQueue } from "../raf-queue";
import { useNativeDragDrop, useNativeDragState } from "../files/native-drag";

const EMPTY_FORMATS: ComposerFormats = {
  bold: false,
  italic: false,
  code: false,
  link: false,
  list: false,
  codeBlock: false,
};

const EFFORT_DESCRIPTIONS: Record<EffortLevel, string> = {
  low: "Fastest and cheapest. Fine for chat and quick questions",
  medium: "A balance of depth and cost",
  high: "Thinks hardest. Slower, and uses more tokens",
};

function MicDots() {
  return (
    <span className="rd-mic-dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

function MicWave() {
  return (
    <>
      <span className="rd-mic-level" aria-hidden="true">
        {Array.from({ length: 5 }, (_, index) => (
          <span key={index} className="rd-mic-bar" />
        ))}
      </span>
      <span className="rd-mic-stop" aria-hidden="true" />
    </>
  );
}

export interface SlashActions {
  newChat?: () => void;
  newThread?: () => void;
  newTab?: () => void;
  compact?: () => void;
  export?: () => void;
  search?: () => void;
}

type SlashRow =
  | { kind: "command"; command: SlashCommand }
  | { kind: "skill"; skill: SkillInfo };

interface PromptComposerProps {
  value: string;
  onChange: (markdown: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  placeholder: string;
  ariaLabel?: string;
  model: ModelRef | null;
  onModelChange: (model: ModelRef) => void;
  onModelNameChange?: (name: string) => void;
  onOpenSettings: () => void;
  /** True when no provider has a key or a running local Ollama. */
  noProviderConnected?: boolean;
  streaming?: boolean;
  onStop?: () => void;
  throwLabel?: string;
  throwAriaLabel?: string;
  /** True when this composer's tab is active; focuses the field on activation. */
  focusOnActive?: boolean;
  /** Changes when something else asks the prompt to take focus (for example a new branch). */
  focusToken?: number;
  /** Images waiting to be sent with this message. */
  attachments?: LoadedImage[];
  onAttachmentsChange?: (images: LoadedImage[]) => void;
  /** Files waiting to be sent with this message. */
  files?: PendingFile[];
  onFilesChange?: (files: PendingFile[]) => void;
  /** The chat's folder in the library, for "From this folder…". */
  fromFolder?: string;
  /** An error from outside the composer, such as a missing image in the thread. */
  error?: string | null;
  /** The Tools toggle (only passed by a real chat composer). */
  toolsEnabled?: boolean;
  onToolsChange?: (enabled: boolean) => void;
  /** The Web search pill next to Tools. */
  webEnabled?: boolean;
  onWebChange?: (enabled: boolean) => void;
  /** The Research pill after Web; on for one message, never saved. */
  researchEnabled?: boolean;
  onResearchChange?: (enabled: boolean) => void;
  /** The effort setting for this thread; null or absent means Default. */
  effort?: EffortLevel | null;
  onEffortChange?: (level: EffortLevel | null) => void;
  /** Quoted passages attached to the next message. */
  quotes?: readonly string[];
  onRemoveQuote?: (index: number) => void;
  onToolsAvailableChange?: (available: boolean) => void;
  onVisionAvailableChange?: (canSee: boolean) => void;
  onOllamaInfoChange?: (info: Record<string, OllamaShowInfo>) => void;
  onMaxOutputTokensChange?: (maxTokens: number) => void;
  /** Lets the chat open the composer's model picker for a one-time choice (redo with other model). */
  onRegisterModelPicker?: (open: ((onChoose: (model: ModelRef) => void) => void) | null) => void;
  /** Marks this composer as a collider for the New tab's hanging chain. */
  chainCollider?: boolean;
  /** True when this prompt bar is showing the active chat tab. */
  active?: boolean;
  /** Identifies the chat this prompt bar belongs to. */
  chatKey?: string;
  /** Actions the / commands call; missing ones leave their command out. */
  slash?: SlashActions;
  /** What the locked prompt bar says while a run is going; null when nothing is running. */
  runNote?: string | null;
}

/** Keys that would type, delete, send, format or attach. The rest are the app's own shortcuts. */
function actsOnPromptBar(event: ReactKeyboardEvent): boolean {
  if (event.key === "Enter") return true;
  if (event.metaKey || event.ctrlKey) {
    const key = event.key.toLowerCase();
    return event.shiftKey ? key === "a" : key === "b" || key === "i";
  }
  return event.key.length === 1 || event.key === "Backspace" || event.key === "Delete";
}

/** The stage 16 prompt bar: rich text field, formatting toolbar, model picker and Throw. */
export default function PromptComposer(props: PromptComposerProps) {
  const [composerFocused, setComposerFocused] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [filePickerOpen, setFilePickerOpen] = useState(false);
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [effortOpen, setEffortOpen] = useState(false);
  const [formats, setFormats] = useState<ComposerFormats>(EMPTY_FORMATS);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [openRouterModels, setOpenRouterModels] = useState<OpenRouterModel[]>([]);
  const [ollamaInfo, setOllamaInfo] = useState<Record<string, OllamaShowInfo>>({});
  const ollamaCapabilities = useMemo(
    () =>
      Object.fromEntries(
        Object.entries(ollamaInfo).map(([id, info]) => [id, info.capabilities]),
      ) as Record<string, string[]>,
    [ollamaInfo],
  );
  const [modelPickRequest, setModelPickRequest] = useState<{
    token: number;
    onChoose: (model: ModelRef) => void;
  } | null>(null);
  const modelPickToken = useRef(0);
  const [fitLevel, setFitLevel] = useState<ComposerFit>(0);
  const fitLevelRef = useRef<ComposerFit>(0);
  const editorRef = useRef<RichEditorHandle>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const plusRef = useRef<HTMLButtonElement>(null);
  const [pendingSend, setPendingSend] = useState<{ expected: string; chatKey?: string } | null>(
    null,
  );
  const [moreOpen, setMoreOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const [slashSkills, setSlashSkills] = useState<SkillInfo[]>([]);
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashActive, setSlashActive] = useState(0);
  const [slashComposing, setSlashComposing] = useState(false);
  const [slashPlacement, setSlashPlacement] = useState({ below: false, room: 340 });
  const slashMenuId = `slash-menu-${useId().replace(/:/g, "")}`;
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const slashReadToken = useRef(0);
  const slashReadActive = useRef(false);
  const slashResolvedQuery = useRef<string | null>(null);
  const slashQueryNow = useRef<string | null>(null);
  const slashPreviousOpen = useRef(false);
  const pendingSendRef = useRef<{ expected: string; chatKey?: string } | null>(null);
  const previousOwner = useRef({ active: props.active !== false, chatKey: props.chatKey });
  const disabled = props.disabled === true;
  const streaming = props.streaming === true;
  const locked = streaming;
  const inputDisabled = disabled || locked;
  const nativeDrag = useNativeDragState();
  const dropping =
    !locked &&
    nativeDrag.active &&
    nativeDrag.target?.kind === "prompt" &&
    nativeDrag.target.element === rootRef.current;
  const voice = useVoice({
    onLive: (text, tail) => editorRef.current?.showLive(text, tail),
    onFinal: (text) => editorRef.current?.finishLive(text),
    onFreezeLive: () => editorRef.current?.endLive(),
    onSendReady: () => {
      const expected = editorRef.current?.text() ?? props.value;
      const pending = { expected, chatKey: props.chatKey };
      pendingSendRef.current = pending;
      setPendingSend(pending);
    },
    active: props.active,
    chatKey: props.chatKey,
    disabled: inputDisabled,
  });

  useEffect(() => {
    if (!locked) return;
    setMoreOpen(false);
    if (voice.recording) voice.cancelDictation();
  }, [locked, voice.recording]);

  useEffect(() => {
    const previous = previousOwner.current;
    const current = { active: props.active !== false, chatKey: props.chatKey };
    previousOwner.current = current;
    if (
      previous.chatKey !== current.chatKey ||
      (previous.active && !current.active)
    ) {
      pendingSendRef.current = null;
      setPendingSend(null);
    }
  }, [props.active, props.chatKey]);
  const moreReturnFocus = useRef(false);
  const attachMoreMenu = useCallback(
    (node: HTMLDivElement | null) => {
      moreMenuRef.current = node;
      if (node !== null && moreOpen) {
        const first = node.querySelector<HTMLElement>(
          '[role="menuitemcheckbox"], [role="menuitemradio"]',
        );
        first?.focus();
      }
    },
    [moreOpen],
  );
  useEffect(() => {
    if (!moreOpen && moreReturnFocus.current) {
      moreReturnFocus.current = false;
      rootRef.current?.querySelector<HTMLButtonElement>("button.rd-more")?.focus();
    }
  }, [moreOpen]);

  const attachments = props.attachments ?? [];
  const files = props.files ?? [];
  const catalog = useMemo<VisionCatalog>(
    () => ({ openRouterModels, ollamaCapabilities }),
    [openRouterModels, ollamaCapabilities],
  );
  const vision =
    props.model === null
      ? { canSee: false, reason: "Pick a model first." }
      : canSeeImages(props.model, catalog);
  const toolAvailability =
    props.model === null
      ? { canUse: false, reason: "Pick a model to use tools." }
      : canUseTools(props.model, { openRouterModels, ollamaCapabilities });
  const webAvailability = canUseWebSearch(props.model, { openRouterModels, ollamaCapabilities });
  const searchChoice = loadSearchChoice();
  const ownSearchEngine = ownEngineOf(searchChoice);
  const searchEngine: SearchEngine = ownSearchEngine === null ? (searchChoice as SearchEngine) : SEARCH_ENGINE_DEFAULT;
  const webPrice =
    props.model?.provider === "anthropic"
      ? ANTHROPIC_WEB_SEARCH_USD
      : props.model?.provider === "openai"
        ? OPENAI_WEB_SEARCH_USD
        : searchPriceUsd("openrouter", searchEngine);
  const webPerResult =
    props.model?.provider === "openrouter"
      ? OPENROUTER_SEARCH_ENGINES[searchEngine].usdPerResult
      : 0;
  const webPriceText =
    webPerResult > 0
      ? `$${searchPriceText(webPrice)} a search plus $${searchPriceText(webPerResult)} per result`
      : `$${searchPriceText(webPrice)} a search`;
  const providerCanSearch =
    props.model?.provider === "anthropic" ||
    props.model?.provider === "openai" ||
    props.model?.provider === "openrouter";
  const webTitle = !webAvailability.canUse
    ? (webAvailability.reason ?? "This model can't use tools.")
    : ownSearchEngine !== null
      ? `Let the model search the web with your ${OWN_SEARCH_ENGINES[ownSearchEngine].label} key, and open links.`
      : providerCanSearch
        ? `Let the model search the web. ${webPriceText}, shown in the receipt.`
        : "Let the model open links. Choose your own search key in Settings to search.";

  const maxOutputTokens =
    props.model === null
      ? DEFAULT_MAX_TOKENS
      : maxOutputTokensFor(props.model, openRouterModels);

  useEffect(() => {
    props.onToolsAvailableChange?.(toolAvailability.canUse);
  }, [toolAvailability.canUse, props.onToolsAvailableChange]);

  useEffect(() => {
    props.onVisionAvailableChange?.(vision.canSee);
  }, [vision.canSee, props.onVisionAvailableChange]);

  useEffect(() => {
    props.onOllamaInfoChange?.(ollamaInfo);
  }, [ollamaInfo, props.onOllamaInfoChange]);

  useEffect(() => {
    props.onMaxOutputTokensChange?.(maxOutputTokens);
  }, [maxOutputTokens, props.onMaxOutputTokensChange]);

  useEffect(() => {
    props.onRegisterModelPicker?.((onChoose) => {
      modelPickToken.current += 1;
      setModelPickRequest({ token: modelPickToken.current, onChoose });
    });
    return () => props.onRegisterModelPicker?.(null);
  });


  const researchBlocked = attachments.length > 0 || files.length > 0;
  const research =
    props.researchEnabled === true && !researchBlocked && toolAvailability.canUse;
  const modelKey = `${props.model?.provider ?? ""}:${props.model?.id ?? ""}`;
  const toolsShown = props.onToolsChange !== undefined;
  const webShown = props.onWebChange !== undefined;
  const researchShown = props.onResearchChange !== undefined;
  const streamingForFit = props.streaming === true;
  const effortCatalog = useMemo<EffortCatalog>(
    () => ({ openRouterModels, ollama: ollamaInfo }),
    [openRouterModels, ollamaInfo],
  );
  const effortInfo =
    props.model === null ? null : effortLevelsFor(props.model, effortCatalog);
  const currentEffort: EffortLevel | null =
    props.effort !== undefined &&
    props.effort !== null &&
    effortInfo !== null &&
    effortInfo.levels.includes(props.effort)
      ? props.effort
      : null;

  useLayoutEffect(() => {
    const row = rowRef.current;
    const parent = row?.parentElement ?? null;
    if (row === null || parent === null) return;
    let lastAvailable: number | null = null;
    function neededWidth(): number {
      const gap = Number.parseFloat(getComputedStyle(row!).columnGap) || 0;
      let total = 0;
      let count = 0;
      for (const child of Array.from(row!.children)) {
        if (!(child instanceof HTMLElement || child instanceof SVGElement)) continue;
        const style = getComputedStyle(child);
        if (style.display === "none" || style.visibility === "hidden") continue;
        total += child.getBoundingClientRect().width;
        count += 1;
      }
      return total + Math.max(0, count - 1) * gap;
    }
    function measure(force: boolean): void {
      if (row === null) return;
      const available = row.clientWidth || parent!.clientWidth;
      if (!force && lastAvailable !== null && Math.abs(available - lastAvailable) < 1) return;
      lastAvailable = available;
      row.setAttribute("data-measuring", "");
      const widths: number[] = [];
      for (let level = 0; level <= 5; level += 1) {
        row.setAttribute("data-fit", String(level));
        widths.push(neededWidth());
      }
      row.removeAttribute("data-measuring");
      const next = composerFit(available, widths);
      row.setAttribute("data-fit", String(next));
      if (fitLevelRef.current !== next) {
        fitLevelRef.current = next;
        setFitLevel(next);
      }
    }
    measure(true);
    if (typeof ResizeObserver === "undefined") return;
    const queue = createFrameQueue(() => measure(false));
    const observer = new ResizeObserver(() => queue.schedule());
    observer.observe(parent);
    return () => {
      observer.disconnect();
      queue.cancel();
    };
  }, [
    modelKey,
    streamingForFit,
    toolsShown,
    webShown,
    researchShown,
    props.attachments,
    props.files,
    effortInfo !== null,
    currentEffort,
    voice.phase,
    String(voice.progress).length,
  ]);

  useEffect(() => {
    const model = props.model;
    if (model === null) return;
    if (model.provider !== "ollama" && model.provider !== "ollama-cloud") return;
    if (typeof ollamaShow !== "function") return;
    let cancelled = false;
    const id = model.id;
    void ollamaShow(id)
      .then((info) => {
        if (!cancelled) {
          setOllamaInfo((current) => ({ ...current, [id]: info }));
        }
      })
      .catch(() => {
        // Unknown capabilities keep the image button disabled with its reason.
      });
    return () => {
      cancelled = true;
    };
  }, [props.model]);

  function changeAttachments(next: LoadedImage[]): void {
    props.onAttachmentsChange?.(next);
  }

  function changeFiles(next: PendingFile[]): void {
    props.onFilesChange?.(next);
  }

  function focusEditor(): void {
    const editor = editorRef.current;
    if (!editor) return;
    editor.element()?.focus();
    editor.focus();
  }

  async function addBase64Items(
    items: Array<{ name: string; base64: string; libraryPath?: string; pasted?: boolean }>,
  ): Promise<void> {
    if (locked) return;
    let currentImages = [...attachments];
    let currentFiles = [...files];
    let error: string | null = null;
    for (const item of items) {
      if (currentImages.length + currentFiles.length >= ATTACH_MAX_PER_MESSAGE) {
        error = "Up to 10 files per message.";
        continue;
      }
      const clean = item.base64.replace(/\s+/g, "");
      if (clean.length % 4 === 0) {
        const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
        if ((clean.length / 4) * 3 - padding > ATTACH_FILE_MAX_BYTES) {
          error = isImageExtensionName(item.name)
            ? "This image is over 20 MB."
            : "This file is over 20 MB.";
          continue;
        }
      }
      let bytes: Uint8Array;
      try {
        bytes = base64ToBytes(item.base64);
      } catch {
        error = "Couldn't read that file.";
        continue;
      }
      if (bytes.length > ATTACH_FILE_MAX_BYTES) {
        error = isImageExtensionName(item.name)
          ? "This image is over 20 MB."
          : "This file is over 20 MB.";
        continue;
      }
      const imageType = sniffImage(bytes);
      if (imageType !== null) {
        if (bytes.length > ATTACH_IMAGE_MAX_BYTES) {
          error = "This image is over 20 MB.";
          continue;
        }
        const size = imageSize(bytes);
        if (size === null) {
          error = "Couldn't read that image.";
          continue;
        }
        try {
          const put = await attachmentPut(item.base64);
          currentImages = [
            ...currentImages,
            {
              sha256: put.sha256,
              ext: imageType.ext,
              mediaType: imageType.mediaType,
              bytes: put.bytes,
              name: item.name || "Pasted image",
              width: size.width,
              height: size.height,
              base64: item.base64,
              ...(item.libraryPath === undefined
                ? {}
                : { libraryPath: item.libraryPath }),
              ...(item.pasted === true ? { pasted: true } : {}),
            },
          ];
          changeAttachments(currentImages);
        } catch (failure: unknown) {
          const value = failure as { kind?: unknown; message?: unknown };
          if (value?.kind === "bad_attachment" && typeof value.message === "string") {
            error = value.message;
          } else {
            error = "Couldn't attach that image.";
          }
        }
        continue;
      }
      try {
        const classified = await classifyAttachmentFile({
          name: item.name || "Pasted file",
          base64: item.base64,
          ...(item.libraryPath === undefined ? {} : { libraryPath: item.libraryPath }),
          ...(item.pasted === true ? { pasted: true } : {}),
        });
        let file = classified.file;
        if (classified.sendable && file.storedExt !== undefined) {
          try {
            const put = await attachmentPut(item.base64, file.storedExt);
            file = { ...file, sha256: put.sha256, bytes: put.bytes };
          } catch (failure: unknown) {
            const value = failure as { kind?: unknown; message?: unknown };
            if (value?.kind === "bad_attachment" && typeof value.message === "string") {
              error = value.message;
            } else {
              error = "Couldn't attach that file.";
            }
            continue;
          }
        }
        currentFiles = [...currentFiles, file];
        changeFiles(currentFiles);
      } catch {
        error = "Couldn't read that file.";
      }
    }
    setAttachError(error);
  }

  async function addFiles(fileList: File[], pasted: boolean): Promise<void> {
    if (locked) return;
    setAttachError(null);
    const items: Array<{ name: string; base64: string; pasted?: boolean }> = [];
    try {
      for (const file of fileList) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const isImage =
          isImageExtensionName(file.name) || (file.type ?? "").startsWith("image/");
        const name = pasted
          ? isImage
            ? "Pasted image"
            : file.name || "Pasted file"
          : file.name || "Pasted file";
        items.push({
          name,
          base64: bytesToBase64(bytes),
          ...(pasted ? { pasted: true } : {}),
        });
      }
    } catch {
      setAttachError("Couldn't read that file.");
      return;
    }
    await addBase64Items(items);
  }

  async function addDroppedPaths(paths: string[]): Promise<void> {
    if (locked) return;
    setAttachError(null);
    const currentImages = [...attachments];
    const currentFiles = [...files];
    const pendingImages: LoadedImage[] = [];
    const pendingFiles: PendingFile[] = [];
    let error: string | null = null;
    let folderBlocked = false;
    for (const source of paths) {
      if (
        currentImages.length +
          currentFiles.length +
          pendingImages.length +
          pendingFiles.length >=
        ATTACH_MAX_PER_MESSAGE
      ) {
        error = "Up to 10 files per message.";
        continue;
      }
      let put;
      try {
        put = await attachmentPutPath(source);
      } catch (failure: unknown) {
        const value = failure as { kind?: unknown; message?: unknown };
        const message =
          value?.kind === "bad_attachment" && typeof value.message === "string"
            ? value.message
            : failure instanceof Error && failure.message.length > 0
              ? failure.message
              : "Couldn't read that file.";
        if (message === "Folders go into the project: drop them on the file list.") {
          folderBlocked = true;
          error = message;
          break;
        }
        if (message.startsWith("Grapple can't read ")) {
          const name = source.split(/[\\/]/).pop() || "Dropped file";
          pendingFiles.push({
            name,
            bytes: 0,
            ext: extensionOf(name) || "file",
            kind: "bad",
            reason: message,
          });
          continue;
        }
        error = message;
        continue;
      }
      const name = put.name || source.split(/[\\/]/).pop() || "Dropped file";
      let bytes: Uint8Array;
      try {
        bytes = base64ToBytes(put.base64);
      } catch {
        error = "Couldn't read that file.";
        continue;
      }
      const imageType = sniffImage(bytes);
      if (imageType !== null) {
        const size = imageSize(bytes);
        if (size === null) {
          error = "Couldn't read that image.";
          continue;
        }
        pendingImages.push({
          sha256: put.sha256,
          ext: imageType.ext as ImageExt,
          mediaType: imageType.mediaType,
          bytes: put.bytes,
          name,
          width: size.width,
          height: size.height,
          base64: put.base64,
        });
        continue;
      }
      try {
        const classified = await classifyAttachmentFile({ name, base64: put.base64 });
        let file = classified.file;
        if (classified.sendable) {
          file = { ...file, sha256: put.sha256, bytes: put.bytes };
        }
        pendingFiles.push(file);
      } catch {
        error = "Couldn't read that file.";
      }
    }
    if (folderBlocked) {
      setAttachError(error);
      return;
    }
    if (pendingImages.length > 0) changeAttachments([...currentImages, ...pendingImages]);
    if (pendingFiles.length > 0) changeFiles([...currentFiles, ...pendingFiles]);
    setAttachError(error);
  }

  useNativeDragDrop((drop) => {
    if (locked) return;
    if (
      drop.target?.kind !== "prompt" ||
      drop.target.element !== rootRef.current
    ) {
      return;
    }
    focusEditor();
    void addDroppedPaths(drop.paths);
  });

  async function pickFiles(fromFolder?: string): Promise<void> {
    if (locked) return;
    setAttachError(null);
    setFilePickerOpen(true);
    try {
      const picked =
        fromFolder === undefined ? await attachmentPick() : await attachmentPick(fromFolder);
      await addBase64Items(
        picked.files.map((file) => ({
          name: file.name,
          base64: file.base64,
          ...(file.libraryPath === undefined || file.libraryPath === null
            ? {}
            : { libraryPath: file.libraryPath }),
        })),
      );
      if (picked.errors.length > 0) setAttachError(picked.errors[0] ?? null);
    } catch (failure: unknown) {
      const value = failure as { kind?: unknown; message?: unknown };
      if (value?.kind === "bad_attachment" && typeof value.message === "string") {
        setAttachError(value.message);
      } else if (value?.kind !== "no_app") {
        setAttachError("Couldn't open the file picker.");
      }
    } finally {
      setFilePickerOpen(false);
      focusEditor();
    }
  }

  function removeAttachment(index: number): void {
    setAttachError(null);
    changeAttachments(attachments.filter((_, at) => at !== index));
  }

  function removeFile(index: number): void {
    setAttachError(null);
    changeFiles(files.filter((_, at) => at !== index));
  }

  function focusWithin(node: Node | null): boolean {
    if (node === null || !(node instanceof Element)) return false;
    return Boolean(rootRef.current?.contains(node) || node.closest(".t-popover"));
  }

  useEffect(() => {
    function onFocusIn(event: FocusEvent): void {
      setComposerFocused(focusWithin(event.target as Node | null));
    }
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  useEffect(() => {
    if (pickerOpen || filePickerOpen || fileMenuOpen) return;
    if (!focusWithin(document.activeElement)) setComposerFocused(false);
  }, [pickerOpen, filePickerOpen, fileMenuOpen]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    return editor.subscribeFormats(setFormats);
  }, []);

  useEffect(() => {
    if (!props.focusOnActive) return;
    const active = document.activeElement;
    if (active instanceof Element && !focusWithin(active)) {
      if (active.closest(".rd-right")) return;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable) ||
        active.closest("[contenteditable='true']") !== null
      ) {
        return;
      }
    }
    const editor = editorRef.current;
    if (!editor) return;
    editor.element()?.focus();
    editor.focus();
  }, [props.focusOnActive, props.focusToken]);

  function formatSelection(action: () => void): void {
    const editor = editorRef.current;
    if (!editor) return;
    action();
    const root = editor.element();
    const focused =
      root !== null && (document.activeElement === root || root.contains(document.activeElement));
    if (!focused) queueMicrotask(() => editor.focus());
  }

  function chooseModel(choice: ModelRef): void {
    props.onModelChange(choice);
    const focusEditorTwice = (): void => {
      editorRef.current?.element()?.focus();
      editorRef.current?.focus();
    };
    focusEditorTwice();
    setTimeout(focusEditorTwice, 0);
  }

  function openModelPicker(): void {
    modelPickToken.current += 1;
    setModelPickRequest({ token: modelPickToken.current, onChoose: chooseModel });
  }

  function chooseEffort(level: EffortLevel | null): void {
    setEffortOpen(false);
    props.onEffortChange?.(level);
  }

  const provider = props.model?.provider ?? null;
  const modelId = props.model?.id ?? null;
  const visionError = attachments.length > 0 && !vision.canSee;
  const visionLabel =
    props.model === null ? "This model" : modelButtonName(props.model, openRouterModels);
  const visionMessage = `${visionLabel} has no image vision. Remove the images or pick another model.`;
  const fileProblems = files
    .map((file) => pendingFileProblem(file, provider))
    .filter((problem): problem is string => problem !== null);
  const fileProblem = fileProblems[0] ?? null;
  const blockedReason = visionError ? visionMessage : fileProblem;
  const errorText = visionError ? visionMessage : (props.error ?? attachError);
  const quotes = props.quotes ?? [];
  const quoteOnly = quotes.length > 0 && props.value.trim().length === 0;
  const voiceProblemText =
    voice.problem === "nothing-sent"
      ? "Couldn’t finish transcribing. Nothing was sent."
      : voice.problem === "check-last-words"
        ? "Couldn’t finish transcribing. Check the last words."
        : voice.problem === "try-again"
          ? "Couldn’t transcribe that. Press the mic to try again."
          : null;

  useEffect(() => {
    if (pendingSend === null) return;
    if (props.active === false) return;
    if (props.chatKey !== pendingSend.chatKey) return;
    if (props.value !== pendingSend.expected) return;
    pendingSendRef.current = null;
    setPendingSend(null);
    const empty =
      props.value.trim().length === 0 &&
      attachments.length === 0 &&
      files.length === 0 &&
      quotes.length === 0;
    if (!empty) submit();
  }, [pendingSend, props.value, props.active, props.chatKey]);

  const query = slashQuery(props.value);
  const dictationActive = voice.recording || voice.transcribing;
  const slashActions: Partial<Record<SlashCommandId, () => void>> = {
    new: props.slash?.newChat,
    thread: props.slash?.newThread,
    tab: props.slash?.newTab,
    model: openModelPicker,
    files: () => {
      if (!disabled) void pickFiles();
    },
    compact: props.slash?.compact,
    export: props.slash?.export,
    search: props.slash?.search,
    settings: props.onOpenSettings,
  };
  const slashCommands =
    query === null
      ? []
      : matchCommands(query).filter((command) => slashActions[command.id] !== undefined);
  const slashSkillMatches = query === null ? [] : matchSkills(query, slashSkills);
  const slashShowsSkills = slashSkillMatches.length > 0;
  const slashCanUseSkills = toolAvailability.canUse && props.toolsEnabled === true;
  const slashSkillNote = !toolAvailability.canUse
    ? "This model can't use skills."
    : "Turn on Tools to use your skills.";
  const slashRowCount =
    slashCommands.length +
    (slashShowsSkills && slashCanUseSkills ? slashSkillMatches.length : 0);
  const slashEligible =
    query !== null &&
    !disabled &&
    !locked &&
    !streaming &&
    !dictationActive &&
    !slashComposing &&
    !slashDismissed;
  const slashOpen = slashEligible && slashRowCount > 0;
  const activeSlash =
    slashRowCount === 0 ? 0 : Math.min(Math.max(slashActive, 0), slashRowCount - 1);
  slashQueryNow.current = query;
  const previousSlashQuery = useRef<string | null>(null);
  useEffect(() => {
    if (previousSlashQuery.current === query) return;
    previousSlashQuery.current = query;
    setSlashActive(0);
  }, [query]);
  useEffect(() => {
    if (!props.value.startsWith("/") && slashDismissed) setSlashDismissed(false);
  }, [props.value, slashDismissed]);
  function readSlashSkills(): void {
    const token = ++slashReadToken.current;
    slashReadActive.current = true;
    setSlashSkills((current) => (current.length === 0 ? current : []));
    void Promise.resolve()
      .then(() => (typeof skillsList === "function" ? skillsList() : []))
      .then((entries) => {
        if (token !== slashReadToken.current) return;
        slashReadActive.current = false;
        slashResolvedQuery.current = slashQueryNow.current;
        const raw = Array.isArray(entries) ? (entries as RawSkillEntry[]) : [];
        setSlashSkills(buildSkills(raw, loadSkillsOff()));
      })
      .catch(() => {
        if (token !== slashReadToken.current) return;
        slashReadActive.current = false;
        slashResolvedQuery.current = slashQueryNow.current;
        setSlashSkills([]);
      });
  }
  useEffect(() => {
    if (!slashEligible) {
      slashReadToken.current += 1;
      slashReadActive.current = false;
      slashResolvedQuery.current = null;
      setSlashSkills((current) => (current.length === 0 ? current : []));
      return;
    }
    readSlashSkills();
  }, [slashEligible]);
  useEffect(() => {
    const wasOpen = slashPreviousOpen.current;
    slashPreviousOpen.current = slashOpen;
    if (wasOpen || !slashOpen || !slashEligible) return;
    if (slashReadActive.current) return;
    if (slashResolvedQuery.current === query) return;
    readSlashSkills();
  }, [slashOpen, slashEligible, query]);
  useEffect(() => {
    if (!slashOpen) return;
    const onDown = (event: Event): void => {
      const target = event.target;
      if (target instanceof Node) {
        if (target instanceof Element && target.closest(".rd-slash") !== null) return;
        if (
          target instanceof Element &&
          target.closest('[contenteditable="true"], textarea, input') !== null
        ) {
          return;
        }
      }
      setSlashDismissed(true);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [slashOpen]);
  useEffect(() => {
    if (!slashOpen) return;
    const menu = slashMenuRef.current;
    if (!menu) return;
    const row = menu.querySelector<HTMLElement>('[data-active]');
    if (!row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight) {
      menu.scrollTop = bottom - menu.clientHeight;
    }
  }, [slashOpen, activeSlash, slashRowCount, slashSkillMatches.length]);
  useLayoutEffect(() => {
    if (!slashOpen) return;
    const measure = (): void => {
      const rect = rootRef.current?.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) {
        setSlashPlacement({ below: false, room: 340 });
        return;
      }
      const above = Math.max(0, rect.top - 8);
      const below = Math.max(0, window.innerHeight - rect.bottom - 8);
      const placeBelow = above < 240 && below > above;
      setSlashPlacement({ below: placeBelow, room: placeBelow ? below : above });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [slashOpen]);

  function slashRowAt(index: number): SlashRow | null {
    if (index < 0) return null;
    const command = slashCommands[index];
    if (command !== undefined) return { kind: "command", command };
    if (!slashShowsSkills || !slashCanUseSkills) return null;
    const skill = slashSkillMatches[index - slashCommands.length];
    return skill === undefined ? null : { kind: "skill", skill };
  }

  function runSlashRow(row: SlashRow): void {
    if (row.kind === "command") {
      const action = slashActions[row.command.id];
      if (action === undefined) return;
      setSlashDismissed(false);
      setSlashActive(0);
      props.onChange("");
      action();
      return;
    }
    setSlashDismissed(false);
    setSlashActive(0);
    props.onChange(`/${row.skill.name} `);
    focusEditor();
  }

  function renderSlashRow(row: SlashRow, index: number) {
    const active = index === activeSlash;
    const rowId = `${slashMenuId}-row-${index}`;
    let name: string;
    let about: string;
    let keyHint = "";
    let title: string | undefined;
    if (row.kind === "command") {
      name = `/${row.command.name}`;
      about = row.command.about;
      keyHint = row.command.key;
    } else {
      name = `/${row.skill.name}`;
      about = row.skill.description;
      title = `${row.skill.name}: ${row.skill.description}`;
    }
    return (
      <div
        key={rowId}
        id={rowId}
        className="rd-slash-row"
        role="option"
        aria-selected={active}
        data-active={active ? "" : undefined}
        title={title}
        onMouseMove={() => {
          if (!active) setSlashActive(index);
        }}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => runSlashRow(row)}
      >
        <span className="rd-slash-name">{name}</span>
        <span className="rd-slash-about">{about}</span>
        {keyHint.length > 0 ? <span className="rd-slash-key">{keyHint}</span> : null}
      </div>
    );
  }

  const expanded =
    props.value.length > 0 ||
    quotes.length > 0 ||
    composerFocused ||
    pickerOpen ||
    filePickerOpen ||
    fileMenuOpen ||
    dropping ||
    attachments.length > 0 ||
    files.length > 0 ||
    errorText !== null ||
    voice.phase !== "idle";
  const micLabel = voice.recording
    ? "Stop recording"
    : voice.transcribing
      ? "Transcribing…"
      : "Record voice memo";
  const micTitle = voice.recording
    ? "Stop recording"
    : voice.transcribing
      ? voice.message !== null
        ? `${voice.message} Transcribing…`
        : "Transcribing…"
      : voice.downloading
        ? `Downloading Whisper ${voice.modelId}`
        : voice.message !== null
          ? voice.message
          : voice.available === true
            ? "Record voice memo"
            : voiceFirstUseTitle(voice.modelId);

  const sendableFiles = files.filter(
    (file) => pendingFileProblem(file, provider) === null && pendingFileRef(file) !== null,
  );
  const totalFiles = attachments.length + sendableFiles.length;
  let attachmentTokens: number | null = 0;
  if (attachments.length > 0) {
    if (provider === null) {
      attachmentTokens = null;
    } else {
      const imageTokens = estimateImageInputTokens(
        provider,
        attachments,
        modelId ?? undefined,
      );
      attachmentTokens = imageTokens;
    }
  }
  if (attachmentTokens !== null) {
    for (const file of sendableFiles) {
      attachmentTokens += estimateFileTokens(
        pendingFileLoaded(file),
        provider ?? "deepseek",
      );
    }
  }
  const openRouterRate =
    props.model !== null && props.model.provider === "openrouter"
      ? (openRouterModels.find((item) => item.id === props.model?.id)?.inUsdPerM ?? null)
      : null;
  let summaryText: string | null = null;
  if (totalFiles > 0) {
    const parts: string[] = [
      `${totalFiles} ${totalFiles === 1 ? "file" : "files"}`,
    ];
    if (attachmentTokens !== null) {
      parts.push(`${formatTokenEstimate(attachmentTokens)} tokens`);
      if (props.model !== null) {
        const price = preSendInputPrice(
          props.model.provider,
          props.model.id,
          openRouterRate,
        );
        if (price.kind === "free") {
          parts.push("free on this model");
        } else if (price.kind === "known") {
          const cents = estimateInputCostCents(attachmentTokens, price);
          if (cents !== null) parts.push(`about ${formatCents(cents)} on this model`);
        }
      }
    }
    summaryText = parts.join(" · ");
  }

  function fileTileSub(file: PendingFile, problem: string | null): string {
    if (problem !== null) return problem;
    const tokens = estimateFileTokens(
      pendingFileLoaded(file),
      provider ?? "deepseek",
    );
    const meta = fileMetaLine(pendingFileLoaded(file));
    const base = `${meta} · ${formatTokenEstimate(tokens)} tokens`;
    if ((file.kind === "pdf" || file.ext === "pdf") && (file.pages ?? 0) > ANTHROPIC_PDF_MAX_PAGES) {
      return `${base} · sent as text`;
    }
    return base;
  }

  function keepEditorFocus(event: ReactMouseEvent<HTMLDivElement>): void {
    const target = event.target;
    if (target instanceof Element && target.closest("input") !== null) return;
    event.preventDefault();
  }

  function handleChange(markdown: string): void {
    voice.clearProblem();
    props.onChange(markdown);
  }

  function canSend(): boolean {
    return !(disabled || quoteOnly || visionError || fileProblem !== null || props.model === null);
  }

  function handleThrow(): void {
    if (streaming) return;
    if (voice.recording) {
      if (!canSend()) return;
      voice.stopAndSend();
      return;
    }
    if (voice.transcribing) {
      if (voice.sendAfter || pendingSendRef.current !== null) return;
      if (!canSend()) return;
      voice.waitToSend();
      return;
    }
    if (voice.sendAfter || pendingSendRef.current !== null) return;
    submit();
  }

  function submit(): void {
    if (!canSend()) return;
    voice.clearProblem();
    props.onSubmit();
  }

  const fileMenuItems: MenuItem[] = [
    {
      label: "From your Mac…",
      shortcut: "⇧⌘A",
      onSelect: () => {
        setFileMenuOpen(false);
        void pickFiles();
      },
    },
    {
      label: "From this folder…",
      onSelect: () => {
        setFileMenuOpen(false);
        void pickFiles(props.fromFolder);
      },
    },
    { separator: true },
    {
      hint: "Images, PDF, Word (.docx), and text or code files. Up to 20 MB each.",
    },
  ];

  const offReason =
    props.noProviderConnected === true
      ? "Connect a model first"
      : props.model === null
        ? "Pick a model first"
        : null;
  const webAbout = !webAvailability.canUse
    ? (webAvailability.reason ?? "This model can't use the web.")
    : `Search the web and open links. ${webPriceText}.`;
  const moreRows = [
    ...(props.onToolsChange !== undefined
      ? [{
          key: "tools", label: "Tools", on: props.toolsEnabled === true && toolAvailability.canUse,
          can: toolAvailability.canUse,
          about: toolAvailability.canUse
            ? "Read, search and edit files in this folder. You approve every change."
            : (toolAvailability.reason ?? "This model can't use tools."),
          flip: () => props.onToolsChange?.(props.toolsEnabled !== true),
        }]
      : []),
    ...(props.onWebChange !== undefined
      ? [{
          key: "web", label: "Web", on: props.webEnabled === true && webAvailability.canUse,
          can: webAvailability.canUse, about: webAbout,
          flip: () => props.onWebChange?.(props.webEnabled !== true),
        }]
      : []),
    ...(props.onResearchChange !== undefined
      ? [{
          key: "research", label: "Research", on: research, can: !researchBlocked && toolAvailability.canUse,
          about: researchBlocked
            ? "Research works with text only for now."
            : toolAvailability.canUse
              ? "Read many sources and write a report. For your next message only."
              : (toolAvailability.reason ?? "This model can't use tools."),
          flip: () => props.onResearchChange?.(props.researchEnabled !== true),
        }]
      : []),
  ];
  const moreOn = moreRows.filter((row) => row.on);
  const moreLabel = `Tools and web: ${moreOn.length === 0 ? "all off" : `${moreOn.map((row) => row.label).join(", ")} on`}`;
  const effortDefaultText =
    effortInfo === null || effortInfo.defaultLabel === null
      ? "Default"
      : `Default (${effortInfo.defaultLabel})`;

  function onMoreMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      moreReturnFocus.current = true;
      setMoreOpen(false);
      return;
    }
    const menu = event.currentTarget;
    const items = [
      ...menu.querySelectorAll<HTMLElement>(
        '[role="menuitemcheckbox"], [role="menuitemradio"]',
      ),
    ];
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (items.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      const current = items.indexOf(document.activeElement as HTMLElement);
      const next =
        current === -1
          ? event.key === "ArrowDown"
            ? 0
            : items.length - 1
          : event.key === "ArrowDown"
            ? (current + 1) % items.length
            : (current - 1 + items.length) % items.length;
      items[next]?.focus();
      return;
    }
    if (event.key === " " || event.key === "Enter") {
      const target =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>(
              '[role="menuitemcheckbox"], [role="menuitemradio"]',
            )
          : null;
      if (target === null || !menu.contains(target)) return;
      event.preventDefault();
      event.stopPropagation();
      if (target.getAttribute("aria-disabled") !== "true") target.click();
    }
  }

  return (
    <div
      ref={rootRef}
      className="t-composer"
      data-empty={props.value.length === 0 ? "" : undefined}
      data-run={locked ? "locked" : undefined}
      data-chain-collider={props.chainCollider ? "true" : undefined}
      data-dropping={dropping ? "true" : undefined}
      onFocus={() => setComposerFocused(true)}
      onBlur={(event) => {
        const next = event.relatedTarget as Node | null;
        if (!focusWithin(next)) setComposerFocused(false);
      }}
      onCompositionStart={() => setSlashComposing(true)}
      onCompositionEnd={() => setSlashComposing(false)}
      onKeyDownCapture={(event) => {
        const inStop =
          event.target instanceof Element && event.target.closest(".rd-send") !== null;
        if (locked && !inStop && actsOnPromptBar(event)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.metaKey || event.ctrlKey) {
          const key = event.key.toLowerCase();
          if (key === "a" && event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            if (!inputDisabled) void pickFiles();
            return;
          }
          if (event.shiftKey) return;
          if (key === "b") {
            event.preventDefault();
            event.stopPropagation();
            if (!inputDisabled) {
              formatSelection(() => editorRef.current?.toggleFormat("bold"));
            }
          } else if (key === "i") {
            event.preventDefault();
            event.stopPropagation();
            if (!inputDisabled) {
              formatSelection(() => editorRef.current?.toggleFormat("italic"));
            }
          }
          return;
        }
        if (event.nativeEvent.isComposing === true || !slashOpen) return;
        if (event.key === "ArrowDown") {
          event.preventDefault();
          event.stopPropagation();
          setSlashActive((current) => {
            const at = Math.min(Math.max(current, 0), slashRowCount - 1);
            return (at + 1) % slashRowCount;
          });
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          event.stopPropagation();
          setSlashActive((current) => {
            const at = Math.min(Math.max(current, 0), slashRowCount - 1);
            return (at - 1 + slashRowCount) % slashRowCount;
          });
          return;
        }
        if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          const row = slashRowAt(activeSlash);
          if (row !== null) runSlashRow(row);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setSlashDismissed(true);
        }
      }}
    >
      <div className="rd-voice-at">
        {voiceProblemText !== null ? (
          <div className="rd-voice-pill" role="status" data-tone="problem">
            {voiceProblemText}
          </div>
        ) : voice.transcribing ? (
          <div className="rd-voice-pill" role="status">
            <MicDots />
            {voice.sendAfter ? (
              <>
                Transcribing, then sending
                <button
                  type="button"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={voice.cancelSend}
                >
                  Don’t send
                </button>
              </>
            ) : (
              "Transcribing"
            )}
          </div>
        ) : null}
      </div>
      {expanded ? (
        <div className="t-composer-head" onMouseDown={keepEditorFocus}>
          <span className="t-rt-tools" role="toolbar" aria-label="Formatting">
            <button
              type="button"
              className="t-rt-tool t-rt-tool--bold"
              aria-label="Bold"
              title="Bold ⌘B"
              aria-pressed={formats.bold}
              disabled={inputDisabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!inputDisabled) {
                  formatSelection(() => editorRef.current?.toggleFormat("bold"));
                }
              }}
            >
              B
            </button>
            <button
              type="button"
              className="t-rt-tool t-rt-tool--italic"
              aria-label="Italic"
              title="Italic ⌘I"
              aria-pressed={formats.italic}
              disabled={inputDisabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!inputDisabled) {
                  formatSelection(() => editorRef.current?.toggleFormat("italic"));
                }
              }}
            >
              I
            </button>
            <button
              type="button"
              className="t-rt-tool"
              aria-label="Bulleted list"
              title="Bulleted list"
              aria-pressed={formats.list}
              disabled={inputDisabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!inputDisabled) {
                  formatSelection(() => editorRef.current?.toggleList());
                }
              }}
            >
              List
            </button>
            <button
              type="button"
              className="t-rt-tool t-rt-tool--mono"
              aria-label="Code block"
              title="Code block"
              aria-pressed={formats.codeBlock}
              disabled={inputDisabled}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                if (!inputDisabled) {
                  formatSelection(() => editorRef.current?.toggleCodeBlock());
                }
              }}
            >
              {"{ }"}
            </button>
          </span>
        </div>
      ) : null}
      {fileMenuOpen ? (
        <MenuSurface
          items={fileMenuItems}
          label="Add files"
          open
          anchor={plusRef.current}
          returnFocusTo={editorRef.current?.element() ?? null}

          onOpenChange={(next) => {
            if (!next) {
              setFileMenuOpen(false);
              focusEditor();
            }
          }}
        />
      ) : null}
      {quotes.map((quoteText, index) => (
        <div className="rd-quote-chip" key={`${index}:${quoteText}`}>
          <span>{quoteText}</span>
          <button
            type="button"
            title="Remove the quote"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onRemoveQuote?.(index)}
          >
            ×
          </button>
        </div>
      ))}
      {attachments.length > 0 || files.length > 0 ? (
        <div className="rd-attach-tray">
          {attachments.map((image, index) => (
            <span className="rd-attach" key={`${image.sha256}-${index}`}>
              <img src={`data:${image.mediaType};base64,${image.base64}`} alt={image.name} />
              <button
                type="button"
                className="rd-attach-x"
                aria-label={`Remove ${image.name}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => removeAttachment(index)}
              >
                ×
              </button>
            </span>
          ))}
          {files.map((file, index) => {
            const problem = pendingFileProblem(file, provider);
            const kind = fileKind(file.name);
            return (
              <span
                className={`rd-attach rd-attach--file${problem === null ? "" : " rd-attach--bad"}`}
                key={`${file.sha256 ?? file.name}-${index}`}
              >
                <span className="rd-attach-icon" data-kind={kind}>
                  <DeskFileKindIcon kind={kind} />
                </span>
                <OverflowText className="rd-attach-name" text={file.name} />
                <span className="rd-attach-sub">{fileTileSub(file, problem)}</span>
                <button
                  type="button"
                  className="rd-attach-x"
                  aria-label={`Remove ${file.name}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => removeFile(index)}
                >
                  ×
                </button>
              </span>
            );
          })}
        </div>
      ) : null}
      {summaryText !== null ? (
        <div className="rd-attach-sum">
          <span>{summaryText}</span>
        </div>
      ) : null}
      {errorText !== null ? (
        <p className="rd-attach-err" role="alert">
          {errorText}
        </p>
      ) : null}
      {streaming && props.runNote ? (
        <p className="rd-run-note" role="status">
          <span className="rd-run-dot" aria-hidden="true" />
          <span>
            {props.runNote}{" "}
            {props.runNote.startsWith("Waiting") ? null : "You can type when it's done."}
          </span>
        </p>
      ) : null}
      {props.noProviderConnected === true ? (
        <div className="rd-voice-note rd-connect-note" role="status">
          <span>Connect a model to start.</span>
          <button
            type="button"
            className="t-btn t-btn--primary"
            onMouseDown={(event) => event.preventDefault()}
            onClick={props.onOpenSettings}
          >
            Connect a model
          </button>
        </div>
      ) : null}
      {slashOpen ? (
        <div
          ref={slashMenuRef}
          id={slashMenuId}
          className="rd-slash"
          role="listbox"
          aria-label="Commands and skills"
          data-side={slashPlacement.below ? "below" : undefined}
          style={{ "--slash-room": `${slashPlacement.room}px` } as CSSProperties}
        >
          {slashCommands.map((command, index) =>
            renderSlashRow({ kind: "command", command }, index),
          )}
          {slashShowsSkills && slashCanUseSkills ? (
            <>
              <div className="rd-slash-label">Skills</div>
              {slashSkillMatches.map((skill, offset) =>
                renderSlashRow({ kind: "skill", skill }, slashCommands.length + offset),
              )}
            </>
          ) : slashShowsSkills ? (
            <p className="rd-slash-note">{slashSkillNote}</p>
          ) : null}
        </div>
      ) : null}
      <div
        className="t-composer-field"
        onMouseDown={(event) => {
          if (locked) return;
          if (event.button !== 0) return;
          if (props.value.length > 0) return;
          const editor = editorRef.current;
          if (!editor) return;
          event.preventDefault();
          editor.focus("start");
        }}
      >
        <RichEditor
          ref={editorRef}
          value={props.value}
          onChange={handleChange}
          onSubmit={handleThrow}
          disabled={inputDisabled}
          placeholder={locked ? "" : props.placeholder}
          ariaLabel={props.ariaLabel ?? "Message"}
          ariaExpanded={slashOpen}
          ariaControls={slashOpen ? slashMenuId : undefined}
          ariaActivedescendant={
            slashOpen ? `${slashMenuId}-row-${activeSlash}` : undefined
          }
          onPasteFiles={(files) => {
            if (!locked) void addFiles(files, true);
          }}
          onDictationEdit={voice.handleUserEdit}
        />
      </div>
      <div ref={rowRef} className="t-composer-row" onMouseDown={keepEditorFocus}>
        <button
          ref={plusRef}
          type="button"
          className="rd-attach-plus"
          aria-label="Add files"
          aria-haspopup="menu"
          aria-expanded={fileMenuOpen}
          title="Add files"
          disabled={inputDisabled}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setFileMenuOpen((open) => !open)}
        />
        <button
          type="button"
          className="t-rt-tool rd-mic"
          data-phase={voice.phase}
          style={{ "--voice": String(voice.level / 5) } as CSSProperties}
          aria-label={micLabel}
          title={micTitle}
          aria-pressed={voice.recording}
          disabled={inputDisabled || voice.downloading || voice.transcribing}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void voice.pressMic()}
        >
          {voice.recording ? (
            <MicWave />
          ) : voice.transcribing ? (
            <MicDots />
          ) : (
            <MicIcon />
          )}
        </button>
        {voice.downloading ? (
          <span className="rd-mic-pct">{voice.progress}%</span>
        ) : null}
        {props.onToolsChange !== undefined ? (
          <button
            type="button"
            className="t-pill rd-tools-toggle"
            aria-pressed={props.toolsEnabled === true}
            disabled={!toolAvailability.canUse || locked}
            title={
              toolAvailability.canUse
                ? `Let the model read, search and edit files in this folder, read PDF and Word text, and save memory. You approve every change.${vision.canSee ? " It can also look at pages and images." : ""}`
                : (toolAvailability.reason ?? "This model can't use tools.")
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onToolsChange?.(props.toolsEnabled !== true)}
          >
            Tools
          </button>
        ) : null}
        {props.onWebChange !== undefined ? (
          <button
            type="button"
            className="t-pill rd-tools-toggle"
            aria-pressed={props.webEnabled === true}
            disabled={!webAvailability.canUse || locked}
            title={webTitle}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onWebChange?.(props.webEnabled !== true)}
          >
            Web
          </button>
        ) : null}
        {props.onResearchChange !== undefined ? (
          <button
            type="button"
            className="t-pill rd-tools-toggle rd-research-toggle"
            aria-pressed={props.researchEnabled === true}
            disabled={
              locked ||
              !toolAvailability.canUse ||
              attachments.length > 0 ||
              files.length > 0
            }
            title={
              attachments.length > 0 || files.length > 0
                ? "Research works with text only for now."
                : !toolAvailability.canUse
                  ? (toolAvailability.reason ?? "This model can't use tools.")
                  : "Research this on the web and write a report with sources. You see the plan and set a limit first."
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onResearchChange?.(props.researchEnabled !== true)}
          >
            Research
          </button>
        ) : null}
        <Popover
          open={moreOpen && !locked}
          onOpenChange={(next) => setMoreOpen(next)}
          initialFocus={false}
          trigger={
            <button
              ref={moreButtonRef}
              type="button"
              className="t-pill rd-more"
              data-on={moreOn.length > 0 ? "" : undefined}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-label={moreLabel}
              title={moreLabel}
              disabled={inputDisabled}
              onMouseDown={(event) => event.preventDefault()}
            >
              <svg width={16} height={16} viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path d="M2 5h6.5M12.5 5H14M2 11h1.5M7.5 11H14" />
                <circle cx="10.5" cy="5" r="2" />
                <circle cx="5.5" cy="11" r="2" />
              </svg>
              {moreOn.length > 0 ? <span>{moreOn.length}</span> : null}
              <span className="rd-more-caret" aria-hidden="true">▾</span>
            </button>
          }
          className={`rd-effort-menu rd-more-menu t-popover${fitLevel >= 4 ? " has-effort" : ""}`}
          ariaLabel="Tools and web"
          side="top"
          align="start"
          sideOffset={8}
        >
          <div role="menu" aria-label="Tools and web" ref={attachMoreMenu} onKeyDown={onMoreMenuKeyDown}>
            {moreRows.map((row) => (
              <button
                key={row.key}
                type="button"
                role="menuitemcheckbox"
                aria-checked={row.on}
                aria-disabled={!row.can}
                onClick={() => (row.can ? row.flip() : undefined)}
              >
                {row.label}
                <small>{row.about}</small>
                <span className="rd-tog" aria-checked={row.on} aria-hidden="true" />
              </button>
            ))}
            {effortInfo !== null ? (
              <div className="rd-more-effort" role="group" aria-label="Effort">
                <span>Effort</span>
                <div>
                  {[null, ...effortInfo.levels].map((level) => (
                    <button
                      key={level ?? "default"}
                      type="button"
                      role="menuitemradio"
                      aria-checked={currentEffort === level}
                      onClick={() => chooseEffort(level)}
                    >
                      {level === null ? effortDefaultText : effortLabel(level)}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        </Popover>
        <ModelPicker
          value={props.model}
          disabled={inputDisabled}
          onNameChange={props.onModelNameChange}
          onOpenChange={setPickerOpen}
          onChoose={chooseModel}
          onOpenRouterModels={setOpenRouterModels}
          onOpenSettings={props.onOpenSettings}
          openRequest={modelPickRequest}
        />
        {effortInfo !== null ? (
          <Popover
            open={effortOpen && !locked}
            onOpenChange={setEffortOpen}
            trigger={
              <button
                type="button"
                className="rd-effort"
                data-level={currentEffort ?? "default"}
                aria-haspopup="menu"
                aria-expanded={effortOpen}
                disabled={inputDisabled}
                onMouseDown={(event) => event.preventDefault()}
              >
                <span className="rd-effort-key">Effort</span>
                <span className="rd-effort-level">
                  {` ${currentEffort === null ? "Default" : effortLabel(currentEffort)}`}
                </span>
                {" ▾"}
              </button>
            }
            className="rd-effort-menu t-popover"
            ariaLabel="Effort"
            side="top"
            align="start"
            sideOffset={8}
          >
            <div role="menu" aria-label="Effort">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={currentEffort === null}
                onClick={() => chooseEffort(null)}
              >
                <span className="tick">{currentEffort === null ? "✓" : ""}</span>
                {effortDefaultText}
                <small>What the model does when nothing is sent</small>
              </button>
              {effortInfo.levels.map((level) => (
                <button
                  key={level}
                  type="button"
                  role="menuitemradio"
                  aria-checked={currentEffort === level}
                  onClick={() => chooseEffort(level)}
                >
                  <span className="tick">{currentEffort === level ? "✓" : ""}</span>
                  {effortLabel(level)}
                  <small>{EFFORT_DESCRIPTIONS[level]}</small>
                </button>
              ))}
              <p className="rd-effort-note">
                Changing effort partway through a chat can make the next reply re-read the chat at
                full price.
              </p>
            </div>
          </Popover>
        ) : null}
        <span className="t-grow" />
        <span className="t-hint" data-reason={offReason === null ? undefined : ""}>
          {offReason ?? "Return to send"}
        </span>
        <button
          type="button"
          className="t-btn t-btn--primary t-throw rd-send"
          aria-label={streaming ? "Stop" : (props.throwAriaLabel ?? "Throw grapple (send)")}
          title={
            streaming
              ? fitLevel >= 2
                ? "Stop"
                : undefined
              : (offReason ?? blockedReason ?? (fitLevel >= 2 ? "Throw grapple" : undefined))
          }
          disabled={
            !streaming &&
            (disabled ||
              quoteOnly ||
              visionError ||
              fileProblem !== null ||
              props.model === null ||
              voice.sendAfter ||
              pendingSend !== null)
          }
          onClick={streaming ? props.onStop : handleThrow}
        >
          <span className="rd-send-face" aria-hidden={streaming ? "true" : undefined}>
            <IconV2 icon="throw-16" overrides={{ A: "currentColor" }} />
            <span className="rd-send-label">{props.throwLabel ?? "Throw"}</span>
          </span>
          <span className="rd-send-face" aria-hidden={streaming ? undefined : "true"}>
            <IconV2 icon="stop-16" overrides={{ A: "currentColor" }} />
            <span className="rd-stop-label">Stop</span>
          </span>
        </button>
      </div>
    </div>
  );
}
