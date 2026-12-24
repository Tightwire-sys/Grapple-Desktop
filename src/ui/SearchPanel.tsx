import { useEffect, useMemo, useRef, useState } from "react";
import { useOverlayOpen } from "./overlays";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import {
  CHAT_SEARCH_DEBOUNCE_MS,
  CHAT_SEARCH_PREVIEW_MESSAGES,
} from "../core/config";
import {
  cloudSkippedText,
  findHighlightRanges,
  resultCountText,
  searchChats,
  searchSnippet,
  unreadableChatsText,
} from "../core/chat-search";
import type { SearchChat, SearchHit, TextRange } from "../core/chat-search";
import { ageLabel } from "../core/library-view";
import type { RecentItem } from "../core/recent";
import RedrawIcon from "./pixels/RedrawIcon";
import { useReplyDeps } from "./reply-deps";
import { scanChats } from "./files/search-chats";

export interface SearchHitTarget {
  messageId: string;
  query: string;
  threadId: string;
  main: boolean;
}

interface SearchPanelProps {
  recent: RecentItem[];
  onClose: (openedResult: boolean) => void;
  onOpenChat: (path: string, newTab: boolean) => void;
  onOpenHit: (path: string, newTab: boolean, target: SearchHitTarget) => void;
}

type Row =
  | {
      kind: "head";
      key: string;
      path: string;
      title: string;
      folder: string;
      age: string;
    }
  | {
      kind: "hit";
      key: string;
      path: string;
      hit: SearchHit;
      query: string;
    }
  | {
      kind: "more";
      key: string;
      path: string;
      count: number;
    };

function Marked({ text, ranges }: { text: string; ranges: TextRange[] }) {
  if (ranges.length === 0) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let from = 0;
  ranges.forEach((range, index) => {
    if (range.start > from) parts.push(text.slice(from, range.start));
    parts.push(<mark key={index}>{text.slice(range.start, range.end)}</mark>);
    from = range.end;
  });
  if (from < text.length) parts.push(text.slice(from));
  return <>{parts}</>;
}

function folderText(folder: string): string {
  return folder.length === 0 ? "~" : folder;
}

