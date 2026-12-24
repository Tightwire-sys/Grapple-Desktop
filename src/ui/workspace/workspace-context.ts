import { createContext, useContext } from "react";
import type { RecentItem } from "../../core/recent";
import type { ChatFile } from "../../core/chat-file";
import type { CostTotal } from "../../core/library-view";
import type { ModelRef, Receipt } from "../../core/types";
import type { LibraryOpsContext } from "../files/library-ops";

export interface ReceiptSelection {
  receipt: Receipt;
  replyNumber: number;
  replyTime: string;
  chatTotal: CostTotal;
  chatTotalTitle: string | null;
  threadName?: string | null;
  prefixReasons?: string[];
}

export interface ChatView {
  chat: ChatFile;
  openThreadId: string;
  draftFrom: string | null;
}

/** What the fixed panes need from the tab they belong to. */
export interface WorkspaceContextValue {
  dir: string;
  /** The top-level project folder that holds this chat. */
  projectDir?: string;
  libraryRev: number;
  ops: LibraryOpsContext;
  trackWrite: (promise: Promise<void>) => void;
  /** The chat or note this tab shows, so the tree can mark it selected. */
  activePath: string | null;
  /** Paths open in tabs. */
  openPaths: string[];
  selectedReceipt: ReceiptSelection | null;
  chatView: ChatView | null;
  /** True when the right pane is open on its Receipt tab. */
  receiptVisible: boolean;
  onCloseReceipt: () => void;
  /** True when the open chat turned memory off. */
  memoryOff: boolean;
  setMemoryOff: (off: boolean) => void;
  onChatView: (view: ChatView | null) => void;
  selectThread: (threadId: string) => void;
  /** Omit threadId to open the chat's main thread. */
  openThreadInNewTab: (threadId?: string) => void;
  promoteThread: (threadId: string) => Promise<string | null>;
  removeThread: (threadId: string) => Promise<string | null>;
  renameThread: (threadId: string, name: string) => Promise<string | null>;
  todayRev: number;
  initialModel: ModelRef | null;
  noProviderConnected: boolean;
  recent: RecentItem[];
  onOpenPath: (path: string, newTab: boolean) => void;
  onNewChat: (dir: string) => void;
  onRevealInHome: (path: string) => void;
  onRevealFolder: (path: string) => void;
  onOpenSettings: () => void;
  onNewChatCommand?: () => void;
  onNewTab?: () => void;
  onOpenSearch?: () => void;
  onChatTitle: (title: string) => void;
  /** Renames the active chat through the same path as a manual title edit. */
  renameChatTitle?: (title: string) => Promise<boolean>;
  onChatSaved: (path: string) => void;
  onChatReceipt: (selection: ReceiptSelection | null) => void;
  onChatActive: () => void;
  onOpenReceipt: () => void;
  onReplySettled: () => void;
  pressedReceiptId: string | null;
  onReplyFinished: (receiptId: string) => void;
  onReceiptPressed: () => void;
  onChatModel: (model: ModelRef) => void;
  onModelChosen: (model: ModelRef) => void;
  onBusy: (busy: boolean) => void;
  onNeedsYou: (needs: boolean) => void;
  onRecentTouch: (item: RecentItem) => void;
}

export const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function useWorkspace(): WorkspaceContextValue {
  const value = useContext(WorkspaceContext);
  if (value === null) throw new Error("A workspace pane is outside its tab.");
  return value;
}
