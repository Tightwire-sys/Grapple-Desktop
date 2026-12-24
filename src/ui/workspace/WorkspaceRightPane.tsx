import type {
  Dispatch,
  RefObject,
  SetStateAction,
  TransitionEvent as ReactTransitionEvent,
} from "react";
import {
  PANE_FILE_MAX,
  PANE_FILE_MIN,
  PANE_FILE_W,
  PANE_RIGHT_MAX,
  PANE_RIGHT_MIN,
  PANE_RIGHT_W,
} from "../../core/config";
import type {
  PaneFit,
  PaneSizes,
  PaneTab,
} from "../../core/panes";
import { baseName } from "../../core/paths";
import { FolderSmallIcon } from "../icons/FileIcons";
import FileKindIcon from "../pixels/FileKindIcon";
import IconV2 from "../pixels/IconV2";
import OverflowText from "../primitives/OverflowText";
import FilePane from "./FilePane";
import LinkedFilesView from "./LinkedFilesView";
import MemoryPane from "./MemoryPane";
import ReceiptPane from "./ReceiptPane";
import ThreadsPane from "./ThreadsPane";
import type { WorkspaceProps } from "./Workspace";

interface RightPaneLocals {
  drawn: PaneFit;
  rightSashRef: RefObject<HTMLSpanElement | null>;
  setSizes: (next: Partial<PaneSizes>) => void;
  activePaneTab: PaneTab;
  segSliding: boolean;
  segtabsRef: RefObject<HTMLDivElement | null>;
  segIndRef: RefObject<HTMLSpanElement | null>;
  onSegTabsTransitionEnd: (event: ReactTransitionEvent<HTMLDivElement>) => void;
  clickPaneTab: (tab: PaneTab) => void;
  openFile: string | null;
  closeFile: () => void;
  linkedView: { name: string; path: string } | null;
  setLinkedView: Dispatch<SetStateAction<{ name: string; path: string } | null>>;
  closeLinkedView: () => void;
  projectDir: string;
  openLinkedFile: (path: string) => void;
  dragSash: (side: "left" | "right", event: React.PointerEvent<HTMLSpanElement>) => void;
  sashKey: (side: "left" | "right", event: React.KeyboardEvent<HTMLSpanElement>) => void;
  wideFile: boolean;
  setWideFile: (next: boolean) => void;
  needsYou: boolean;
  paneMoving: boolean;
}

