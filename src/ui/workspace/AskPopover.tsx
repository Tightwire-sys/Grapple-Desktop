import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Aside } from "../../core/chat-file";
import {
  ASIDE_MAX_OUTPUT_TOKENS,
  ASIDE_OPENAI_MAX_OUTPUT_TOKENS,
  ASK_INPUT_MAX_LINES,
  CHAT_BOTTOM_SLACK_PX,
} from "../../core/config";
import { formatReceiptCost } from "../../core/cost";
import { chooseAsideModel } from "../../core/helpers/route";
import type {
  ModelRef,
  Receipt,
} from "../../core/types";
import {
  modelDisplayLabel,
  useOpenRouterModelCatalog,
} from "../model-names";
import Scene from "../brand/ScenePlayer";
import Markdown from "../Markdown";
import MenuSurface from "../primitives/Menu";
import type { MenuItem } from "../primitives/Menu";
import Popover from "../primitives/Popover";
import type { PopoverAnchor } from "../primitives/Popover";

interface AskNewTarget {
  kind: "new";
  messageId: string;
  passage: string;
  occurrence: number;
  replyText: string;
  anchor: PopoverAnchor;
}

interface AskPendingTarget {
  kind: "pending";
  pendingId: string;
  anchor: PopoverAnchor;
}

interface AskAsideTarget {
  kind: "aside";
  asideId: string;
  anchor: PopoverAnchor;
}

export type AskTarget = AskNewTarget | AskPendingTarget | AskAsideTarget;

export interface PendingAsideView {
  id: string;
  messageId: string;
  passage: string;
  occurrence: number;
  question: string;
  answer: string;
  model: ModelRef;
  phase: "streaming" | "error";
  error?: string;
  createdAt: string;
}

function sameModel(left: ModelRef, right: ModelRef): boolean {
  return left.provider === right.provider && left.id === right.id;
}

function hitTokenLimit(receipt: Receipt | undefined): boolean {
  const stopReason = receipt?.response.stopReason;
  return stopReason === "max_tokens" || stopReason === "length";
}

