import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { COPY_FEEDBACK_MS, FEEDBACK_ADDRESS } from "../../core/config";
import {
  downloadPageUrl,
  updateCardRow,
  whatsNewUrl,
} from "../../core/updates";
import { feedbackEmail, openLink } from "../../ipc/export";
import { copyText } from "../menu/clipboard";
import {
  checkForUpdates,
  loadUpdates,
  setUpdateAuto,
  useUpdates,
} from "../updates";

interface CreditPart {
  name: string;
  versions: string[];
  license: string;
  kind: string;
  source: string;
  texts: number[];
}

interface CreditsFile {
  parts: CreditPart[];
  texts: string[];
}

const MAIL_ERROR = "Your mail app didn't open. Copy the address instead.";

function partKey(part: CreditPart): string {
  return `${part.kind}:${part.name}`;
}

function versionLine(part: CreditPart): string {
  if (part.versions.length === 0) return part.license;
  const label =
    part.versions.length === 1
      ? `Version ${part.versions[0]}`
      : `Versions ${part.versions.join(", ")}`;
  return `${label}, ${part.license}`;
}

function CreditsPanel({ onBack }: { onBack: () => void }) {
  const [data, setData] = useState<CreditsFile | null>(null);
  const [query, setQuery] = useState("");
  const [openKey, setOpenKey] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const listRef = useRef<HTMLDivElement>(null);
  const headingsRef = useRef<HTMLHeadingElement>(null);
  const partHeadingRef = useRef<HTMLHeadingElement>(null);
  const scrollerRef = useRef<HTMLElement | null>(null);
  const savedScroll = useRef(0);
  const restoreFocusKey = useRef<string | null>(null);
  const pendingRestore = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void import("../../core/credits.json").then(
      (module) => {
        if (!cancelled) setData(module.default as unknown as CreditsFile);
      },
      () => {
        if (!cancelled) setData({ parts: [], texts: [] });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  useLayoutEffect(() => {
    headingsRef.current?.focus();
  }, []);

  useLayoutEffect(() => {
    if (openKey !== null) {
      partHeadingRef.current?.focus();
      if (scrollerRef.current !== null) scrollerRef.current.scrollTop = 0;
      return;
    }
    if (!pendingRestore.current) return;
    pendingRestore.current = false;
    const scroller = listRef.current?.closest<HTMLElement>(".rd-sbody") ?? scrollerRef.current;
    if (scroller !== null) scroller.scrollTop = savedScroll.current;
    const key = restoreFocusKey.current;
    if (key !== null) rowRefs.current.get(key)?.focus();
  }, [openKey]);

  const openPart = (part: CreditPart): void => {
    const key = partKey(part);
    const row = rowRefs.current.get(key);
    const scroller = row?.closest<HTMLElement>(".rd-sbody") ?? null;
    scrollerRef.current = scroller;
    savedScroll.current = scroller?.scrollTop ?? 0;
    restoreFocusKey.current = key;
    pendingRestore.current = false;
    setOpenKey(key);
  };

  const backToList = (): void => {
    pendingRestore.current = true;
    setOpenKey(null);
  };

  if (openKey !== null && data !== null) {
    const part = data.parts.find((item) => partKey(item) === openKey);
    if (part !== undefined) {
      return (
        <>
          <button type="button" className="rd-skill-back" onClick={backToList}>
            ‹ Credits
          </button>
          <h2 ref={partHeadingRef} tabIndex={-1}>
            {part.name}
          </h2>
          <p className="rd-lede">{versionLine(part)}</p>
          {part.source.length > 0 ? (
            <div className="rd-skill-bar">
              <button
                type="button"
                className="rd-btn2"
                onClick={() => void openLink(part.source).catch(() => {})}
              >
                Source
              </button>
            </div>
          ) : null}
          {part.texts.map((index, position) => (
            <div className="rd-group" key={`${index}-${position}`}>
              <pre className="rd-skill-text">{data.texts[index] ?? ""}</pre>
            </div>
          ))}
        </>
      );
    }
  }

  const needle = query.toLowerCase();
  const hits =
    data === null
      ? []
      : data.parts.filter(
          (part) =>
            part.name.toLowerCase().includes(needle) ||
            part.license.toLowerCase().includes(needle),
        );

  return (
    <>
      <button type="button" className="rd-skill-back" onClick={onBack}>
        ‹ About
      </button>
      <h2 ref={headingsRef} tabIndex={-1}>
        Credits
      </h2>
      {data === null ? null : (
        <>
          <p className="rd-lede">
            {`Grapple is built with ${data.parts.length} open source packages. Thank you to everyone who made them.`}
          </p>
          <input
            className="rd-field rd-credit-find"
            placeholder="Find a package or license"
            aria-label="Find a package or license"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <div className="rd-group" id="list" ref={listRef}>
            {hits.length === 0 ? (
              <div className="rd-set">
                <div className="rd-tx">
                  <span>No package matches that.</span>
                </div>
              </div>
            ) : (
              hits.map((part) => {
                const key = partKey(part);
                return (
                  <button
                    type="button"
                    className="rd-credit"
                    data-part={part.name}
                    key={key}
                    ref={(element) => {
                      if (element !== null) rowRefs.current.set(key, element);
                      else rowRefs.current.delete(key);
                    }}
                    onClick={() => openPart(part)}
                  >
                    <b>{part.name}</b>
                    <span>{part.license}</span>
                  </button>
                );
              })
            )}
          </div>
        </>
      )}
    </>
  );
}

export default function AboutPage({
  version,
  onRestartUpdate,
}: {
  version?: string | null;
  onRestartUpdate?: () => void;
}) {
  const [view, setView] = useState<"about" | "credits">("about");
  const [copied, setCopied] = useState(false);
  const [emailError, setEmailError] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);
  const viewButton = useRef<HTMLButtonElement>(null);
  const restoreViewFocus = useRef(false);
  const updates = useUpdates();
  const row = updateCardRow({
    state: updates.state,
    version: version ?? "",
    auto: updates.auto,
    lastCheckedAt: updates.lastCheckedAt,
    justChecked: updates.justChecked,
    now: Date.now(),
  });

  useEffect(() => {
    void loadUpdates();
  }, []);

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    },
    [],
  );

  useLayoutEffect(() => {
    if (view === "about" && restoreViewFocus.current) {
      restoreViewFocus.current = false;
      viewButton.current?.focus();
    }
  }, [view]);

  async function copyAddress(): Promise<void> {
    if (!(await copyText(FEEDBACK_ADDRESS))) return;
    setCopied(true);
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => {
      copyTimer.current = null;
      setCopied(false);
    }, COPY_FEEDBACK_MS);
  }

  async function writeEmail(): Promise<void> {
    setEmailError(null);
    try {
      await feedbackEmail();
    } catch {
      setEmailError(MAIL_ERROR);
    }
  }

  if (view === "credits") {
    return (
      <CreditsPanel
        onBack={() => {
          restoreViewFocus.current = true;
          setView("about");
        }}
      />
    );
  }

  return (
    <>
      <div className="rd-about-head">
        <div>
          <h2>Grapple</h2>
          <p>{version ? `Version ${version}, by Tightwire Systems` : "by Tightwire Systems"}</p>
        </div>
      </div>
      <div className="rd-group">
        <div className="rd-set">
          <div className="rd-tx">
            <b>{row.title}</b>
            <span>{row.line}</span>
          </div>
          {row.buttons.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`rd-btn2${item.primary ? " rd-btn2--primary" : ""}`}
              onClick={() => {
                if (item.id === "check") void checkForUpdates();
                else if (item.id === "whats_new") {
                  const updateVersion =
                    updates.state.state === "ready" ? updates.state.version : (version ?? "");
                  void openLink(whatsNewUrl(updateVersion)).catch(() => {});
                } else if (item.id === "download") {
                  void openLink(downloadPageUrl()).catch(() => {});
                } else if (item.id === "restart") {
                  onRestartUpdate?.();
                }
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="rd-set">
          <div className="rd-tx">
            <b>Update automatically</b>
            <span>Checks GitHub once a day. It sends nothing about you or your chats.</span>
          </div>
          <button
            type="button"
            className="rd-tog"
            role="switch"
            aria-checked={updates.auto}
            aria-label="Update automatically"
            onClick={() => setUpdateAuto(!updates.auto)}
          />
        </div>
      </div>
      <div className="rd-group">
        <div className="rd-set">
          <div className="rd-tx">
            <b>Send feedback</b>
            <span>
              Opens your mail app with your Grapple and macOS versions filled in. Nothing from your
              chats is added.
            </span>
            {emailError !== null ? (
              <span className="error-text" role="alert">
                {emailError}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            className="rd-btn2 rd-btn2--primary"
            onClick={() => void writeEmail()}
          >
            Write email
          </button>
        </div>
        <div className="rd-set">
          <div className="rd-tx">
            <b>{FEEDBACK_ADDRESS}</b>
            <span>If you'd rather write from somewhere else</span>
          </div>
          <button type="button" className="rd-btn2" onClick={() => void copyAddress()}>
            {copied ? "Copied" : "Copy address"}
          </button>
        </div>
      </div>
      <div className="rd-group">
        <div className="rd-set">
          <div className="rd-tx">
            <b>Credits</b>
            <span>The open source software Grapple is built with, and its licenses</span>
          </div>
          <button
            ref={viewButton}
            type="button"
            className="rd-btn2"
            onClick={() => setView("credits")}
          >
            View
          </button>
        </div>
      </div>
    </>
  );
}