/** Search all chats (stage 83): a modal combobox over chat and message rows. */
export default function SearchPanel(props: SearchPanelProps) {
  useOverlayOpen(true);
  const { now } = useReplyDeps();
  const nowMs = Date.parse(now());
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [loaded, setLoaded] = useState<SearchChat[]>([]);
  const [scanning, setScanning] = useState(true);
  const [counts, setCounts] = useState({ cloud: 0, unreadable: 0 });
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [active, setActive] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    function onEscape(event: KeyboardEvent): void {
      if (event.key !== "Escape") return;
      event.preventDefault();
      props.onClose(false);
    }
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  }, [props.onClose]);

  useEffect(() => {
    let cancelled = false;
    const chats: SearchChat[] = [];
    let cloud = 0;
    let unreadable = 0;
    setScanning(true);
    void scanChats(
      (result) => {
        if (cancelled) return;
        if (result.status === "cloud") cloud += 1;
        else if (result.status === "unreadable") unreadable += 1;
        if (result.chat !== null) chats.push(result.chat);
        setLoaded([...chats]);
        setCounts({ cloud, unreadable });
      },
      () => cancelled,
    )
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setScanning(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setOpened(new Set());
    setActive(0);
    if (query.trim().length === 0) {
      setAppliedQuery("");
      return;
    }
    const timer = window.setTimeout(() => {
      setAppliedQuery(query.trim());
    }, CHAT_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query]);

  const hasQuery = query.trim().length > 0;
  const pending = hasQuery && query.trim() !== appliedQuery;
  const busy = scanning || pending;
  const results = useMemo(
    () => searchChats(loaded, appliedQuery),
    [loaded, appliedQuery],
  );

  const rows = useMemo<Row[]>(() => {
    if (!hasQuery) {
      return props.recent.map((item) => ({
        kind: "head",
        key: `recent:${item.path}`,
        path: item.path,
        title: item.title,
        folder: folderText(item.folder),
        age: ageLabel(item.lastActivity, nowMs),
      }));
    }
    const out: Row[] = [];
    for (const chat of results.chats) {
      out.push({
        kind: "head",
        key: `head:${chat.path}`,
        path: chat.path,
        title: chat.title,
        folder: folderText(chat.folder),
        age: ageLabel(chat.updatedAt, nowMs),
      });
      const showAll = opened.has(chat.path);
      const shown = showAll
        ? chat.hits
        : chat.hits.slice(0, CHAT_SEARCH_PREVIEW_MESSAGES);
      for (const hit of shown) {
        out.push({
          kind: "hit",
          key: `hit:${chat.path}:${hit.messageId}`,
          path: chat.path,
          hit,
          query: appliedQuery,
        });
      }
      if (chat.hits.length > shown.length) {
        out.push({
          kind: "more",
          key: `more:${chat.path}`,
          path: chat.path,
          count: chat.hits.length - CHAT_SEARCH_PREVIEW_MESSAGES,
        });
      }
    }
    return out;
  }, [hasQuery, props.recent, nowMs, results, opened, appliedQuery]);

  const safeActive =
    rows.length === 0 ? -1 : Math.max(0, Math.min(active, rows.length - 1));

  useEffect(() => {
    if (rows.length === 0) {
      if (active !== 0) setActive(0);
      return;
    }
    const clamped = Math.max(0, Math.min(active, rows.length - 1));
    if (clamped !== active) setActive(clamped);
  }, [rows.length, active]);

  useEffect(() => {
    if (safeActive < 0) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${safeActive}"]`);
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest" });
    }
  }, [safeActive, rows.length]);

  function expand(path: string): void {
    setOpened((current) => {
      const next = new Set(current);
      next.add(path);
      return next;
    });
    inputRef.current?.focus();
  }

  function openRow(row: Row, newTab: boolean): void {
    if (row.kind === "more") {
      expand(row.path);
      return;
    }
    if (row.kind === "head") {
      props.onOpenChat(row.path, newTab);
    } else {
      props.onOpenHit(row.path, newTab, {
        messageId: row.hit.messageId,
        query: row.query,
        threadId: row.hit.threadId,
        main: row.hit.threadName === undefined,
      });
    }
    props.onClose(true);
  }

  function onInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length === 0) return;
      const delta = event.key === "ArrowDown" ? 1 : -1;
      setActive(Math.max(0, Math.min(rows.length - 1, safeActive + delta)));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const row = rows[safeActive];
      if (row !== undefined) {
        openRow(row, event.metaKey || event.ctrlKey);
      }
    }
  }

  function onDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onClose(false);
      return;
    }
    if (event.key !== "Tab") return;
    event.preventDefault();
    const focusables = [
      ...(dialogRef.current?.querySelectorAll<HTMLElement>(
        'input, button, [href], [tabindex]:not([tabindex="-1"])',
      ) ?? []),
    ].filter((element) => !element.hasAttribute("disabled"));
    if (focusables.length === 0) {
      inputRef.current?.focus();
      return;
    }
    const current = focusables.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey
      ? (current <= 0 ? focusables.length - 1 : current - 1)
      : current === -1 || current === focusables.length - 1
        ? 0
        : current + 1;
    focusables[next]?.focus();
  }

  function onRowClick(event: ReactMouseEvent, row: Row): void {
    if (row.kind === "more") {
      expand(row.path);
      return;
    }
    openRow(row, event.metaKey || event.ctrlKey);
  }

  function onRowAuxClick(event: ReactMouseEvent, row: Row): void {
    if (event.button !== 1 || row.kind === "more") return;
    event.preventDefault();
    openRow(row, true);
  }

  const summary = resultCountText(results.totalMessages, results.totalChats);
  const cloudNote = cloudSkippedText(counts.cloud);
  const unreadableNote = unreadableChatsText(counts.unreadable);
  const showEmpty = hasQuery && !busy && results.chats.length === 0;
  const listId = "find-chat-list";

  function renderRows(): React.ReactNode {
    if (!hasQuery) {
      return rows.map((row, index) => renderHeadRow(row, index));
    }
    const groups: React.ReactNode[] = [];
    let currentGroup: React.ReactNode[] = [];
    let groupKey = "";
    const flushGroup = (): void => {
      if (currentGroup.length === 0) return;
      groups.push(
        <div className="rd-find-chat" key={groupKey}>
          {currentGroup}
        </div>,
      );
      currentGroup = [];
    };
    rows.forEach((row, index) => {
      if (row.kind === "head") {
        flushGroup();
        groupKey = row.path;
        currentGroup.push(renderHeadRow(row, index));
        return;
      }
      currentGroup.push(renderChildRow(row, index));
    });
    flushGroup();
    return groups;
  }

  function renderHeadRow(row: Row, index: number): React.ReactNode {
    if (row.kind !== "head") return null;
    const activeNow = index === safeActive;
    return (
      <div
        key={row.key}
        className="rd-find-row"
        role="option"
        id={`find-row-${index}`}
        data-index={index}
        data-active={activeNow ? "" : undefined}
        aria-selected={activeNow}
        onMouseMove={() => setActive(index)}
        onClick={(event) => onRowClick(event, row)}
        onAuxClick={(event) => onRowAuxClick(event, row)}
      >
        <span className="rd-find-title">
          {hasQuery ? (
            <Marked text={row.title} ranges={findHighlightRanges(row.title, appliedQuery)} />
          ) : (
            row.title
          )}
        </span>
        <span className="rd-find-where">{row.folder}</span>
        <span className="rd-find-age">{row.age}</span>
      </div>
    );
  }

  function renderChildRow(row: Row, index: number): React.ReactNode {
    if (row.kind === "more") {
      const activeNow = index === safeActive;
      return (
        <div
          key={row.key}
          className="rd-find-row rd-find-row--more"
          role="option"
          id={`find-row-${index}`}
          data-index={index}
          data-active={activeNow ? "" : undefined}
          aria-selected={activeNow}
          onMouseMove={() => setActive(index)}
          onClick={(event) => onRowClick(event, row)}
        >
          {`${row.count} more in this chat`}
        </div>
      );
    }
    if (row.kind !== "hit") return null;
    const activeNow = index === safeActive;
    const snippet = searchSnippet(row.hit.text, row.query, true);
    return (
      <div
        key={row.key}
        className="rd-find-row rd-find-row--hit"
        role="option"
        id={`find-row-${index}`}
        data-index={index}
        data-active={activeNow ? "" : undefined}
        aria-selected={activeNow}
        onMouseMove={() => setActive(index)}
        onClick={(event) => onRowClick(event, row)}
        onAuxClick={(event) => onRowAuxClick(event, row)}
      >
        <span className="rd-find-who">{row.hit.role === "user" ? "You" : "Reply"}</span>
        <span className="rd-find-text">
          <Marked text={snippet.text} ranges={snippet.ranges} />
          {row.hit.threadName === undefined ? null : (
            <span className="rd-find-thread">{`  in ${row.hit.threadName}`}</span>
          )}
        </span>
      </div>
    );
  }

  return (
    <div
      className="rd-find-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose(false);
      }}
    >
      <div
        ref={dialogRef}
        className="rd-find"
        role="dialog"
        aria-modal="true"
        aria-label="Search chats"
        onKeyDown={onDialogKeyDown}
      >
        <div className="rd-find-field">
          <RedrawIcon icon="search-16" />
          <input
            ref={inputRef}
            className="rd-find-input"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-label="Search your chats"
            placeholder="Search your chats"
            spellCheck={false}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
              setOpened(new Set());
            }}
            onKeyDown={onInputKeyDown}
            {...(safeActive >= 0 ? { "aria-activedescendant": `find-row-${safeActive}` } : {})}
          />
        </div>
        <div className="rd-find-list" id={listId} role="listbox" ref={listRef}>
          {!hasQuery ? <div className="rd-find-label">Recent</div> : null}
          {renderRows()}
          {showEmpty ? (
            <p className="rd-find-empty">{`No chats have “${appliedQuery}”.`}</p>
          ) : null}
        </div>
        <div className="rd-find-foot" hidden={!hasQuery}>
          {hasQuery ? (
            <>
              <span>{busy ? "Searching…" : summary}</span>
              {!busy && results.limited ? (
                <span>{`Showing the first ${results.maxChats} chats`}</span>
              ) : null}
              {cloudNote === null ? null : <span>{cloudNote}</span>}
              {unreadableNote === null ? null : <span>{unreadableNote}</span>}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
