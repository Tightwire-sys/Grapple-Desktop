import {
  Fragment,
  memo,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
} from "react";
import {
  COPY_FEEDBACK_MS,
  TOOL_DIFF_MAX_LINES,
  TOOL_NUDGE_EVERY,
} from "../../core/config";
import { fileMetaLine } from "../../core/attachments";
import { fileKind } from "../../core/file-kind";
import { ABOUT_FILE } from "../../core/chat-file";
import { chatMoveNotice } from "../../core/chat-move";
import type { ChatMovePlan } from "../../core/chat-move";
import {
  sameMessage,
  sameVersions,
  costText,
} from "../../core/chat-panel";
import type { VersionInfo } from "../../core/chat-panel";
import {
  describeError,
  describeErrorFor,
  describeStopForReceipt,
} from "../../core/errors";
import { helperRouteText } from "../../core/helpers/route";
import {
  isLinkedToolPath,
  linkedFolderName,
  linkedWriteTitle,
} from "../../core/links";
import { foldFact } from "../../core/memory";
import { normalizeKeywords } from "../../core/notes";
import { baseName } from "../../core/paths";
import { formatByteSize } from "../../core/format-bytes";
import { replyCopyText } from "../../core/reply-copy";
import { replyNotice } from "../../core/reply-notice";
import { resolveToolPath } from "../../core/tools/paths";
import { mcpInputEntries } from "../../core/mcp";
import { showEscapes } from "../../core/clean";
import { toolLabel } from "../../core/tools/labels";
import { themeModeWarnings, themeWarningText } from "../../core/themes";
import ThemeMini from "../settings/ThemeMini";
import {
  countLines,
  groupCalls,
  helperStateText,
  pendingWriteCount,
  pendingWriteTitle,
  recallStep,
  searchCountText,
  stepCountText,
  stepFlagText,
  stepName,
  stepState,
  stepVerb,
  stepsLabel,
  toolPath,
} from "../../core/tools/steps";
import {
  WEB_SEARCH_STEP_NAME,
  insertCitationMarks,
  isAllowedWebUrl,
  sourceHost,
} from "../../core/web-search";
import type {
  FileRef,
  ImageRef,
  Message,
  ModelRef,
  Receipt,
  ToolCall,
  ToolCallView,
  ToolDiff,
  ToolRound,
  ToolRoundView,
} from "../../core/types";
import type { ToolPermissionDecision } from "../../core/tools/execute";
import { attachmentGet } from "../../ipc/attachments";
import { libraryList } from "../../ipc/library";
import { linkList } from "../../ipc/links";
import { openLink } from "../../ipc/export";
import { loadModelUsage } from "../prefs";
import {
  modelDisplayLabel,
  useOpenRouterModelCatalog,
} from "../model-names";
import OverflowText from "../primitives/OverflowText";
import {
  FolderSmallIcon,
  NoteGlyph,
} from "../icons/FileIcons";
import FileKindIcon, { DeskFileKindIcon } from "../pixels/FileKindIcon";
import HookMark from "../icons/HookMark";
import ImageViewer from "../ImageViewer";
import Markdown from "../Markdown";
import type { MarkdownMark } from "../Markdown";
import DocxView from "./DocxView";
import PdfView from "./PdfView";
import IconV2 from "../pixels/IconV2";
import RedrawIcon from "../pixels/RedrawIcon";
import { useContextMenu } from "../menu/ContextMenu";
import { isMenuKey } from "../menu/ContextMenu";
import {
  copyText,
  useCopyFeedback,
} from "../menu/clipboard";
import { useMetaMeasure } from "./use-meta-measure";
import { ResearchCard, ResearchReportFooter } from "./ResearchCard";
import type { ResearchCardProps } from "./ResearchCard";

