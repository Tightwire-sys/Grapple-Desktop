import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import {
  CHAT_BOTTOM_SLACK_PX,
  CHAT_JUMP_SHOW_FRACTION,
  CHAT_JUMP_SHOW_PX,
  CHAT_SEND_TOP_GAP_PX,
  CHAT_SPACER_SETTLE_MS,
} from "../../core/config";
import type { ChatFile } from "../../core/chat-file";
import type { Message } from "../../core/types";
import { createFrameQueue } from "../raf-queue";

interface ChatScrollOptions {
  active: boolean;
  historyReady: boolean;
  streaming: boolean;
  chatState: ChatFile;
  messages: Message[];
  aliveRef: MutableRefObject<boolean>;
  clearSelection: () => void;
  landingToken?: number | null;
}

export function useChatScroll({
  active,
  historyReady,
  streaming,
  chatState,
  messages,
  aliveRef,
  clearSelection,
  landingToken = null,
}: ChatScrollOptions) {
  const [jumpVisible, setJumpVisible] = useState(false);
  const [spacerHeight, setSpacerHeight] = useState(0);
  const [spacerSettled, setSpacerSettled] = useState(false);
  const [holdTick, setHoldTick] = useState(0);
  const holdingRef = useRef(false);
  const pendingFootHeightRef = useRef<number | null>(null);
  const deferredFootHeightRef = useRef<number | null>(null);
  const pausedSettleRef = useRef(false);
  const pendingSettleStartRef = useRef<{ atBottom: boolean } | null>(null);
  const pendingFollowBottomRef = useRef(false);
  const pendingRestoreTopRef = useRef<number | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const historyReadyRef = useRef(historyReady);
  historyReadyRef.current = historyReady;
  const prevMessagesRef = useRef(messages);
  const threadRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const footHeightRef = useRef<number | null>(null);
  const spacerHeightRef = useRef(spacerHeight);
  spacerHeightRef.current = spacerHeight;
  const spacerFrameRef = useRef<number | null>(null);
  const spacerAnimatingRef = useRef(false);
  const spacerSettledRef = useRef<string | null>(null);
  const spacerFollowBottomRef = useRef(false);
  const pendingScrollId = useRef<string | null>(null);
  const pinnedUserId = useRef<string | null>(null);
  const pinnedFinishedRef = useRef(false);
  const savedScrollRef = useRef<{ top: number; atBottom: boolean } | null>(null);
  const scrollRestoreRef = useRef<number | null>(null);
  const restoredPinnedRef = useRef(false);
  const initialScrollDone = useRef(false);
  const landingTokenRef = useRef<number | null>(landingToken);
  landingTokenRef.current = landingToken;
  const pendingFindTopRef = useRef<number | null>(null);
  const prevActive = useRef(active);

  useLayoutEffect(() => {
    if (scrollRestoreRef.current === null) return;
    if (holdingRef.current) return;
    const top = scrollRestoreRef.current;
    scrollRestoreRef.current = null;
    if (threadRef.current) threadRef.current.scrollTop = top;
  }, [chatState, holdTick]);

  function contentBelow(thread: HTMLElement): boolean {
    const realHeight = thread.scrollHeight - spacerHeightRef.current;
    const below = realHeight - thread.scrollTop - thread.clientHeight;
    const threshold = Math.max(CHAT_JUMP_SHOW_PX, thread.clientHeight * CHAT_JUMP_SHOW_FRACTION);
    return below > threshold;
  }

  function rememberScroll(thread: HTMLElement): { top: number; atBottom: boolean } {
    const realHeight = thread.scrollHeight - spacerHeightRef.current;
    const saved = {
      top: thread.scrollTop,
      atBottom: realHeight - thread.scrollTop - thread.clientHeight <= CHAT_BOTTOM_SLACK_PX,
    };
    savedScrollRef.current = saved;
    return saved;
  }

  function prefersReducedMotion(): boolean {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function cancelSpacerSettle(): void {
    if (spacerFrameRef.current !== null) {
      cancelAnimationFrame(spacerFrameRef.current);
      spacerFrameRef.current = null;
    }
    spacerAnimatingRef.current = false;
    spacerFollowBottomRef.current = false;
  }

  function startSpacerSettle(atBottom: boolean): void {
    cancelSpacerSettle();
    if (holdingRef.current) {
      pendingSettleStartRef.current = { atBottom };
      return;
    }
    pendingSettleStartRef.current = null;
    setSpacerSettled(true);
    const startHeight = spacerHeightRef.current;
    spacerFollowBottomRef.current = atBottom;
    if (prefersReducedMotion() || startHeight <= 0) {
      setSpacerHeight(0);
      if (startHeight <= 0) spacerFollowBottomRef.current = false;
      return;
    }
    spacerAnimatingRef.current = true;
    const startedat = Date.now();
    const step = (): void => {
      spacerFrameRef.current = null;
      if (!aliveRef.current) {
        spacerAnimatingRef.current = false;
        spacerFollowBottomRef.current = false;
        return;
      }
      if (holdingRef.current) {
        pausedSettleRef.current = true;
        return;
      }
      const progress = Math.min(
        1,
        Math.max(0, (Date.now() - startedat) / CHAT_SPACER_SETTLE_MS),
      );
      const next = Math.round(startHeight * (1 - progress));
      setSpacerHeight(next);
      if (progress >= 1) {
        spacerAnimatingRef.current = false;
        requestAnimationFrame(() => {
          spacerFollowBottomRef.current = false;
        });
        return;
      }
      spacerFrameRef.current = requestAnimationFrame(step);
    };
    spacerFrameRef.current = requestAnimationFrame(step);
  }

  function wouldShrinkMove(thread: HTMLElement, delta: number): boolean {
    const oldMax = Math.max(0, thread.scrollHeight - thread.clientHeight);
    const newMax = Math.max(0, oldMax - delta);
    return thread.scrollTop > newMax + 0.01;
  }

  function applyFootHeight(thread: HTMLElement, height: number): void {
    const previous = footHeightRef.current;
    const wasAtBottom = previous !== null && rememberScroll(thread).atBottom;
    footHeightRef.current = height;
    deferredFootHeightRef.current = null;
    thread.style.setProperty("--rd-foot-h", `${height}px`);
    if (previous !== null && height > previous && wasAtBottom) {
      thread.scrollTop += height - previous;
      rememberScroll(thread);
    }
  }

  function processFootHeight(thread: HTMLElement, height: number, protect: boolean): void {
    const previous = footHeightRef.current;
    if (
      previous !== null &&
      height < previous &&
      (protect || deferredFootHeightRef.current !== null) &&
      wouldShrinkMove(thread, previous - height)
    ) {
      deferredFootHeightRef.current = height;
      return;
    }
    if (previous !== null && height === previous) {
      deferredFootHeightRef.current = null;
      return;
    }
    applyFootHeight(thread, height);
  }

  function tryApplyDeferredFootHeight(thread: HTMLElement): void {
    const deferred = deferredFootHeightRef.current;
    const previous = footHeightRef.current;
    if (deferred === null || previous === null) return;
    if (wouldShrinkMove(thread, previous - deferred)) return;
    footHeightRef.current = deferred;
    deferredFootHeightRef.current = null;
    thread.style.setProperty("--rd-foot-h", `${deferred}px`);
  }

  function takeDeferredFootHeight(thread: HTMLElement): void {
    const deferred = deferredFootHeightRef.current;
    const previous = footHeightRef.current;
    if (deferred === null || previous === null) return;
    deferredFootHeightRef.current = null;
    if (deferred === previous) return;
    footHeightRef.current = deferred;
    thread.style.setProperty("--rd-foot-h", `${deferred}px`);
  }

  useEffect(() => {
    function onPointerDown(event: PointerEvent): void {
      if (event.button !== 0) return;
      const thread = threadRef.current;
      const target = event.target;
      if (!thread || !(target instanceof Node) || !thread.contains(target)) return;
      holdingRef.current = true;
      if (spacerFrameRef.current !== null) {
        cancelAnimationFrame(spacerFrameRef.current);
        spacerFrameRef.current = null;
      }
      if (spacerAnimatingRef.current) pausedSettleRef.current = true;
    }
    function endHold(): void {
      if (!holdingRef.current) return;
      holdingRef.current = false;
      const thread = threadRef.current;
      const pendingHeight = pendingFootHeightRef.current;
      pendingFootHeightRef.current = null;
      if (thread !== null && pendingHeight !== null) {
        processFootHeight(thread, pendingHeight, true);
      }
      if (pendingSettleStartRef.current !== null) {
        const pending = pendingSettleStartRef.current;
        pendingSettleStartRef.current = null;
        startSpacerSettle(pending.atBottom);
      } else if (pausedSettleRef.current) {
        pausedSettleRef.current = false;
        startSpacerSettle(spacerFollowBottomRef.current);
      }
      if (pendingFollowBottomRef.current) {
        pendingFollowBottomRef.current = false;
        if (activeRef.current && historyReadyRef.current) scrollToLatest();
      }
      if (pendingRestoreTopRef.current !== null) {
        const top = pendingRestoreTopRef.current;
        pendingRestoreTopRef.current = null;
        if (thread !== null) {
          thread.scrollTop = top;
          restoredPinnedRef.current = false;
          setJumpVisible(contentBelow(thread));
        }
      }
      if (pendingFindTopRef.current !== null) {
        const top = pendingFindTopRef.current;
        pendingFindTopRef.current = null;
        if (thread !== null) {
          const max = Math.max(0, thread.scrollHeight - thread.clientHeight);
          thread.scrollTop = Math.max(0, Math.min(max, top));
          initialScrollDone.current = true;
          restoredPinnedRef.current = false;
          rememberScroll(thread);
          setJumpVisible(contentBelow(thread));
        }
      }
      setHoldTick((value) => value + 1);
    }
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", endHold, true);
    window.addEventListener("pointercancel", endHold, true);
    window.addEventListener("blur", endHold);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", endHold, true);
      window.removeEventListener("pointercancel", endHold, true);
      window.removeEventListener("blur", endHold);
    };
  }, []);

  useEffect(() => {
    const foot = footRef.current;
    const thread = threadRef.current;
    if (!foot || !thread || typeof ResizeObserver === "undefined") return;
    let pending: number | null = null;
    const queue = createFrameQueue(() => {
      const currentThread = threadRef.current;
      const currentFoot = footRef.current;
      if (!currentThread || !currentFoot) return;
      const rawHeight = pending ?? currentFoot.getBoundingClientRect().height;
      pending = null;
      const height = Math.round(rawHeight);
      if (holdingRef.current) {
        pendingFootHeightRef.current = height;
        return;
      }
      processFootHeight(currentThread, height, false);
    });
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      pending = entry === undefined ? null : entry.contentRect.height;
      queue.schedule();
    });
    observer.observe(foot);
    return () => {
      observer.disconnect();
      queue.cancel();
      footHeightRef.current = null;
      deferredFootHeightRef.current = null;
    };
  }, []);

  function scrollToLatest(): void {
    if (holdingRef.current) {
      pendingFollowBottomRef.current = true;
      return;
    }
    const thread = threadRef.current;
    if (!thread) return;
    const bottom = Math.max(0, thread.scrollHeight - thread.clientHeight);
    thread.scrollTop = bottom;
    rememberScroll(thread);
    setJumpVisible(false);
  }

  function scrollMessageToTop(messageId: string): void {
    if (holdingRef.current) {
      pendingScrollId.current = messageId;
      return;
    }
    const thread = threadRef.current;
    if (!thread) return;
    const message = [...thread.querySelectorAll<HTMLElement>("[data-message-id]")].find(
      (element) => element.dataset.messageId === messageId,
    );
    if (!message) return;
    const contentTop =
      message.getBoundingClientRect().top -
      thread.getBoundingClientRect().top +
      thread.scrollTop;
    const max = Math.max(0, thread.scrollHeight - thread.clientHeight);
    const target = Math.max(0, Math.min(max, contentTop - CHAT_SEND_TOP_GAP_PX));
    thread.scrollTop = target;
    restoredPinnedRef.current = false;
    rememberScroll(thread);
    setJumpVisible(contentBelow(thread));
  }

  function scrollFindTo(top: number): void {
    if (holdingRef.current) {
      pendingFindTopRef.current = top;
      return;
    }
    const thread = threadRef.current;
    if (!thread) return;
    const max = Math.max(0, thread.scrollHeight - thread.clientHeight);
    thread.scrollTop = Math.max(0, Math.min(max, top));
    initialScrollDone.current = true;
    restoredPinnedRef.current = false;
    pendingFindTopRef.current = null;
    rememberScroll(thread);
    setJumpVisible(contentBelow(thread));
  }

  function handleThreadScroll(): void {
    const thread = threadRef.current;
    if (!thread || !active) return;
    clearSelection();
    const saved = rememberScroll(thread);
    if (!saved.atBottom) {
      restoredPinnedRef.current = false;
      spacerFollowBottomRef.current = false;
    }
    if (!holdingRef.current) {
      tryApplyDeferredFootHeight(thread);
      const settling =
        spacerAnimatingRef.current ||
        (pinnedUserId.current !== null &&
          spacerSettledRef.current === pinnedUserId.current);
      if (pinnedUserId.current !== null && !settling) {
        const realHeight = thread.scrollHeight - spacerHeightRef.current;
        const visibleBelow = Math.max(0, thread.scrollTop + thread.clientHeight - realHeight);
        const nextSpacer = Math.min(spacerHeightRef.current, Math.round(visibleBelow));
        if (Math.abs(nextSpacer - spacerHeightRef.current) > 0.01) {
          setSpacerHeight(nextSpacer);
        }
      }
    }
    setJumpVisible(contentBelow(thread));
  }

  useLayoutEffect(() => {
    const wasActive = prevActive.current;
    prevActive.current = active;
    const thread = threadRef.current;
    if (!thread || !historyReady) return;
    if (wasActive && !active) {
      // The panel is already hidden here; WebKit can reset its scrollTop to 0.
      // The last real scroll was recorded in savedScrollRef, so keep that.
      return;
    }
    if (!wasActive && active) {
      if (!initialScrollDone.current) {
        initialScrollDone.current = true;
        if (landingTokenRef.current !== null) return;
        if (holdingRef.current) pendingFollowBottomRef.current = true;
        else scrollToLatest();
        return;
      }
      if (landingTokenRef.current !== null) return;
      const saved = savedScrollRef.current ?? { top: thread.scrollTop, atBottom: false };
      if (saved.atBottom) {
        restoredPinnedRef.current = true;
        if (holdingRef.current) pendingFollowBottomRef.current = true;
        else scrollToLatest();
        return;
      }
      restoredPinnedRef.current = false;
      if (holdingRef.current) {
        pendingRestoreTopRef.current = Math.max(0, saved.top);
      } else {
        thread.scrollTop = Math.max(0, saved.top);
        setJumpVisible(contentBelow(thread));
      }
    }
  }, [active, historyReady, holdTick]);

  useLayoutEffect(() => {
    if (!historyReady || !active) return;
    const thread = threadRef.current;
    if (!thread) return;
    if (holdingRef.current) return;
    if (messages !== prevMessagesRef.current) {
      prevMessagesRef.current = messages;
      takeDeferredFootHeight(thread);
    }
    const pinned = pinnedUserId.current;
    if (pinned !== null && pinnedFinishedRef.current && !streaming) {
      if (spacerSettledRef.current !== pinned) {
        spacerSettledRef.current = pinned;
        startSpacerSettle(rememberScroll(thread).atBottom);
        return;
      }
      if (spacerFollowBottomRef.current) {
        scrollToLatest();
        if (!spacerAnimatingRef.current) spacerFollowBottomRef.current = false;
        return;
      }
    }
    if (pinned === null) {
      if (spacerHeight !== 0) {
        setSpacerHeight(0);
        return;
      }
    } else if (spacerSettledRef.current !== pinned) {
      const message = [...thread.querySelectorAll<HTMLElement>("[data-message-id]")].find(
        (element) => element.dataset.messageId === pinned,
      );
      if (!message) {
        if (spacerHeight !== 0) setSpacerHeight(0);
      } else {
        const contentBottom = thread.scrollHeight - spacerHeight;
        const messageTop =
          message.getBoundingClientRect().top -
          thread.getBoundingClientRect().top +
          thread.scrollTop;
        const computed = Math.round(
          Math.max(
            0,
            thread.clientHeight - (contentBottom - messageTop) - CHAT_SEND_TOP_GAP_PX,
          ),
        );
        const nextSpacer = pinnedFinishedRef.current
          ? Math.min(computed, spacerHeight)
          : computed;
        if (Math.abs(nextSpacer - spacerHeight) > 0.01) {
          setSpacerHeight(nextSpacer);
          return;
        }
      }
    }
    if (!initialScrollDone.current) {
      initialScrollDone.current = true;
      if (landingTokenRef.current !== null) return;
      scrollToLatest();
      return;
    }
    const pending = pendingScrollId.current;
    if (pending !== null) {
      pendingScrollId.current = null;
      scrollMessageToTop(pending);
      return;
    }
    if (restoredPinnedRef.current) {
      scrollToLatest();
      return;
    }
    setJumpVisible(contentBelow(thread));
  }, [messages, streaming, historyReady, active, spacerHeight, holdTick]);


  return {
    threadRef,
    footRef,
    footHeightRef,
    spacerHeightRef,
    spacerFrameRef,
    spacerAnimatingRef,
    spacerSettledRef,
    spacerFollowBottomRef,
    pendingScrollId,
    pinnedUserId,
    pinnedFinishedRef,
    savedScrollRef,
    scrollRestoreRef,
    restoredPinnedRef,
    initialScrollDone,
    prevActive,
    jumpVisible,
    setJumpVisible,
    spacerHeight,
    setSpacerHeight,
    spacerSettled,
    setSpacerSettled,
    cancelSpacerSettle,
    scrollToLatest,
    scrollMessageToTop,
    scrollFindTo,
    handleThreadScroll,
  };
}