export default function WorkspaceRightPane(props: WorkspaceProps & RightPaneLocals) {
  const {
    drawn,
    rightSashRef,
    setSizes,
    activePaneTab,
    segSliding,
    segtabsRef,
    segIndRef,
    onSegTabsTransitionEnd,
    clickPaneTab,
    openFile,
    closeFile,
    linkedView,
    setLinkedView,
    closeLinkedView,
    projectDir,
    openLinkedFile,
    dragSash,
    sashKey,
    wideFile,
    setWideFile,
    needsYou,
    paneMoving,
  } = props;

  return (
  drawn.rail || !props.panes.open ? (
            <aside className="rd-rail" aria-label="Right pane">
              <button
                type="button"
                className="rd-rail-btn"
                aria-label="Show receipt"
                title="Receipt ⌥⌘R"
                onClick={() => setSizes({ open: true, tab: "receipt" })}
              >
                <IconV2 icon="receipt-16" />
              </button>
              <button
                type="button"
                className="rd-rail-btn"
                aria-label="Show threads"
                title="Threads"
                onClick={() => setSizes({ open: true, tab: "threads" })}
              >
                <IconV2 icon="branch-16" />
              </button>
              <button
                type="button"
                className="rd-rail-btn"
                aria-label="Show memory"
                title="Memory"
                onClick={() => setSizes({ open: true, tab: "memory" })}
              >
                <IconV2 icon="memory-16" />
              </button>
            </aside>
          ) : (
            <>
              <span
                ref={rightSashRef}
                className="rd-sash"
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize right pane"
                inert={wideFile}
                aria-valuenow={Math.round(drawn.right)}
                aria-valuemin={activePaneTab === "file" ? PANE_FILE_MIN : PANE_RIGHT_MIN}
                aria-valuemax={activePaneTab === "file" ? PANE_FILE_MAX : PANE_RIGHT_MAX}
                tabIndex={0}
                style={{ left: "calc(100% - var(--rd-pad) - var(--rd-right-w) - var(--rd-gap))" }}
                onPointerDown={(event) => dragSash("right", event)}
                onDoubleClick={() =>
                  setSizes(
                    activePaneTab === "file"
                      ? { fileRight: PANE_FILE_W }
                      : { right: PANE_RIGHT_W },
                  )
                }
                onKeyDown={(event) => sashKey("right", event)}
              />
              <aside className="rd-right" aria-label="Right pane">
                <div className="rd-pane-head" role="tablist" aria-label="Right pane">
                  <div
                    className={segSliding ? "rd-segtabs is-sliding" : "rd-segtabs"}
                    ref={segtabsRef}
                    onTransitionEnd={onSegTabsTransitionEnd}
                  >
                    <span ref={segIndRef} className="rd-segtabs-ind" aria-hidden="true" />
                    <button
                      type="button"
                      className="rd-pane-tab"
                      role="tab"
                      aria-label="receipt"
                      title="Receipt"
                      aria-selected={activePaneTab === "receipt"}
                      onClick={() => clickPaneTab("receipt")}
                    >
                      <IconV2 icon="receipt-16" />
                      <span className="rd-pane-tab-label">receipt</span>
                    </button>
                    <button
                      type="button"
                      className="rd-pane-tab"
                      role="tab"
                      aria-label="threads"
                      title="Threads"
                      aria-selected={activePaneTab === "threads"}
                      onClick={() => clickPaneTab("threads")}
                    >
                      <IconV2 icon="branch-16" />
                      <span className="rd-pane-tab-label">threads</span>
                    </button>
                    <button
                      type="button"
                      className="rd-pane-tab"
                      role="tab"
                      aria-label="memory"
                      title="Memory"
                      aria-selected={activePaneTab === "memory"}
                      onClick={() => clickPaneTab("memory")}
                    >
                      <IconV2 icon="memory-16" />
                      <span className="rd-pane-tab-label">memory</span>
                    </button>
                    {openFile !== null ? (
                      <span
                        className="rd-pane-tab rd-pane-tab--file"
                        role="tab"
                        tabIndex={0}
                        aria-label={baseName(openFile)}
                        aria-selected={activePaneTab === "file"}
                        onClick={() => clickPaneTab("file")}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            clickPaneTab("file");
                          }
                        }}
                      >
                        <FileKindIcon name={baseName(openFile)} />
                        <OverflowText className="rd-pane-file" text={baseName(openFile)} />
                        <button
                          type="button"
                          className="rd-pane-file-x"
                          aria-label={`Close ${baseName(openFile)}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            closeFile();
                          }}
                        >
                          ×
                        </button>
                      </span>
                    ) : linkedView !== null ? (
                      <span
                        className="rd-pane-tab rd-pane-tab--file"
                        role="tab"
                        tabIndex={0}
                        aria-label={linkedView.name}
                        aria-selected={activePaneTab === "file"}
                        onClick={() => clickPaneTab("file")}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            clickPaneTab("file");
                          }
                        }}
                      >
                        <FolderSmallIcon />
                        <OverflowText className="rd-pane-file" text={linkedView.name} />
                        <button
                          type="button"
                          className="rd-pane-file-x"
                          aria-label={`Close ${linkedView.name}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            closeLinkedView();
                          }}
                        >
                          ×
                        </button>
                      </span>
                    ) : null}
                  </div>
                  {wideFile ? (
                    <>
                      <span className="rd-spacer" />
                      <button
                        type="button"
                        className="rd-live-btn"
                        data-wide=""
                        data-needs={needsYou ? "" : undefined}
                        onClick={() => setWideFile(false)}
                      >
                        {needsYou ? "Chat needs you" : "Show chat"}
                      </button>
                    </>
                  ) : (
                    <>
                      {activePaneTab === "file" && (openFile !== null || linkedView !== null) ? (
                        <button
                          type="button"
                          className="rd-pane-wide"
                          aria-label="Expand file"
                          title="Expand file"
                          onClick={() => setWideFile(true)}
                        />
                      ) : null}
                      <button
                        type="button"
                        className="rd-pane-collapse"
                        aria-label="Hide receipt"
                        title="Hide ⌥⌘R"
                        onClick={() => setSizes({ open: false })}
                      >
                        »
                      </button>
                    </>
                  )}
                </div>
                {activePaneTab === "file" && openFile !== null ? (
                  <FilePane
                    key={openFile}
                    path={openFile}
                    active={props.active}
                    sliding={segSliding || paneMoving}
                    onClose={closeFile}
                  />
                ) : activePaneTab === "file" && linkedView !== null ? (
                  <LinkedFilesView
                    project={projectDir}
                    name={linkedView.name}
                    path={linkedView.path}
                    libraryRev={props.libraryRev}
                    onPathChange={(next) =>
                      setLinkedView((current) =>
                        current === null ? current : { ...current, path: next },
                      )
                    }
                    onOpenFile={openLinkedFile}
                  />
                ) : (
                  <div
                    className={
                      activePaneTab === "memory" ? "rd-pane-body rd-mem" : "rd-pane-body"
                    }
                  >
                    {activePaneTab === "threads" ? (
                      <ThreadsPane />
                    ) : activePaneTab === "memory" ? (
                      <MemoryPane active={props.active} />
                    ) : (
                      <ReceiptPane />
                    )}
                  </div>
                )}
              </aside>
            </>
          )
  );
}