function recentRedoModels(own: ModelRef | null): ModelRef[] {
  const out: ModelRef[] = [];
  const seen = new Set<string>();
  const uses = [...loadModelUsage()].reverse();
  for (const use of uses) {
    if (own !== null && use.provider === own.provider && use.id === own.id) continue;
    const key = `${use.provider}:${use.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ provider: use.provider as ModelRef["provider"], id: use.id });
    if (out.length >= 4) break;
  }
  return out;
}

export function FragmentWithBranch(props: { reply: ReactNode; mark: string }) {
  return (
    <>
      {props.reply}
      <div className="rd-branch-mark">{props.mark}</div>
    </>
  );
}

const WRITE_TOOLS = new Set([
  "create_file",
  "create_document",
  "edit_file",
  "update_about",
  "replace_file",
  "remember",
  "save_note",
  "create_theme",
  "save_skill",
]);

const ROW_UNDO_TOOLS = new Set([
  "edit_file",
  "replace_file",
  "update_about",
  "remember",
  "save_note",
  "create_theme",
  "save_skill",
]);

function pendingWritePath(call: ToolCallView, project: string | undefined): string {
  if (call.build !== undefined) return call.build.docPath;
  const raw = toolPath(call);
  if (
    project === undefined ||
    project.length === 0 ||
    call.name === "remember" ||
    call.name === "save_note" ||
    call.name === "create_theme" ||
    call.name === "save_skill"
  ) {
    return raw;
  }
  try {
    return resolveToolPath(project, raw);
  } catch {
    return raw;
  }
}

function ToolIcon({ name, path }: { name: string; path: string }) {
  if (name.startsWith("mcp__")) return <IconV2 icon="model-16" />;
  if (name === WEB_SEARCH_STEP_NAME) return <RedrawIcon icon="search-16" />;
  if (name === "fetch_page") return <FileKindIcon name="page.html" />;
  if (
    name === "remember" ||
    name === "save_note" ||
    name === "create_theme" ||
    name === "save_skill" ||
    name === "recall"
  ) {
    return <IconV2 icon="memory-16" />;
  }
  if (name === "list_files" || name === "search_files") return <IconV2 icon="view-list-16" />;
  if (path === ABOUT_FILE || path.endsWith(`/${ABOUT_FILE}`)) return <NoteGlyph />;
  return <FileKindIcon name={path} />;
}

function ToolDiffLines({ diff }: { diff: ToolDiff }) {
  const shown = diff.lines.slice(0, TOOL_DIFF_MAX_LINES);
  const more = diff.lines.length - shown.length;
  return (
    <pre className="rd-diff">
      {shown.map((line, index) => (
        <span
          key={index}
          className={`rd-diff-line rd-diff-line--${line.kind}`}
        >
          {line.text}
        </span>
      ))}
      {more > 0 ? (
        <span className="rd-diff-line rd-diff-line--more">{`${more} more lines`}</span>
      ) : null}
    </pre>
  );
}

function SkillDiffLines({ diff }: { diff: ToolDiff }) {
  return (
    <pre className="rd-diff rd-diff--wrap">
      {diff.lines.map((line, index) => (
        <span
          key={index}
          className={`rd-diff-line rd-diff-line--${line.kind}`}
        >
          {line.text}
        </span>
      ))}
    </pre>
  );
}

function PendingDocumentViews({ call }: { call: ToolCallView }) {
  const [view, setView] = useState<"source" | "page">("source");
  const [failed, setFailed] = useState(false);
  const bytes = call.build?.bytes;
  const diff = call.diff;
  let page: ReactNode = null;
  if (view === "page" && bytes !== undefined) {
    if (failed) {
      page = (
        <p className="rd-write-page-note">Couldn't show the page. The source is above.</p>
      );
    } else {
      const buffer = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
      page =
        call.build?.format === "pdf" ? (
          <PdfView
            bytes={buffer}
            zoom="fit"
            onFitPercent={() => {}}
            onError={() => setFailed(true)}
          />
        ) : (
          <DocxView
            bytes={buffer}
            zoom="fit"
            onFitPercent={() => {}}
            onError={() => setFailed(true)}
          />
        );
    }
  }
  return (
    <>
      <div className="rd-seg" role="group" aria-label="View">
        <button
          type="button"
          aria-pressed={view === "source"}
          onClick={(event) => {
            event.stopPropagation();
            setView("source");
          }}
        >
          Source
        </button>
        <button
          type="button"
          aria-pressed={view === "page"}
          onClick={(event) => {
            event.stopPropagation();
            setView("page");
          }}
        >
          Page
        </button>
      </div>
      {view === "source"
        ? diff !== undefined
          ? <ToolDiffLines diff={diff} />
          : null
        : <div className="rd-write-page">{page}</div>}
    </>
  );
}

function MadeFileTile({
  call,
  project,
  libraryRev,
  onOpenFile,
  onUndo,
}: {
  call: ToolCallView;
  project: string;
  libraryRev?: number;
  onOpenFile?: (path: string) => void;
  onUndo?: (call: ToolCall) => void;
}) {
  const [missing, setMissing] = useState(call.state === "undone");
  const raw = typeof call.input.path === "string" ? call.input.path : "";
  useEffect(() => {
    if (call.state === "undone") {
      setMissing(true);
      return;
    }
    let cancelled = false;
    try {
      const resolved = resolveToolPath(project, raw);
      const slash = resolved.lastIndexOf("/");
      const dir = slash === -1 ? "" : resolved.slice(0, slash);
      const name = slash === -1 ? resolved : resolved.slice(slash + 1);
      const lookup = isLinkedToolPath(resolved)
        ? linkList(project, dir)
        : libraryList(dir);
      void lookup.then(
        (entries) => {
          if (!cancelled) setMissing(!entries.some((entry) => entry.name === name));
        },
        () => {
          if (!cancelled) setMissing(true);
        },
      );
    } catch {
      setMissing(true);
    }
    return () => {
      cancelled = true;
    };
  }, [call.state, project, raw, libraryRev]);
  const content =
    call.name === "create_file" && typeof call.input.content === "string"
      ? call.input.content
      : null;
  const createdSub = content === null ? "created" : `created, ${countLines(content)} lines`;
  const canUndo = call.state === "done" && !missing && onUndo !== undefined;
  return (
    <div className="rd-made-file" data-missing={missing ? "" : undefined}>
      <span className="rd-made-big">
        {raw === ABOUT_FILE || raw.endsWith(`/${ABOUT_FILE}`) ? (
          <NoteGlyph />
        ) : (
          <FileKindIcon name={raw || "file"} />
        )}
      </span>
      <button
        type="button"
        className="rd-made-name"
        disabled={missing}
        onClick={(event) => {
          event.stopPropagation();
          if (missing) return;
          try {
            onOpenFile?.(resolveToolPath(project, raw));
          } catch {
            // The path was already checked when the file was created.
          }
        }}
      >
        {raw || "file"}
      </button>
      <span className="rd-made-sub">
        {missing ? (
          <span>{call.state === "undone" ? "undone" : "not found"}</span>
        ) : (
          <>
            <span>{createdSub}</span>
            {canUndo ? (
              <button
                type="button"
                className="rd-made-undo"
                onClick={(event) => {
                  event.stopPropagation();
                  onUndo(call as ToolCall);
                }}
              >
                Undo
              </button>
            ) : null}
          </>
        )}
      </span>
    </div>
  );
}

export function VersionSwitcher(props: {
  messageId: string;
  versions: { index: number; count: number; ids: string[] };
  onShowVersion?: (messageId: string) => void;
}) {
  const { versions } = props;
  if (versions.count <= 1) return null;
  const index = versions.index;
  const previous = index > 0 ? versions.ids[index - 1] : undefined;
  const next = index < versions.count - 1 ? versions.ids[index + 1] : undefined;
  return (
    <span
      className="rd-ver"
      aria-label={`Version ${index + 1} of ${versions.count}`}
      onClick={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        aria-label="Previous version"
        disabled={previous === undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (previous !== undefined) props.onShowVersion?.(previous);
        }}
      >
        ‹
      </button>
      {`${index + 1}/${versions.count}`}
      <button
        type="button"
        aria-label="Next version"
        disabled={next === undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (next !== undefined) props.onShowVersion?.(next);
        }}
      >
        ›
      </button>
    </span>
  );
}

interface AssistantMessageProps {
  message: Message;
  receipt: Receipt | undefined;
  namingReceipt?: Receipt;
  modelId?: string;
  modelProvider?: ModelRef["provider"];
  time?: string;
  streaming?: boolean;
  selected?: boolean;
  receiptShown?: boolean;
  onCloseReceipt?: () => void;
  branchedHere?: boolean;
  status?: ReactNode;
  rounds?: ReadonlyArray<ToolRound | ToolRoundView>;
  allowWritesInChat?: boolean;
  allowedForChatCallId?: string | null;
  movePlan?: ChatMovePlan | null;
  project?: string;
  libraryRev?: number;
  marks?: readonly MarkdownMark[];
  versions?: VersionInfo;
  onShowVersion?: (messageId: string) => void;
  canRedo?: boolean;
  onRedo?: (model: ModelRef) => void;
  onRedoOther?: () => void;
  onDecideWrite?: (callId: string, decision: ToolPermissionDecision) => void;
  onUndo?: (call: ToolCall) => void;
  onOpenFile?: (path: string) => void;
  onRevealFolder?: (path: string) => void;
  onSelect: () => void;
  onBranch?: () => void;
  onOpenHelper?: (threadId: string) => void;
  onOpenSettings: () => void;
  research?: ResearchCardProps | null;
}

function sameAssistantProps(left: AssistantMessageProps, right: AssistantMessageProps): boolean {
  return (
    sameMessage(left.message, right.message) &&
    left.receipt === right.receipt &&
    left.namingReceipt === right.namingReceipt &&
    left.modelId === right.modelId &&
    left.modelProvider === right.modelProvider &&
    left.time === right.time &&
    left.streaming === right.streaming &&
    left.selected === right.selected &&
    left.receiptShown === right.receiptShown &&
    left.onCloseReceipt === right.onCloseReceipt &&
    left.branchedHere === right.branchedHere &&
    left.status === right.status &&
    left.rounds === right.rounds &&
    left.allowWritesInChat === right.allowWritesInChat &&
    left.allowedForChatCallId === right.allowedForChatCallId &&
    left.movePlan === right.movePlan &&
    left.project === right.project &&
    left.libraryRev === right.libraryRev &&
    left.marks === right.marks &&
    sameVersions(left.versions, right.versions) &&
    left.canRedo === right.canRedo &&
    left.research?.info === right.research?.info &&
    left.research?.pagesRead === right.research?.pagesRead &&
    left.research?.spentCents === right.research?.spentCents &&
    left.research?.spentAtLeast === right.research?.spentAtLeast &&
    left.research?.busy === right.research?.busy &&
    left.research?.reportOverLimit === right.research?.reportOverLimit &&
    left.research?.live === right.research?.live &&
    left.research?.errorText === right.research?.errorText
  );
}

function AssistantMessageImpl(props: AssistantMessageProps) {
  const { message, receipt, streaming } = props;
  const catalog = useOpenRouterModelCatalog();
  const modelId = props.modelId ?? receipt?.model ?? "";
  const modelProvider = props.modelProvider ?? receipt?.provider;
  const modelText =
    modelId === ""
      ? ""
      : modelProvider === undefined
        ? modelId
        : modelDisplayLabel(modelProvider, modelId, catalog);
  const rounds = (props.rounds ?? message.rounds ?? []) as ReadonlyArray<ToolRoundView>;
  const totalCalls = rounds.reduce((sum, round) => sum + round.calls.length, 0);
  const createdCards = rounds.flatMap((round) =>
    round.calls.filter(
      (call) =>
        (call.name === "create_file" || call.name === "create_document") &&
        (call.state === "done" || call.state === "undone"),
    ),
  );
  const movedFolders: string[] = [];
  if (message.movedTo !== undefined) movedFolders.push(message.movedTo);
  for (const round of rounds) {
    for (const call of round.calls) {
      if (call.movedTo !== undefined && !movedFolders.includes(call.movedTo)) {
        movedFolders.push(call.movedTo);
      }
    }
  }
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [rawOpen, setRawOpen] = useState<Record<string, { open: boolean; tab: "sent" | "orig" }>>({});
  const previousStreaming = useRef(streaming);
  useEffect(() => {
    if (previousStreaming.current === streaming) return;
    previousStreaming.current = streaming;
    setOpenGroups({});
  }, [streaming]);
  const defaultOpen = streaming === true;
  function groupIsOpen(key: string): boolean {
    return openGroups[key] ?? defaultOpen;
  }
  function toggleGroup(key: string): void {
    setOpenGroups((current) => ({ ...current, [key]: !(current[key] ?? defaultOpen) }));
  }
  const stopText = receipt ? describeStopForReceipt(receipt) : null;
  const error = receipt?.response.error;
  const errorText = error
    ? receipt
      ? describeErrorFor(receipt, error.kind, error.message)
      : describeError(error.kind, error.message)
    : null;
  const cost = receipt ? costText(receipt, props.namingReceipt) : null;
  const metaTitle = [modelText, props.time, cost].filter(Boolean).join(", ");
  const metaRef = useMetaMeasure([
    modelText,
    props.time,
    cost,
    props.versions?.index,
    props.versions?.count,
    props.canRedo === true && !streaming,
    !streaming && !error,
  ]);
  const canBranch = !streaming && !error;
  const canRedo = props.canRedo === true && !streaming;
  const replyModel: ModelRef | undefined =
    modelId.length > 0
      ? { provider: modelProvider ?? "anthropic", id: modelId }
      : undefined;
  const otherModels = canRedo && replyModel ? recentRedoModels(replyModel) : [];
  const redoLabel = modelText || replyModel?.id || "this model";
  const notice =
    error !== undefined && errorText !== null && props.research == null
      ? replyNotice(error.kind, receipt?.provider ?? modelProvider ?? "")
      : null;
  const noteButtons: Array<{ key: string; label: string; run: () => void }> = [];
  if (notice !== null) {
    for (const action of notice.actions) {
      if (action === "try-again") {
        if (!canRedo || replyModel === undefined) continue;
        noteButtons.push({
          key: action,
          label: "Try again",
          run: () => props.onRedo?.(replyModel),
        });
      } else if (action === "open-settings") {
        noteButtons.push({ key: action, label: "Open Settings", run: props.onOpenSettings });
      } else if (action === "add-credits") {
        const creditsUrl = notice.creditsUrl;
        noteButtons.push({
          key: action,
          label: "Add credits",
          run: () => {
            if (creditsUrl !== undefined) void openLink(creditsUrl).catch(() => {});
          },
        });
      }
    }
  }
  const copyValue = replyCopyText(message, rounds);
  const [copyLabel, setCopyLabel] = useState<"Copy" | "Copied" | "Couldn't copy">("Copy");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
    },
    [],
  );
  function copyReply(event: ReactMouseEvent<HTMLButtonElement>): void {
    event.stopPropagation();
    void copyText(copyValue).then((ok) => {
      setCopyLabel(ok ? "Copied" : "Couldn't copy");
      if (copyTimer.current !== null) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => {
        copyTimer.current = null;
        setCopyLabel("Copy");
      }, COPY_FEEDBACK_MS);
    });
  }
  const { note, copy } = useCopyFeedback();
  const reply = useRef<HTMLDivElement>(null);
  const menu = useContextMenu(
    [
      { label: "Copy text", onSelect: () => copy(reply.current?.textContent ?? "") },
      { label: "Copy as Markdown", onSelect: () => copy(message.text) },
      { label: "Show receipt", onSelect: props.onSelect },
      ...(canRedo && replyModel
        ? [{ label: "Redo", onSelect: () => props.onRedo?.(replyModel) }]
        : []),
      ...(canBranch
        ? [{ label: "Branch from this reply", onSelect: () => props.onBranch?.() }]
        : []),
    ],
    "Reply menu",
  );
  const redoMenu = useContextMenu(
    canRedo && replyModel
      ? [
          {
            label: `Redo with ${redoLabel}`,
            onSelect: () => props.onRedo?.(replyModel),
          },
          { separator: true as const },
          ...otherModels.map((other) => ({
            label: modelDisplayLabel(other.provider, other.id, catalog),
            onSelect: () => props.onRedo?.(other),
          })),
          { label: "Other models…", onSelect: () => props.onRedoOther?.() },
        ]
      : [],
    "Redo menu",
  );

  return (
    <article
      className="rd-msg rd-msg--reply"
      aria-current={props.selected ? "true" : undefined}
      data-testid="assistant-message"
      data-message-id={message.id}
      data-streaming={streaming ? "true" : undefined}
      tabIndex={0}
      onContextMenu={(event) => menu.onContextMenu(event)}
      onKeyDown={(event) => {
        if (isMenuKey(event)) {
          event.preventDefault();
          event.stopPropagation();
          menu.openForElement(event.currentTarget);
        }
      }}
    >
      <div
        ref={metaRef}
        className="rd-msg-meta"
        data-testid="reply-meta"
        title={metaTitle.length > 0 ? metaTitle : undefined}
      >
        <HookMark />
        <span className="rd-msg-model">{modelText}</span>
        {props.time ? <span className="rd-msg-fact">{props.time}</span> : null}
        {cost ? <span className="rd-msg-fact rd-msg-fact--cost">{cost}</span> : null}
        {props.versions ? (
          <VersionSwitcher
            messageId={message.id}
            versions={props.versions}
            onShowVersion={props.onShowVersion}
          />
        ) : null}
        <span className="rd-msg-acts">
          {canRedo ? (
            <button
              type="button"
              className="rd-msg-act"
              aria-haspopup="menu"
              aria-expanded={redoMenu.open}
              onClick={(event) => {
                event.stopPropagation();
                redoMenu.openForElement(event.currentTarget);
              }}
            >
              redo ▾
            </button>
          ) : null}
          {canBranch ? (
            <button
              type="button"
              className="rd-msg-branch"
              aria-label="branch"
              aria-pressed={props.branchedHere === true}
              title="Branch from this reply"
              onClick={(event) => {
                event.stopPropagation();
                props.onBranch?.();
              }}
            >
              <IconV2 icon="branch-16" />
              Branch
            </button>
          ) : null}
        </span>
      </div>
      {props.status}
      {rounds.map((round, roundIndex) => (
        <Fragment key={`round-${roundIndex}`}>
          {round.text.length > 0 ? (
            <div className="rd-msg-body reply-text">
              <Markdown text={round.text} />
            </div>
          ) : null}
          {groupCalls(round.calls).map((item, groupIndex) => {
            if (item.kind === "pending") {
              const call = item.call;
              if (call.mcp !== undefined) {
                const entries = mcpInputEntries(call.input);
                return (
                  <div className="rd-write" key={`pending-${call.id}`}>
                    <div className="rd-write-head">
                      <span className="rd-write-title">Run this tool?</span>
                      <span className="rd-write-path">
                        {`${call.mcp.tool} from ${call.mcp.server}`}
                      </span>
                    </div>
                    {entries.length > 0 ? (
                      <dl className="rd-mcp-input">
                        {entries.map((entry) => (
                          <Fragment key={entry.key}>
                            <dt>{entry.key}</dt>
                            <dd>{entry.text}</dd>
                          </Fragment>
                        ))}
                      </dl>
                    ) : (
                      <p className="rd-mcp-input">No input.</p>
                    )}
                    <p className="rd-write-move">
                      {call.mcp.host !== undefined
                        ? `This goes to the ${call.mcp.server} server, online at ${call.mcp.host}. Grapple can't undo what it does.`
                        : `This goes to the ${call.mcp.server} server, a program you added. Grapple can't undo what it does.`}
                    </p>
                    <div className="rd-write-acts">
                      <button
                        type="button"
                        className="t-btn t-btn--primary"
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onDecideWrite?.(call.id, "allow");
                        }}
                      >
                        Allow
                      </button>
                      <button
                        type="button"
                        className="t-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onDecideWrite?.(call.id, "allow-chat");
                        }}
                      >
                        Allow this tool in this chat
                      </button>
                      <button
                        type="button"
                        className="t-btn t-btn--quiet"
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onDecideWrite?.(call.id, "deny");
                        }}
                      >
                        Deny
                      </button>
                      <span className="rd-write-why">This is everything the tool is sent.</span>
                    </div>
                  </div>
                );
              }
              const isRemember = call.name === "remember";
              const isSaveNote = call.name === "save_note";
              const isTheme = call.name === "create_theme";
              const isSkill = call.name === "save_skill";
              if (!isRemember && !isSaveNote && !isTheme && !isSkill && call.diff === undefined) return null;
              const theme = call.theme;
              const skill = call.skill;
              const themeWarn = theme === undefined ? undefined : themeModeWarnings(theme)[0];
              const rememberFact =
                typeof call.input.fact === "string" ? foldFact(call.input.fact) : "";
              const saveNoteTitle =
                typeof call.input.title === "string" ? call.input.title.trim() : "";
              const rawSaveNoteKeys = call.input.keywords;
              const saveNoteKeys =
                typeof rawSaveNoteKeys === "string"
                  ? normalizeKeywords(rawSaveNoteKeys)
                  : Array.isArray(rawSaveNoteKeys)
                    ? normalizeKeywords(
                        rawSaveNoteKeys.filter((item): item is string => typeof item === "string"),
                      )
                    : [];
              const count = isSkill && skill !== undefined
                ? `${countLines(skill.fullText)} lines`
                : pendingWriteCount(call);
              const build = call.build;
              const linkedName = linkedFolderName(toolPath(call));
              const title =
                isSkill
                  ? skill?.replacing === true
                    ? "Change this skill?"
                    : "Add this skill?"
                  : isTheme
                    ? call.themeReplace === true
                      ? "Replace this theme?"
                      : "Add this theme?"
                    : linkedName !== null
                      ? linkedWriteTitle(call.name, linkedName)
                      : build !== undefined
                        ? call.name === "create_document"
                          ? "Make a document?"
                          : "Update a document?"
                        : pendingWriteTitle(call.name);
              return (
                <div className="rd-write" key={`pending-${call.id}`}>
                  <div className="rd-write-head">
                    <span className="rd-write-title">{title}</span>
                    {!isRemember && !isSaveNote && !isTheme && !isSkill ? (
                      <span className="rd-write-path">
                        {pendingWritePath(call, props.project)}
                      </span>
                    ) : null}
                    {count !== null ? <span className="rd-write-count">{count}</span> : null}
                  </div>
                  {isRemember ? <p className="rd-write-fact">{rememberFact}</p> : null}
                  {isSaveNote ? (
                    <>
                      <p className="rd-write-fact rd-write-note-title">{saveNoteTitle}</p>
                      {saveNoteKeys.length > 0 ? (
                        <p className="rd-write-move rd-write-note-keys">
                          {saveNoteKeys.join(", ")}
                        </p>
                      ) : null}
                    </>
                  ) : null}
                  {isSkill && skill !== undefined ? (
                    <>
                      <p className="rd-write-fact rd-write-note-title">{skill.name}</p>
                      <p className="rd-write-move">{skill.description}</p>
                    </>
                  ) : null}
                  {isTheme && theme !== undefined ? (
                    <>
                      <p className="rd-write-fact rd-write-note-title">{theme.name}</p>
                      <div className="rd-write-theme">
                        <figure>
                          <ThemeMini theme={theme} mode="dark" />
                          <figcaption>Dark</figcaption>
                        </figure>
                        <figure>
                          <ThemeMini theme={theme} mode="light" />
                          <figcaption>Light</figcaption>
                        </figure>
                      </div>
                      {themeWarn !== undefined ? (
                        <p className="rd-theme-warn">{themeWarningText(themeWarn)}</p>
                      ) : null}
                      <p className="rd-write-move">
                        Grapple switches to it now and keeps it in Settings &gt; Appearance.
                      </p>
                    </>
                  ) : null}
                  {build !== undefined ? (
                    <div className="rd-write-out">
                      <span>{call.name === "create_document" ? "Builds" : "Rebuilds"}</span>{" "}
                      <span className="rd-fmt">
                        {build.format === "pdf" ? "PDF" : "Word document"}
                      </span>
                    </div>
                  ) : null}
                  {call.replaceWarning === true ? (
                    <p className="rd-write-move">
                      This replaces the whole document, including anything changed outside Grapple.
                    </p>
                  ) : null}
                  {call.movesToTrash !== undefined ? (
                    <p className="rd-write-move">{`Moves ${baseName(call.movesToTrash)} to the Trash.`}</p>
                  ) : null}
                  {!isRemember && !isTheme && !isSkill && props.movePlan !== undefined && props.movePlan !== null ? (
                    props.movePlan.kind === "new" ? (
                      <div className="rd-move-card">
                        <span className="rd-move-ico">
                          <FolderSmallIcon />
                        </span>
                        <div className="rd-move-heading">New folder for this chat</div>
                        <div className="rd-move-folder">{`${props.movePlan.folder}/`}</div>
                        <p className="rd-write-move">
                          {chatMoveNotice(props.movePlan, toolPath(call))}
                        </p>
                      </div>
                    ) : (
                      <p className="rd-write-move">
                        {chatMoveNotice(props.movePlan, toolPath(call))}
                      </p>
                    )
                  ) : null}
                  {isSkill && skill !== undefined ? (
                    <>
                      {call.diff !== undefined ? <SkillDiffLines diff={call.diff} /> : null}
                      <p className="rd-write-move" style={{ paddingTop: "10px" }}>
                        Every chat with Tools on can use it from your next message. It's kept in Settings &gt; Skills.
                      </p>
                    </>
                  ) : build !== undefined ? (
                    <PendingDocumentViews call={call} />
                  ) : !isRemember && call.diff !== undefined ? (
                    <ToolDiffLines diff={call.diff} />
                  ) : null}
                  <div className="rd-write-acts">
                    <button
                      type="button"
                      className="t-btn t-btn--primary"
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onDecideWrite?.(call.id, "allow");
                      }}
                    >
                      Allow
                    </button>
                    {!isRemember &&
                    !isSaveNote &&
                    !isTheme &&
                    !isSkill &&
                    linkedName === null &&
                    (props.movePlan === undefined ||
                      props.movePlan === null ||
                      props.movePlan.kind !== "new") ? (
                      <button
                        type="button"
                        className="t-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onDecideWrite?.(call.id, "allow-chat");
                        }}
                      >
                        Allow writes in this chat
                      </button>
                    ) : isRemember ? (
                      <button
                        type="button"
                        className="t-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          props.onDecideWrite?.(call.id, "allow-chat");
                        }}
                      >
                        Allow writes in this chat
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="t-btn t-btn--quiet"
                      onClick={(event) => {
                        event.stopPropagation();
                        props.onDecideWrite?.(call.id, "deny");
                      }}
                    >
                      Deny
                    </button>
                    <span className="rd-write-why">You see every change before it's saved.</span>
                  </div>
                </div>
              );
            }
            const calls = item.calls;
            const groupKey = `${roundIndex}-${groupIndex}`;
            const open = groupIsOpen(groupKey);
            const flag = stepFlagText(calls);
            const allSearch =
              calls.length > 0 &&
              calls.every((call) => call.name === WEB_SEARCH_STEP_NAME);
            return (
              <div className="rd-steps" key={groupKey}>
                <button
                  type="button"
                  className="rd-steps-head"
                  aria-expanded={open}
                  onClick={(event) => {
                    event.stopPropagation();
                    toggleGroup(groupKey);
                  }}
                >
                  <span>{stepsLabel(calls)}</span>
                  <span className="rd-steps-n">
                    {allSearch ? searchCountText(calls.length) : stepCountText(calls)}
                  </span>
                  {flag.length > 0 ? <span className="rd-steps-flag">{flag}</span> : null}
                  <span className="rd-steps-chev" />
                </button>
                {open
                  ? calls.map((call) => {
                      const canUndo =
                        call.state === "done" &&
                        call.mcp === undefined &&
                        ROW_UNDO_TOOLS.has(call.name) &&
                        props.onUndo !== undefined;
                      if (call.name === "load_skill") {
                        const skillName =
                          typeof call.input.name === "string" ? call.input.name : "";
                        const skillFile =
                          typeof call.input.file === "string" ? call.input.file : "";
                        return (
                          <div
                            key={call.id}
                            className="rd-step rd-recall-step"
                            data-state={call.state}
                            title={toolLabel(call.name, call.input)}
                          >
                            {skillFile.length > 0 ? (
                              <>
                                Read <b>{skillFile}</b> from <b>{skillName}</b>
                              </>
                            ) : (
                              <>
                                Read the skill <b>{skillName}</b>
                              </>
                            )}
                          </div>
                        );
                      }
                      if (call.name === "recall") {
                        const recall = recallStep(call);
                        return (
                          <div
                            key={call.id}
                            className="rd-step rd-recall-step"
                            data-state={call.state}
                            title={toolLabel(call.name, call.input)}
                          >
                            {recall.noMatch ? (
                              "Looked in notes: no match"
                            ) : (
                              <>
                                Looked up{" "}
                                {recall.titles.map((title, index) => (
                                  <Fragment key={`${title}-${index}`}>
                                    {index > 0 ? ", " : ""}
                                    <b>{title}</b>
                                  </Fragment>
                                ))}
                              </>
                            )}
                          </div>
                        );
                      }
                      if (call.name === "delegate" && call.helper !== undefined) {
                        const helper = call.helper;
                        const task =
                          typeof call.input.task === "string" ? call.input.task : "";
                        const taskLine = task.split(/\r?\n/, 1)[0] ?? task;
                        const routeTitle = helperRouteText(helper.route);
                        const modelText = modelDisplayLabel(
                          helper.model.provider,
                          helper.model.id,
                          catalog,
                        );
                        return (
                          <button
                            key={call.id}
                            type="button"
                            className="rd-step rd-step--helper"
                            data-state={helper.state}
                            title={toolLabel(call.name, call.input)}
                            onClick={(event) => {
                              event.stopPropagation();
                              props.onOpenHelper?.(helper.threadId);
                            }}
                          >
                            <span className="rd-step-ico">
                              <IconV2 icon="helper-16" />
                            </span>
                            <span className="rd-step-verb">helper</span>
                            <span className="rd-step-name">{taskLine}</span>
                            <span className="rd-helper-model" title={routeTitle}>
                              {modelText}
                            </span>
                            <span className="rd-step-state">{helperStateText(helper)}</span>
                          </button>
                        );
                      }
                      const fetchUrl =
                        call.name === "fetch_page"
                          ? (call.fetch?.url ??
                            (typeof call.input.url === "string" ? call.input.url : null))
                          : null;
                      const fetchClickable = fetchUrl !== null && isAllowedWebUrl(fetchUrl);
                      const rowName =
                        call.name === "fetch_page" ? (
                          <OverflowText className="rd-step-name" text={stepName(call)} />
                        ) : (
                          <span className="rd-step-name">{stepName(call)}</span>
                        );
                      return (
                        <Fragment key={call.id}>
                          <div
                            className="rd-step"
                            data-state={call.state}
                            title={toolLabel(call.name, call.input)}
                            {...(fetchClickable
                              ? {
                                  role: "button",
                                  tabIndex: 0,
                                  onClick: (event: ReactMouseEvent<HTMLDivElement>) => {
                                    event.stopPropagation();
                                    void openLink(fetchUrl).catch(() => {});
                                  },
                                  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => {
                                    if (event.key !== "Enter" && event.key !== " ") return;
                                    event.preventDefault();
                                    event.stopPropagation();
                                    void openLink(fetchUrl).catch(() => {});
                                  },
                                }
                              : {})}
                          >
                            <span className="rd-step-ico">
                              <ToolIcon name={call.name} path={toolPath(call)} />
                            </span>
                            <span className="rd-step-verb">
                              {stepVerb(call.name, call.mcp !== undefined)}
                            </span>
                            {rowName}
                            <span className="rd-step-state">
                              {call.cleaned !== undefined ? (
                                <button
                                  type="button"
                                  className="rd-step-clean"
                                  aria-expanded={rawOpen[call.id]?.open === true}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    setRawOpen((current) => ({
                                      ...current,
                                      [call.id]: {
                                        open: !(current[call.id]?.open === true),
                                        tab: current[call.id]?.tab ?? "sent",
                                      },
                                    }));
                                  }}
                                >
                                  {(() => {
                                    const fmt = (value: number) =>
                                      new Intl.NumberFormat("en-US").format(value);
                                    const from =
                                      call.cleaned.uncleanedTokens ?? call.cleaned.originalTokens;
                                    if (
                                      call.cleaned.uncleanedTokens !== undefined &&
                                      call.cleaned.uncleanedTokens <= call.cleaned.sentTokens
                                    ) {
                                      return `${fmt(call.cleaned.sentTokens)} tok, cleaned`;
                                    }
                                    return `${fmt(call.cleaned.sentTokens)} tok, cleaned from ${fmt(from)}`;
                                  })()}
                                </button>
                              ) : (
                                stepState(call)
                              )}
                              {canUndo ? (
                                <button
                                  type="button"
                                  className="rd-step-undo"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    props.onUndo?.(call as ToolCall);
                                  }}
                                >
                                  Undo
                                </button>
                              ) : null}
                            </span>
                          </div>
                          {call.cleaned !== undefined && rawOpen[call.id]?.open === true ? (() => {
                            const cleaned = call.cleaned;
                            const tab = rawOpen[call.id]?.tab ?? "sent";
                            const originalText =
                              showEscapes(cleaned.original) +
                              (cleaned.cut === true
                                ? "\nOnly the first 100,000 characters are kept."
                                : "");
                            return (
                              <div className="rd-raw" data-testid={`cleaned-panel-${call.id}`}>
                                <div className="rd-raw-head">
                                  <button
                                    type="button"
                                    aria-pressed={tab === "sent"}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setRawOpen((current) => ({
                                        ...current,
                                        [call.id]: { open: true, tab: "sent" },
                                      }));
                                    }}
                                  >
                                    Sent to the model
                                  </button>
                                  <button
                                    type="button"
                                    aria-pressed={tab === "orig"}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setRawOpen((current) => ({
                                        ...current,
                                        [call.id]: { open: true, tab: "orig" },
                                      }));
                                    }}
                                  >
                                    Original
                                  </button>
                                  <span>
                                    {`${new Intl.NumberFormat("en-US").format(
                                      tab === "sent" ? cleaned.sentTokens : cleaned.originalTokens,
                                    )} tok`}
                                  </span>
                                </div>
                                <pre>{tab === "sent" ? call.result.content : originalText}</pre>
                              </div>
                            );
                          })() : null}
                          {props.allowWritesInChat === true &&
                          WRITE_TOOLS.has(call.name) &&
                          call.name !== "save_note" &&
                          call.name !== "create_theme" &&
                          call.name !== "save_skill" &&
                          call.state === "done" &&
                          call.id !== props.allowedForChatCallId ? (
                            <div className="rd-write-note">Allowed for this chat.</div>
                          ) : null}
                        </Fragment>
                      );
                    })
                  : null}
              </div>
            );
          })}
        </Fragment>
      ))}
      {totalCalls >= TOOL_NUDGE_EVERY ? (
        <p className="rd-nudge">
          {`${Math.floor(totalCalls / TOOL_NUDGE_EVERY) * TOOL_NUDGE_EVERY} tool calls so far. Stop is always available.`}
        </p>
      ) : null}
      {props.research ? <ResearchCard {...props.research} /> : null}
      {message.text.length > 0 ? (
        <div className="rd-msg-body reply-text" data-testid="reply-text">
          <Markdown
            text={insertCitationMarks(message.text, message.citations ?? [])}
            bodyRef={reply}
            sources={message.sources}
            marks={props.marks}
          />
          {streaming ? <span className="t-caret" data-testid="stream-caret" /> : null}
          {message.sources !== undefined && message.sources.length > 0 ? (
            <div className="rd-sources">
              <p className="rd-sources-title">
                {props.research
                  ? `${message.sources.length} cited, ${props.research.pagesRead} pages read`
                  : "Sources"}
              </p>
              {message.sources.map((source, index) => {
                const allowed = isAllowedWebUrl(source.url);
                return (
                  <button
                    key={`${source.url}-${index}`}
                    type="button"
                    className="rd-source"
                    disabled={!allowed}
                    title={source.url}
                    onClick={(event) => {
                      event.stopPropagation();
                      if (!allowed) return;
                      void openLink(source.url).catch(() => {});
                    }}
                  >
                    <span className="rd-source-n">{index + 1}</span>
                    <span className="rd-source-title">
                      {source.title !== undefined && source.title.length > 0
                        ? source.title
                        : source.url}
                    </span>
                    <span className="rd-source-host">{sourceHost(source.url)}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
      {props.research ? <ResearchReportFooter {...props.research} /> : null}
      {!streaming &&
      ((message.receiptId !== undefined && message.receiptId.length > 0) ||
        copyValue.length > 0) ? (
        <div className="rd-msg-foot">
          {message.receiptId !== undefined && message.receiptId.length > 0 ? (
            <button
              type="button"
              className="rd-receipt-link"
              aria-pressed={props.receiptShown === true}
              onClick={(event) => {
                event.stopPropagation();
                if (props.receiptShown === true) props.onCloseReceipt?.();
                else props.onSelect();
              }}
            >
              {props.receiptShown === true ? "Receipt shown" : "Show receipt"}
            </button>
          ) : null}
          {copyValue.length > 0 ? (
            <button
              type="button"
              className="rd-receipt-link rd-copy-link"
              aria-label="Copy reply"
              onClick={copyReply}
            >
              {copyLabel}
            </button>
          ) : null}
        </div>
      ) : null}
      {createdCards.length > 0 || movedFolders.length > 0 ? (
        <div className="rd-made">
          {createdCards.map((call) => (
            <MadeFileTile
              key={call.id}
              call={call}
              project={props.project ?? ""}
              libraryRev={props.libraryRev}
              onOpenFile={props.onOpenFile}
              onUndo={props.onUndo}
            />
          ))}
          {movedFolders.map((folder) => (
            <div className="rd-made-file" key={`moved-${folder}`}>
              <span className="rd-made-big">
                <FolderSmallIcon />
              </span>
              <button
                type="button"
                className="rd-made-name"
                onClick={(event) => {
                  event.stopPropagation();
                  props.onRevealFolder?.(folder);
                }}
              >
                {`${folder}/`}
              </button>
              <span className="rd-made-sub">
                <span>this chat moved here</span>
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {notice !== null ? (
        <>
          {stopText ? (
            <div className="reply-notes">
              <span className="reply-note">{stopText}</span>
            </div>
          ) : null}
          <div className="reply-notes" data-tone={notice.tone}>
            {errorText ? <span className="reply-note">{errorText}</span> : null}
            {noteButtons.length > 0 ? (
              <div className="rd-note-acts">
                {noteButtons.map((button, index) => (
                  <button
                    key={button.key}
                    type="button"
                    className={`t-btn${notice.tone !== "warn" && index === 0 ? " t-btn--primary" : ""}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      button.run();
                    }}
                  >
                    {button.label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </>
      ) : stopText || errorText ? (
        <div className="reply-notes">
          {stopText ? <span className="reply-note">{stopText}</span> : null}
          {errorText ? (
            <span className={error?.kind === "cancelled" ? "reply-note" : "reply-note error-text"}>
              {errorText}
            </span>
          ) : null}
        </div>
      ) : null}
      {note ? (
        <span className="md-note" role="status">
          {note}
        </span>
      ) : null}
      {menu.menu}
      {redoMenu.menu}
    </article>
  );
}

export const AssistantMessage = memo(AssistantMessageImpl, sameAssistantProps);

export function MessageAttachments({
  images = [],
  files = [],
  onOpenFile,
}: {
  images?: ImageRef[];
  files?: FileRef[];
  onOpenFile?: (path: string) => void;
}) {
  const [loaded, setLoaded] = useState<Record<string, string | null>>({});
  const [viewing, setViewing] = useState<{ image: ImageRef; base64: string } | null>(null);
  const key = images.map((image) => `${image.sha256}.${image.ext}`).join("|");

  useEffect(() => {
    let cancelled = false;
    for (const image of images) {
      void attachmentGet(image.sha256, image.ext).then(
        (base64) => {
          if (!cancelled) {
            setLoaded((current) => ({ ...current, [image.sha256]: base64 }));
          }
        },
        () => {
          if (!cancelled) {
            setLoaded((current) => ({ ...current, [image.sha256]: null }));
          }
        },
      );
    }
    return () => {
      cancelled = true;
    };
    // The stable key tracks the image set.
  }, [key]);

  return (
    <>
      <div className="rd-msg-imgs">
        {images.map((image, index) => {
          const base64 = loaded[image.sha256];
          if (base64 === null) {
            return (
              <span className="rd-msg-img rd-msg-img--missing" key={`${image.sha256}-${index}`}>
                Missing image
              </span>
            );
          }
          if (base64 === undefined) {
            return (
              <span
                className="rd-msg-img rd-msg-img--loading"
                key={`${image.sha256}-${index}`}
              />
            );
          }
          return (
            <button
              type="button"
              className="rd-msg-img"
              key={`${image.sha256}-${index}`}
              aria-label={image.name}
              onClick={() => setViewing({ image, base64 })}
            >
              <img src={`data:${image.mediaType};base64,${base64}`} alt={image.name} />
            </button>
          );
        })}
        {files.map((file, index) => {
          const kind = fileKind(file.name);
          const inner = (
            <>
              <span className="rd-attach-icon" data-kind={kind}>
                <DeskFileKindIcon kind={kind} />
              </span>
              <OverflowText className="rd-attach-name" text={file.name} />
              <span className="rd-attach-sub">{fileMetaLine(file)}</span>
            </>
          );
          if (file.libraryPath !== undefined) {
            return (
              <button
                type="button"
                className="rd-attach rd-attach--file"
                key={`${file.sha256}-${index}`}
                onClick={() => onOpenFile?.(file.libraryPath as string)}
              >
                {inner}
              </button>
            );
          }
          return (
            <span
              className="rd-attach rd-attach--file"
              key={`${file.sha256}-${index}`}
              title={`${file.name}, ${formatByteSize(file.bytes)}. ${
                file.notSaved === true
                  ? "Not saved to a folder."
                  : "Couldn't save it to the folder."
              }`}
            >
              {inner}
            </span>
          );
        })}
      </div>
      {viewing ? (
        <ImageViewer
          name={viewing.image.name}
          mediaType={viewing.image.mediaType}
          base64={viewing.base64}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </>
  );
}