/** The Ask popover: a new question, a streaming answer, or a saved aside reopened from its mark. */
export default function AskPopover(props: AskPopoverProps) {
  const catalog = useOpenRouterModelCatalog();
  const [question, setQuestion] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const threadRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const usable = props.usableHelpers;
  const chatModel = props.chatModel;
  const [model, setModel] = useState<ModelRef>(() =>
    chooseAsideModel({ list: usable, chatModel, usable: () => true }).model,
  );
  const candidates: ModelRef[] = [];
  for (const item of [...usable, chatModel]) {
    if (!candidates.some((existing) => sameModel(existing, item))) candidates.push(item);
  }
  const labelOf = (target: ModelRef): string =>
    modelDisplayLabel(target.provider, target.id, catalog);

  const resizeInput = useCallback(() => {
    const input = inputRef.current;
    if (!input) return;
    const style = getComputedStyle(input);
    const parsed = Number.parseFloat(style.lineHeight);
    const lineHeight = Number.isFinite(parsed) && parsed > 0 ? parsed : 21;
    const maxHeight = lineHeight * ASK_INPUT_MAX_LINES;
    const lines = Math.max(1, input.value.split("\n").length);
    input.style.height = "auto";
    const measured = input.scrollHeight > 0 ? input.scrollHeight : lines * lineHeight;
    input.style.height = `${Math.min(Math.max(lineHeight, measured), maxHeight)}px`;
  }, []);

  const attachRoot = useCallback(
    (node: HTMLDivElement | null) => {
      rootRef.current = node;
      if (node !== null && props.target.kind === "aside") node.focus();
    },
    [props.target.kind],
  );

  useEffect(() => {
    if (props.target.kind === "new") inputRef.current?.focus();
    else if (props.target.kind === "aside") rootRef.current?.focus();
  }, [props.target.kind]);

  useLayoutEffect(() => {
    if (props.target.kind === "new") resizeInput();
  }, [question, props.target.kind, resizeInput]);

  useEffect(() => {
    function onKey(event: KeyboardEvent): void {
      if (event.key === "Escape") props.onClose();
    }
    function onPointerDown(event: PointerEvent): void {
      const target = event.target instanceof Element ? event.target : null;
      if (target !== null && target.closest(".rd-ask, .context-menu, .context-menu-positioner") !== null) {
        return;
      }
      props.onClose();
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [props.onClose]);

  const pending = props.target.kind === "pending" ? props.pending : undefined;
  const aside = props.target.kind === "aside" ? props.aside : undefined;
  if (props.target.kind === "pending" && pending === undefined) return null;
  if (props.target.kind === "aside" && aside === undefined) return null;

  const passage =
    props.target.kind === "new"
      ? props.target.passage
      : props.target.kind === "pending"
        ? pending!.passage
        : aside!.passage;
  const modelLabel =
    props.target.kind === "new"
      ? labelOf(model)
      : labelOf(props.target.kind === "pending" ? pending!.model : aside!.model);
  const menuItems: MenuItem[] = candidates.map((candidate) => ({
    label: labelOf(candidate),
    onSelect: () => {
      setModel(candidate);
      setMenuOpen(false);
      inputRef.current?.focus();
    },
  }));

  function submit(): void {
    if (props.target.kind !== "new") return;
    const clean = question.trim();
    if (clean.length === 0) return;
    props.onAsk({
      messageId: props.target.messageId,
      passage: props.target.passage,
      occurrence: props.target.occurrence,
      replyText: props.target.replyText,
      question: clean,
      model,
    });
  }

  const doneAside = props.target.kind === "aside" ? aside : undefined;
  const donePending = props.target.kind === "pending" ? pending : undefined;

  const threadText =
    donePending !== undefined ? donePending.answer : (doneAside?.answer ?? "");
  const threadQuestion =
    donePending !== undefined ? donePending.question : (doneAside?.question ?? "");
  const threadPhase = donePending?.phase ?? "";

  useLayoutEffect(() => {
    const thread = threadRef.current;
    if (!thread || !followRef.current) return;
    thread.scrollTop = thread.scrollHeight;
  }, [threadText, threadQuestion, threadPhase]);

  function handleThreadScroll(): void {
    const thread = threadRef.current;
    if (!thread) return;
    followRef.current =
      thread.scrollHeight - thread.scrollTop - thread.clientHeight <= CHAT_BOTTOM_SLACK_PX;
  }

  const asideLimit =
    doneAside?.model.provider === "openai"
      ? ASIDE_OPENAI_MAX_OUTPUT_TOKENS
      : ASIDE_MAX_OUTPUT_TOKENS;
  const cutText =
    doneAside !== undefined && hitTokenLimit(props.receipt)
      ? doneAside.answer.length === 0
        ? `The model used its ${asideLimit}-token limit before answering. Try another model, or continue in a side thread.`
        : `Cut short at ${asideLimit} tokens. Continue in a side thread for more.`
      : null;

  return (
    <Popover
      open
      onOpenChange={(next) => {
        if (!next) props.onClose();
      }}
      anchor={props.target.anchor}
      side="bottom"
      align="start"
      sideOffset={8}
      collisionPadding={8}
      collisionAvoidance={{ side: "flip" }}
      className="rd-ask"
      ariaLabel="Ask about this passage"
      popupRef={attachRoot}
      maxWidth="calc(100vw - 24px)"
      initialFocus={props.target.kind === "aside" ? false : undefined}
    >
      <blockquote className="rd-ask-quote">{passage}</blockquote>
      {props.target.kind === "new" ? (
        <>
          <div className="rd-ask-field">
            <textarea
              ref={inputRef}
              className="rd-ask-input"
              rows={1}
              autoFocus
              placeholder="Ask about this…"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey) return;
                event.preventDefault();
                submit();
              }}
            />
            <div className="rd-ask-tools">
              <button
                ref={modelButtonRef}
                type="button"
                className="rd-ask-model"
                title="Change the model for asides"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((open) => !open)}
              >
                {`${modelLabel} ▾`}
              </button>
              <button
                type="button"
                className="rd-ask-send"
                aria-label="Ask"
                disabled={question.trim().length === 0}
                onClick={submit}
              >
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M4 12 12 4M6 4h6v6" />
                </svg>
              </button>
              {menuOpen ? (
                <MenuSurface
                  items={menuItems}
                  label="Aside model"
                  open
                  anchor={modelButtonRef.current}
                  returnFocusTo={inputRef.current}
                  onOpenChange={(next) => {
                    if (!next) setMenuOpen(false);
                  }}
                />
              ) : null}
            </div>
          </div>
          <div className="rd-ask-foot">
            <span>Sends the passage, this reply and your question</span>
            <span className="t-grow" />
            <span>⏎ ask</span>
          </div>
        </>
      ) : null}
      {donePending !== undefined ? (
        <>
          <div
            className="rd-ask-thread"
            ref={threadRef}
            onScroll={handleThreadScroll}
          >
            <p className="rd-ask-q">{donePending.question}</p>
            {donePending.phase === "error" ? (
              <p className="rd-ask-answer error-text" role="alert">
                {donePending.error ?? "Something went wrong."}
              </p>
            ) : donePending.answer.length === 0 ? (
              <p className="rd-ask-wait">
                <Scene name="status" />
                <span>Asking</span>
                <span>{modelLabel}</span>
              </p>
            ) : (
              <div className="rd-ask-answer markdown">
                <Markdown text={donePending.answer} />
              </div>
            )}
          </div>
          <div className="rd-ask-foot">
            <span>{modelLabel}</span>
          </div>
        </>
      ) : null}
      {doneAside !== undefined ? (
        <>
          <div
            className="rd-ask-thread"
            ref={threadRef}
            onScroll={handleThreadScroll}
          >
            <p className="rd-ask-q">{doneAside.question}</p>
            {cutText !== null && doneAside.answer.length === 0 ? null : (
              <div className="rd-ask-answer markdown">
                <Markdown text={doneAside.answer} />
              </div>
            )}
            {cutText === null ? null : <p className="rd-ask-cut">{cutText}</p>}
          </div>
          <div className="rd-ask-foot">
            <span>{`${modelLabel} \u00b7 ${formatReceiptCost(props.receipt)}`}</span>
            <span className="t-grow" />
            <button type="button" onClick={() => props.onOpenReceipt(doneAside.receiptId)}>
              Receipt
            </button>
            <button type="button" onClick={() => props.onContinue(doneAside.id)}>
              Continue in a side thread
            </button>
          </div>
        </>
      ) : null}
    </Popover>
  );
}

interface AskPopoverProps {
  target: AskTarget;
  pending?: PendingAsideView;
  aside?: Aside;
  receipt?: Receipt;
  usableHelpers: readonly ModelRef[];
  chatModel: ModelRef;
  onAsk: (input: {
    messageId: string;
    passage: string;
    occurrence: number;
    replyText: string;
    question: string;
    model: ModelRef;
  }) => void;
  onClose: () => void;
  onOpenReceipt: (receiptId: string) => void;
  onContinue: (asideId: string) => void;
}
